import fs from 'node:fs/promises';
import path from 'node:path';

import type { JsonDB } from '../db/index.ts';
import { AppError, StatusCode, generateId, type Logger } from '../utility/index.ts';
import { parseWav, wavHeader, type PcmAudio } from '../utility/speech.ts';
import { Vad, VAD_FRAME } from '../utility/vad.ts';
import { Voiceprints, VOICEPRINT_RATE, cosine, toVoiceprintRate } from '../utility/voiceprint.ts';
import type { HeardPhrase, Id, NamePhrases, PeopleView, Person, PersonUpdate, SpeakerTag, TrainClip, TrainResult, VoiceClip } from '../types/index.ts';

/** What the person model needs from the voice model: Jarvis's speech, with the voice and model chosen now. */
export interface PersonVoice {
    speak(text: string, signal: AbortSignal): Promise<PcmAudio>;
    /** The voice and speech model chosen now, to know when Jarvis's voice changed. */
    choice(): Promise<{ voice: string | null; model: string | null }>;
}

/** What the person model receives. */
export interface PersonContext {
    logger: Logger;
    db: JsonDB;
    /** The clips' audio and voiceprints. */
    dir: string;
    /** The dictations' recordings: training clips, and the hands-free phrases people are named from. */
    dictationDir: string;
    voice: PersonVoice;
    /** The voice match threshold now (`listen.speakerThreshold`). */
    threshold: () => number;
    /** The voiceprint model's file (in the data folder). */
    modelFile?: string;
    /** The voiceprint model; tests give their own. Null: voices aren't told apart. */
    voiceprints?: () => Promise<{ of(pcm: Int16Array): Promise<Float32Array | null> } | null>;
    /** The voice detection, to keep a recording's speech; tests give their own. */
    vad?: () => Promise<{ score(frame: Int16Array): Promise<number> }>;
    /** Told when a person, a clip or a grant changes (the open screens reload). */
    onChange?: () => void;
}

/** Who changed something: on the screen, or by voice (a tool). */
export type PersonBy = 'user' | 'jarvis';

/** A training clip needs this much speech. */
const MIN_TRAIN_SECONDS = 1.5;
/** A training clip must be this close to the owner's other clips: the threshold, less this (v1's). */
const TRAIN_MARGIN = 0.1;
/** Below this much speech, a phrase's voiceprint is a guess (v1's). */
export const SHORT_SPEECH_MS = 1000;
/** A person's library learns from a phrase this close to it, with this much speech, up to this many clips (v1's). */
const LEARN_MATCH = 0.55;
const LEARN_SPEECH_MS = 2000;
const LIBRARY_MAX = 40;
/** A clip is at most this much speech (v1's 2 to 10 s): a long recording may change voice part-way, and a blend matches everyone a little. */
const CLIP_MAX_SECONDS = 10;
/** Speech is a frame scored at least this by the voice detection (trimming a recording). */
const SPEECH = 0.5;
/** Kept around a recording's speech. */
const MARGIN_MS = 200;
/** What Jarvis says to learn its own voice: a couple of ordinary sentences. */
const JARVIS_SAMPLE = 'Here is the weather for today. It will be sunny in the morning, with a little rain this afternoon, and a cool evening.';
/** How long learning Jarvis's voice may take. */
const JARVIS_TIMEOUT_MS = 30_000;
/** Phrases heard are kept in mind this long (and at most this many), for naming and for `people__recent`. */
const RECENT_MS = 3 * 24 * 3600_000;
const RECENT_MAX = 500;
/** "That was Maria" names the voice heard within this long. */
export const NAME_RECENT_MS = 10 * 60_000;

/** A phrase heard, kept in mind. */
interface Heard {
    recording: Id;
    text: string;
    at: Date;
    who: SpeakerTag['who'];
    person: Id | null;
}

/**
 * People (docs/hands-free.md, Who is speaking): the voices Jarvis knows, and who said a phrase. The owner, trained on AI →
 * People from dictations of sentences read aloud; other people, named from phrases they said (on the screen, or by voice:
 * "that was Maria"), whose clips grow from phrases that clearly match them; and Jarvis's own voice, learned by having its
 * speech model say a sample (not stored). A phrase is a voice's when close enough to its clips (the mean of the three
 * closest, v1's rule). People can be let in to make requests (a grant: once, or until revoked); nothing is deleted.
 */
