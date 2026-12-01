import { describe, expect, it } from 'vitest';
import { SentenceCutter, parseWav, sentenceEnds, speakable, changeTempo } from '../../src/utility/speech.ts';

/** Every sentence a cutter gives for a text sent in these pieces, then flushed. */
function sentences(...pieces: string[]): string[] {
    const cutter = new SentenceCutter();
    return [...pieces.flatMap((piece) => cutter.push(piece)), ...cutter.flush()];
}

/** A WAV of 16-bit PCM, with an extra chunk before its data, as some writers add. */
function wav(samples: number[], rate = 24000, channels = 1): Buffer {
    const data = Buffer.alloc(samples.length * 2);
    samples.forEach((sample, index) => data.writeInt16LE(sample, index * 2));
    const fmt = Buffer.alloc(16);
    fmt.writeUInt16LE(1, 0);
    fmt.writeUInt16LE(channels, 2);
    fmt.writeUInt32LE(rate, 4);
    fmt.writeUInt32LE(rate * channels * 2, 8);
    fmt.writeUInt16LE(channels * 2, 12);
    fmt.writeUInt16LE(16, 14);
    const chunk = (id: string, body: Buffer) => Buffer.concat([Buffer.from(id, 'ascii'), Buffer.from(new Uint32Array([body.length]).buffer), body]);
    const body = Buffer.concat([Buffer.from('WAVE', 'ascii'), chunk('fmt ', fmt), chunk('LIST', Buffer.from('odd')), Buffer.alloc(1), chunk('data', data)]);
    return Buffer.concat([Buffer.from('RIFF', 'ascii'), Buffer.from(new Uint32Array([body.length]).buffer), body]);
}

describe('sentence ends', () => {
    it('ends at . ! ? … before a space, but not after an abbreviation, an initial, or inside a number', () => {
        const text = 'Hi there! Is it 3.5 kg? Yes, e.g. this one. J. Smith said so… Really.';
        expect(sentenceEnds(text).map((end) => text.slice(0, end).split(' ').at(-1))).toEqual(['there!', 'kg?', 'one.', 'so…']);
        expect(sentenceEnds('He said "Go." Then left.')).toEqual(['He said "Go."'.length]);
    });
});

describe('speakable', () => {
    it('keeps the words and drops the marks', () => {
        expect(speakable('## The **plan**')).toBe('The plan');
        expect(speakable('- Buy `milk` and _eggs_')).toBe('Buy milk and eggs');
        expect(speakable('1. See [the docs](https://x.y/z) or https://example.com now.')).toBe('See the docs or now.');
        expect(speakable('> Quoted <b>bold</b> 🎉 done')).toBe('Quoted bold done');
        expect(speakable('keep snake_case words')).toBe('keep snake_case words');
        expect(speakable('---')).toBe('');
        expect(speakable('   ')).toBe('');
    });
});

describe('SentenceCutter', () => {
    it('gives each sentence as soon as it ends, whatever the pieces', () => {
        const cutter = new SentenceCutter();
        expect(cutter.push('Hello the')).toEqual([]);
        expect(cutter.push('re. How are')).toEqual(['Hello there.']);
        expect(cutter.push(' you? I')).toEqual(['How are you?']);
        expect(cutter.flush()).toEqual(['I']);
    });

    it('ends a sentence at each line, and reads list items and headings as sentences', () => {
        expect(sentences('# Shopping\n', '- milk\n- eggs\n\n', 'That is all')).toEqual(['Shopping', 'milk', 'eggs', 'That is all']);
    });

    it('skips code blocks and tables, even when their marks arrive in pieces', () => {
        expect(sentences('Here it is:\n`', '``js\nconst a = 1. b = 2;\n``', '`\n| a | b |\n|---|---|\n| 1 | 2 |\nDone.')).toEqual(['Here it is:', 'Done.']);
    });

    it('cuts a long line with no end at a comma', () => {
        const long = `${'word '.repeat(50)}and then, ${'more '.repeat(30)}`;
        const [first, ...rest] = sentences(long);
        expect(first!.endsWith('and then,')).toBe(true);
        expect(rest.join(' ')).toBe(long.slice(long.indexOf(', ') + 2).trim());
    });
});

describe('parseWav', () => {
    it('reads the PCM of a 16-bit WAV, past other chunks', () => {
        const audio = parseWav(wav([1, -2, 300], 24000));
        expect(audio).toMatchObject({ rate: 24000, channels: 1 });
        expect([...new Int16Array(audio.pcm.buffer.slice(audio.pcm.byteOffset, audio.pcm.byteOffset + audio.pcm.length))]).toEqual([1, -2, 300]);
    });

    it('refuses what is not a 16-bit PCM WAV', () => {
        expect(() => parseWav(Buffer.from('{"error":"no"}'))).toThrow(/Not a WAV/);
        const eightBit = wav([1]);
        eightBit.writeUInt16LE(8, 12 + 8 + 14);
        expect(() => parseWav(eightBit)).toThrow(/16-bit/);
    });
});

describe('changeTempo', () => {
    /** A tone of `hz` for `seconds`, 16-bit at 24 kHz, with `channels` channels. */
    function tone(hz: number, seconds: number, channels = 1) {
        const rate = 24000;
        const frames = rate * seconds;
        const pcm = Buffer.alloc(frames * channels * 2);
        for (let frame = 0; frame < frames; frame++) {
            for (let channel = 0; channel < channels; channel++) pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * frame) / rate) * 16000), (frame * channels + channel) * 2);
        }
        return { rate, channels, pcm };
    }

    /** The pitch, from the upward zero crossings (ignoring the edges). */
    function pitch(audio: { rate: number; channels: number; pcm: Buffer }): number {
        const frames = audio.pcm.length / 2 / audio.channels;
        const from = Math.floor(frames * 0.1);
        const to = Math.floor(frames * 0.9);
        let crossings = 0;
        for (let frame = from + 1; frame < to; frame++) {
            const before = audio.pcm.readInt16LE((frame - 1) * audio.channels * 2);
            const now = audio.pcm.readInt16LE(frame * audio.channels * 2);
            if (before < 0 && now >= 0) crossings++;
        }
        return crossings / ((to - from) / audio.rate);
    }

    it('makes speech shorter or longer by the speed, at the same pitch', () => {
        const source = tone(220, 1);
        for (const speed of [1.5, 1.2, 0.8]) {
            const stretched = changeTempo(source, speed);
            expect(stretched.pcm.length / 2).toBe(Math.round(24000 / speed));
            expect(pitch(stretched)).toBeGreaterThan(215);
            expect(pitch(stretched)).toBeLessThan(225);
        }
    });

    it('keeps the channels, and returns speed 1 and too-short sounds as they are', () => {
        const stereo = changeTempo(tone(220, 1, 2), 1.25);
        expect(stereo.channels).toBe(2);
        expect(stereo.pcm.length).toBe(Math.round(24000 / 1.25) * 4);
        const source = tone(220, 1);
        expect(changeTempo(source, 1)).toBe(source);
        const short = { rate: 24000, channels: 1, pcm: Buffer.alloc(200) };
        expect(changeTempo(short, 1.5)).toBe(short);
    });
});
