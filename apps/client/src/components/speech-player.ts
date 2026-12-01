import { ref, type Ref } from 'vue';

// Playing speech (docs/engines.md, Jarvis speaks; docs/read-aloud.md): each sentence's sound, as it arrives, scheduled
// right after the one before with Web Audio, so there are no gaps. Each one played says when it starts and ends on the
// player's clock, so a reader can tell which word is being said.

/** Speech as the server sends it: 16-bit little-endian PCM, base64 (a spoken reply's sentence, or words said). */
export interface PcmSound {
    rate: number;
    channels: number;
    pcm: string;
}

/** One sound scheduled: when it starts and ends (seconds, on the player's clock), and a promise kept when it has ended or was stopped. */
export interface Clip {
    start: number;
    end: number;
    ended: Promise<void>;
}

/** What plays speech: `SpeechPlayer`, or a stand-in in the tests. */
export interface SoundPlayer {
    /** Sound is playing, or waiting to. */
    readonly playing: Ref<boolean>;
    unlock(): void;
    /** Queues a sound after the ones before it. Null when it is empty. */
    play(sound: PcmSound): Clip | null;
    /** The player's clock, in seconds. */
    now(): number;
    /** Holds the sound and the clock where they are, until `resume`. */
    pause(): void;
    resume(): void;
    stop(): void;
    close(): void;
}

/** Base64 16-bit little-endian PCM as one array of samples (-1 to 1) per channel. */
export function pcmChannels(base64: string, channels: number): Float32Array[] {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const view = new DataView(bytes.buffer);
    const frames = Math.floor(bytes.length / 2 / channels);
    const out = Array.from({ length: channels }, () => new Float32Array(frames));
    for (let frame = 0; frame < frames; frame++) {
        for (let channel = 0; channel < channels; channel++) out[channel]![frame] = view.getInt16((frame * channels + channel) * 2, true) / 32768;
    }
    return out;
}

/** A little silence before the first sentence, so its start isn't clipped while the audio device wakes. */
const LEAD_IN_S = 0.05;

/** Plays sentences in order. One per page; `close` it when the page goes. */
export class SpeechPlayer implements SoundPlayer {
    readonly playing = ref(false);
    private context: AudioContext | null = null;
    /** When the last scheduled sentence ends, on the context's clock. */
    private next = 0;
    /** What is scheduled, and how to say each has ended. */
    private readonly sources = new Map<AudioBufferSourceNode, () => void>();
    /** Paused: sound arriving meanwhile waits, and `unlock` doesn't start the clock again. */
    private paused = false;

    /**
     * Makes playback possible. Browsers only start audio after a click or a key, so call this from one (Send): later
     * sentences arriving on their own then play.
     */
    unlock(): void {
        this.context ??= new AudioContext();
        if (this.context.state === 'suspended' && !this.paused) void this.context.resume();
    }

    play(sound: PcmSound): Clip | null {
        this.unlock();
        const context = this.context!;
        const samples = pcmChannels(sound.pcm, sound.channels);
        if (samples[0]!.length === 0) return null;
        const buffer = context.createBuffer(sound.channels, samples[0]!.length, sound.rate);
        samples.forEach((channel, index) => buffer.copyToChannel(channel as Float32Array<ArrayBuffer>, index));
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(context.destination);
        const start = Math.max(this.next, context.currentTime + LEAD_IN_S);
        source.start(start);
        this.next = start + buffer.duration;
        let done!: () => void;
        const ended = new Promise<void>((resolve) => (done = resolve));
        this.sources.set(source, done);
        this.playing.value = true;
        source.onended = () => {
            this.sources.delete(source);
            done();
            if (this.sources.size === 0) this.playing.value = false;
        };
        return { start, end: this.next, ended };
    }

    now(): number {
        return this.context?.currentTime ?? 0;
    }

    /** Holds everything where it is: the clock stops, so what is scheduled waits too. */
    pause(): void {
        this.paused = true;
        void this.context?.suspend();
    }

    resume(): void {
        this.paused = false;
        void this.context?.resume();
    }

    /** Stops what is playing and drops what is queued. A pause ends: the next `unlock` starts the clock again. */
    stop(): void {
        this.paused = false;
        for (const [source, done] of this.sources) {
            source.onended = null;
            source.stop();
            done();
        }
        this.sources.clear();
        this.next = 0;
        this.playing.value = false;
    }

    close(): void {
        this.stop();
        void this.context?.close();
        this.context = null;
    }
}
