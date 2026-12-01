import { ref } from 'vue';
import type { ReplyAudio } from '@jarvis/api';

// Playing a spoken reply (docs/engines.md, Jarvis speaks): each sentence's audio, as it arrives, scheduled right after
// the one before with Web Audio, so there are no gaps.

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

/** Plays a reply's sentences in order. One per page; `close` it when the page goes. */
export class SpeechPlayer {
    /** Sound is playing, or waiting to. */
    readonly playing = ref(false);
    private context: AudioContext | null = null;
    /** When the last scheduled sentence ends, on the context's clock. */
    private next = 0;
    private readonly sources = new Set<AudioBufferSourceNode>();

    /**
     * Makes playback possible. Browsers only start audio after a click or a key, so call this from one (Send): later
     * sentences arriving on their own then play.
     */
    unlock(): void {
        this.context ??= new AudioContext();
        if (this.context.state === 'suspended') void this.context.resume();
    }

    /** Queues a sentence's audio after the ones before it. */
    play(audio: ReplyAudio): void {
        this.unlock();
        const context = this.context!;
        const samples = pcmChannels(audio.pcm, audio.channels);
        if (samples[0]!.length === 0) return;
        const buffer = context.createBuffer(audio.channels, samples[0]!.length, audio.rate);
        samples.forEach((channel, index) => buffer.copyToChannel(channel as Float32Array<ArrayBuffer>, index));
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(context.destination);
        const at = Math.max(this.next, context.currentTime + LEAD_IN_S);
        source.start(at);
        this.next = at + buffer.duration;
        this.sources.add(source);
        this.playing.value = true;
        source.onended = () => {
            this.sources.delete(source);
            if (this.sources.size === 0) this.playing.value = false;
        };
    }

    /** Stops what is playing and drops what is queued. */
    stop(): void {
        for (const source of this.sources) {
            source.onended = null;
            source.stop();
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
