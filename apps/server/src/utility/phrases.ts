// Phrases (docs/hands-free.md, Finding speech): the stream of voice-detected frames cut into what was said between pauses.
// A phrase starts at confident speech, with a little of the audio before it (so the first syllable isn't clipped), and ends
// after a pause; its audio is passed on frame by frame as it comes, so it can be transcribed while it is said. Ported from
// Jarvis v1's PhraseSegmenter. Pure logic, fed one frame and its speech probability at a time.

/** How phrases are cut. Times in milliseconds. */
export interface PhraseOptions {
    /** Samples per second. */
    rate: number;
    /** A frame at or above this is speech. */
    speechThreshold: number;
    /** The pause that ends a phrase. */
    pauseMs: number;
}

/** A frame below the speech threshold by this much is silence; between the two, it neither counts as speech nor as pause. */
const SILENCE_MARGIN = 0.15;
/** Audio kept from before the first speech frame. */
const PRE_SPEECH_MS = 300;
/** A phrase with less speech than this is dropped (a cough, a click, a door). */
export const MIN_SPEECH_MS = 250;
/** A phrase is cut at this length even without a pause, and the next starts at once. */
export const MAX_PHRASE_MS = 25_000;

export type PhraseEvent =
    /** A phrase started: the audio from just before it, and its first frame. */
    | { type: 'start'; audio: Int16Array }
    /** More of the phrase. */
    | { type: 'audio'; audio: Int16Array }
    /** It ended: by a pause, its length limit, or `flush`. `speechMs`: how much of it was speech. */
    | { type: 'end'; reason: 'pause' | 'length' | 'flush'; speechMs: number }
    /** It ended with too little speech to be anything: forget it. */
    | { type: 'discard' };

export class Phrases {
    private options: PhraseOptions;
    /** The latest frames while no phrase is under way, for the audio before the next. */
    private before: Int16Array[] = [];
    private beforeSamples = 0;
    private active = false;
    private samples = 0;
    private speechSamples = 0;
    private silenceSamples = 0;

    constructor(options: PhraseOptions) {
        this.options = { ...options };
    }

    /** New settings, from the next frame. */
    set(options: Partial<Omit<PhraseOptions, 'rate'>>): void {
        this.options = { ...this.options, ...options };
    }

    /** A phrase is under way. */
    get inPhrase(): boolean {
        return this.active;
    }

    /** How much of the phrase under way is speech, in milliseconds (0 when none is). */
    get speechMs(): number {
        return this.active ? (this.speechSamples / this.options.rate) * 1000 : 0;
    }

    /** The next frame and how likely it is speech (0 to 1). */
    feed(frame: Int16Array, probability: number): PhraseEvent[] {
        const speech = probability >= this.options.speechThreshold;
        const silence = probability < this.options.speechThreshold - SILENCE_MARGIN;
        const events: PhraseEvent[] = [];
        if (!this.active) {
            if (!speech) {
                this.remember(frame);
                return events;
            }
            events.push({ type: 'start', audio: this.begin(frame) });
        } else {
            events.push({ type: 'audio', audio: frame });
            this.samples += frame.length;
        }
        if (speech) {
            this.speechSamples += frame.length;
            this.silenceSamples = 0;
        } else if (silence) this.silenceSamples += frame.length;

        if (this.silenceSamples >= this.toSamples(this.options.pauseMs)) events.push(this.finish('pause'));
        else if (this.samples >= this.toSamples(MAX_PHRASE_MS)) {
            // Still talking: this phrase ends, and the next starts with nothing before it.
            events.push(this.finish('length'));
            this.active = true;
            this.samples = 0;
            this.speechSamples = 0;
            this.silenceSamples = 0;
            events.push({ type: 'start', audio: new Int16Array(0) });
        }
        return events;
    }

    /** Ends the phrase under way (listening stopped). */
    flush(): PhraseEvent[] {
        return this.active ? [this.finish('flush')] : [];
    }

    /** Forgets the phrase under way and the audio before it (the microphone closed: hands-free asleep). Returns whether one was under way. */
    reset(): boolean {
        const was = this.active;
        this.active = false;
        this.before = [];
        this.beforeSamples = 0;
        this.samples = 0;
        this.speechSamples = 0;
        this.silenceSamples = 0;
        return was;
    }

    private begin(frame: Int16Array): Int16Array {
        const audio = new Int16Array(this.beforeSamples + frame.length);
        let at = 0;
        for (const part of this.before) {
            audio.set(part, at);
            at += part.length;
        }
        audio.set(frame, at);
        this.before = [];
        this.beforeSamples = 0;
        this.active = true;
        this.samples = audio.length;
        this.speechSamples = 0;
        this.silenceSamples = 0;
        return audio;
    }

    private finish(reason: 'pause' | 'length' | 'flush'): PhraseEvent {
        this.active = false;
        const speechMs = (this.speechSamples / this.options.rate) * 1000;
        // A phrase cut at its length limit is kept whatever it holds: it is part of a longer one.
        return speechMs >= MIN_SPEECH_MS || reason === 'length' ? { type: 'end', reason, speechMs } : { type: 'discard' };
    }

    private remember(frame: Int16Array): void {
        this.before.push(frame);
        this.beforeSamples += frame.length;
        const most = this.toSamples(PRE_SPEECH_MS);
        while (this.before.length > 1 && this.beforeSamples - this.before[0]!.length >= most) this.beforeSamples -= this.before.shift()!.length;
    }

    private toSamples(ms: number): number {
        return Math.round((ms / 1000) * this.options.rate);
    }
}