export class PersonModel {
    private readonly logger: Logger;
    private readonly db: JsonDB;
    private readonly dir: string;
    private readonly dictationDir: string;
    private readonly voice: PersonVoice;
    private readonly threshold: () => number;
    private readonly loadVoiceprints: () => Promise<{ of(pcm: Int16Array): Promise<Float32Array | null> } | null>;
    private readonly makeVad: () => Promise<{ score(frame: Int16Array): Promise<number> }>;
    private readonly modelFile: string;
    private readonly onChange: () => void;
    /** The voiceprint model, loaded the first time it is needed (28 MB: not at every start). */
    private loading: Promise<{ of(pcm: Int16Array): Promise<Float32Array | null> } | null> | null = null;
    /** The clips not removed, by whose voice (the owner, or a person's id), then by clip, with their voiceprints. */
    private libraries = new Map<'owner' | Id, Map<Id, Float32Array>>();
    /** Jarvis's own voice, and what it was learned from; `learning` while it is. */
    private jarvis: { key: string; voice: string | null; model: string | null; print: Float32Array } | null = null;
    private learning: Promise<void> | null = null;
    /** The phrases heard lately, oldest first. */
    private recent: Heard[] = [];

    constructor(ctx: PersonContext) {
        this.logger = ctx.logger;
        this.db = ctx.db;
        this.dir = ctx.dir;
        this.dictationDir = ctx.dictationDir;
        this.voice = ctx.voice;
        this.threshold = ctx.threshold;
        this.modelFile = ctx.modelFile ?? '';
        const modelFile = this.modelFile;
        this.loadVoiceprints = ctx.voiceprints ?? (() => Voiceprints.load(modelFile));
        this.makeVad = ctx.vad ?? (() => Vad.create());
        this.onChange = ctx.onChange ?? (() => undefined);
    }

    /** The voiceprint model; null when it isn't there or couldn't be loaded (said once in the log). */
    private prints(): Promise<{ of(pcm: Int16Array): Promise<Float32Array | null> } | null> {
        this.loading ??= this.loadVoiceprints().then(
            (prints) => {
                if (!prints) this.logger.warn({ file: this.modelFile }, 'No voiceprint model: voices are not told apart (npm run fetch-models).');
                return prints;
            },
            (error: unknown) => {
                this.logger.error({ err: error }, 'The voiceprint model could not be loaded: voices are not told apart.');
                return null;
            }
        );
        return this.loading;
    }

    /** Called when the server starts: the clips' voiceprints, and the phrases heard lately (from their recordings' notes). */
    public async start(): Promise<void> {
        await fs.mkdir(this.dir, { recursive: true });
        const people = new Map((await this.db.ai.person.findAll()).map((person) => [person._id, person]));
        for (const clip of await this.db.ai.voiceClip.findAll()) {
            if (clip.deletedAt || (clip.person !== 'owner' && people.get(clip.person)?.deletedAt)) continue;
            const print = await this.readPrint(clip._id);
            if (print) this.library(clip.person).set(clip._id, print);
        }
        await this.loadRecent();
        this.logger.debug({ owner: this.libraries.get('owner')?.size ?? 0, people: people.size, recent: this.recent.length }, 'Person model started.');
    }

    /** AI → People. */
    public async view(): Promise<PeopleView> {
        const clips = (await this.db.ai.voiceClip.findAll()).reverse();
        const people = await this.db.ai.person.findAll();
        const named = new Set(clips.flatMap((clip) => (clip.recording === null ? [] : [clip.recording])));
        return {
            enabled: (await this.prints()) !== null,
            modelFile: this.modelFile,
            threshold: this.threshold(),
            clips: clips.filter((clip) => clip.person === 'owner'),
            people: people
                .sort((a, b) => Number(a.deletedAt !== null) - Number(b.deletedAt !== null) || a.name.localeCompare(b.name))
                .map((person) => ({ ...person, clips: clips.filter((clip) => clip.person === person._id) })),
            unknown: [...this.recent]
                .reverse()
                .filter((item) => item.who === 'other' && !named.has(item.recording))
                .map((item) => this.phrase(item, people)),
            jarvis: this.jarvis ? { voice: this.jarvis.voice, model: this.jarvis.model } : null
        };
    }

