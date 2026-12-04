// Tap means talk, even while a text is read (docs/bubble.md, Step 4): the reading is held while the bubble listens and
// Jarvis answers, and goes on after. Plain code over the reader, so it is tested without a page.
import { watch } from 'vue';
import type { ReadAloud, ReadPlace, ReadSource } from './read-aloud.ts';

/** A conversation's message (a reply, one said again, a word said back): the bubble's own voice, not a reading. */
export function isMessage(source: ReadSource | null): boolean {
    return typeof source?.key === 'string' && source.key.startsWith('message:');
}

/** What it needs of the reader (`ReadAloud`). */
export type HoldReader = Pick<ReadAloud, 'source' | 'paused' | 'pause' | 'resume' | 'place' | 'readFrom'>;

interface Held {
    place: ReadPlace;
    /** It was paused already (by the user): it comes back paused. */
    paused: boolean;
    /** Jarvis's reply took the reader (`giveWay`): the reading is read on from its place, not resumed. */
    gaveWay: boolean;
}

/**
 * A reading held while the bubble listens and Jarvis answers. `hold` pauses it (the microphone mustn't hear it); a
 * reply that is said takes the reader (`giveWay`), as one voice at a time; `release`, once the reply has been written
 * and said, resumes it, or reads on from the sentence it was in. The user stopping it, skipping, or starting another
 * reading meanwhile lets it go: nothing is resumed.
 */
export class ReadingHold {
    private held: Held | null = null;
    private readonly reader: HoldReader;

    constructor(reader: HoldReader) {
        this.reader = reader;
        // Synchronous: a stop followed by another reading is seen as both.
        watch(
            () => reader.source.value,
            (now) => this.changed(now),
            { flush: 'sync' }
        );
    }

    /** A reading is held, to go on after. */
    holding(): boolean {
        return this.held !== null;
    }

    /** The bubble listens or sends: a reading by itself under way (not a conversation's message) is paused and kept. */
    hold(): void {
        if (this.held) return;
        const place = this.reader.place();
        if (!place || isMessage(place.source)) return;
        this.held = { place, paused: this.reader.paused.value, gaveWay: false };
        this.reader.pause();
    }

    /** Jarvis is about to say its reply, which takes the reader: the reading held will be read on from its place. */
    giveWay(): void {
        if (this.held) this.held.gaveWay = true;
    }

    /** Jarvis is done (the reply written and said, or nothing sent): the reading goes on, as it was. */
    release(): void {
        const held = this.held;
        this.held = null;
        if (!held) return;
        const reader = this.reader;
        if (reader.source.value === held.place.source) {
            if (!held.paused) reader.resume();
            return;
        }
        if (!held.gaveWay || reader.source.value !== null) return;
        void reader.readFrom(held.place.source, held.place.word, held.place.spoken);
        if (held.paused) reader.pause();
    }

    /** What the reader reads changed: only the reply that was given way to (or nothing, between) keeps the hold. */
    private changed(now: ReadSource | null): void {
        const held = this.held;
        if (!held || now === held.place.source) return;
        if (held.gaveWay && (now === null || isMessage(now))) return;
        this.held = null;
    }
}
