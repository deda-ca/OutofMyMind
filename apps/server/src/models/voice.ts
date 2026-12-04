import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import type { Database } from '../db/index.ts';
import { AppError, StatusCode, type Logger } from '../utility/index.ts';
import { changeTempo, parseWav, wavHeader, type PcmAudio } from '../utility/speech.ts';
import { VOICE_AUDIO_MAX } from '../types/index.ts';
import type { VoiceChoice, VoiceChoiceUpdate, VoiceCreate, VoiceInfo, VoiceListView, VoiceSample, VoiceSpeak, VoiceSpoken, VoiceUpdate, VoiceWait } from '../types/index.ts';

/** A voice's recording and transcript, in its folder. */
const AUDIO_FILE = 'reference.wav';
const TRANSCRIPT_FILE = 'transcript.txt';

/** How long trying a voice may take. */
const TRY_TIMEOUT_MS = 60_000;

/** The speech cache's folder in the library: a dot folder, so it is never taken for a voice. */
const CACHE_DIR = '.cache';

/** What the voice model needs from the engines. */
export interface VoiceEngines {
    /** The default speech model (`ai.voice.tts`) and speech-to-text model (`ai.voice.stt`). */
    voice(): { tts: string | null; stt: string | null };
    /** When the waiting lines are said (`ai.voice.wait`), as the config file says now. */
    voiceWait(): VoiceWait;
    speak(text: string, signal: AbortSignal, options: { model?: string | null; voice?: VoiceSample | null }): Promise<PcmAudio>;
    /** Why a model reference can't be used now; null when its engine can answer. */
    problem(ref: string): AppError | null;
}

/** What the voice model receives. */
export interface VoiceContext {
    logger: Logger;
    db: Database;
    /** The library: a folder per voice. */
    dir: string;
    engines: VoiceEngines;
}

/**
 * The voices Jarvis speaks with (docs/voices.md): a library in the data folder, a folder per voice holding the recording
 * (`reference.wav`) and what it says (`transcript.txt`), so a voice can also be added by copying one in. The speech model
 * and voice chosen are kept in the database. Every sentence Jarvis speaks goes through `speak`, which sends the chosen
 * voice with it, so any engine that clones a voice (llama.cpp, audio.cpp) can say it.
 */
export class VoiceModel {
    private readonly logger: Logger;
    private readonly db: Database;
    private readonly dir: string;
    private readonly engines: VoiceEngines;
    /** The recordings read, by name, with the time their files changed, so each sentence doesn't read them again. */
    private readonly samples = new Map<string, { changed: number; sample: VoiceSample }>();
    /** What `prepare` is saying ahead: aborted when the voice or the model changes (the cache is emptied then). */
    private preparing: AbortController | null = null;
    /** The texts waiting to be said ahead, in order. */
    private readonly toPrepare: string[] = [];

    constructor(ctx: VoiceContext) {
        this.logger = ctx.logger;
        this.db = ctx.db;
        this.dir = ctx.dir;
        this.engines = ctx.engines;
    }

    /** Called when the server starts: makes the library's folder. */
    public async start(): Promise<void> {
        await fs.mkdir(this.dir, { recursive: true });
        this.logger.debug({ dir: this.dir }, 'Voice model started.');
    }

    public stop(): void {
        this.preparing?.abort();
        this.toPrepare.length = 0;
        this.samples.clear();
    }

    /** The library, by name, and the speech model and voice chosen. */
    public async list(): Promise<VoiceListView> {
        const choice = await this.db.ai.voiceChoice.get();
        const voices: VoiceInfo[] = [];
        for (const name of await this.names()) {
            const info = await this.info(name);
            if (info) voices.push(info);
        }
        const defaults = this.engines.voice();
        return {
            dir: this.dir,
            voices,
            model: choice.model,
            defaultModel: defaults.tts,
            voice: choice.voice,
            speed: choice.speed,
            stt: choice.stt,
            sttDefault: defaults.stt,
            wait: this.engines.voiceWait()
        };
    }