    /**
     * A training recording: the dictation of a sentence read aloud. Its speech is kept as a clip of the owner's voice when
     * it is long enough and sounds like their other clips. `404 notFound` when the dictation isn't there.
     */
    public async train(input: TrainClip): Promise<TrainResult> {
        const { speech, seconds } = await this.speechOf(await this.recording(input.dictation));
        const prints = await this.prints();
        if (!prints) return { kept: false, reason: 'noModel', similarity: null, seconds };
        if (seconds < MIN_TRAIN_SECONDS) return { kept: false, reason: 'tooShort', similarity: null, seconds };
        const print = await prints.of(speech);
        if (!print) return { kept: false, reason: 'tooShort', similarity: null, seconds };
        const similarity = this.score('owner', print);
        if (similarity !== null && similarity < this.threshold() - TRAIN_MARGIN) return { kept: false, reason: 'notSame', similarity, seconds };
        const clip = await this.keep('owner', speech, seconds, print, similarity, { text: input.text, device: input.device, recording: null });
        this.logger.info({ clip: clip._id, seconds: clip.seconds, similarity: clip.similarity }, 'A clip of the owner’s voice was kept.');
        return { kept: true, clip };
    }

    /**
     * Names the voice in phrases heard (their recordings): a person by that name (one not deleted, whatever the case), or a
     * new one. Each phrase with enough speech becomes one of their clips. Returns the person, and how many clips were kept.
     */
    public async name(input: NamePhrases, by: PersonBy): Promise<{ person: Person; kept: number }> {
        const prints = await this.prints();
        if (!prints) throw new AppError(StatusCode.Conflict, 'api.person.noModel');
        let person = await this.byName(input.name);
        if (!person) {
            const now = new Date();
            person = { _id: generateId(), name: input.name, grant: null, createdAt: now, deletedAt: null, history: [{ at: now, action: 'created', name: input.name, by }] };
            await this.db.ai.person.insertOne(person);
        }
        let kept = 0;
        for (const recording of input.recordings) {
            const heard = this.recent.find((item) => item.recording === recording);
            const { speech, seconds } = await this.speechOf(await this.recording(recording));
            const print = seconds >= MIN_TRAIN_SECONDS / 2 ? await prints.of(speech) : null;
            if (!print) continue;
            await this.keep(person._id, speech, seconds, print, this.score(person._id, print), { text: heard?.text ?? (await this.recordingText(recording)), device: null, recording });
            if (heard) {
                heard.who = 'person';
                heard.person = person._id;
            }
            kept++;
        }
        this.logger.info({ person: person._id, kept, by }, 'A voice was named.');
        this.onChange();
        return { person, kept };
    }

    /**
     * "That was Maria" (`people__name`): the latest phrase heard in a voice not known, within the last minutes, and the
     * others in the same voice then, named. Null when no such voice was heard.
     */
    public async nameRecent(name: string): Promise<{ person: Person; phrases: string[] } | null> {
        const prints = await this.prints();
        if (!prints) throw new AppError(StatusCode.Conflict, 'api.person.noModel');
        const now = Date.now();
        const unknown = this.recent.filter((item) => item.who === 'other' && now - item.at.getTime() < NAME_RECENT_MS).reverse();
        const latest = unknown[0];
        if (!latest) return null;
        const first = await prints.of((await this.speechOf(await this.recording(latest.recording))).speech);
        const same: Heard[] = [latest];
        for (const item of unknown.slice(1)) {
            if (same.length >= 5 || !first) break;
            const print = await prints.of((await this.speechOf(await this.recording(item.recording))).speech);
            if (print && cosine(first, print) >= this.threshold()) same.push(item);
        }
        const { person } = await this.name({ name, recordings: same.map((item) => item.recording) }, 'jarvis');
        return { person, phrases: same.map((item) => item.text) };
    }

