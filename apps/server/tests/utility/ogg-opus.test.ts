import { describe, expect, it } from 'vitest';

import { VOICE_NOTE_RATE, decodeOggOpus, encodeOggOpus } from '../../src/utility/ogg-opus.ts';
import { parseWav, type PcmAudio } from '../../src/utility/speech.ts';
import { audiocppLive } from '../../src/utility/transcription.ts';

// Voice notes (docs/messengers.md, Voice notes): speech encoded as Ogg Opus and decoded back to the 16 kHz the dictation
// model hears. Then, where an audio.cpp is running with a speech and a speech-to-text model (JARVIS_TEST_AUDIOCPP, its
// address, default http://127.0.0.1:5455; JARVIS_TEST_TTS and JARVIS_TEST_STT, the models, else the first of each it
// lists), a real round trip: words said, encoded, decoded, and heard again. Skipped without it.

/** A tone: `seconds` of `hz` at `rate`. */
function tone(seconds: number, hz: number, rate: number): PcmAudio {
    const frames = Math.round(seconds * rate);
    const pcm = Buffer.alloc(frames * 2);
    for (let at = 0; at < frames; at++) pcm.writeInt16LE(Math.round(10_000 * Math.sin((2 * Math.PI * hz * at) / rate)), at * 2);
    return { rate, channels: 1, pcm };
}

/** How often the samples cross zero, per second: twice a tone's frequency. */
function crossings(audio: PcmAudio): number {
    let count = 0;
    const samples = audio.pcm.length / 2;
    for (let at = 1; at < samples; at++) if (Math.sign(audio.pcm.readInt16LE(at * 2)) !== Math.sign(audio.pcm.readInt16LE((at - 1) * 2))) count++;
    return count / (samples / audio.rate);
}

describe('Ogg Opus voice notes', () => {
    it('encodes speech as Ogg Opus, and decodes it back to 16 kHz mono, as long and as high', async () => {
        const note = await encodeOggOpus(tone(2, 440, 24_000));
        expect(Buffer.from(note.data.subarray(0, 4)).toString('ascii')).toBe('OggS');
        expect(Buffer.from(note.data.subarray(28, 36)).toString('ascii')).toBe('OpusHead');
        expect(note.seconds).toBeCloseTo(2, 2);
        // About 32 kb/s.
        expect(note.data.length).toBeLessThan(12_000);
        const decoded = await decodeOggOpus(note.data);
        expect(decoded.audio).toMatchObject({ rate: VOICE_NOTE_RATE, channels: 1 });
        expect(decoded.seconds).toBeCloseTo(2, 1);
        expect(crossings(decoded.audio) / 2).toBeGreaterThan(420);
        expect(crossings(decoded.audio) / 2).toBeLessThan(460);
    });

    it('a short note, under one frame, still makes a file that decodes', async () => {
        const note = await encodeOggOpus(tone(0.005, 440, 16_000));
        const decoded = await decodeOggOpus(note.data);
        expect(decoded.seconds).toBeLessThan(0.05);
    });

    it('refuses what isn’t Ogg Opus', async () => {
        await expect(decodeOggOpus(new TextEncoder().encode('not a voice note at all'))).rejects.toThrow();
    });
});

const ADDRESS = process.env.JARVIS_TEST_AUDIOCPP ?? 'http://127.0.0.1:5455';

/** The speech and speech-to-text models of a running audio.cpp; null when there is none. */
async function engine(): Promise<{ tts: string; stt: string } | null> {
    try {
        const response = await fetch(`${ADDRESS}/v1/models`, { signal: AbortSignal.timeout(1000) });
        const listed = ((await response.json()) as { data?: { id: string; task?: string | string[] }[] }).data ?? [];
        const doing = (task: string) => listed.find((model) => (Array.isArray(model.task) ? model.task.includes(task) : model.task === task))?.id;
        const tts = process.env.JARVIS_TEST_TTS ?? doing('tts');
        const stt = process.env.JARVIS_TEST_STT ?? doing('stt');
        return tts && stt ? { tts, stt } : null;
    } catch {
        return null;
    }
}

const models = await engine();

describe.skipIf(!models)('a real voice note, through audio.cpp', () => {
    it('words said, encoded, decoded and heard again', async () => {
        const said = await fetch(`${ADDRESS}/v1/audio/speech`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: models!.tts, input: 'Add milk to the shopping list.', response_format: 'wav' }),
            signal: AbortSignal.timeout(120_000)
        });
        const note = await encodeOggOpus(parseWav(Buffer.from(await said.arrayBuffer())));
        const decoded = await decodeOggOpus(note.data);
        let text = '';
        const transcription = audiocppLive({ url: ADDRESS, model: models!.stt, rate: VOICE_NOTE_RATE }, { text: (words) => (text += words), partial: () => undefined });
        transcription.write(decoded.audio.pcm);
        transcription.end();
        await transcription.done;
        expect(text.toLowerCase()).toMatch(/milk/);
        expect(text.toLowerCase()).toMatch(/shopping list/);
    }, 180_000);
});