    /** Adds a voice: its recording (a 16-bit PCM WAV, base64) and transcript. `409 nameTaken`, `413 tooLarge`, `422 badAudio`. */
    public async add(input: VoiceCreate): Promise<void> {
        if ((await this.find(input.name)) !== null) throw new AppError(StatusCode.Conflict, 'api.voice.nameTaken', { params: { name: input.name } });
        const wav = this.checkWav(input.audio);
        // Written beside it, then renamed: a half-written voice never shows in the list.
        const folder = path.join(this.dir, input.name);
        const temporary = path.join(this.dir, `.adding-${process.pid}-${Date.now()}`);
        await fs.mkdir(temporary, { recursive: true });
        try {
            await fs.writeFile(path.join(temporary, AUDIO_FILE), wav);
            await fs.writeFile(path.join(temporary, TRANSCRIPT_FILE), `${input.transcript}\n`);
            await fs.rename(temporary, folder);
        } catch (error) {
            await fs.rm(temporary, { recursive: true, force: true });
            throw error;
        }
        this.logger.info({ voice: input.name, bytes: wav.length }, 'Voice added.');
    }

    /** Changes a voice's transcript and/or recording; its name stays. `404 notFound`, `413 tooLarge`, `422 badAudio`. */
    public async update(name: string, input: VoiceUpdate): Promise<void> {
        const found = await this.require(name);
        const folder = path.join(this.dir, found);
        const wav = input.audio === undefined ? null : this.checkWav(input.audio);
        if (wav) await fs.writeFile(path.join(folder, AUDIO_FILE), wav);
        if (input.transcript !== undefined) await fs.writeFile(path.join(folder, TRANSCRIPT_FILE), `${input.transcript}\n`);
        this.samples.delete(found);
        if ((await this.db.ai.voiceChoice.get()).voice === found) await this.clearCache();
        this.logger.info({ voice: found, audio: wav !== null, transcript: input.transcript !== undefined }, 'Voice updated.');
    }

    /** Deletes a voice. When it was the one chosen, none is chosen any more. `404 notFound`. */
    public async delete(name: string): Promise<void> {
        const found = await this.require(name);
        await fs.rm(path.join(this.dir, found), { recursive: true, force: true });
        this.samples.delete(found);
        const choice = await this.db.ai.voiceChoice.get();
        if (choice.voice === found) {
            await this.db.ai.voiceChoice.set({ ...choice, voice: null });
            await this.clearCache();
        }
        this.logger.info({ voice: found }, 'Voice deleted.');
    }

    /** A voice's recording, as it is. `404 notFound`. */
    public async audio(name: string): Promise<Buffer> {
        return (await this.sample(await this.require(name))).wav;
    }

    /**
     * Chooses the speech model, the voice (null: back to the default), the speed, or the speech-to-text model. A voice must
     * be in the library: `404 notFound`.
     */
    public async choose(update: VoiceChoiceUpdate): Promise<void> {
        const choice = await this.db.ai.voiceChoice.get();
        const next: VoiceChoice = { ...choice };
        if (update.model !== undefined) next.model = update.model;
        if (update.speed !== undefined) next.speed = update.speed;
        if (update.stt !== undefined) next.stt = update.stt;
        if (update.voice !== undefined) next.voice = update.voice === null ? null : await this.require(update.voice);
        await this.db.ai.voiceChoice.set(next);
        // What was said ahead was said with the old voice or model: it goes (the speed is applied as it is played).
        if (next.voice !== choice.voice || next.model !== choice.model) await this.clearCache();
    }

    /**
     * A sentence said with the chosen model and voice, at the chosen speed: what a spoken reply calls for each sentence.
     * The speed is Jarvis's own time-stretch (`changeTempo`), so it works with any model, whether or not it has a speed.
     */
    /** The speech-to-text model to listen with (docs/dictation.md): the one chosen, else `ai.voice.stt`; null when there is none. */
    public async listener(): Promise<string | null> {
        return (await this.db.ai.voiceChoice.get()).stt ?? this.engines.voice().stt;
    }

    /**
     * Why Jarvis can't listen or speak now, checked when it wakes (docs/android.md, Problems): the speech-to-text model or the
     * speech model missing, or its engine off, starting or not running. Null when both can be used.
     */
    public async problem(): Promise<AppError | null> {
        const choice = await this.db.ai.voiceChoice.get();
        const defaults = this.engines.voice();
        const stt = choice.stt ?? defaults.stt;
        const tts = choice.model ?? defaults.tts;
        if (!stt) return new AppError(StatusCode.Conflict, 'api.dictation.noModel');
        if (!tts) return new AppError(StatusCode.Conflict, 'api.engine.noVoice');
        return this.engines.problem(stt) ?? this.engines.problem(tts);
    }

    public async speak(text: string, signal: AbortSignal): Promise<PcmAudio> {
        const choice = await this.db.ai.voiceChoice.get();
        const voice = choice.voice === null ? null : await this.sample(await this.require(choice.voice));
        return changeTempo(await this.engines.speak(text, signal, { model: choice.model, voice }), choice.speed);
    }

