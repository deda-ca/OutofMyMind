import { ref, type Ref } from 'vue';
import { routeToSpeaker, sinkId } from './speakers.ts';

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
/** How long fading out before a pause holds the sound takes: quick, without a click (v1's time). */
const FADE_DOWN_S = 0.08;
/** How long coming back in takes: gentler. */
const FADE_UP_S = 0.3;

/** Plays sentences in order. One per page; `close` it when the page goes. */
export class SpeechPlayer implements SoundPlayer {
    readonly playing = ref(false);
    private context: AudioContext | null = null;
    /** The output the context was last sent to ('' the default), to send it again only when the choice changes. */
    private sink = '';
    /** Every sound goes through it, for the fades of a pause. */
    private gain: GainNode | null = null;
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
        if (!this.context) {
            this.context = new AudioContext();
            this.gain = this.context.createGain();
            this.gain.connect(this.context.destination);
            this.sink = '';
        }
        // The speaker menu's choice (components/speakers.ts): applies to what is scheduled from now on.
        const sink = sinkId();
        if (sink !== this.sink) {
            this.sink = sink;
            void routeToSpeaker(this.context);
        }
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
        source.connect(this.gain ?? context.destination);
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

    /** Ramps the gain to `level` over `seconds`, from where it is now. */
    private fade(level: number, seconds: number): void {
        const gain = this.gain?.gain;
        if (!gain || !this.context) return;
        const now = this.context.currentTime;
        gain.cancelScheduledValues(now);
        gain.setValueAtTime(gain.value, now);
        gain.linearRampToValueAtTime(level, now + seconds);
    }

    /** Holds everything where it is, after a quick fade (no click): the clock stops, so what is scheduled waits too. */
    pause(): void {
        if (this.paused) return;
        this.paused = true;
        const context = this.context;
        if (!context) return;
        this.fade(0, FADE_DOWN_S);
        setTimeout(
            () => {
                if (this.paused && this.context === context) void context.suspend();
            },
            FADE_DOWN_S * 1000 + 10
        );
    }

    /** Goes on from where it was held, fading back in. */
    resume(): void {
        if (!this.paused) return;
        this.paused = false;
        const context = this.context;
        if (!context) return;
        void context.resume().then(() => {
            if (!this.paused) this.fade(1, FADE_UP_S);
        });
    }

    /** Stops what is playing and drops what is queued. A pause ends: the next `unlock` starts the clock again. */
    stop(): void {
        this.paused = false;
        // Whatever comes next starts at full volume, not faded out by a pause.
        if (this.gain && this.context) {
            this.gain.gain.cancelScheduledValues(this.context.currentTime);
            this.gain.gain.setValueAtTime(1, this.context.currentTime);
        }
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
        this.gain = null;
    }
}
