// Speaking a reply (docs/engines.md, Jarvis speaks): the streamed text cut into sentences, cleaned of Markdown, and the
// WAV audio.cpp answers with, read as PCM. Pure functions and one small class, so they are easy to test. Where sentences
// end and what is said of each (`sentenceEnds`, `speakable`) are in `@jarvis/shared`: the client reads aloud by the same rules.

import { LONG_SENTENCE, cellJoin, sentenceEnds, speakable } from '@jarvis/shared';

/**
 * Cuts a reply into sentences to speak as it streams in. `push` takes each piece of text and returns the sentences it
 * finished; `flush` returns the rest at the end. A line end always ends a sentence (list items, headings). Code blocks
 * are not spoken; a table row is said as a line of its cells with a comma between (`tableRow`), and the line under the
 * header not at all. Each sentence comes back cleaned (`speakable`); empty ones are left out.
 */
export class SentenceCutter {
    /** The line being written. */
    private line = '';
    /** Inside a ``` code block. */
    private inCode = false;

    push(text: string): string[] {
        this.line += text;
        const out: string[] = [];
        let newline: number;
        while ((newline = this.line.indexOf('\n')) >= 0) {
            out.push(...this.completeLine(this.line.slice(0, newline)));
            this.line = this.line.slice(newline + 1);
        }
        out.push(...this.finishedInLine());
        return out;
    }

    flush(): string[] {
        const rest = this.completeLine(this.line);
        this.line = '';
        this.inCode = false;
        return rest;
    }

    /** A whole line: every sentence in it, unless it is code; a table row's cells joined with commas (`tableRow`). */
    private completeLine(line: string): string[] {
        const trimmed = line.trim();
        if (trimmed.startsWith('```')) {
            this.inCode = !this.inCode;
            return [];
        }
        if (this.inCode) return [];
        return this.cut(trimmed.startsWith('|') ? tableRow(trimmed) : line, true);
    }

    /** The sentences already finished in the line being written, taken off its front. Not while it may be code or a table. */
    private finishedInLine(): string[] {
        const start = this.line.trimStart();
        if (this.inCode || start === '' || start.startsWith('`') || start.startsWith('|')) return [];
        let ends = sentenceEnds(this.line);
        // A long line with no end yet: cut at its last comma (or space) before the limit.
        if (ends.length === 0 && this.line.length > LONG_SENTENCE) {
            const head = this.line.slice(0, LONG_SENTENCE);
            const comma = head.lastIndexOf(', ');
            const at = comma > 0 ? comma + 1 : head.lastIndexOf(' ');
            if (at > 0) ends = [at];
        }
        if (ends.length === 0) return [];
        const last = ends[ends.length - 1]!;
        const done = this.cut(this.line.slice(0, last), true);
        this.line = this.line.slice(last);
        return done;
    }

    /** Splits text at its sentence ends; with `all`, the part after the last end is a sentence too. Cleaned, empties left out. */
    private cut(text: string, all: boolean): string[] {
        const pieces: string[] = [];
        let from = 0;
        for (const end of sentenceEnds(text)) {
            pieces.push(text.slice(from, end));
            from = end;
        }
        if (all) pieces.push(text.slice(from));
        return pieces.map(speakable).filter(Boolean);
    }
}

/**
 * A Markdown table row (`| a | b |`) as a line to say: its cells cleaned (`speakable`), empty ones left out, with
 * a comma between (`cellJoin`), as the client reads a row on screen. Empty for the line under the header (`|---|:-:|`).
 * A `\|` in a cell is a bar, not a cell's end.
 */
export function tableRow(line: string): string {
    const cells = line
        .trim()
        .replace(/^\|/, '')
        .replace(/(?<!\\)\|$/, '')
        .split(/(?<!\\)\|/)
        .map((cell) => speakable(cell.replace(/\\\|/g, '|')))
        .filter(Boolean);
    return cells.reduce((row, cell, index) => (index === 0 ? cell : row + cellJoin(row) + cell), '');
}

/** Audio as 16-bit PCM: its sample rate, channel count and samples (little-endian). */
export interface PcmAudio {
    rate: number;
    channels: number;
    pcm: Buffer;
}

/** The 44-byte header of a 16-bit PCM WAV holding `bytes` bytes of samples. */
export function wavHeader(bytes: number, rate: number, channels = 1): Buffer {
    const header = Buffer.alloc(44);
    header.write('RIFF', 0, 'ascii');
    header.writeUInt32LE(36 + bytes, 4);
    header.write('WAVEfmt ', 8, 'ascii');
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(channels, 22);
    header.writeUInt32LE(rate, 24);
    header.writeUInt32LE(rate * channels * 2, 28);
    header.writeUInt16LE(channels * 2, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36, 'ascii');
    header.writeUInt32LE(bytes, 40);
    return header;
}