    /**
     * A few words said with a voice (absent: the chosen one; null: none from the library), the chosen model and speed: to
     * try a voice, or a sentence read aloud (docs/read-aloud.md). Aborting `signal` (the client went) stops it.
     */
    public async try(input: VoiceSpeak, signal?: AbortSignal): Promise<VoiceSpoken> {
        const choice = await this.db.ai.voiceChoice.get();
        const timeout = signal ? AbortSignal.any([signal, AbortSignal.timeout(TRY_TIMEOUT_MS)]) : AbortSignal.timeout(TRY_TIMEOUT_MS);
        const said =
            input.cache && input.voice === undefined
                ? await this.cached(input.text, timeout)
                : await this.say(input.text, input.voice === undefined ? choice.voice : input.voice, choice.model, timeout);
        const audio = changeTempo(said, choice.speed);
        return { rate: audio.rate, channels: audio.channels, pcm: audio.pcm.toString('base64') };
    }

    /**
     * A few words said with the chosen voice, model and speed, as PCM: what Jarvis says on a device (docs/android.md),
     * "Okay.", a question, an apology. `cache`: from the speech cache, else said and kept there (the same few words often).
     */
    public async words(text: string, signal: AbortSignal, cache: boolean): Promise<PcmAudio> {
        const choice = await this.db.ai.voiceChoice.get();
        const said = cache ? await this.cached(text, signal) : await this.say(text, choice.voice, choice.model, signal);
        return changeTempo(said, choice.speed);
    }

    /**
     * Says texts ahead into the speech cache, with the chosen voice and model, one after another in the background (docs/voices.md,
     * The speech cache): the waiting lines, so they play at once. Texts already kept or waiting are skipped. Returns how many were added.
     */
    public prepare(texts: string[]): number {
        const waiting = new Set(this.toPrepare);
        const fresh = [...new Set(texts)].filter((text) => !waiting.has(text));
        this.toPrepare.push(...fresh);
        if (!this.preparing && this.toPrepare.length) void this.prepareAll();
        return fresh.length;
    }

    // Internals.

    /** Says the texts waiting, one at a time, until none is left or it is aborted. A text that fails is skipped (and logged). */
    private async prepareAll(): Promise<void> {
        const controller = new AbortController();
        this.preparing = controller;
        let said = 0;
        try {
            while (this.toPrepare.length && !controller.signal.aborted) {
                const text = this.toPrepare.shift()!;
                try {
                    if (await this.cached(text, AbortSignal.any([controller.signal, AbortSignal.timeout(TRY_TIMEOUT_MS)]), true)) said++;
                } catch (error) {
                    if (controller.signal.aborted) break;
                    this.logger.warn({ text, err: error }, 'A text could not be said ahead.');
                }
            }
        } finally {
            if (this.preparing === controller) this.preparing = null;
            if (said) this.logger.info({ said }, 'Texts said ahead into the speech cache.');
        }
    }

    /** Some text said with a voice (null: the engine's own) and model, at the model's own speed. */
    private async say(text: string, name: string | null, model: string | null, signal: AbortSignal): Promise<PcmAudio> {
        const voice = name === null ? null : await this.sample(await this.require(name));
        return this.engines.speak(text, signal, { model, voice });
    }

    /**
     * Some text with the chosen voice and model, from the speech cache, else said and kept there (as a WAV, at the model's
     * own speed). The key is the model, the voice (and when its files changed) and the text. `ahead`: only fill the cache,
     * returning null when it was there already.
     */
    private async cached(text: string, signal: AbortSignal): Promise<PcmAudio>;
    private async cached(text: string, signal: AbortSignal, ahead: true): Promise<PcmAudio | null>;
    private async cached(text: string, signal: AbortSignal, ahead = false): Promise<PcmAudio | null> {
        const choice = await this.db.ai.voiceChoice.get();
        const model = choice.model ?? this.engines.voice().tts;
        const changed = choice.voice === null ? 0 : (await this.sample(await this.require(choice.voice)), this.samples.get(choice.voice)?.changed ?? 0);
        const key = crypto
            .createHash('sha256')
            .update(JSON.stringify([model, choice.voice, changed, text]))
            .digest('hex');
        const file = path.join(this.dir, CACHE_DIR, `${key}.wav`);
        try {
            const wav = await fs.readFile(file);
            return ahead ? null : parseWav(wav);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.logger.warn({ file, err: error }, 'A kept sentence could not be read; it is said again.');
        }
        const audio = await this.say(text, choice.voice, choice.model, signal);
        try {
            await fs.mkdir(path.dirname(file), { recursive: true });
            // Written beside it, then renamed: a half-written file is never played.
            const temporary = `${file}.${process.pid}.tmp`;
            await fs.writeFile(temporary, Buffer.concat([wavHeader(audio.pcm.length, audio.rate, audio.channels), audio.pcm]));
            await fs.rename(temporary, file);
        } catch (error) {
            this.logger.warn({ file, err: error }, 'A sentence could not be kept in the speech cache.');
        }
        return audio;
    }

