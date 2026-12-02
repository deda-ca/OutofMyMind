import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { JsonDB } from '../../src/db/index.ts';
import { PersonModel } from '../../src/models/person.ts';
import { createLogger } from '../../src/utility/index.ts';
import { wavHeader } from '../../src/utility/speech.ts';

// Who is speaking (docs/hands-free.md): training the owner's voice from dictations, removing and restoring clips, and
// tagging a phrase. A stand-in model makes a voiceprint from the audio's level, so a "voice" is a level: clips of the
// same level are the same voice. Loud samples are speech to a stand-in voice detection.

let dir: string;
let db: JsonDB;
let spoken: string[];

/** A unit vector at an angle set by `level`: close levels give close voiceprints. */
function printOf(level: number): Float32Array {
    const angle = (level / 2500) * (Math.PI / 2);
    const print = new Float32Array(512);
    print[0] = Math.cos(angle);
    print[1] = Math.sin(angle);
    return print;
}

/** `seconds` of a voice at `level`, 16 kHz. */
const voice = (level: number, seconds: number) => new Int16Array(Math.round(seconds * 16_000)).fill(level);

/** A dictation recording: silence, the voice, silence. */
function dictation(id: number, level: number, seconds: number): void {
    const pcm = new Int16Array([...new Int16Array(8000), ...voice(level, seconds), ...new Int16Array(8000)]);
    fs.writeFileSync(path.join(dir, 'dictations', `${id}.wav`), Buffer.concat([wavHeader(pcm.byteLength, 16_000), Buffer.from(pcm.buffer)]));
}

function model(options: { voiceprints?: boolean; jarvisLevel?: number } = {}): PersonModel {
    return new PersonModel({
        logger: createLogger({ console: false }),
        db,
        dir: path.join(dir, 'people'),
        dictationDir: path.join(dir, 'dictations'),
        threshold: () => 0.43,
        voice: {
            speak: async (text) => {
                spoken.push(text);
                // Jarvis's voice: 24 kHz.
                const pcm = new Int16Array(24_000 * 3).fill(options.jarvisLevel ?? 9000);
                return { rate: 24_000, channels: 1, pcm: Buffer.from(pcm.buffer) };
            },
            choice: async () => ({ voice: 'jarvis', model: 'audio/qwen3-tts' })
        },
        voiceprints: async () => (options.voiceprints === false ? null : { of: async (pcm: Int16Array) => (pcm.length < 8000 ? null : printOf(Math.abs(pcm[Math.floor(pcm.length / 2)]!))) }),
        vad: async () => ({ score: async (frame: Int16Array) => (Math.abs(frame[0] ?? 0) > 500 ? 0.9 : 0.05) })
    });
}

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-person-'));
    fs.mkdirSync(path.join(dir, 'dictations'));
    db = new JsonDB(path.join(dir, 'db.json'), createLogger({ console: false }));
    await db.connect();
    spoken = [];
});