    /** Renames a person, or gives or ends their grant. `404 notFound`, `409 nameTaken`. */
    public async update(id: Id, input: PersonUpdate, by: PersonBy): Promise<Person> {
        const person = await this.require(id);
        const now = new Date();
        if (input.name !== undefined && input.name !== person.name) {
            const other = await this.byName(input.name);
            if (other && other._id !== id) throw new AppError(StatusCode.Conflict, 'api.person.nameTaken', { params: { name: input.name } });
            person.name = input.name;
            person.history.push({ at: now, action: 'renamed', name: input.name, by });
        }
        if (input.grant !== undefined && (input.grant ?? null) !== (person.grant?.kind ?? null)) {
            person.grant = input.grant === null ? null : { kind: input.grant, at: now };
            person.history.push({ at: now, action: input.grant === null ? 'revoked' : 'granted', name: person.name, grant: input.grant, by });
        }
        await this.db.ai.person.replaceOne(person);
        this.onChange();
        return person;
    }

    /** Deletes a person: hidden, not matched against, their grant ended; restorable. `404 notFound`. */
    public async remove(id: Id, by: PersonBy): Promise<void> {
        const person = await this.require(id);
        if (person.deletedAt) return;
        const now = new Date();
        person.deletedAt = now;
        person.history.push({ at: now, action: 'deleted', name: person.name, by });
        if (person.grant) {
            person.grant = null;
            person.history.push({ at: now, action: 'revoked', name: person.name, grant: null, by });
        }
        await this.db.ai.person.replaceOne(person);
        this.libraries.delete(id);
        this.onChange();
    }

    /** A deleted person back, with their clips. `404 notFound`, `409 nameTaken` when someone else has the name now. */
    public async restore(id: Id, by: PersonBy): Promise<void> {
        const person = await this.require(id);
        if (!person.deletedAt) return;
        const other = await this.byName(person.name);
        if (other) throw new AppError(StatusCode.Conflict, 'api.person.nameTaken', { params: { name: person.name } });
        person.deletedAt = null;
        person.history.push({ at: new Date(), action: 'restored', name: person.name, by });
        await this.db.ai.person.replaceOne(person);
        for (const clip of await this.db.ai.voiceClip.findAll()) {
            if (clip.person !== id || clip.deletedAt) continue;
            const print = await this.readPrint(clip._id);
            if (print) this.library(id).set(clip._id, print);
        }
        this.onChange();
    }

    /** A person by name (not deleted, whatever the case); `404 notFound` when there is none. For the tools. */
    public async named(name: string): Promise<Person> {
        const person = await this.byName(name);
        if (!person) throw new AppError(StatusCode.NotFound, 'api.person.notFound');
        return person;
    }

    /** The people not deleted, with their grants, for `people__list`. */
    public async people(): Promise<(Person & { clips: number; lastHeard: Date | null })[]> {
        const clips = (await this.db.ai.voiceClip.findAll()).filter((clip) => !clip.deletedAt);
        return (await this.db.ai.person.findAll())
            .filter((person) => !person.deletedAt)
            .map((person) => ({
                ...person,
                clips: clips.filter((clip) => clip.person === person._id).length,
                lastHeard: [...this.recent].reverse().find((item) => item.person === person._id)?.at ?? null
            }));
    }

    /** The phrases heard within `ms`, oldest first, for `people__recent`. */
    public async heardLately(ms: number): Promise<HeardPhrase[]> {
        const people = await this.db.ai.person.findAll();
        const since = Date.now() - ms;
        return this.recent.filter((item) => item.at.getTime() >= since).map((item) => this.phrase(item, people));
    }

    /** A request was sent for a person let in once: their grant is used up. */
    public async used(id: Id): Promise<void> {
        const person = await this.db.ai.person.findOne(id);
        if (!person || person.grant?.kind !== 'once') return;
        person.grant = null;
        person.history.push({ at: new Date(), action: 'used', name: person.name, grant: null, by: 'jarvis' });
        await this.db.ai.person.replaceOne(person);
        this.onChange();
    }

    /** Removes a clip: it isn't matched against, and can be restored. `404 clipNotFound`. */
    public async removeClip(id: Id): Promise<void> {
        const clip = await this.db.ai.voiceClip.findOne(id);
        if (!clip || !(await this.db.ai.voiceClip.setDeleted(id, new Date()))) throw new AppError(StatusCode.NotFound, 'api.person.clipNotFound');
        this.libraries.get(clip.person)?.delete(id);
        this.onChange();
    }