    /** Empties the speech cache, and stops saying texts ahead: the voice or the model changed. */
    private async clearCache(): Promise<void> {
        this.preparing?.abort();
        this.toPrepare.length = 0;
        await fs.rm(path.join(this.dir, CACHE_DIR), { recursive: true, force: true });
        this.logger.info('The speech cache was emptied: the voice or the speech model changed.');
    }

    /** The recording from base64, checked: up to 5 MB and a 16-bit PCM WAV with sound. */
    private checkWav(base64: string): Buffer {
        const wav = Buffer.from(base64, 'base64');
        if (wav.length > VOICE_AUDIO_MAX) throw new AppError(StatusCode.PayloadTooLarge, 'api.voice.tooLarge', { params: { size: String(VOICE_AUDIO_MAX / 1024 / 1024) } });
        try {
            const audio = parseWav(wav);
            if (audio.pcm.length === 0) throw new Error('The WAV has no sound.');
        } catch (error) {
            throw new AppError(StatusCode.UnprocessableEntity, 'api.voice.badAudio', { params: { reason: (error as Error).message } });
        }
        return wav;
    }

    /** The voice folders' names, sorted. A folder without both files isn't a voice. */
    private async names(): Promise<string[]> {
        let entries: import('node:fs').Dirent[];
        try {
            entries = await fs.readdir(this.dir, { withFileTypes: true });
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
            throw error;
        }
        const names: string[] = [];
        for (const entry of entries) {
            if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
            const folder = path.join(this.dir, entry.name);
            const has = await Promise.all(
                [AUDIO_FILE, TRANSCRIPT_FILE].map((file) =>
                    fs.access(path.join(folder, file)).then(
                        () => true,
                        () => false
                    )
                )
            );
            if (has.every(Boolean)) names.push(entry.name);
        }
        return names.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    }

    /** The voice of that name, whatever its case; null when there is none. */
    private async find(name: string): Promise<string | null> {
        const lower = name.trim().toLowerCase();
        return (await this.names()).find((item) => item.toLowerCase() === lower) ?? null;
    }

    private async require(name: string): Promise<string> {
        const found = await this.find(name);
        if (found === null) throw new AppError(StatusCode.NotFound, 'api.voice.notFound', { params: { name } });
        return found;
    }

    /** A voice's recording and transcript, read again only when its files change. */
    private async sample(name: string): Promise<VoiceSample> {
        const folder = path.join(this.dir, name);
        const stats = await Promise.all([AUDIO_FILE, TRANSCRIPT_FILE].map((file) => fs.stat(path.join(folder, file))));
        const changed = Math.max(...stats.map((stat) => stat.mtimeMs));
        const known = this.samples.get(name);
        if (known && known.changed === changed) return known.sample;
        const [wav, transcript] = await Promise.all([fs.readFile(path.join(folder, AUDIO_FILE)), fs.readFile(path.join(folder, TRANSCRIPT_FILE), 'utf8')]);
        const sample: VoiceSample = { name, wav, transcript: transcript.trim() };
        this.samples.set(name, { changed, sample });
        return sample;
    }

    /** What the list shows of a voice; null (and a warning) when its recording can't be read. */
    private async info(name: string): Promise<VoiceInfo | null> {
        try {
            const sample = await this.sample(name);
            const audio = parseWav(sample.wav);
            const seconds = audio.pcm.length / 2 / Math.max(1, audio.channels) / audio.rate;
            return { name, transcript: sample.transcript, bytes: sample.wav.length, seconds: Math.round(seconds * 10) / 10, rate: audio.rate, channels: audio.channels };
        } catch (error) {
            this.logger.warn({ voice: name, err: error }, 'A voice in the library could not be read; it is left out.');
            return null;
        }
    }
}
