import fs from 'node:fs/promises';
import path from 'node:path';

import type { JsonDB } from '../db/index.ts';
import { AppError, StatusCode, generateId, type Logger } from '../utility/index.ts';
import { parseWav, wavHeader, type PcmAudio } from '../utility/speech.ts';
import { Vad, VAD_FRAME } from '../utility/vad.ts';
import { Voiceprints, VOICEPRINT_RATE, cosine, toVoiceprintRate } from '../utility/voiceprint.ts';
import type { Id, PeopleView, SpeakerTag, TrainClip, TrainResult, VoiceClip } from '../types/index.ts';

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
    /** The dictations' recordings, which training clips are taken from. */
    dictationDir: string;
    voice: PersonVoice;
    /** The voice match threshold now (`listen.speakerThreshold`). */
    threshold: () => number;
    /** The voiceprint model's file (in the data folder). */
    modelFile?: string;
    /** The voiceprint model; tests give their own. Null: voices aren't told apart. */
    voiceprints?: () => Promise<{ of(pcm: Int16Array): Promise<Float32Array | null> } | null>;
    /** The voice detection, to keep a training clip's speech; tests give their own. */
    vad?: () => Promise<{ score(frame: Int16Array): Promise<number> }>;
}

/** A training clip needs this much speech. */
const MIN_TRAIN_SECONDS = 1.5;
/** A training clip must be this close to the owner's other clips: the threshold, less this (v1's). */
const TRAIN_MARGIN = 0.1;
/** Below this much speech, a phrase's voiceprint is a guess (v1's). */
export const SHORT_SPEECH_MS = 1000;
/** Speech is a frame scored at least this by the voice detection (trimming a training clip). */
const SPEECH = 0.5;
/** Kept around the speech of a training clip. */
const MARGIN_MS = 200;
/** What Jarvis says to learn its own voice: a couple of ordinary sentences. */
const JARVIS_SAMPLE = 'Here is the weather for today. It will be sunny in the morning, with a little rain this afternoon, and a cool evening.';
/** How long learning Jarvis's voice may take. */
const JARVIS_TIMEOUT_MS = 30_000;

