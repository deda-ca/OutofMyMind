import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from '../../src/db/index.ts';
import { VoiceModel, type VoiceEngines } from '../../src/models/voice.ts';
import { AppError, createLogger } from '../../src/utility/index.ts';
import { VoiceWaitSchema, type VoiceSample } from '../../src/types/index.ts';
import type { PcmAudio } from '../../src/utility/speech.ts';

let dir: string;
let db: Database;

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-voice-'));
    db = new Database(path.join(dir, 'db.json'), createLogger({ console: false }));
    await db.connect();
});

afterEach(async () => {
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

/** A 16-bit PCM WAV of `frames` silent frames. */
function wav(frames: number, rate = 24000, channels = 1): Buffer {
    const data = Buffer.alloc(frames * channels * 2);
    const header = Buffer.alloc(44);
    header.write('RIFF', 0, 'ascii');
    header.writeUInt32LE(36 + data.length, 4);
    header.write('WAVEfmt ', 8, 'ascii');
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(channels, 22);
    header.writeUInt32LE(rate, 24);
    header.writeUInt32LE(rate * channels * 2, 28);
    header.writeUInt16LE(channels * 2, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36, 'ascii');
    header.writeUInt32LE(data.length, 40);
    return Buffer.concat([header, data]);
}

/** Engines that record what they were asked to say, and with what. */
class FakeEngines implements VoiceEngines {
    said: { text: string; model: string | null | undefined; voice: VoiceSample | null | undefined }[] = [];
    voice() {
        return { tts: 'audio/Qwen3-TTS', stt: 'audio/Qwen3-ASR' };
    }
    voiceWait() {
        return VoiceWaitSchema.parse({});
    }
    async speak(text: string, _signal: AbortSignal, options: { model?: string | null; voice?: VoiceSample | null }): Promise<PcmAudio> {
        this.said.push({ text, model: options.model, voice: options.voice });
        return { rate: 24000, channels: 1, pcm: Buffer.from(text) };
    }
    problem() {
        return null;
    }
}

const voiceDir = () => path.join(dir, 'voices');

async function model(engines = new FakeEngines()) {
    const voices = new VoiceModel({ logger: createLogger({ console: false }), db, dir: voiceDir(), engines });
    await voices.start();
    return { voices, engines };
}

const keyOf = async (promise: Promise<unknown>) => {
    try {
        await promise;
        return null;
    } catch (error) {
        return (error as AppError).key;
    }
};

describe('VoiceModel', () => {
    it('adds a voice as a folder with its recording and transcript, and lists it', async () => {
        const { voices } = await model();
        await voices.add({ name: 'Jarvis', transcript: 'Shall I order a tarp?', audio: wav(48000).toString('base64') });
        expect(fs.readFileSync(path.join(voiceDir(), 'Jarvis', 'transcript.txt'), 'utf8')).toBe('Shall I order a tarp?\n');
        expect(fs.readFileSync(path.join(voiceDir(), 'Jarvis', 'reference.wav')).equals(wav(48000))).toBe(true);
        const view = await voices.list();
        expect(view).toMatchObject({ dir: voiceDir(), model: null, defaultModel: 'audio/Qwen3-TTS', voice: null, speed: 1, stt: null, sttDefault: 'audio/Qwen3-ASR' });
        expect(view.voices).toEqual([{ name: 'Jarvis', transcript: 'Shall I order a tarp?', bytes: 44 + 96000, seconds: 2, rate: 24000, channels: 1 }]);
    });

    it('lists the voices copied into its folder, and leaves out folders that are not voices', async () => {
        const { voices } = await model();
        for (const name of ['zoe', 'alba']) {
            fs.mkdirSync(path.join(voiceDir(), name), { recursive: true });
            fs.writeFileSync(path.join(voiceDir(), name, 'reference.wav'), wav(24000, 48000, 2));
            fs.writeFileSync(path.join(voiceDir(), name, 'transcript.txt'), `I am ${name}.\n`);
        }
        fs.mkdirSync(path.join(voiceDir(), 'empty'));
        fs.mkdirSync(path.join(voiceDir(), 'broken'));
        fs.writeFileSync(path.join(voiceDir(), 'broken', 'reference.wav'), 'not a wav');
        fs.writeFileSync(path.join(voiceDir(), 'broken', 'transcript.txt'), 'x');
        const view = await voices.list();
        expect(view.voices.map((voice) => [voice.name, voice.transcript, voice.seconds, voice.channels])).toEqual([
            ['alba', 'I am alba.', 0.5, 2],
            ['zoe', 'I am zoe.', 0.5, 2]
        ]);
    });

    it('refuses a name taken (whatever its case), a recording too large, and one that is not a 16-bit WAV', async () => {
        const { voices } = await model();
        await voices.add({ name: 'zoe', transcript: 'Hi.', audio: wav(10).toString('base64') });
        expect(await keyOf(voices.add({ name: 'ZOE', transcript: 'Hi.', audio: wav(10).toString('base64') }))).toBe('api.voice.nameTaken');
        expect(await keyOf(voices.add({ name: 'big', transcript: 'Hi.', audio: wav(3 * 1024 * 1024).toString('base64') }))).toBe('api.voice.tooLarge');
        expect(await keyOf(voices.add({ name: 'mp3', transcript: 'Hi.', audio: Buffer.from('ID3 not a wav').toString('base64') }))).toBe('api.voice.badAudio');
        expect(await keyOf(voices.add({ name: 'silent', transcript: 'Hi.', audio: wav(0).toString('base64') }))).toBe('api.voice.badAudio');
        expect((await voices.list()).voices.map((voice) => voice.name)).toEqual(['zoe']);
        // Nothing half-written is left behind.
        expect(fs.readdirSync(voiceDir())).toEqual(['zoe']);
    });

    it('chooses a model and a voice, kept in the database, and speaks with them', async () => {
        const { voices, engines } = await model();
        await voices.add({ name: 'zoe', transcript: 'I am Zoe.', audio: wav(10).toString('base64') });
        await voices.speak('Before.', new AbortController().signal);
        await voices.choose({ model: 'llama/Qwen3-TTS', voice: 'Zoe' });
        expect(await db.ai.voiceChoice.get()).toEqual({ model: 'llama/Qwen3-TTS', voice: 'zoe', speed: 1, stt: null });
        await voices.speak('After.', new AbortController().signal);
        expect(engines.said.map(({ text, model, voice }) => [text, model, voice?.name ?? null, voice?.transcript ?? null])).toEqual([
            ['Before.', null, null, null],
            ['After.', 'llama/Qwen3-TTS', 'zoe', 'I am Zoe.']
        ]);
        expect(engines.said[1]!.voice!.wav.equals(wav(10))).toBe(true);
        // One change leaves the other as it was; null goes back to the default.
        await voices.choose({ model: null });
        expect(await db.ai.voiceChoice.get()).toEqual({ model: null, voice: 'zoe', speed: 1, stt: null });
        expect(await keyOf(voices.choose({ voice: 'nobody' }))).toBe('api.voice.notFound');
    });

    it('tries a voice, the chosen one by default, and says the words as PCM', async () => {
        const { voices, engines } = await model();
        await voices.add({ name: 'zoe', transcript: 'I am Zoe.', audio: wav(10).toString('base64') });
        await voices.add({ name: 'alba', transcript: 'I am Alba.', audio: wav(10).toString('base64') });
        await voices.choose({ voice: 'zoe' });
        expect(await voices.try({ text: 'Testing.' })).toEqual({ rate: 24000, channels: 1, pcm: Buffer.from('Testing.').toString('base64') });
        await voices.try({ text: 'Alba.', voice: 'alba' });
        await voices.try({ text: 'None.', voice: null });
        expect(engines.said.map(({ text, voice }) => [text, voice?.name ?? null])).toEqual([
            ['Testing.', 'zoe'],
            ['Alba.', 'alba'],
            ['None.', null]
        ]);
    });

    it('stops trying when the caller goes', async () => {
        const engines = new FakeEngines();
        let seen: AbortSignal | undefined;
        engines.speak = async (text, signal) => {
            seen = signal;
            return { rate: 24000, channels: 1, pcm: Buffer.from(text) };
        };
        const { voices } = await model(engines);
        const caller = new AbortController();
        await voices.try({ text: 'Read.' }, caller.signal);
        expect(seen!.aborted).toBe(false);
        caller.abort();
        expect(seen!.aborted).toBe(true);
    });

    it('speaks at the chosen speed, by stretching what the engine said', async () => {
        const engines = new FakeEngines();
        // A second of sound, whatever the text.
        engines.speak = async (text) => {
            engines.said.push({ text, model: null, voice: null });
            return { rate: 24000, channels: 1, pcm: wav(24000).subarray(44) };
        };
        const { voices } = await model(engines);
        expect((await voices.speak('Normal.', new AbortController().signal)).pcm.length).toBe(48000);
        await voices.choose({ speed: 1.25 });
        await voices.choose({ voice: null });
        expect((await db.ai.voiceChoice.get()).speed).toBe(1.25);
        expect((await voices.speak('Faster.', new AbortController().signal)).pcm.length).toBe(Math.round(24000 / 1.25) * 2);
        expect(Buffer.from((await voices.try({ text: 'Try.' })).pcm, 'base64').length).toBe(Math.round(24000 / 1.25) * 2);
    });

    it("changes a voice's transcript and recording, keeping its name", async () => {
        const { voices } = await model();
        await voices.add({ name: 'zoe', transcript: 'I am Zoe.', audio: wav(10).toString('base64') });
        await voices.update('Zoe', { transcript: 'I am still Zoe.' });
        expect((await voices.list()).voices[0]).toMatchObject({ name: 'zoe', transcript: 'I am still Zoe.' });
        expect((await voices.audio('zoe')).equals(wav(10))).toBe(true);
        await voices.update('zoe', { audio: wav(20).toString('base64') });
        expect((await voices.audio('zoe')).equals(wav(20))).toBe(true);
        expect(await keyOf(voices.update('zoe', { audio: Buffer.from('nope').toString('base64') }))).toBe('api.voice.badAudio');
        expect(await keyOf(voices.update('nobody', { transcript: 'x' }))).toBe('api.voice.notFound');
    });

    it('deletes a voice; when it was chosen, none is any more', async () => {
        const { voices } = await model();
        await voices.add({ name: 'zoe', transcript: 'I am Zoe.', audio: wav(10).toString('base64') });
        await voices.choose({ model: 'llama/Qwen3-TTS', voice: 'zoe' });
        expect((await voices.audio('zoe')).equals(wav(10))).toBe(true);
        await voices.delete('zoe');
        expect(fs.existsSync(path.join(voiceDir(), 'zoe'))).toBe(false);
        expect(await db.ai.voiceChoice.get()).toEqual({ model: 'llama/Qwen3-TTS', voice: null, speed: 1, stt: null });
        expect(await keyOf(voices.delete('zoe'))).toBe('api.voice.notFound');
        expect(await keyOf(voices.audio('zoe'))).toBe('api.voice.notFound');
    });

    it('keeps what it said when asked to (the speech cache), and says it from there the next time', async () => {
        const { voices, engines } = await model();
        await voices.add({ name: 'zoe', transcript: 'I am Zoe.', audio: wav(10).toString('base64') });
        await voices.choose({ voice: 'zoe' });
        const first = await voices.try({ text: 'Hold on.', cache: true });
        expect(await voices.try({ text: 'Hold on.', cache: true })).toEqual(first);
        expect(engines.said.map(({ text }) => text)).toEqual(['Hold on.']);
        // Not asked to: said again.
        await voices.try({ text: 'Hold on.' });
        expect(engines.said).toHaveLength(2);
        // Another voice or model: what was kept goes.
        await voices.choose({ model: 'llama/Qwen3-TTS' });
        expect(fs.existsSync(path.join(voiceDir(), '.cache'))).toBe(false);
        await voices.try({ text: 'Hold on.', cache: true });
        expect(engines.said.map(({ text, model }) => [text, model])).toEqual([
            ['Hold on.', null],
            ['Hold on.', null],
            ['Hold on.', 'llama/Qwen3-TTS']
        ]);
        // The cache isn't a voice.
        expect((await voices.list()).voices.map((voice) => voice.name)).toEqual(['zoe']);
    });

    it('says texts ahead, into the speech cache, once each', async () => {
        const { voices, engines } = await model();
        expect(voices.prepare(['One moment.', 'Just a second.', 'One moment.'])).toBe(2);
        await vi.waitFor(() => expect(engines.said).toHaveLength(2));
        expect(voices.prepare(['One moment.'])).toBe(1);
        await vi.waitFor(() => expect(fs.readdirSync(path.join(voiceDir(), '.cache')).filter((file) => file.endsWith('.wav'))).toHaveLength(2));
        await voices.try({ text: 'Just a second.', cache: true });
        expect(engines.said.map(({ text }) => text)).toEqual(['One moment.', 'Just a second.']);
    });

    it('reads a recording again when its file changes', async () => {
        const { voices, engines } = await model();
        await voices.add({ name: 'zoe', transcript: 'Old.', audio: wav(10).toString('base64') });
        await voices.choose({ voice: 'zoe' });
        await voices.speak('One.', new AbortController().signal);
        const file = path.join(voiceDir(), 'zoe', 'transcript.txt');
        fs.writeFileSync(file, 'New.');
        const later = new Date(Date.now() + 5000);
        fs.utimesSync(file, later, later);
        await voices.speak('Two.', new AbortController().signal);
        expect(engines.said.map(({ voice }) => voice?.transcript)).toEqual(['Old.', 'New.']);
    });
});
