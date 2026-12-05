import fs from 'node:fs/promises';
import path from 'node:path';

import type { Database } from '../db/index.ts';
import { People, VoiceClips } from '../db/collections.ts';
import { AppError, StatusCode, generateId, type Logger } from '../utility/index.ts';
import { parseWav, wavHeader, type PcmAudio } from '../utility/speech.ts';
import { Vad, VAD_FRAME } from '../utility/vad.ts';
import { Voiceprints, VOICEPRINT_RATE, cosine, toVoiceprintRate } from '../utility/voiceprint.ts';
import type { HeardPhrase, Id, MergeTarget, NamePhrases, NameRecentResult, PeopleView, Person, PersonUpdate, SpeakerTag, TrainClip, TrainResult, VoiceClip } from '../types/index.ts';

/** What the person model needs from the voice model: Jarvis's speech, with the voice and model chosen now. */
export interface PersonVoice {
    speak(text: string, signal: AbortSignal): Promise<PcmAudio>;
    /** The voice and speech model chosen now, to know when Jarvis's voice changed. */
    choice(): Promise<{ voice: string | null; model: string | null }>;
}

/** What the person model receives. */
export interface PersonContext {
    logger: Logger;
    db: Database;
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
/** A voice becomes a new speaker only this far below the threshold for everyone (docs/scribe.md, Speakers): between the two, nobody is made. */
const NEW_SPEAKER_MARGIN = 0.1;
/** How many merges are followed to find who a person is now (a guard: merges don't make loops). */
const MERGE_DEPTH = 20;

/** A new person, named or numbered: nobody merged, ignored or let in. */
function blank(name: string, now: Date, by: PersonBy): Omit<Person, '_id'> {
    return { name, number: null, named: true, mergedInto: null, ignoredAt: null, grant: null, createdAt: now, deletedAt: null, history: [{ at: now, action: 'created', name, by }] };
}

/** A person as a phrase's tag carries them. */
function tagged(person: Person): NonNullable<SpeakerTag['person']> {
    return { _id: person._id, name: person.name, granted: person.grant !== null, ignored: person.ignoredAt !== null };
}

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
    private readonly db: Database;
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
    /** Each person's merge and whether they are deleted, kept in step with the database, to know whose clips count for whom. */
    private state = new Map<Id, { mergedInto: MergeTarget | null; deleted: boolean; name: string; named: boolean; ignored: boolean }>();
    /** The voiceprint of the last phrase identified, kept beside its recording once it is kept (for Find matches). */
    private lastPrint: { recording: Id; print: Float32Array } | null = null;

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
        // An undo, a redo or a version put back changes people or clips this model didn't (docs/undo.md, When an undo
        // changes what a model holds): who is merged or deleted, and whose clips count, are read again.
        this.db.change.follow([People.name, VoiceClips.name], () => this.followed());
    }

    /** People and clips changed by no model: their state and the voices' libraries read again, as at the start. */
    private async followed(): Promise<void> {
        const people = new Map((await this.db.ai.person.findAll()).map((person) => [person._id, person]));
        const held = new Map([...this.libraries.values()].flatMap((library) => [...library]));
        const libraries = new Map<'owner' | Id, Map<Id, Float32Array>>();
        for (const clip of await this.db.ai.voiceClip.findAll()) {
            if (clip.deletedAt || (clip.person !== 'owner' && people.get(clip.person)?.deletedAt)) continue;
            const print = held.get(clip._id) ?? (await this.readPrint(clip._id));
            if (!print) continue;
            const library = libraries.get(clip.person) ?? new Map<Id, Float32Array>();
            library.set(clip._id, print);
            libraries.set(clip.person, library);
        }
        this.libraries = libraries;
        await this.refresh();
        this.onChange();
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
        await this.refresh();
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
                .map((person) => ({ ...person, clips: clips.filter((clip) => clip.person === person._id), lastHeard: this.lastHeard(person._id) })),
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
            person = { ...blank(input.name, now, by), _id: generateId() };
            await this.db.ai.person.insertOne(person);
            await this.refresh();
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
     * "That was Maria" (`people__name`): the latest phrase heard, within the last minutes, that wasn't the owner's or Jarvis's.
     * A numbered speaker is renamed (unless the name is someone else's: then they are the same person, and the owner is asked
     * to merge them). A voice that matched nobody is named, with the others in the same voice then. Null when nobody was heard.
     */
    public async nameRecent(name: string): Promise<NameRecentResult | null> {
        const prints = await this.prints();
        if (!prints) throw new AppError(StatusCode.Conflict, 'api.person.noModel');
        const now = Date.now();
        const lately = this.recent.filter((item) => (item.who === 'other' || item.who === 'person') && now - item.at.getTime() < NAME_RECENT_MS).reverse();
        const latest = lately[0];
        if (!latest) return null;
        if (latest.who === 'person' && latest.person !== null) {
            const root = this.root(latest.person);
            const person = typeof root === 'number' ? await this.db.ai.person.findOne(root) : null;
            if (person && !person.deletedAt) {
                const phrases = lately.filter((item) => item.person !== null && this.root(item.person) === root).map((item) => item.text);
                if (person.named) return { done: 'known', person, phrases };
                const other = await this.byName(name);
                if (other && other._id !== person._id) return { done: 'taken', speaker: person, other };
                return { done: 'named', person: await this.update(person._id, { name }, 'jarvis'), phrases };
            }
        }
        const unknown = lately.filter((item) => item.who === 'other');
        const first = unknown[0];
        if (!first) return null;
        const firstPrint = await prints.of((await this.speechOf(await this.recording(first.recording))).speech);
        const same: Heard[] = [first];
        for (const item of unknown.slice(1)) {
            if (same.length >= 5 || !firstPrint) break;
            const print = await prints.of((await this.speechOf(await this.recording(item.recording))).speech);
            if (print && cosine(firstPrint, print) >= this.threshold()) same.push(item);
        }
        const { person } = await this.name({ name, recordings: same.map((item) => item.recording) }, 'jarvis');
        return { done: 'named', person, phrases: same.map((item) => item.text) };
    }

    /**
     * Renames a person (a numbered speaker is then named), gives or ends their grant, or ignores them (their grant ends) or
     * stops. `404 notFound`; `409 nameTaken` when someone else has the name (`other`: their id, to offer a merge).
     */
    public async update(id: Id, input: PersonUpdate, by: PersonBy): Promise<Person> {
        const person = await this.require(id);
        const now = new Date();
        if (input.name !== undefined && (input.name !== person.name || !person.named)) {
            const other = await this.byName(input.name);
            if (other && other._id !== id) throw new AppError(StatusCode.Conflict, 'api.person.nameTaken', { params: { name: input.name, other: other._id } });
            person.name = input.name;
            person.named = true;
            person.history.push({ at: now, action: 'renamed', name: input.name, by });
        }
        if (input.ignored !== undefined && input.ignored !== (person.ignoredAt !== null)) {
            person.ignoredAt = input.ignored ? now : null;
            person.history.push({ at: now, action: input.ignored ? 'ignored' : 'unignored', name: person.name, by });
            if (input.ignored && person.grant && input.grant === undefined) input = { ...input, grant: null };
        }
        if (input.grant !== undefined && (input.grant ?? null) !== (person.grant?.kind ?? null)) {
            person.grant = input.grant === null ? null : { kind: input.grant, at: now };
            person.history.push({ at: now, action: input.grant === null ? 'revoked' : 'granted', name: person.name, grant: input.grant, by });
        }
        await this.db.ai.person.replaceOne(person);
        await this.refresh();
        this.onChange();
        return person;
    }

    /**
     * Merges a person into the owner or another person (the same voice, split in two): their clips count for them, and they
     * show as them; their grant ends. Null unmerges them. Into the owner only on the screen, since the owner's clips decide
     * who gives commands. `404 notFound`; `409 mergeSelf` (into themselves, or someone merged into them), `mergeOwner`.
     */
    public async merge(id: Id, into: MergeTarget | null, by: PersonBy): Promise<Person> {
        const person = await this.require(id);
        if (person.deletedAt) throw new AppError(StatusCode.NotFound, 'api.person.notFound');
        const now = new Date();
        if (into === null) {
            if (person.mergedInto === null) return person;
            person.mergedInto = null;
            person.history.push({ at: now, action: 'unmerged', name: person.name, by });
        } else {
            if (into === 'owner' && by !== 'user') throw new AppError(StatusCode.Conflict, 'api.person.mergeOwner');
            let intoName = 'owner';
            if (into !== 'owner') {
                const target = await this.db.ai.person.findOne(into);
                if (!target || target.deletedAt) throw new AppError(StatusCode.NotFound, 'api.person.notFound');
                intoName = target.name;
            }
            const root = into === 'owner' ? 'owner' : this.root(into);
            if (into === id || root === id || root === null) throw new AppError(StatusCode.Conflict, 'api.person.mergeSelf');
            if (person.mergedInto === into) return person;
            person.mergedInto = into;
            person.history.push({ at: now, action: 'merged', name: person.name, into: intoName, by });
            if (person.grant) {
                person.grant = null;
                person.history.push({ at: now, action: 'revoked', name: person.name, grant: null, by });
            }
        }
        await this.db.ai.person.replaceOne(person);
        await this.refresh();
        this.logger.info({ person: id, into, by }, into === null ? 'A person was unmerged.' : 'A person was merged.');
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
        await this.refresh();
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
        await this.refresh();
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

    /** The people not deleted nor merged, with their grants, for `people__list`. */
    public async people(): Promise<(Person & { clips: number; lastHeard: Date | null })[]> {
        const clips = (await this.db.ai.voiceClip.findAll()).filter((clip) => !clip.deletedAt);
        return (await this.db.ai.person.findAll())
            .filter((person) => !person.deletedAt && person.mergedInto === null)
            .map((person) => ({
                ...person,
                clips: clips.filter((clip) => clip.person !== 'owner' && this.root(clip.person) === person._id).length,
                lastHeard: this.lastHeard(person._id)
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
     * unknown (no model, or the owner hasn't trained: then every voice not known counts as the owner's). Given the phrase
     * (its recording and words, once it has ended), a voice clearly new, with enough speech, becomes a new numbered speaker
     * (docs/scribe.md, Speakers); one close to someone but not enough stays `other` ("not sure"), and makes nobody.
     */
    public async identify(pcm: Int16Array, speechMs: number, phrase?: { recording: Id; text: string }): Promise<SpeakerTag> {
        const short = speechMs < SHORT_SPEECH_MS;
        const none: SpeakerTag = { who: 'unknown', person: null, owner: null, match: null, jarvis: null, short };
        const prints = await this.prints();
        if (!prints) return none;
        const print = await prints.of(pcm);
        if (!print) return none;
        if (phrase) this.lastPrint = { recording: phrase.recording, print };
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
            if (person && !person.deletedAt) return { ...tag, who: 'person', person: tagged(person) };
        }
        // A voice not known is someone else's only once the owner has trained: until then, it counts as theirs.
        if (owner === null) return { ...tag, who: 'unknown' };
        const clearlyNew = Math.max(top, jarvis ?? -1) < threshold - NEW_SPEAKER_MARGIN;
        // Not while Jarvis's own voice is being learned: its echo would become a speaker.
        if (phrase && clearlyNew && speechMs >= LEARN_SPEECH_MS && (jarvisPrint !== null || this.learning === null)) {
            const person = await this.newSpeaker(pcm, speechMs, print, phrase);
            // `match` null: nothing to compare it with yet (and the phrase isn't learned from twice).
            if (person) return { ...tag, who: 'person', match: null, person: tagged(person) };
        }
        return { ...tag, who: 'other' };
    }

    /**
     * A phrase was heard and kept (its recording): its voiceprint kept beside it; kept in mind for naming and
     * `people__recent`; and, when it clearly is a person's, with enough speech, added to their clips so their voice keeps
     * being learned (v1's adapting).
     */
    public async heard(recording: Id, text: string, tag: SpeakerTag, speechMs: number, pcm: Int16Array): Promise<void> {
        if (this.lastPrint?.recording === recording) {
            const { print } = this.lastPrint;
            this.lastPrint = null;
            await fs.writeFile(path.join(this.dictationDir, `${recording}.f32`), Buffer.from(print.buffer, print.byteOffset, print.byteLength)).catch((error: unknown) => {
                this.logger.warn({ recording, err: error }, 'A phrase’s voiceprint could not be kept.');
            });
        }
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

    /**
     * Who a person is now: themselves, or whom they were merged into (followed), the owner or a person; null when that is a
     * deleted person (their voice isn't matched).
     */
    private root(id: Id): MergeTarget | null {
        let at: MergeTarget = id;
        for (let depth = 0; depth < MERGE_DEPTH && at !== 'owner'; depth++) {
            const state = this.state.get(at);
            if (!state || state.deleted) return null;
            if (state.mergedInto === null) return at;
            at = state.mergedInto;
        }
        return at === 'owner' ? 'owner' : null;
    }

    /**
     * Who a person is now, for what they said (a transcript's lines, docs/scribe.md): the owner, when merged into them; or
     * the person they are (whom they were merged into), by name, and whether ignored. A person deleted is still named.
     * Null when there is no such person.
     */
    public whois(id: Id): { who: 'owner' } | { who: 'person'; _id: Id; name: string; named: boolean; ignored: boolean } | null {
        const own = this.state.get(id);
        if (!own) return null;
        const root = this.root(id);
        if (root === 'owner') return { who: 'owner' };
        const at = root === null ? id : root;
        const person = this.state.get(at) ?? own;
        return { who: 'person', _id: at, name: person.name, named: person.named, ignored: person.ignored };
    }

    /**
     * A kept phrase's voiceprint (Find matches, docs/scribe.md): the one kept beside its recording when it was heard, or,
     * for an older recording, made from its speech now and kept. Null without the model, the recording, or enough speech.
     */
    public async printOf(recording: Id): Promise<Float32Array | null> {
        const file = path.join(this.dictationDir, `${recording}.f32`);
        try {
            const bytes = await fs.readFile(file);
            return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
        } catch {
            // Not kept: made now.
        }
        const prints = await this.prints();
        if (!prints) return null;
        let speech: Int16Array;
        try {
            speech = (await this.speechOf(await this.recording(recording))).speech;
        } catch {
            return null;
        }
        const print = await prints.of(speech);
        if (print) await fs.writeFile(file, Buffer.from(print.buffer, print.byteOffset, print.byteLength)).catch(() => undefined);
        return print;
    }

    /** How close a voiceprint is to a person's voice (whom they are now, merges followed); null when it has no clips. */
    public matchScore(id: Id, print: Float32Array): number | null {
        const root = this.root(id);
        return root === null ? null : this.score(root, print);
    }

    /** The voice match threshold now (`listen.speakerThreshold`). */
    public speakerThreshold(): number {
        return this.threshold();
    }

    /** People's merges, deletions, names and ignoring, read again from the database after a change. */
    private async refresh(): Promise<void> {
        this.state = new Map(
            (await this.db.ai.person.findAll()).map((person) => [
                person._id,
                { mergedInto: person.mergedInto, deleted: person.deletedAt !== null, name: person.name, named: person.named, ignored: person.ignoredAt !== null }
            ])
        );
    }

    /** The libraries of a voice: its own clips, and those of each person merged into it (each kept apart: a voice of its own). */
    private voices(who: 'owner' | Id): Map<Id, Float32Array>[] {
        const found: Map<Id, Float32Array>[] = [];
        for (const [key, library] of this.libraries) if (library.size && (key === who || (key !== 'owner' && this.root(key) === who))) found.push(library);
        return found;
    }

    /**
     * How close a voice is: the mean of the three closest clips of a library (v1's rule: robust to one odd clip), the best of
     * its libraries (a person merged into it keeps their own); null when it has no clips.
     */
    private score(who: 'owner' | Id, print: Float32Array): number | null {
        let best: number | null = null;
        for (const library of this.voices(who)) {
            const top = [...library.values()]
                .map((clip) => cosine(clip, print))
                .sort((a, b) => b - a)
                .slice(0, 3);
            const score = top.reduce((sum, value) => sum + value, 0) / top.length;
            if (best === null || score > best) best = score;
        }
        return best;
    }

    /** The person (not merged into anyone) whose clips are closest. */
    private bestPerson(print: Float32Array): { id: Id; score: number } | null {
        let best: { id: Id; score: number } | null = null;
        const roots = new Set([...this.libraries.keys()].map((key) => (key === 'owner' ? null : this.root(key))));
        for (const who of roots) {
            if (who === null || who === 'owner') continue;
            const score = this.score(who, print);
            if (score !== null && (!best || score > best.score)) best = { id: who, score };
        }
        return best;
    }

    /** Keeps speech as a clip of a voice: its WAV and voiceprint as files, its record in the database. */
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
        return (await this.db.ai.person.findAll()).find((person) => !person.deletedAt && person.mergedInto === null && person.name.toLowerCase() === wanted) ?? null;
    }

    /** A phrase heard, with the name of who said it now (whom they were merged into, if they were). */
    private phrase(item: Heard, people: Person[]): HeardPhrase {
        const root = item.person === null ? null : this.root(item.person);
        if (root === 'owner') return { recording: item.recording, text: item.text, at: item.at, who: 'owner', name: null };
        const person = root === null ? undefined : people.find((candidate) => candidate._id === root);
        return { recording: item.recording, text: item.text, at: item.at, who: item.who, name: person?.name ?? null };
    }

    /** When a person's voice (or one merged into them) was last heard, in the phrases kept in mind. */
    private lastHeard(id: Id): Date | null {
        for (let index = this.recent.length - 1; index >= 0; index--) {
            const item = this.recent[index]!;
            if (item.person !== null && (item.person === id || this.root(item.person) === id)) return item.at;
        }
        return null;
    }

    /** A voice heard that matched nobody: a new person, "Speaker N" (a number never given before), with the phrase as their first clip. */
    private async newSpeaker(pcm: Int16Array, speechMs: number, print: Float32Array, phrase: { recording: Id; text: string }): Promise<Person | null> {
        const prints = await this.prints();
        const clip = pcm.slice(0, CLIP_MAX_SECONDS * VOICEPRINT_RATE);
        const clipPrint = clip.length === pcm.length ? print : await prints?.of(clip);
        if (!clipPrint) return null;
        const people = await this.db.ai.person.findAll();
        const taken = new Set(people.filter((person) => !person.deletedAt).map((person) => person.name.toLowerCase()));
        let number = people.reduce((max, person) => Math.max(max, person.number ?? 0), 0) + 1;
        while (taken.has(`speaker ${number}`)) number++;
        const now = new Date();
        const person: Person = { ...blank(`Speaker ${number}`, now, 'jarvis'), _id: generateId(), number, named: false };
        await this.db.ai.person.insertOne(person);
        await this.refresh();
        await this.keep(person._id, clip, Math.min(CLIP_MAX_SECONDS, speechMs / 1000), clipPrint, null, { text: phrase.text, device: null, recording: phrase.recording });
        this.logger.info({ person: person._id, number }, 'A new voice was heard: a new speaker.');
        this.onChange();
        return person;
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