/**
 * People (docs/hands-free.md, Who is speaking): the voices Jarvis knows, and who said a phrase. In this step: the owner,
 * trained on AI → People from dictations of sentences read aloud; and Jarvis's own voice, learned by having its speech
 * model say a sample (not stored: learned again when the voice or the model changes). A phrase is the owner's when it is
 * close enough to their clips (the mean of the three closest, v1's rule), Jarvis's own when close to its voice.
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
    /** The voiceprint model, loaded the first time it is needed (28 MB: not at every start). */
    private loading: Promise<{ of(pcm: Int16Array): Promise<Float32Array | null> } | null> | null = null;
    /** The owner's clips not removed, by id, with their voiceprints. */
    private owner = new Map<Id, Float32Array>();
    /** Jarvis's own voice, and what it was learned from; `learning` while it is. */
    private jarvis: { key: string; voice: string | null; model: string | null; print: Float32Array } | null = null;
    private learning: Promise<void> | null = null;

    constructor(ctx: PersonContext) {
        this.logger = ctx.logger;
        this.db = ctx.db;
        this.dir = ctx.dir;
        this.dictationDir = ctx.dictationDir;
        this.voice = ctx.voice;
        this.threshold = ctx.threshold;
        const modelFile = ctx.modelFile ?? '';
        this.loadVoiceprints = ctx.voiceprints ?? (() => Voiceprints.load(modelFile));
        this.modelFile = modelFile;
        this.makeVad = ctx.vad ?? (() => Vad.create());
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

    /** Called when the server starts: the owner's clips' voiceprints (the model itself loads when first needed). */
    public async start(): Promise<void> {
        await fs.mkdir(this.dir, { recursive: true });
        for (const clip of await this.db.ai.voiceClip.findAll()) {
            if (clip.deletedAt) continue;
            const print = await this.readPrint(clip._id);
            if (print) this.owner.set(clip._id, print);
        }
        this.logger.debug({ clips: this.owner.size }, 'Person model started.');
    }

    /** AI → People. */
    public async view(): Promise<PeopleView> {
        const clips = (await this.db.ai.voiceClip.findAll()).filter((clip) => clip.person === 'owner').reverse();
        return {
            enabled: (await this.prints()) !== null,
            modelFile: this.modelFile,
            threshold: this.threshold(),
            clips,
            jarvis: this.jarvis ? { voice: this.jarvis.voice, model: this.jarvis.model } : null
        };
    }

    /**
     * A training recording: the dictation of a sentence read aloud. Its speech is kept as a clip of the owner's voice when
     * it is long enough and sounds like their other clips. `404 notFound` when the dictation isn't there.
     */
    public async train(input: TrainClip): Promise<TrainResult> {
        let wav: Buffer;
        try {
            wav = await fs.readFile(path.join(this.dictationDir, `${input.dictation}.wav`));
        } catch {
            throw new AppError(StatusCode.NotFound, 'api.dictation.notFound');
        }
        const audio = parseWav(wav);
        const pcm = toVoiceprintRate(new Int16Array(audio.pcm.buffer.slice(audio.pcm.byteOffset, audio.pcm.byteOffset + audio.pcm.length)), audio.rate, audio.channels);
        const { speech, seconds } = await this.speechOf(pcm);
        const prints = await this.prints();
        if (!prints) return { kept: false, reason: 'noModel', similarity: null, seconds };
        if (seconds < MIN_TRAIN_SECONDS) return { kept: false, reason: 'tooShort', similarity: null, seconds };
        const print = await prints.of(speech);
        if (!print) return { kept: false, reason: 'tooShort', similarity: null, seconds };
        const similarity = this.ownerScore(print);
        if (similarity !== null && similarity < this.threshold() - TRAIN_MARGIN) return { kept: false, reason: 'notSame', similarity, seconds };

        const clip: VoiceClip = {
            _id: generateId(),
            person: 'owner',
            text: input.text,
            device: input.device,
            seconds: Math.round(seconds * 10) / 10,
            similarity: similarity === null ? null : Math.round(similarity * 100) / 100,
            createdAt: new Date(),
            deletedAt: null
        };
        await fs.writeFile(path.join(this.dir, `${clip._id}.wav`), Buffer.concat([wavHeader(speech.byteLength, VOICEPRINT_RATE), Buffer.from(speech.buffer, speech.byteOffset, speech.byteLength)]));
        await fs.writeFile(path.join(this.dir, `${clip._id}.f32`), Buffer.from(print.buffer, print.byteOffset, print.byteLength));
        await this.db.ai.voiceClip.insertOne(clip);
        this.owner.set(clip._id, print);
        this.logger.info({ clip: clip._id, seconds: clip.seconds, similarity: clip.similarity }, 'A clip of the owner’s voice was kept.');
        return { kept: true, clip };
    }

    /** Removes a clip: it isn't matched against, and can be restored. `404 notFound`. */
    public async remove(id: Id): Promise<void> {
        if (!(await this.db.ai.voiceClip.setDeleted(id, new Date()))) throw new AppError(StatusCode.NotFound, 'api.person.clipNotFound');
        this.owner.delete(id);
    }

    /** Restores a removed clip. `404 notFound`. */
    public async restore(id: Id): Promise<void> {
        if (!(await this.db.ai.voiceClip.setDeleted(id, null))) throw new AppError(StatusCode.NotFound, 'api.person.clipNotFound');
        const print = await this.readPrint(id);
        if (print) this.owner.set(id, print);
    }

    /** A clip's audio, as a WAV. `404 notFound`. */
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
     * Who said `pcm` (16 kHz mono 16-bit, the phrase's speech): the owner, Jarvis's own voice, someone else, or unknown (no
     * model, too short, or the owner hasn't trained: then the owner's similarity is null).
     */
    public async identify(pcm: Int16Array, speechMs: number): Promise<SpeakerTag> {
        const short = speechMs < SHORT_SPEECH_MS;
        const prints = await this.prints();
        if (!prints) return { who: 'unknown', owner: null, jarvis: null, short };
        const print = await prints.of(pcm);
        if (!print) return { who: 'unknown', owner: null, jarvis: null, short };
        const jarvisPrint = await this.jarvisPrint().catch(() => null);
        const owner = this.ownerScore(print);
        const jarvis = jarvisPrint ? cosine(print, jarvisPrint) : null;
        const threshold = this.threshold();
        const round = (value: number | null) => (value === null ? null : Math.round(value * 100) / 100);
        let who: SpeakerTag['who'];
        if (jarvis !== null && jarvis >= threshold && (owner === null || jarvis > owner)) who = 'jarvis';
        else if (owner === null) who = 'unknown';
        else who = owner >= threshold ? 'owner' : 'other';
        return { who, owner: round(owner), jarvis: round(jarvis), short };
    }

    /** The mean of the three closest owner clips (v1's rule: robust to one odd clip); null when there are none. */
    private ownerScore(print: Float32Array): number | null {
        if (this.owner.size === 0) return null;
        const scores = [...this.owner.values()].map((clip) => cosine(clip, print)).sort((a, b) => b - a);
        const top = scores.slice(0, 3);
        return top.reduce((sum, value) => sum + value, 0) / top.length;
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
        const to = Math.min(pcm.length, (last + 1) * VAD_FRAME + margin);
        return { speech: pcm.slice(from, to), seconds: (frames * VAD_FRAME) / VOICEPRINT_RATE };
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