    /** Restores a removed clip. `404 clipNotFound`. */
    public async restoreClip(id: Id): Promise<void> {
        const clip = await this.db.ai.voiceClip.findOne(id);
        if (!clip || !(await this.db.ai.voiceClip.setDeleted(id, null))) throw new AppError(StatusCode.NotFound, 'api.person.clipNotFound');
        const print = await this.readPrint(id);
        if (print) this.library(clip.person).set(id, print);
        this.onChange();
    }

    /** A clip's audio, as a WAV. `404 clipNotFound`. */
    public async audio(id: Id): Promise<Buffer> {
        if (!(await this.db.ai.voiceClip.findOne(id))) throw new AppError(StatusCode.NotFound, 'api.person.clipNotFound');
        try {
            return await fs.readFile(path.join(this.dir, `${id}.wav`));
        } catch {
            throw new AppError(StatusCode.NotFound, 'api.person.clipNotFound');
        }
    }

    /** Learns Jarvis's own voice in the background, if it isn't known for the voice and model chosen now. */
    public prepare(): void {
        void this.jarvisPrint().catch(() => undefined);
    }

    /**
     * Who said `pcm` (16 kHz mono 16-bit, the phrase's speech): the owner, a person, Jarvis's own voice, someone else, or
     * unknown (no model, too short, or the owner hasn't trained: then every voice not known counts as the owner's).
     */
    public async identify(pcm: Int16Array, speechMs: number): Promise<SpeakerTag> {
        const short = speechMs < SHORT_SPEECH_MS;
        const none: SpeakerTag = { who: 'unknown', person: null, owner: null, match: null, jarvis: null, short };
        const prints = await this.prints();
        if (!prints) return none;
        const print = await prints.of(pcm);
        if (!print) return none;
        const jarvisPrint = await this.jarvisPrint().catch(() => null);
        const owner = this.score('owner', print);
        const best = this.bestPerson(print);
        const jarvis = jarvisPrint ? cosine(print, jarvisPrint) : null;
        const threshold = this.threshold();
        const round = (value: number | null) => (value === null ? null : Math.round(value * 100) / 100);
        const tag: SpeakerTag = { ...none, owner: round(owner), match: round(best?.score ?? null), jarvis: round(jarvis) };
        const top = Math.max(owner ?? -1, best?.score ?? -1);
        if (jarvis !== null && jarvis >= threshold && jarvis > top) return { ...tag, who: 'jarvis' };
        if (owner !== null && owner >= threshold && owner >= (best?.score ?? -1)) return { ...tag, who: 'owner' };
        if (best && best.score >= threshold) {
            const person = await this.db.ai.person.findOne(best.id);
            if (person && !person.deletedAt) return { ...tag, who: 'person', person: { _id: person._id, name: person.name, granted: person.grant !== null } };
        }
        // A voice not known is someone else's only once the owner has trained: until then, it counts as theirs.
        return { ...tag, who: owner === null ? 'unknown' : 'other' };
    }

    /**
     * A phrase was heard and kept (its recording): kept in mind for naming and `people__recent`; and, when it clearly is a
     * person's, with enough speech, added to their clips so their voice keeps being learned (v1's adapting).
     */
    public async heard(recording: Id, text: string, tag: SpeakerTag, speechMs: number, pcm: Int16Array): Promise<void> {
        this.recent.push({ recording, text, at: new Date(), who: tag.who, person: tag.person?._id ?? null });
        const since = Date.now() - RECENT_MS;
        this.recent = this.recent.filter((item) => item.at.getTime() >= since).slice(-RECENT_MAX);
        const person = tag.person?._id;
        if (person === undefined || (tag.match ?? 0) < LEARN_MATCH || speechMs < LEARN_SPEECH_MS || this.library(person).size >= LIBRARY_MAX) return;
        const prints = await this.prints();
        const clip = pcm.slice(0, CLIP_MAX_SECONDS * VOICEPRINT_RATE);
        const print = prints ? await prints.of(clip) : null;
        if (!print) return;
        await this.keep(person, clip, Math.min(CLIP_MAX_SECONDS, speechMs / 1000), print, this.score(person, print), { text, device: null, recording });
        this.onChange();
    }

