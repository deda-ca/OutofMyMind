import { describe, expect, it } from 'vitest';
import { ref } from 'vue';
import { ReadAloud, type ReadSource } from '../src/components/read-aloud.ts';
import { ReadingHold, isMessage } from '../src/components/reading-hold.ts';
import type { Clip, PcmSound, SoundPlayer } from '../src/components/speech-player.ts';
import type { SpokenWords } from '../src/components/spoken-words.ts';

// Tap means talk (docs/bubble.md, Step 4): a reading is held while the bubble listens and Jarvis answers, and goes on after.

/** A player that never ends a sound by itself: the tests say when things stop. */
class StillPlayer implements SoundPlayer {
    readonly playing = ref(false);
    paused = false;
    unlock(): void {}
    play(sound: PcmSound): Clip {
        this.playing.value = true;
        return { start: 0, end: sound.rate, ended: new Promise(() => {}) };
    }
    now(): number {
        return 0;
    }
    stop(): void {
        this.playing.value = false;
    }
    pause(): void {
        this.paused = true;
    }
    resume(): void {
        this.paused = false;
    }
    close(): void {}
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

// "One two. Three four five. Six."
const SAMPLE: SpokenWords = { words: ['One', 'two.', 'Three', 'four', 'five.', 'Six.'], spaced: [false, true, true, true, true, true], starts: [0, 2, 5] };

function setup() {
    const player = new StillPlayer();
    const asked: string[] = [];
    const reader = new ReadAloud({
        player,
        speak: async (text) => {
            asked.push(text);
            return { rate: 1, channels: 1, pcm: '' };
        }
    });
    const hold = new ReadingHold(reader);
    const saved: number[] = [];
    const source: ReadSource = { key: 'reading:1', title: 'Chapter 1', progress: (sentence) => saved.push(sentence) };
    return { player, reader, hold, source, asked, saved };
}

/** A reading of SAMPLE, at its second sentence ("Three four five."). */
async function readingAtSecondSentence() {
    const all = setup();
    all.reader.attach('reading:1', SAMPLE);
    void all.reader.readFrom(all.source, 3);
    await flush();
    return all;
}

/** Jarvis's reply, said through the reader as the bubble does; `end`: said to its end (the sound's end, here at once). */
function reply(reader: ReadAloud): { end(): void } {
    const feed = reader.follow({ key: 'message:live', title: 'Conversation' });
    return {
        end: () => {
            feed.end();
            if (reader.key.value === 'message:live') reader.stop();
        }
    };
}

describe('holding a reading while Jarvis is talked to', () => {
    it('pauses it on a tap, and resumes it once there is nothing to say back', async () => {
        const { reader, hold, player } = await readingAtSecondSentence();
        hold.hold();
        expect(reader.paused.value).toBe(true);
        expect(player.paused).toBe(true);
        hold.release();
        expect(reader.paused.value).toBe(false);
        expect(reader.key.value).toBe('reading:1');
    });

    it('reads on from the sentence it was in once the reply has been said, even with its page gone', async () => {
        const { reader, hold, asked } = await readingAtSecondSentence();
        hold.hold();
        // Another page is open: the text left the screen.
        reader.detach('reading:1', SAMPLE);
        hold.giveWay();
        const said = reply(reader);
        expect(reader.key.value).toBe('message:live');
        said.end();
        expect(reader.key.value).toBeNull();
        asked.length = 0;
        hold.release();
        await flush();
        expect(reader.key.value).toBe('reading:1');
        expect(reader.source.value?.title).toBe('Chapter 1');
        expect(reader.position()).toEqual({ sentence: 1, sentences: 3 });
        expect(asked[0]).toBe('Three four five.');
    });

    it('brings back a reading the user had paused as paused', async () => {
        const { reader, hold } = await readingAtSecondSentence();
        reader.pause();
        hold.hold();
        hold.giveWay();
        reply(reader).end();
        hold.release();
        expect(reader.key.value).toBe('reading:1');
        expect(reader.paused.value).toBe(true);
    });

    it('lets it go when the user stops it meanwhile', async () => {
        const { reader, hold } = await readingAtSecondSentence();
        hold.hold();
        reader.stop();
        hold.giveWay();
        reply(reader).end();
        hold.release();
        expect(hold.holding()).toBe(false);
        expect(reader.key.value).toBeNull();
    });

    it('lets it go when the user skips to another sentence meanwhile', async () => {
        const { reader, hold } = await readingAtSecondSentence();
        hold.hold();
        reader.step(1);
        expect(hold.holding()).toBe(false);
        hold.release();
        // Skipped while paused: it stays paused there, for the user to play.
        expect(reader.paused.value).toBe(true);
        expect(reader.position()?.sentence).toBe(2);
    });

    it('lets it go when another reading starts meanwhile', async () => {
        const { reader, hold } = await readingAtSecondSentence();
        hold.hold();
        hold.giveWay();
        const said = reply(reader);
        reader.attach('reading:2', SAMPLE);
        void reader.readFrom({ key: 'reading:2', title: 'Chapter 2' }, 0);
        said.end();
        hold.release();
        expect(hold.holding()).toBe(false);
        expect(reader.key.value).toBe('reading:2');
    });

    it("doesn't hold a conversation's message, or nothing", async () => {
        const { reader, hold } = setup();
        hold.hold();
        expect(hold.holding()).toBe(false);
        reader.attach('message:4', SAMPLE);
        void reader.readFrom({ key: 'message:4', title: '' }, 0);
        await flush();
        hold.hold();
        expect(hold.holding()).toBe(false);
        expect(reader.paused.value).toBe(false);
        expect(isMessage({ key: 'message:live', title: '' })).toBe(true);
        expect(isMessage({ key: 'reading:1', title: '' })).toBe(false);
    });

    it('keeps where it was for the text, as the reply takes over', async () => {
        const { reader, hold, saved } = await readingAtSecondSentence();
        hold.hold();
        hold.giveWay();
        reply(reader);
        expect(saved.at(-1)).toBe(1);
    });
});