/** The 16-bit PCM in a WAV file. Throws when it isn't one (another format, or another sample size). */
export function parseWav(wav: Buffer): PcmAudio {
    if (wav.length < 12 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Not a WAV file.');
    let rate = 0;
    let channels = 0;
    let at = 12;
    while (at + 8 <= wav.length) {
        const id = wav.toString('ascii', at, at + 4);
        const size = wav.readUInt32LE(at + 4);
        const body = at + 8;
        if (id === 'fmt ') {
            const format = wav.readUInt16LE(body);
            channels = wav.readUInt16LE(body + 2);
            rate = wav.readUInt32LE(body + 4);
            const bits = wav.readUInt16LE(body + 14);
            if ((format !== 1 && format !== 0xfffe) || bits !== 16) throw new Error(`Only 16-bit PCM WAV is supported (format ${format}, ${bits} bits).`);
        } else if (id === 'data') {
            if (!rate) throw new Error('The WAV has no format before its data.');
            // A streamed WAV may give its data size as 0 or 0xFFFFFFFF: then it runs to the end.
            const end = size === 0 || size === 0xffffffff ? wav.length : Math.min(wav.length, body + size);
            return { rate, channels, pcm: wav.subarray(body, end - ((end - body) % 2)) };
        }
        at = body + size + (size % 2);
    }
    throw new Error('The WAV has no data.');
}

/** The slowest and fastest Jarvis speaks: past these, a time-stretch sounds broken. */
export const SPEED_MIN = 0.5;
export const SPEED_MAX = 2;

/**
 * Speech made faster (`speed` above 1) or slower, at the same pitch: WSOLA (waveform-similarity overlap-add). The sound is
 * cut into 30 ms windows taken `speed` times further apart than they are laid down; each is moved by up to 12 ms to
 * where it best continues the one before (normalised cross-correlation on the channels' mix), so the voice's waves line
 * up and nothing warbles. For engines whose model has no speed of its own (Qwen3-TTS, on llama.cpp and audio.cpp).
 * Speed 1, or a sound too short to stretch, comes back as it is.
 */
export function changeTempo(audio: PcmAudio, speed: number): PcmAudio {
    if (speed === 1 || !Number.isFinite(speed) || speed <= 0) return audio;
    const channels = Math.max(1, audio.channels);
    const frames = Math.floor(audio.pcm.length / 2 / channels);
    const size = Math.max(64, Math.round(audio.rate * 0.03) & ~1);
    if (frames < size * 2) return audio;
    const hop = size / 2;
    const tolerance = Math.round(audio.rate * 0.012);

    const input = Array.from({ length: channels }, () => new Float32Array(frames));
    const mix = new Float32Array(frames);
    for (let frame = 0; frame < frames; frame++) {
        for (let channel = 0; channel < channels; channel++) {
            const sample = audio.pcm.readInt16LE((frame * channels + channel) * 2) / 32768;
            input[channel]![frame] = sample;
            mix[frame]! += sample / channels;
        }
    }
    const window = Float32Array.from({ length: size }, (_, index) => 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / size));

    const length = Math.round(frames / speed);
    const output = Array.from({ length: channels }, () => new Float32Array(length + size));
    const weight = new Float32Array(length + size);
    let previous = 0;
    for (let step = 0; step * hop < length; step++) {
        const nominal = Math.round(step * hop * speed);
        if (nominal + size > frames) break;
        let chosen = nominal;
        // The natural continuation of the window before: the closest-sounding start near the nominal one.
        const target = previous + hop;
        if (step > 0 && target + size <= frames) {
            let best = -Infinity;
            const low = Math.max(0, nominal - tolerance);
            const high = Math.min(frames - size, nominal + tolerance);
            for (let start = low; start <= high; start += 2) {
                let dot = 0;
                let energy = 1e-9;
                for (let at = 0; at < size; at += 4) {
                    const sample = mix[start + at]!;
                    dot += sample * mix[target + at]!;
                    energy += sample * sample;
                }
                const score = dot / Math.sqrt(energy);
                if (score > best) {
                    best = score;
                    chosen = start;
                }
            }
        }
        const at = step * hop;
        for (let index = 0; index < size; index++) {
            weight[at + index]! += window[index]!;
            for (let channel = 0; channel < channels; channel++) output[channel]![at + index]! += input[channel]![chosen + index]! * window[index]!;
        }
        previous = chosen;
    }

    const pcm = Buffer.alloc(length * channels * 2);
    for (let frame = 0; frame < length; frame++) {
        const scale = weight[frame]! > 1e-3 ? 1 / weight[frame]! : 0;
        for (let channel = 0; channel < channels; channel++) {
            const sample = Math.max(-1, Math.min(1, output[channel]![frame]! * scale));
            pcm.writeInt16LE(Math.round(sample * 32767), (frame * channels + channel) * 2);
        }
    }
    return { rate: audio.rate, channels: audio.channels, pcm };
}

/**
 * Speech as one channel at `rate` (a device's 24 kHz, docs/android.md): the channels mixed, and the samples resampled by
 * linear interpolation when the engine's rate is another. Already so, it comes back as it is.
 */
export function toMono(audio: PcmAudio, rate: number): PcmAudio {
    const channels = Math.max(1, audio.channels);
    if (channels === 1 && audio.rate === rate) return audio;
    const frames = Math.floor(audio.pcm.length / 2 / channels);
    const mixed = new Float32Array(frames);
    for (let frame = 0; frame < frames; frame++) {
        let sum = 0;
        for (let channel = 0; channel < channels; channel++) sum += audio.pcm.readInt16LE((frame * channels + channel) * 2);
        mixed[frame] = sum / channels;
    }
    const length = audio.rate === rate ? frames : Math.max(0, Math.round((frames * rate) / audio.rate));
    const out = Buffer.alloc(length * 2);
    const step = audio.rate / rate;
    for (let index = 0; index < length; index++) {
        const at = index * step;
        const left = Math.min(frames - 1, Math.floor(at));
        const right = Math.min(frames - 1, left + 1);
        const value = mixed[left]! + (mixed[right]! - mixed[left]!) * (at - left);
        out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(value))), index * 2);
    }
    return { rate, channels: 1, pcm: out };
}