    // Internals.

    private library(who: 'owner' | Id): Map<Id, Float32Array> {
        let library = this.libraries.get(who);
        if (!library) {
            library = new Map();
            this.libraries.set(who, library);
        }
        return library;
    }

    /** The mean of the three closest clips of a voice (v1's rule: robust to one odd clip); null when it has none. */
    private score(who: 'owner' | Id, print: Float32Array): number | null {
        const library = this.libraries.get(who);
        if (!library?.size) return null;
        const scores = [...library.values()].map((clip) => cosine(clip, print)).sort((a, b) => b - a);
        const top = scores.slice(0, 3);
        return top.reduce((sum, value) => sum + value, 0) / top.length;
    }

    /** The person whose clips are closest. */
    private bestPerson(print: Float32Array): { id: Id; score: number } | null {
        let best: { id: Id; score: number } | null = null;
        for (const who of this.libraries.keys()) {
            if (who === 'owner') continue;
            const score = this.score(who, print);
            if (score !== null && (!best || score > best.score)) best = { id: who, score };
        }
        return best;
    }

    /** Keeps speech as a clip of a voice: its WAV and voiceprint as files, its record in db.json. */
    private async keep(
        who: 'owner' | Id,
        speech: Int16Array,
        seconds: number,
        print: Float32Array,
        similarity: number | null,
        about: { text: string; device: string | null; recording: Id | null }
    ): Promise<VoiceClip> {
        const clip: VoiceClip = {
            _id: generateId(),
            person: who,
            text: about.text.slice(0, 500),
            device: about.device,
            seconds: Math.round(seconds * 10) / 10,
            similarity: similarity === null ? null : Math.round(similarity * 100) / 100,
            recording: about.recording,
            createdAt: new Date(),
            deletedAt: null
        };
        await fs.writeFile(path.join(this.dir, `${clip._id}.wav`), Buffer.concat([wavHeader(speech.byteLength, VOICEPRINT_RATE), Buffer.from(speech.buffer, speech.byteOffset, speech.byteLength)]));
        await fs.writeFile(path.join(this.dir, `${clip._id}.f32`), Buffer.from(print.buffer, print.byteOffset, print.byteLength));
        await this.db.ai.voiceClip.insertOne(clip);
        this.library(who).set(clip._id, print);
        return clip;
    }

    private async require(id: Id): Promise<Person> {
        const person = await this.db.ai.person.findOne(id);
        if (!person) throw new AppError(StatusCode.NotFound, 'api.person.notFound');
        return person;
    }

    private async byName(name: string): Promise<Person | null> {
        const wanted = name.trim().toLowerCase();
        return (await this.db.ai.person.findAll()).find((person) => !person.deletedAt && person.name.toLowerCase() === wanted) ?? null;
    }

    private phrase(item: Heard, people: Person[]): HeardPhrase {
        return { recording: item.recording, text: item.text, at: item.at, who: item.who, name: item.person === null ? null : (people.find((person) => person._id === item.person)?.name ?? null) };
    }

    /** A recording (a dictation, or a hands-free phrase), as 16 kHz mono. `404 dictation.notFound`. */
    private async recording(id: Id): Promise<Int16Array> {
        let wav: Buffer;
        try {
            wav = await fs.readFile(path.join(this.dictationDir, `${id}.wav`));
        } catch {
            throw new AppError(StatusCode.NotFound, 'api.dictation.notFound');
        }
        const audio = parseWav(wav);
        return toVoiceprintRate(new Int16Array(audio.pcm.buffer.slice(audio.pcm.byteOffset, audio.pcm.byteOffset + audio.pcm.length)), audio.rate, audio.channels);
    }

    /** A hands-free phrase's words, from its note beside the recording ('' when there is none). */
    private async recordingText(id: Id): Promise<string> {
        try {
            const note = JSON.parse(await fs.readFile(path.join(this.dictationDir, `${id}.json`), 'utf8')) as { text?: unknown };
            return typeof note.text === 'string' ? note.text : '';
        } catch {
            return '';
        }
    }

