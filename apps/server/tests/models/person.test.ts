import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { Database } from '../../src/db/index.ts';
import { PersonModel } from '../../src/models/person.ts';
import { createLogger } from '../../src/utility/index.ts';
import { wavHeader } from '../../src/utility/speech.ts';

// Who is speaking (docs/hands-free.md): training the owner's voice from dictations, removing and restoring clips, and
// tagging a phrase. A stand-in model makes a voiceprint from the audio's level, so a "voice" is a level: clips of the
// same level are the same voice. Loud samples are speech to a stand-in voice detection.

let dir: string;
let db: Database;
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

function model(options: { voiceprints?: boolean; jarvisLevel?: number; noJarvis?: boolean } = {}): PersonModel {
    return new PersonModel({
        logger: createLogger({ console: false }),
        db,
        dir: path.join(dir, 'people'),
        dictationDir: path.join(dir, 'dictations'),
        threshold: () => 0.43,
        voice: {
            speak: async (text) => {
                if (options.noJarvis) throw new Error('No speech model.');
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
    db = new Database(path.join(dir, 'db.json'), createLogger({ console: false }));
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
        // Nobody is made from a voice before the owner has trained (docs/scribe.md).
        expect(await people.identify(voice(5000, 3), 3000, { recording: 9, text: 'Hi.' })).toMatchObject({ who: 'unknown', person: null });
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
        expect(result).toMatchObject({ done: 'named', phrases: ['Second thing she said.', 'First thing she said.'] });
        expect((await people.view()).people[0]!.history[0]!.by).toBe('jarvis');
        // Named, the voice heard last is Maria's: "that was Tom" changes nothing.
        expect(await people.nameRecent('Tom')).toMatchObject({ done: 'known', person: { name: 'Maria' } });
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

describe('speakers: every voice is a person (docs/scribe.md)', () => {
    /** The owner trained (a voice at level 2000). Levels 2000 apart are far below the threshold; 1900 apart is "not sure". Jarvis's own voice isn't learned here. */
    async function trained(): Promise<PersonModel> {
        const people = model({ noJarvis: true });
        await people.start();
        dictation(1, 2000, 3);
        await people.train({ dictation: 1, text: '', device: null });
        return people;
    }
    const phrase = (recording: number) => ({ recording, text: `Phrase ${recording}.` });

    it('a voice clearly new, with 2 s of speech, becomes Speaker N, recognised from then on; a number is never given again', async () => {
        const people = await trained();
        const first = await people.identify(voice(4000, 3), 3000, phrase(20));
        expect(first).toMatchObject({ who: 'person', match: null, person: { name: 'Speaker 1', granted: false, ignored: false } });
        expect(await people.identify(voice(4050, 2), 2000, phrase(21))).toMatchObject({ who: 'person', person: { name: 'Speaker 1' } });
        const second = await people.identify(voice(6000, 3), 3000, phrase(22));
        expect(second).toMatchObject({ who: 'person', person: { name: 'Speaker 2' } });
        const view = await people.view();
        expect(view.people.map((person) => [person.name, person.number, person.named])).toEqual([
            ['Speaker 1', 1, false],
            ['Speaker 2', 2, false]
        ]);
        expect(view.people[0]!.clips).toMatchObject([{ recording: 20, text: 'Phrase 20.' }]);

        await people.remove(second.person!._id, 'user');
        expect(await people.identify(voice(8000, 3), 3000, phrase(23))).toMatchObject({ person: { name: 'Speaker 3' } });
    });

    it('nobody is made from a short phrase, one "not sure", or one not ended', async () => {
        const people = await trained();
        expect(await people.identify(voice(4000, 1.5), 1500, phrase(20))).toMatchObject({ who: 'other', person: null });
        expect(await people.identify(voice(100, 3), 3000, phrase(21))).toMatchObject({ who: 'other', person: null });
        expect(await people.identify(voice(4000, 3), 3000)).toMatchObject({ who: 'other', person: null });
        expect((await people.view()).people).toEqual([]);
    });

    it('keeps each phrase’s voiceprint beside its recording', async () => {
        const people = await trained();
        const tag = await people.identify(voice(2100, 3), 3000, phrase(20));
        await people.heard(20, 'Phrase 20.', tag, 3000, voice(2100, 3));
        expect(fs.statSync(path.join(dir, 'dictations', '20.f32')).size).toBe(512 * 4);
    });

    it('naming a speaker renames them; a name taken is someone else (offered to merge)', async () => {
        const people = await trained();
        const one = (await people.identify(voice(4000, 3), 3000, phrase(20))).person!;
        const two = (await people.identify(voice(6000, 3), 3000, phrase(21))).person!;
        const zoe = await people.update(one._id, { name: 'Zoe' }, 'user');
        expect(zoe).toMatchObject({ name: 'Zoe', named: true, number: 1 });
        await expect(people.update(two._id, { name: 'zoe' }, 'user')).rejects.toMatchObject({ key: 'api.person.nameTaken', params: { other: one._id } });
        expect(await people.identify(voice(4000, 2), 2000, phrase(22))).toMatchObject({ person: { name: 'Zoe' } });
    });

    it('"that was Zoe" names the latest speaker; a name taken asks for a merge; a named person is left as they are', async () => {
        const people = await trained();
        const one = await people.identify(voice(4000, 3), 3000, phrase(20));
        await people.heard(20, 'Hello there.', one, 3000, voice(4000, 3));
        expect(await people.nameRecent('Zoe')).toMatchObject({ done: 'named', person: { name: 'Zoe', named: true }, phrases: ['Hello there.'] });
        expect(await people.nameRecent('Zoe')).toMatchObject({ done: 'known', person: { name: 'Zoe' } });

        const two = await people.identify(voice(6000, 3), 3000, phrase(21));
        await people.heard(21, 'Me again.', two, 3000, voice(6000, 3));
        expect(await people.nameRecent('Zoe')).toMatchObject({ done: 'taken', speaker: { name: 'Speaker 2' }, other: { name: 'Zoe' } });
    });

    it('merging: shown and matched as the person kept, undone by unmerging; never into themselves, nor into the owner by voice', async () => {
        const people = await trained();
        const zoe = (await people.identify(voice(4000, 3), 3000, phrase(20))).person!;
        await people.update(zoe._id, { name: 'Zoe' }, 'user');
        const two = (await people.identify(voice(6000, 3), 3000, phrase(21))).person!;

        await people.merge(two._id, zoe._id, 'jarvis');
        expect(await people.identify(voice(6000, 2), 2000, phrase(22))).toMatchObject({ who: 'person', person: { _id: zoe._id, name: 'Zoe' } });
        expect((await people.people()).map((person) => [person.name, person.clips])).toEqual([['Zoe', 2]]);
        await expect(people.merge(zoe._id, two._id, 'user')).rejects.toMatchObject({ key: 'api.person.mergeSelf' });
        await expect(people.merge(zoe._id, zoe._id, 'user')).rejects.toMatchObject({ key: 'api.person.mergeSelf' });
        await expect(people.merge(zoe._id, 'owner', 'jarvis')).rejects.toMatchObject({ key: 'api.person.mergeOwner' });

        await people.merge(two._id, null, 'user');
        expect(await people.identify(voice(6000, 2), 2000, phrase(23))).toMatchObject({ person: { name: 'Speaker 2' } });
        const history = (await people.view()).people.find((person) => person._id === two._id)!.history;
        expect(history.map((entry) => [entry.action, entry.into])).toEqual([
            ['created', undefined],
            ['merged', 'Zoe'],
            ['unmerged', undefined]
        ]);

        // Into the owner (on the screen): their voice is the owner's, after a restart too.
        await people.merge(two._id, 'owner', 'user');
        expect(await people.identify(voice(6000, 2), 2000, phrase(24))).toMatchObject({ who: 'owner' });
        const again = model({ noJarvis: true });
        await again.start();
        expect(await again.identify(voice(6000, 2), 2000)).toMatchObject({ who: 'owner' });
    });

    it('an ignored voice is still recognised (not made again), and its grant ends', async () => {
        const people = await trained();
        const tv = (await people.identify(voice(4000, 3), 3000, phrase(20))).person!;
        await people.update(tv._id, { grant: 'always' }, 'user');
        const ignored = await people.update(tv._id, { ignored: true }, 'jarvis');
        expect(ignored).toMatchObject({ grant: null, ignoredAt: expect.any(Date) });
        expect(await people.identify(voice(4000, 3), 3000, phrase(21))).toMatchObject({ who: 'person', person: { _id: tv._id, ignored: true } });
        expect((await people.view()).people).toHaveLength(1);
        await people.update(tv._id, { ignored: false }, 'user');
        expect(ignored.history.map((entry) => entry.action)).toEqual(['created', 'granted', 'ignored', 'revoked']);
    });
});

describe('voiceprints of kept phrases (Find matches, docs/scribe.md)', () => {
    it('the one kept beside the recording; for an older one, made from its speech and kept; null without a recording', async () => {
        const people = model({ noJarvis: true });
        await people.start();
        dictation(1, 2000, 3);
        await people.train({ dictation: 1, text: '', device: null });
        dictation(30, 4000, 3);
        expect(fs.existsSync(path.join(dir, 'dictations', '30.f32'))).toBe(false);
        const print = await people.printOf(30);
        expect(print).toBeInstanceOf(Float32Array);
        expect(fs.statSync(path.join(dir, 'dictations', '30.f32')).size).toBe(512 * 4);
        expect(await people.printOf(30)).toEqual(print);
        expect(await people.printOf(31)).toBe(null);

        // Scored against a person's voice, whom they are now.
        const zoe = (await people.identify(voice(4000, 3), 3000, { recording: 40, text: 'Hi.' })).person!;
        const two = (await people.identify(voice(6000, 3), 3000, { recording: 41, text: 'Hey.' })).person!;
        expect(people.matchScore(zoe._id, print!)).toBeCloseTo(1, 2);
        await people.merge(zoe._id, two._id, 'user');
        expect(people.matchScore(zoe._id, print!)).toBeCloseTo(1, 2);
        expect(people.whois(zoe._id)).toMatchObject({ who: 'person', _id: two._id, named: false });
        expect(people.speakerThreshold()).toBe(0.43);
    });
});

describe('following an undo (docs/undo.md, When an undo changes what a model holds)', () => {
    /** The change that wrote a record's newest version. */
    const lastChange = async (collection: string, id: number) => (await db.change.versions(collection, id)).at(-1)!.change;

    it('a clip removed, brought back by an undo through the database, is matched against again', async () => {
        const people = model();
        await people.start();
        dictation(1, 2000, 3);
        const result = await people.train({ dictation: 1, text: '', device: null });
        if (!result.kept) throw new Error('not kept');
        await people.removeClip(result.clip._id);
        expect(await people.identify(voice(2000, 2), 2000)).toMatchObject({ who: 'unknown' });
        await db.change.undo(await lastChange('ai.voiceClip', result.clip._id));
        expect(await people.identify(voice(2000, 2), 2000)).toMatchObject({ who: 'owner' });
    });

    it('a merge undone through the database: the person is themselves again', async () => {
        const people = model();
        await people.start();
        dictation(1, 2000, 3);
        await people.train({ dictation: 1, text: '', device: null });
        const zoe = (await people.identify(voice(4000, 3), 3000, { recording: 20, text: 'Hi.' })).person!;
        const two = (await people.identify(voice(6000, 3), 3000, { recording: 21, text: 'Hey.' })).person!;
        await people.merge(two._id, zoe._id, 'user');
        expect(people.whois(two._id)).toMatchObject({ _id: zoe._id });
        await db.change.undo(await lastChange('ai.person', two._id));
        expect(people.whois(two._id)).toMatchObject({ who: 'person', _id: two._id });
        expect(await people.identify(voice(6000, 2), 2000, { recording: 22, text: 'Yo.' })).toMatchObject({ person: { _id: two._id } });
    });
});
