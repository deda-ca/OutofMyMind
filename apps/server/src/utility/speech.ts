// Speaking a reply (docs/engines.md, Jarvis speaks): the streamed text cut into sentences, cleaned of Markdown, and the
// WAV audio.cpp answers with, read as PCM. Pure functions and one small class, so they are easy to test.

/** Words ending in `.` that don't end a sentence. */
const ABBREVIATIONS = new Set(['e.g', 'i.e', 'etc', 'vs', 'mr', 'mrs', 'ms', 'dr', 'st', 'jr', 'sr', 'prof', 'approx', 'inc', 'ltd', 'no', 'fig', 'cf', 'al']);

/** A line longer than this with no sentence end is cut at a comma or a space, so speech isn't held up. */
const LONG_SENTENCE = 300;

/**
 * Where sentences end in `text`: the index just after each end (its punctuation and closing quotes, before the spaces).
 * An end is `.`, `!`, `?` or `…` followed by white space, except after an abbreviation or a single letter (`e.g.`, `J.`).
 * Numbers such as `3.5` never cut, since no space follows the point.
 */
export function sentenceEnds(text: string): number[] {
    const ends: number[] = [];
    for (const match of text.matchAll(/([.!?…]+)(["'”’)\]]*)(?=\s)/g)) {
        const at = match.index;
        if (match[1] === '.') {
            const word =
                /(\S+)$/
                    .exec(text.slice(0, at))?.[1]
                    ?.toLowerCase()
                    .replace(/^[("'“‘[]+/, '') ?? '';
            if (ABBREVIATIONS.has(word) || /^\p{L}$/u.test(word)) continue;
        }
        ends.push(at + match[0].length);
    }
    return ends;
}

/**
 * A sentence as it should be heard: no Markdown marks (headings, list bullets, quotes, emphasis, code ticks), links and
 * images as their text, no bare URLs, HTML tags or emoji. Empty when nothing is left to say.
 */
export function speakable(markdown: string): string {
    const text = markdown
        .replace(/^\s*(#{1,6}|>+|[-*+]|\d+[.)])\s+/, '')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/https?:\/\/\S+/g, '')
        .replace(/<[^>]+>/g, '')
        .replace(/`+/g, '')
        .replace(/\*+|~~|(?<!\w)_+|_+(?!\w)/g, '')
        .replace(/\p{Extended_Pictographic}️?/gu, '')
        .replace(/\s+/g, ' ')
        .trim();
    return /[\p{L}\p{N}]/u.test(text) ? text : '';
}

/**
 * Cuts a reply into sentences to speak as it streams in. `push` takes each piece of text and returns the sentences it
 * finished; `flush` returns the rest at the end. A line end always ends a sentence (list items, headings). Code blocks
 * and table rows are not spoken. Each sentence comes back cleaned (`speakable`); empty ones are left out.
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

    /** A whole line: every sentence in it, unless it is code or a table. */
    private completeLine(line: string): string[] {
        const trimmed = line.trim();
        if (trimmed.startsWith('```')) {
            this.inCode = !this.inCode;
            return [];
        }
        if (this.inCode || trimmed.startsWith('|')) return [];
        return this.cut(line, true);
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

/** Audio as 16-bit PCM: its sample rate, channel count and samples (little-endian). */
export interface PcmAudio {
    rate: number;
    channels: number;
    pcm: Buffer;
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