    /** The phrases heard lately, from the notes beside their recordings (newer than `RECENT_MS`). */
    private async loadRecent(): Promise<void> {
        let names: string[] = [];
        try {
            names = (await fs.readdir(this.dictationDir)).filter((name) => name.endsWith('.json'));
        } catch {
            return;
        }
        const since = Date.now() - RECENT_MS;
        const found: Heard[] = [];
        for (const name of names) {
            try {
                const note = JSON.parse(await fs.readFile(path.join(this.dictationDir, name), 'utf8')) as {
                    text?: unknown;
                    at?: unknown;
                    speaker?: { who?: unknown; person?: { _id?: unknown } | null } | null;
                };
                const at = new Date(String(note.at));
                if (!(at.getTime() >= since) || typeof note.text !== 'string') continue;
                const who = (note.speaker?.who ?? 'unknown') as SpeakerTag['who'];
                const person = typeof note.speaker?.person?._id === 'number' ? note.speaker.person._id : null;
                found.push({ recording: Number(name.slice(0, -5)), text: note.text, at, who, person });
            } catch {
                // Not a phrase's note.
            }
        }
        this.recent = found.sort((a, b) => a.at.getTime() - b.at.getTime()).slice(-RECENT_MAX);
    }

    /** Jarvis's own voice for the voice and model chosen now: learned once (its speech model says a sample), again when they change. */
    private async jarvisPrint(): Promise<Float32Array | null> {
        const prints = await this.prints();
        if (!prints) return null;
        const choice = await this.voice.choice();
        const key = `${choice.model ?? ''}|${choice.voice ?? ''}`;
        if (this.jarvis?.key === key) return this.jarvis.print;
        // Learned in the background: a phrase heard meanwhile is matched without it.
        this.learning ??= (async () => {
            try {
                const audio = await this.voice.speak(JARVIS_SAMPLE, AbortSignal.timeout(JARVIS_TIMEOUT_MS));
                const pcm = toVoiceprintRate(new Int16Array(audio.pcm.buffer.slice(audio.pcm.byteOffset, audio.pcm.byteOffset + audio.pcm.length)), audio.rate, audio.channels);
                const print = await prints.of(pcm);
                if (print) {
                    this.jarvis = { key, voice: choice.voice, model: choice.model, print };
                    this.logger.info({ voice: choice.voice, model: choice.model }, 'Jarvis’s own voice was learned.');
                }
            } catch (error) {
                this.logger.warn({ err: error }, 'Jarvis’s own voice could not be learned: its echo is known by its words only.');
            } finally {
                this.learning = null;
            }
        })();
        return this.jarvis?.key === key ? this.jarvis.print : null;
    }

    /** The speech of a recording (silence before and after trimmed, a little kept), and how long the speech is. */
    private async speechOf(pcm: Int16Array): Promise<{ speech: Int16Array; seconds: number }> {
        const vad = await this.makeVad();
        let first = -1;
        let last = -1;
        let frames = 0;
        for (let at = 0, index = 0; at + VAD_FRAME <= pcm.length; at += VAD_FRAME, index++) {
            if ((await vad.score(pcm.subarray(at, at + VAD_FRAME))) < SPEECH) continue;
            frames++;
            if (first < 0) first = index;
            last = index;
        }
        if (first < 0) return { speech: new Int16Array(0), seconds: 0 };
        const margin = Math.round((MARGIN_MS / 1000) * VOICEPRINT_RATE);
        const from = Math.max(0, first * VAD_FRAME - margin);
        const to = Math.min(pcm.length, (last + 1) * VAD_FRAME + margin, from + CLIP_MAX_SECONDS * VOICEPRINT_RATE);
        return { speech: pcm.slice(from, to), seconds: Math.min(CLIP_MAX_SECONDS, (frames * VAD_FRAME) / VOICEPRINT_RATE) };
    }

    private async readPrint(id: Id): Promise<Float32Array | null> {
        try {
            const bytes = await fs.readFile(path.join(this.dir, `${id}.f32`));
            return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
        } catch {
            this.logger.warn({ clip: id }, 'A clip’s voiceprint is missing: it is not matched against.');
            return null;
        }
    }
}