afterEach(async () => {
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('training the owner’s voice', () => {
    it('keeps the speech of a sentence read aloud as a clip, with its voiceprint', async () => {
        const people = model();
        await people.start();
        dictation(1, 2000, 3);
        const result = await people.train({ dictation: 1, text: 'The quick brown fox.', device: 'USB microphone' });
        expect(result).toMatchObject({ kept: true, clip: { person: 'owner', text: 'The quick brown fox.', device: 'USB microphone', similarity: null } });
        if (!result.kept) return;
        // The silence around it was trimmed (a little kept).
        expect(result.clip.seconds).toBeCloseTo(3, 0);
        expect(fs.existsSync(path.join(dir, 'people', `${result.clip._id}.wav`))).toBe(true);
        expect(fs.statSync(path.join(dir, 'people', `${result.clip._id}.f32`)).size).toBe(512 * 4);
        const view = await people.view();
        expect(view).toMatchObject({ enabled: true, threshold: 0.43 });
        expect(view.clips).toHaveLength(1);
    });

    it('refuses a clip too short, or not like the others', async () => {
        const people = model();
        await people.start();
        dictation(1, 2000, 1);
        expect(await people.train({ dictation: 1, text: '', device: null })).toMatchObject({ kept: false, reason: 'tooShort' });
        dictation(2, 2000, 3);
        expect((await people.train({ dictation: 2, text: '', device: null })).kept).toBe(true);
        dictation(3, 9500, 3);
        expect(await people.train({ dictation: 3, text: '', device: null })).toMatchObject({ kept: false, reason: 'notSame' });
        dictation(4, 2300, 3);
        expect(await people.train({ dictation: 4, text: '', device: null })).toMatchObject({ kept: true, clip: { similarity: expect.any(Number) } });
    });

    it('says so without the voiceprint model, and 404 without the dictation', async () => {
        const people = model({ voiceprints: false });
        await people.start();
        dictation(1, 2000, 3);
        expect(await people.train({ dictation: 1, text: '', device: null })).toMatchObject({ kept: false, reason: 'noModel' });
        expect((await people.view()).enabled).toBe(false);
        await expect(people.train({ dictation: 99, text: '', device: null })).rejects.toMatchObject({ key: 'api.dictation.notFound' });
    });
});

describe('who is speaking', () => {
    it('untrained, every voice is unknown (counts as the owner’s); trained, the owner and others; Jarvis by its own voice', async () => {
        const people = model();
        await people.start();
        expect(await people.identify(voice(2000, 2), 2000)).toMatchObject({ who: 'unknown', owner: null });
        dictation(1, 2000, 3);
        await people.train({ dictation: 1, text: '', device: null });
        expect(await people.identify(voice(2100, 2), 2000)).toMatchObject({ who: 'owner', short: false });
        expect(await people.identify(voice(5000, 2), 2000)).toMatchObject({ who: 'other' });
        expect(await people.identify(voice(2100, 0.7), 700)).toMatchObject({ who: 'owner', short: true });

        // Jarvis's own voice is learned in the background, from its speech model, once per voice and model.
        people.prepare();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(await people.identify(voice(9000, 2), 2000)).toMatchObject({ who: 'jarvis', jarvis: 1 });
        expect(spoken).toHaveLength(1);
        expect((await people.view()).jarvis).toEqual({ voice: 'jarvis', model: 'audio/qwen3-tts' });
    });

    it('a removed clip isn’t matched against, and comes back restored, after a restart too', async () => {
        const people = model();
        await people.start();
        dictation(1, 2000, 3);
        const result = await people.train({ dictation: 1, text: '', device: null });
        if (!result.kept) throw new Error('not kept');
        await people.removeClip(result.clip._id);
        expect(await people.identify(voice(2000, 2), 2000)).toMatchObject({ who: 'unknown' });
        expect((await people.view()).clips[0]!.deletedAt).toBeInstanceOf(Date);
        await people.restoreClip(result.clip._id);

        const again = model();
        await again.start();
        expect(await again.identify(voice(2000, 2), 2000)).toMatchObject({ who: 'owner' });
        expect((await again.audio(result.clip._id)).subarray(0, 4).toString()).toBe('RIFF');
        await expect(again.removeClip(12345)).rejects.toMatchObject({ key: 'api.person.clipNotFound' });
    });
});

describe('other people', () => {
    /** The owner trained (a voice at level 2000), so voices not known are someone else's. */
    async function trained(): Promise<PersonModel> {
        const people = model();
        await people.start();
        dictation(1, 2000, 3);
        await people.train({ dictation: 1, text: '', device: null });
        return people;
    }

    it('a voice not known is someone else’s; named from its phrases, it is recognised from then on', async () => {
        const people = await trained();
        const maria = await people.identify(voice(5000, 2), 2000);
        expect(maria).toMatchObject({ who: 'other', person: null });
        // Heard hands-free: kept in mind, listed to name.
        dictation(10, 5000, 3);
        await people.heard(10, 'Can it be done by Friday?', maria, 3000, voice(5000, 3));
        expect((await people.view()).unknown).toMatchObject([{ recording: 10, text: 'Can it be done by Friday?', who: 'other' }]);

        const { person, kept } = await people.name({ name: 'Maria', recordings: [10] }, 'user');
        expect(kept).toBe(1);
        expect(person.history).toMatchObject([{ action: 'created', name: 'Maria', by: 'user' }]);
        expect(await people.identify(voice(5100, 2), 2000)).toMatchObject({ who: 'person', person: { name: 'Maria', granted: false } });
        const view = await people.view();
        expect(view.unknown).toEqual([]);
        expect(view.people).toMatchObject([{ name: 'Maria', clips: [{ recording: 10, text: 'Can it be done by Friday?' }] }]);
        // The owner is still the owner.
        expect(await people.identify(voice(2000, 2), 2000)).toMatchObject({ who: 'owner' });
    });

    it('"that was Maria": the latest voice not known, and its other phrases then', async () => {
        const people = await trained();
        const other = await people.identify(voice(5000, 2), 2000);
        dictation(11, 5000, 3);
        dictation(12, 5050, 3);
        await people.heard(11, 'First thing she said.', other, 3000, voice(5000, 3));
        await people.heard(12, 'Second thing she said.', other, 3000, voice(5050, 3));
        const result = await people.nameRecent('Maria');
        expect(result?.phrases).toEqual(['Second thing she said.', 'First thing she said.']);
        expect((await people.view()).people[0]!.history[0]!.by).toBe('jarvis');
        expect(await people.nameRecent('Tom')).toBe(null);
    });

    it('grants: once is used up by a request; deleting ends it, and restoring brings the person back', async () => {
        const people = await trained();
        dictation(10, 5000, 3);
        await people.heard(10, 'Hi.', await people.identify(voice(5000, 2), 2000), 3000, voice(5000, 3));
        const { person } = await people.name({ name: 'Maria', recordings: [10] }, 'user');
        await people.update(person._id, { grant: 'once' }, 'jarvis');
        expect(await people.identify(voice(5000, 2), 2000)).toMatchObject({ person: { granted: true } });
        await people.used(person._id);
        expect(await people.identify(voice(5000, 2), 2000)).toMatchObject({ person: { granted: false } });

        await people.update(person._id, { grant: 'always', name: 'Maria B' }, 'user');
        await people.remove(person._id, 'user');
        expect(await people.identify(voice(5000, 2), 2000)).toMatchObject({ who: 'other' });
        await people.restore(person._id, 'user');
        const back = (await people.view()).people[0]!;
        expect(back).toMatchObject({ name: 'Maria B', grant: null, deletedAt: null });
        expect(back.history.map((entry) => entry.action)).toEqual(['created', 'granted', 'used', 'renamed', 'granted', 'deleted', 'revoked', 'restored']);
        expect(await people.identify(voice(5000, 2), 2000)).toMatchObject({ who: 'person' });
    });

    it('a name is one person’s: another by that name is refused', async () => {
        const people = await trained();
        dictation(10, 5000, 3);
        dictation(11, 8000, 3);
        const maria = (await people.name({ name: 'Maria', recordings: [10] }, 'user')).person;
        const tom = (await people.name({ name: 'Tom', recordings: [11] }, 'user')).person;
        await expect(people.update(tom._id, { name: 'maria' }, 'user')).rejects.toMatchObject({ key: 'api.person.nameTaken' });
        // Naming more phrases with a known name adds to that person.
        dictation(12, 5100, 3);
        expect((await people.name({ name: 'MARIA', recordings: [12] }, 'user')).person._id).toBe(maria._id);
    });
});
