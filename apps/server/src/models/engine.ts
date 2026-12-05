import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';

import { PRESET_PATH_KEYS, aliasList, audioConfigText, parseAudioConfig, type PresetData, type PresetModel } from '@jarvis/shared';
import type { EngineModelsDefinition } from '@jarvis/plugin';

import { ThinkingBudgetsSchema, type AiSettings, type Config, type ThinkingBudgets } from '../config.ts';
import type { Database, JsonObject } from '../db/index.ts';
import { AudioPresets, Presets } from '../db/collections.ts';
import { AppError, StatusCode, isSameProcess, portInUse, spawnDetached, stopGroup, type Logger } from '../utility/index.ts';
import { replyFailureCause } from '../utility/engine-failure.ts';
import {
    cloudProvider,
    cloudTask,
    engineHeaders,
    audioFiles,
    effortFields,
    engineErrorText,
    parseChatChunk,
    parseContextSize,
    parseEffortLevels,
    splitModelRef,
    sseData,
    type ChatPiece,
    type ChatStats,
    type ChatToolCall,
    addToolCallDeltas,
    audioTask,
    authHeaders,
    checkAi,
    engineApis,
    engineSpec,
    engineUrls,
    loadsOnStartup,
    parseModels,
    presetBase,
    presetFiles,
    resolveAudioPaths,
    resolvePresetPaths,
    specHash,
    speechBody,
    withLoadOnStartup,
    type ReportedModel
} from '../utility/engine.ts';
import type { ProcessSpec } from '../utility/index.ts';
import { AnthropicReply, AnthropicStreamError, anthropicRequest, isAnthropicApi, refusedSetting } from '../utility/anthropic.ts';
import { ENGINE_FORM_FIELDS, cleanBlock, mergeBlock, type EngineBlock } from '../utility/engine-settings.ts';
import { ENGINE_KINDS, LLAMA_MODELS, type EngineKinds } from '../utility/engine-kinds.ts';
import type { ChatTool } from '../tools/toolset.ts';
import { debugCopy, type DebugExchange, type DebugTap } from './debug.ts';
import { parseWav, type PcmAudio } from '../utility/speech.ts';
import { audiocppLive, realtimeLive, type LiveHandlers, type LiveTranscription } from '../utility/transcription.ts';
import type {
    AudioImported,
    AudioPreset,
    AudioPresetSaved,
    AudioPresetUpdate,
    AudioPresetView,
    Effort,
    EngineEntry,
    EngineAdd,
    EngineChange,
    EngineFileIssue,
    EngineKeyState,
    EngineListView,
    EngineSaved,
    EngineSettings,
    EngineSettingsKey,
    EngineSettingsView,
    EngineTest,
    EngineTestResult,
    EngineLogView,
    EngineModelInfo,
    EngineRun,
    EngineStatus,
    EngineView,
    GatewayView,
    LlamaModelToggled,
    LlamaPreset,
    LlamaPresetImported,
    EngineKindView,
    LlamaPresetSaved,
    LlamaPresetUpdate,
    LlamaPresetView,
    VoiceSample,
    VoiceWait
} from '../types/index.ts';
import { AudioPresetUpdateSchema, DICTATION_SAMPLE_RATE, LlamaPresetUpdateSchema } from '../types/index.ts';

/** How often the engines are checked: a starting one's health, a running one's process. */
const TICK_MS = 1000;
/** How long a health check or a model list may take. */
const PROBE_TIMEOUT_MS = 2000;
/** How long a running engine's model list is kept before it is asked again. */
const MODELS_TTL_MS = 10_000;
/** How long an unmanaged engine's health is kept before it is checked again. */
const PROBE_TTL_MS = 5000;
/** The first read of a log: its end, this much. */
const LOG_TAIL_BYTES = 64 * 1024;
/** The most of a log one read returns. */
const LOG_CHUNK_BYTES = 256 * 1024;
/** How long a reply may go without a word before it is given up: a first load or a model swap can take minutes. */
const CHAT_IDLE_MS = 10 * 60_000;
/** A cloud engine (docs/engines.md, Cloud engines) is asked whether it answers at most this often while the engines are listed… */
const CLOUD_PROBE_TTL_MS = 60_000;
/** …and its model list is kept this long. */
const CLOUD_MODELS_TTL_MS = 5 * 60_000;
/** How long Test, or a cloud engine's model list, may take. */
const CLOUD_TIMEOUT_MS = 15_000;

/** A part of a message with images in it (OpenAI's content parts): text, or an image as a data URL. */
export type ChatContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

/**
 * A message as a chat model reads it (OpenAI's chat completions): text, or parts when it carries images. An assistant's
 * may carry the tools it called (`tool_calls`, its content then null when it said nothing), and a `tool` message is a
 * call's result (docs/tools.md). Within a reply, an assistant's message that called tools carries what the model thought
 * before the calls (`reasoning_content`): models that think between calls expect it back (docs/conversations.md, Thinking).
 */
export interface ChatMessage {
    role: 'system' | 'user' | 'assistant' | 'tool';
    content: string | ChatContentPart[] | null;
    reasoning_content?: string;
    tool_calls?: ChatToolCall[];
    tool_call_id?: string;
    /** On an `anthropic` engine, an assistant's turn as Anthropic sent it (its thinking with its signature), given back as it was. Never sent to other engines. */
    replay?: Record<string, unknown>[];
}

/**
 * The engines' API keys kept in the Vault (docs/engines.md, Keys in the Vault), by name. `get` throws while the Vault is
 * locked (`locked()` says so first).
 */
export interface EngineKeys {
    locked(): boolean;
    has(name: string): Promise<boolean>;
    get(name: string): Promise<string | null>;
    set(name: string, value: string): Promise<void>;
    remove(name: string): Promise<void>;
}

/** The engines as AI → Engines writes them: settings records (docs/settings.md), checked with the rest of `ai` first. */
export interface EngineSettingsStore {
    /** The engines as written, in their order. */
    engines(): JsonObject[];
    /** Sets one (`null`: removes it); `422 invalidKey` when the settings would be invalid. Resolves once the engines have it. */
    setEngine(id: string, entry: JsonObject | null, invalidKey: string): Promise<void>;
}

/** The `ai` settings the engine model uses. */
export type EngineAiSettings = Pick<AiSettings, 'voice' | 'engines' | 'defaultModel'> & { stopOnExit?: boolean | undefined; thinkingBudgets?: ThinkingBudgets };

/**
 * What a chat request may add: the tools the model may call, and whether it may call them now (`none`: words only); and
 * how hard it thinks and its temperature (docs/effort-and-sampling.md), absent to leave them to the engine.
 */
export interface ChatOptions {
    tools?: ChatTool[];
    toolChoice?: 'auto' | 'none';
    effort?: Effort;
    temperature?: number;
}

/** What the engine model receives. */
export interface EngineContext {
    /**
     * The engines' folders, and the `ai` settings to start with (the settings model gives them again with `applySettings`
     * once they are read, and on each change). Without thinking budgets (tests): the defaults.
     */
    config: Config['ai'] & EngineAiSettings;
    db: Database;
    logger: Logger;
    /** The environment the engines' processes start with. */
    env?: NodeJS.ProcessEnv;
    /** How long stopping waits after SIGTERM before SIGKILL. Tests shorten it. */
    stopGraceMs?: number;
    /** How long a reply may go without a word. Tests shorten it. */
    chatIdleMs?: number;
    /** System → Debug (docs/debug.md): each reply's request and answer, to the Debug pages listening. */
    debug?: DebugTap;
    /** The engines' API keys in the Vault. Absent (tests): an engine naming one has none. */
    keys?: EngineKeys;
    /** The settings, for AI → Engines to add, change and delete engines. Absent (tests): those answer `api.settings.none`. */
    settings?: EngineSettingsStore;
    /** The engine kinds, the core's and the plugins' (docs/engine-plugins.md). Absent: this Jarvis's. */
    kinds?: EngineKinds;
}

/** What Jarvis knows about one engine while it runs. */
interface Runtime {
    status: EngineStatus;
    pid: number | null;
    startTime: string | null;
    startedAt: Date | null;
    /** The spec hash it was started with. */
    spec: string | null;
    /** The child, when this Jarvis started it. */
    child: ChildProcess | null;
    exitCode: number | null;
    error: string | null;
    /** When a start gives up waiting for its health check. */
    deadline: number;
    models: ReportedModel[] | null;
    modelsAt: number;
    /** The last health check of an engine Jarvis doesn't have running (unmanaged, or stopped). */
    probedAt: number;
    /** A stopped engine whose URL answers anyway: a copy started outside Jarvis. */
    elsewhere: boolean;
    /** A cloud engine's key, when it was last looked at: in the Vault, or missing. */
    key: EngineKeyState | null;
}

function newRuntime(): Runtime {
    return {
        status: 'stopped',
        pid: null,
        startTime: null,
        startedAt: null,
        spec: null,
        child: null,
        exitCode: null,
        error: null,
        deadline: 0,
        models: null,
        modelsAt: 0,
        probedAt: 0,
        elsewhere: false,
        key: null
    };
}

/**
 * The AI engines (docs/engines.md): the engines in the config file, starting and stopping them, their status, models and logs.
 *
 * Engines outlive Jarvis: each is spawned detached with its output to a log file, and recorded in the database, so a
 * later Jarvis (after a restart or a crash) takes it back. Stopping Jarvis stops them only when `stopOnExit` is on.
 */
export class EngineModel {
    private readonly config: Config['ai'];
    private stopOnExit: boolean;
    private readonly db: Database;
    private readonly logger: Logger;
    private readonly env: NodeJS.ProcessEnv;
    private readonly stopGraceMs: number;
    private readonly chatIdleMs: number;
    private readonly debug: DebugTap | null;
    private readonly keys: EngineKeys | null;
    private readonly settings: EngineSettingsStore | null;
    private readonly kinds: EngineKinds;
    /** The plugins that are on (`applyPlugins`); null until told: every plugin's kind is taken as on. */
    private pluginsOn: ReadonlySet<string> | null = null;
    /** Whether `start()` ran: settings given before it are only kept. */
    private started = false;
    /** One reload at a time: a change to the settings and Reload both apply them. */
    private reloading: Promise<unknown> = Promise.resolve();
    /** What llama.cpp says about each model (`/props`), by reference: its context size and its effort levels, and when it was asked. */
    private readonly modelProps = new Map<string, { size: number | null; levels: string[]; at: number }>();
    /** The engines, the default model, the voice models and the thinking budgets: as the settings say now. */
    private ai: Pick<AiSettings, 'defaultModel' | 'voice' | 'engines' | 'thinkingBudgets'>;
    private issues: EngineFileIssue[];
    private readonly runtimes = new Map<string, Runtime>();
    /** The llama.cpp presets, by engine, as in the database. */
    private readonly presets = new Map<string, LlamaPreset>();
    /** The audio.cpp models, by engine, as in the database. */
    private readonly audioPresets = new Map<string, AudioPreset>();
    private timer: ReturnType<typeof setInterval> | null = null;
    private ticking = false;
    /** The gateway while it listens: set by the gateway model. The engines' URLs go through it then. */
    public gateway: GatewayView | null = null;

    constructor(ctx: EngineContext) {
        this.config = { logDir: ctx.config.logDir, presetDir: ctx.config.presetDir };
        this.stopOnExit = ctx.config.stopOnExit ?? false;
        this.ai = {
            defaultModel: ctx.config.defaultModel,
            voice: { ...ctx.config.voice },
            engines: [...ctx.config.engines],
            thinkingBudgets: { ...(ctx.config.thinkingBudgets ?? ThinkingBudgetsSchema.parse({})) }
        };
        this.issues = checkAi(this.ai);
        this.db = ctx.db;
        this.logger = ctx.logger;
        this.env = ctx.env ?? process.env;
        this.stopGraceMs = ctx.stopGraceMs ?? 10_000;
        this.chatIdleMs = ctx.chatIdleMs ?? CHAT_IDLE_MS;
        this.debug = ctx.debug ?? null;
        this.keys = ctx.keys ?? null;
        this.settings = ctx.settings ?? null;
        this.kinds = ctx.kinds ?? ENGINE_KINDS;
        // An undo, a redo or a version put back changes presets this model didn't save (docs/undo.md, When an undo changes
        // what a model holds): they are read again, and the files of those that changed written.
        this.db.change.follow([Presets.name, AudioPresets.name], () => this.reloadPresets());
    }

    /** Reads every engine's preset again, and writes the file of each that changed (a running engine says Restart, as after a save). */
    private async reloadPresets(): Promise<void> {
        for (const engine of this.ai.engines) {
            if (!engine.preset) continue;
            const audio = engine.kind === 'audiocpp';
            const stored = audio ? await this.db.ai.audioPreset.findOne(engine.id) : await this.db.ai.preset.findOne(engine.id);
            const held = audio ? this.audioPresets.get(engine.id) : this.presets.get(engine.id);
            if (JSON.stringify(stored ?? null) === JSON.stringify(held ?? null)) continue;
            if (audio) {
                if (stored) this.audioPresets.set(engine.id, stored as AudioPreset);
                else this.audioPresets.delete(engine.id);
            } else if (stored) this.presets.set(engine.id, stored as LlamaPreset);
            else this.presets.delete(engine.id);
            await this.writePreset(engine, this.presetText(engine));
            const runtime = this.runtimes.get(engine.id);
            if (runtime) runtime.modelsAt = 0;
            this.logger.info({ engine: engine.id }, 'A preset changed by an undo was read again.');
        }
    }

    /** Takes back the engines a previous Jarvis started, starts the `autoStart` ones, and starts watching them. */
    public async start(): Promise<void> {
        this.started = true;
        for (const issue of this.issues) this.logger.warn({ ...issue }, 'Engine settings warning.');
        await this.loadPresets();
        await this.claimRuns();
        for (const engine of this.ai.engines) {
            if (!this.usable(engine) || !engine.autoStart || !engine.command || this.isUp(engine.id)) continue;
            await this.startEngine(engine.id).catch((error: unknown) => this.logger.warn({ engine: engine.id, err: error }, 'An autoStart engine did not start.'));
        }
        this.timer = setInterval(() => void this.tick(), TICK_MS);
        this.timer.unref();
        this.logger.debug({ engines: this.ai.engines.length }, 'Engine model started.');
    }

    /** Stops watching. Stops the running engines too when `stopOnExit` is on; otherwise they keep running for the next start. */
    public async stop(): Promise<void> {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
        if (!this.stopOnExit) return;
        const running = [...this.runtimes.entries()].filter(([, runtime]) => runtime.pid !== null && (runtime.status === 'starting' || runtime.status === 'running'));
        await Promise.all(running.map(([id]) => this.stopEngine(id).catch((error: unknown) => this.logger.warn({ engine: id, err: error }, 'An engine did not stop.'))));
    }

    /** Every engine, with its status and models. Running engines are asked for their models when the last answer is old. */
    public async list(): Promise<EngineListView> {
        await Promise.all(
            this.ai.engines.map(async (engine) => {
                this.runtime(engine.id).key = await this.keyState(engine);
                await this.refresh(engine);
            })
        );
        return {
            issues: this.issues.map((issue) => ({ ...issue })),
            defaultModel: this.ai.defaultModel ?? null,
            voice: this.voice(),
            gateway: this.gateway ? { ...this.gateway } : null,
            engines: this.ai.engines.map((engine) => this.view(engine))
        };
    }

    /** The engines running or starting under Jarvis, with their process ids (Maintenance → Memory). */
    public processes(): { id: string; name: string; pid: number }[] {
        return this.ai.engines.flatMap((engine) => {
            const runtime = this.runtimes.get(engine.id);
            const up = runtime?.pid != null && (runtime.status === 'starting' || runtime.status === 'running');
            return up ? [{ id: engine.id, name: engine.name, pid: runtime.pid! }] : [];
        });
    }

    /**
     * The `ai` settings changed (docs/settings.md), or were read at start: the engines, the default model, the voice and
     * the thinking budgets as they say now. Once started, an engine removed or turned off is stopped. Returns the warnings.
     */
    public applySettings(ai: EngineAiSettings): Promise<EngineFileIssue[]> {
        if (ai.stopOnExit !== undefined) this.stopOnExit = ai.stopOnExit;
        this.ai = { defaultModel: ai.defaultModel, voice: { ...ai.voice }, engines: [...ai.engines], thinkingBudgets: { ...(ai.thinkingBudgets ?? ThinkingBudgetsSchema.parse({})) } };
        this.issues = checkAi(this.ai);
        if (!this.started) return Promise.resolve(this.issues.map((issue) => ({ ...issue })));
        for (const issue of this.issues) this.logger.warn({ ...issue }, 'Engine settings warning.');
        return this.reload();
    }

    /**
     * The plugins that are on changed (docs/engine-plugins.md), or were read at start: an engine whose kind a plugin
     * brings is used only while that plugin is on. Once started, one whose plugin was turned off is stopped.
     */
    public applyPlugins(on: ReadonlySet<string>): Promise<EngineFileIssue[]> {
        this.pluginsOn = new Set(on);
        if (!this.started) return Promise.resolve(this.issues.map((issue) => ({ ...issue })));
        return this.reload();
    }

    /**
     * Applies the engines as the settings say (Reload on AI → Engines, and each change): an engine no longer there, or
     * turned off, is stopped; the presets are read again, and runs of engines now known are taken back.
     */
    public reload(): Promise<EngineFileIssue[]> {
        const next = this.reloading.then(
            () => this.reloadNow(),
            () => this.reloadNow()
        );
        this.reloading = next.catch(() => undefined);
        return next;
    }

    private async reloadNow(): Promise<EngineFileIssue[]> {
        const now = new Set(this.ai.engines.map((engine) => engine.id));
        for (const id of [...this.runtimes.keys()]) {
            if (now.has(id)) continue;
            const runtime = this.runtimes.get(id);
            if (runtime?.pid != null && (runtime.status === 'starting' || runtime.status === 'running')) {
                this.logger.info({ engine: id }, 'The engine was removed from the settings; stopping it.');
                await this.stopRuntime(id, runtime);
            }
            this.runtimes.delete(id);
        }
        // An engine turned off while it runs is stopped, as one removed is (docs/engines.md, Turning an engine off); so is
        // one whose kind's plugin was turned off (docs/engine-plugins.md).
        for (const engine of this.ai.engines) {
            if (this.usable(engine)) continue;
            const runtime = this.runtimes.get(engine.id);
            if (runtime?.pid != null && (runtime.status === 'starting' || runtime.status === 'running')) {
                this.logger.info({ engine: engine.id }, engine.enabled ? 'The plugin of its kind was turned off; stopping the engine.' : 'The engine was disabled; stopping it.');
                await this.stopRuntime(engine.id, runtime);
            }
        }
        await this.loadPresets();
        await this.claimRuns();
        this.logger.info({ engines: this.ai.engines.length, issues: this.issues.length }, 'Engine settings reloaded.');
        return this.issues.map((issue) => ({ ...issue }));
    }

    /** Starts an engine. Returns once its process is running; it is `starting` until its health check answers. */
    public async startEngine(id: string): Promise<void> {
        const engine = this.entry(id);
        this.mustBeUsable(engine);
        if (!engine.command) throw new AppError(StatusCode.Conflict, 'api.engine.unmanaged', { params: { name: engine.name } });
        const runtime = this.runtime(id);
        if (runtime.status === 'starting' || runtime.status === 'running' || runtime.status === 'stopping') {
            throw new AppError(StatusCode.Conflict, 'api.engine.alreadyRunning', { params: { name: engine.name } });
        }
        if (await portInUse(engine.url)) throw new AppError(StatusCode.Conflict, 'api.engine.portInUse', { params: { name: engine.name, url: engine.url } });

        const { spec, text } = this.runSpec(engine);
        if (engine.preset) {
            // A model file (or a file setting) that isn't there would fail to load: say which, before starting.
            const missing = this.missingFiles(engine).filter((ref) => ref.used);
            if (missing.length > 0) {
                const files = missing.map((ref) => `${ref.model ?? 'shared'}: ${ref.file}`).join('; ');
                throw new AppError(StatusCode.UnprocessableEntity, 'api.engine.missingFiles', { params: { name: engine.name, files } });
            }
            // The engine reads its file when it starts: write it as it is now.
            await this.writePreset(engine, text);
        }
        const header = `[jarvis] ${new Date().toISOString()} Starting ${engine.name}: ${[spec.command, ...spec.args].join(' ')}${spec.cwd ? ` (in ${spec.cwd})` : ''}`;
        let started;
        try {
            started = await spawnDetached(spec, this.logFile(id), header);
        } catch (error) {
            Object.assign(runtime, newRuntime(), { status: 'failed', error: 'api.engine.startFailed' });
            this.logger.warn({ engine: id, err: error }, 'The engine could not be started.');
            throw new AppError(StatusCode.UnprocessableEntity, 'api.engine.startFailed', { params: { name: engine.name, reason: (error as Error).message } });
        }
        const startedAt = new Date();
        Object.assign(runtime, newRuntime(), {
            status: 'starting',
            pid: started.pid,
            startTime: started.startTime,
            startedAt,
            spec: specHash(spec, this.effective(engine, text)),
            child: started.child,
            deadline: Date.now() + engine.startTimeout
        });
        this.watchChild(id, runtime, started.child);
        await this.db.ai.engine.upsertOne({ id, pid: started.pid, startTime: started.startTime, spec: runtime.spec!, startedAt });
        this.logger.info({ engine: id, pid: started.pid }, 'Engine started.');
    }

    /** Stops an engine and everything it started. Resolves once it has exited. */
    public async stopEngine(id: string): Promise<void> {
        const engine = this.entry(id);
        if (!engine.command) throw new AppError(StatusCode.Conflict, 'api.engine.unmanaged', { params: { name: engine.name } });
        const runtime = this.runtime(id);
        if (runtime.pid === null || (runtime.status !== 'starting' && runtime.status !== 'running')) {
            throw new AppError(StatusCode.Conflict, 'api.engine.notRunning', { params: { name: engine.name } });
        }
        await this.stopRuntime(id, runtime);
    }

    /** An engine's log, from byte `after` on; without `after`, its end. */
    public async log(id: string, after?: number): Promise<EngineLogView> {
        this.entry(id);
        const file = this.logFile(id);
        let size: number;
        try {
            size = (await fs.promises.stat(file)).size;
        } catch {
            return { text: '', offset: 0, reset: (after ?? 0) > 0 };
        }
        const reset = after !== undefined && after > size;
        const tail = after === undefined || reset;
        let start = tail ? Math.max(0, size - LOG_TAIL_BYTES) : after;
        const end = Math.min(size, start + LOG_CHUNK_BYTES);
        if (end <= start) return { text: '', offset: start, reset };
        const buffer = Buffer.alloc(end - start);
        const handle = await fs.promises.open(file, 'r');
        try {
            await handle.read(buffer, 0, buffer.length, start);
        } finally {
            await handle.close();
        }
        let from = 0;
        // A tail starts at a line.
        if (tail && start > 0) {
            const newline = buffer.indexOf(10);
            from = newline < 0 ? buffer.length : newline + 1;
        }
        // A read that stops before the end stops at a line, so no character is cut in two.
        let to = buffer.length;
        if (end < size) {
            const newline = buffer.lastIndexOf(10);
            if (newline >= from) to = newline + 1;
        }
        return { text: buffer.subarray(from, to).toString('utf8'), offset: start + to, reset };
    }

    // Talking to a model (docs/engines.md, Talking to a model).

    /** The model a conversation replies with when it names none (`ai.defaultModel`), as the config file says now. */
    public defaultModel(): string | undefined {
        return this.ai.defaultModel;
    }

    /** A model's default effort (docs/effort-and-sampling.md): a llama.cpp preset model's own setting; undefined for none, and for any other model. */
    public defaultEffort(ref: string): Effort | undefined {
        const { engine, model } = splitModelRef(ref);
        return this.presets.get(engine)?.models.find((item) => item.name === model)?.effort;
    }

    /**
     * A reply from a model (`<engine>/<model>`), streamed: `POST <url>/v1/chat/completions` with `stream: true`, yielding
     * the text (and the model's thinking) as it arrives, then (once) what the engine says about the reply, with the model's context size. Aborting
     * `signal` cancels the engine's request and ends the stream quietly. Throws `api.engine.notFound`, `notRunning`,
     * `starting`, `unreachable`, `noAnswer` (nothing for `CHAT_IDLE_MS`) or `replyFailed`. With `options.tools`, the
     * model may call them: the calls come once, after the text, as `{ toolCalls }` (docs/tools.md, The loop).
     */
    public async *chat(ref: string, messages: ChatMessage[], signal: AbortSignal, options: ChatOptions = {}): AsyncGenerator<ChatPiece> {
        const { engine, model } = this.ready(ref);
        if (engine.kind === 'anthropic') {
            yield* this.chatAnthropic(engine, model, messages, signal, options);
            return;
        }
        const id = engine.id;
        const apiKey = await this.keyOf(engine);

        // No word for this long: the engine is stuck. A first load or a swap can take minutes, so it is long.
        const idle = new AbortController();
        let timer = setTimeout(() => idle.abort(), this.chatIdleMs);
        const awake = () => {
            clearTimeout(timer);
            timer = setTimeout(() => idle.abort(), this.chatIdleMs);
        };
        const both = AbortSignal.any([signal, idle.signal]);
        const failed = (reason: string) => new AppError(StatusCode.BadGateway, 'api.engine.replyFailed', { params: { name: engine.name, reason } });
        // A Debug page listening (docs/debug.md): the request and its answer, as sent and received. Null: none listens.
        let trace: DebugExchange | null = null;
        // Why it failed, for the Debug page.
        let failure: { key: string; params: Record<string, string | number> } | undefined;

        try {
            // How hard it thinks: on llama.cpp, what its template allows decides how it is asked (docs/effort-and-sampling.md).
            const levels = options.effort && engine.kind === 'llamacpp' ? (await this.props(engine, model, both)).levels : [];
            if (signal.aborted) return;
            const tuning = {
                ...(options.effort ? effortFields(engine.kind, levels, options.effort, this.ai.thinkingBudgets) : {}),
                ...(options.temperature !== undefined ? { temperature: options.temperature } : {})
            };
            const url = `${engine.url}/v1/chat/completions`;
            const headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...authHeaders(apiKey) };
            const body = {
                model,
                // An Anthropic turn's blocks are for Anthropic only.
                messages: messages.map(({ replay: _replay, ...message }) => message),
                stream: true,
                stream_options: { include_usage: true },
                ...tuning,
                ...(options.tools?.length ? { tools: options.tools, tool_choice: options.toolChoice ?? 'auto' } : {})
            };
            trace = this.debug?.begin({ engine: engine.name, model, url, headers, body }) ?? null;
            // Where its log ends now: a refusal reads what it wrote since (a model that failed to load says why only there).
            const logFrom = await this.logSize(id);
            let response: Response;
            try {
                response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: both });
            } catch (error) {
                if (signal.aborted) return;
                if (idle.signal.aborted) throw new AppError(StatusCode.GatewayTimeout, 'api.engine.noAnswer', { params: { name: engine.name } });
                this.logger.warn({ engine: id, err: error }, 'The engine could not be reached for a reply.');
                throw new AppError(StatusCode.BadGateway, 'api.engine.unreachable', { params: { name: engine.name, url: engine.url } });
            }
            trace?.answered(response.status, response.headers);
            if (!response.ok || !response.body) {
                const text = await response.text().catch(() => '');
                trace?.received(text);
                const reason = engineErrorText(text) || `HTTP ${response.status}`;
                const cause = replyFailureCause(`${reason}\n${text}`, await this.logSince(id, logFrom));
                this.logger.warn({ engine: id, model, status: response.status, reason, cause }, 'The engine refused a reply.');
                throw this.refused(engine, model, reason, cause);
            }

            let stats: ChatStats = {};
            const calls: ChatToolCall[] = [];
            let cutOff = false;
            // The reply ended as a reply ends (`[DONE]`, or a `finish_reason`); a stream that just stops was cut off: the
            // model's process died (out of memory, a crash) or the connection broke.
            let finished = false;
            try {
                for await (const data of sseData(trace ? debugCopy(response.body, trace) : response.body)) {
                    awake();
                    if (data === '[DONE]') {
                        finished = true;
                        break;
                    }
                    let json: unknown;
                    try {
                        json = JSON.parse(data);
                    } catch {
                        continue;
                    }
                    const error = (json as { error?: unknown }).error;
                    if (error) throw failed(engineErrorText(JSON.stringify(json)));
                    const finish = (json as { choices?: { finish_reason?: unknown }[] }).choices?.[0]?.finish_reason;
                    if (finish) finished = true;
                    // "length": the reply hit its limit, so a call in it may be unfinished.
                    if (finish === 'length') cutOff = true;
                    addToolCallDeltas(calls, json);
                    const chunk = parseChatChunk(json);
                    if (chunk.thinking) yield { thinking: chunk.thinking };
                    if (chunk.text) yield { text: chunk.text };
                    if (chunk.stats) stats = { ...stats, ...chunk.stats };
                }
            } catch (error) {
                if (error instanceof AppError) throw error;
                if (signal.aborted) return;
                if (idle.signal.aborted) throw new AppError(StatusCode.GatewayTimeout, 'api.engine.noAnswer', { params: { name: engine.name } });
                throw failed((error as Error).message);
            }
            if (signal.aborted) return;
            if (!finished) {
                this.logger.warn({ engine: id, model }, 'The reply stream ended before the reply did: the engine may have crashed.');
                throw new AppError(StatusCode.BadGateway, 'api.engine.replyCut', { params: { name: engine.name } });
            }
            const made = calls.filter((call) => call && call.function.name).map((call, index) => ({ ...call, id: call.id || `call_${index}` }));
            // The reply is all here: its timing ends now, not after the context size is asked.
            trace?.end('done');
            if (made.length) yield { toolCalls: made, cutOff };
            const contextSize = await this.contextSize(engine, model);
            yield { stats: contextSize === null ? stats : { ...stats, contextSize } };
        } catch (error) {
            failure = error instanceof AppError ? { key: error.key, params: { ...error.params } } : { key: 'api.engine.replyFailed', params: { name: engine.name, reason: (error as Error).message } };
            throw error;
        } finally {
            clearTimeout(timer);
            // Not ended above: stopped (the user, or a newer request), no word for too long, or failed.
            if (trace) {
                if (failure && !signal.aborted) trace.end(idle.signal.aborted ? 'noAnswer' : 'failed', failure);
                else trace.end('stopped');
            }
        }
    }

    /**
     * A reply from a model on an `anthropic` engine (docs/engines.md, The Anthropic dialect): the same pieces as `chat`, from
     * Anthropic's Messages API (`POST <url>/v1/messages`, streamed). A request refused (400) for a setting some models don't
     * take (effort, thinking, temperature, the length) is sent once more without them. The tool calls come with the turn's
     * blocks (`replay`), to give back in the next request of the reply.
     */
    private async *chatAnthropic(engine: EngineEntry, model: string, messages: ChatMessage[], signal: AbortSignal, options: ChatOptions): AsyncGenerator<ChatPiece> {
        const id = engine.id;
        const apiKey = await this.keyOf(engine);
        const idle = new AbortController();
        let timer = setTimeout(() => idle.abort(), this.chatIdleMs);
        const awake = () => {
            clearTimeout(timer);
            timer = setTimeout(() => idle.abort(), this.chatIdleMs);
        };
        const both = AbortSignal.any([signal, idle.signal]);
        const failed = (reason: string) => new AppError(StatusCode.BadGateway, 'api.engine.replyFailed', { params: { name: engine.name, reason } });
        let trace: DebugExchange | null = null;
        let failure: { key: string; params: Record<string, string | number> } | undefined;
        try {
            const url = `${engine.url}/v1/messages`;
            const headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...engineHeaders('anthropic', apiKey) };
            const eager = isAnthropicApi(engine.url);
            let response: Response | null = null;
            for (const plain of [false, true]) {
                const body = anthropicRequest(model, messages, options, { plain, eager });
                trace?.end('failed', { key: 'api.engine.replyFailed', params: { name: engine.name, reason: 'sent again without the settings it refused' } });
                trace = this.debug?.begin({ engine: engine.name, model, url, headers, body }) ?? null;
                try {
                    response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: both });
                } catch (error) {
                    if (signal.aborted) return;
                    if (idle.signal.aborted) throw new AppError(StatusCode.GatewayTimeout, 'api.engine.noAnswer', { params: { name: engine.name } });
                    this.logger.warn({ engine: id, err: error }, 'The engine could not be reached for a reply.');
                    throw new AppError(StatusCode.BadGateway, 'api.engine.unreachable', { params: { name: engine.name, url: engine.url } });
                }
                trace?.answered(response.status, response.headers);
                if (response.ok && response.body) break;
                const text = await response.text().catch(() => '');
                trace?.received(text);
                const reason = engineErrorText(text) || `HTTP ${response.status}`;
                if (!plain && refusedSetting(response.status, reason)) {
                    this.logger.info({ engine: id, model, reason }, 'The model refused a setting; asking again without the effort, thinking and temperature.');
                    continue;
                }
                this.logger.warn({ engine: id, model, status: response.status, reason }, 'The engine refused a reply.');
                if (response.status === 401 || response.status === 403) throw new AppError(StatusCode.BadGateway, 'api.engine.keyRefused', { params: { name: engine.name } });
                throw failed(reason);
            }
            if (!response?.ok || !response.body) throw failed('No answer');

            const reply = new AnthropicReply();
            try {
                for await (const data of sseData(trace ? debugCopy(response.body, trace) : response.body)) {
                    awake();
                    let json: unknown;
                    try {
                        json = JSON.parse(data);
                    } catch {
                        continue;
                    }
                    for (const piece of reply.push(json)) yield piece;
                    if (reply.finished) break;
                }
            } catch (error) {
                if (error instanceof AppError) throw error;
                if (error instanceof AnthropicStreamError) throw failed(error.message);
                if (signal.aborted) return;
                if (idle.signal.aborted) throw new AppError(StatusCode.GatewayTimeout, 'api.engine.noAnswer', { params: { name: engine.name } });
                throw failed((error as Error).message);
            }
            if (signal.aborted) return;
            if (!reply.finished) {
                this.logger.warn({ engine: id, model }, 'The reply stream ended before the reply did.');
                throw new AppError(StatusCode.BadGateway, 'api.engine.replyCut', { params: { name: engine.name } });
            }
            let end;
            try {
                end = reply.finish();
            } catch (error) {
                throw failed((error as Error).message);
            }
            trace?.end('done');
            const calls = end.toolCalls.filter((call) => call.function.name).map((call, index) => ({ ...call, id: call.id || `call_${index}` }));
            if (calls.length) yield { toolCalls: calls, cutOff: end.cutOff, replay: end.replay };
            const contextSize = this.listedContextSize(engine, model);
            yield { stats: contextSize === null ? end.stats : { ...end.stats, contextSize } };
        } catch (error) {
            failure = error instanceof AppError ? { key: error.key, params: { ...error.params } } : { key: 'api.engine.replyFailed', params: { name: engine.name, reason: (error as Error).message } };
            throw error;
        } finally {
            clearTimeout(timer);
            if (trace) {
                if (failure && !signal.aborted) trace.end(idle.signal.aborted ? 'noAnswer' : 'failed', failure);
                else trace.end('stopped');
            }
        }
    }

    /** The speech models (`ai.voice`), as the config file says now: what the client offers (the speaker, later the microphone). */
    public voice(): { stt: string | null; tts: string | null } {
        return { stt: this.ai.voice.stt ?? null, tts: this.ai.voice.tts ?? null };
    }

    /** When the waiting lines are said (`ai.voice.wait`), as the config file says now. */
    public voiceWait(): VoiceWait {
        return structuredClone(this.ai.voice.wait);
    }

    /**
     * Some text spoken: `POST <url>/v1/audio/speech`, answered with a WAV, returned as PCM. The model is `options.model`,
     * else the text-to-speech model (`ai.voice.tts`); `ai.voice.ttsOptions` are added, and a voice from the library
     * (`options.voice`) is sent inline (`speechBody`). Aborting `signal` cancels it. Throws `api.engine.noVoice` when
     * there is no model, the engine errors `chat` throws, or `api.engine.speechFailed`.
     */
    public async speak(text: string, signal: AbortSignal, options: { model?: string | null; voice?: VoiceSample | null } = {}): Promise<PcmAudio> {
        const ref = options.model ?? this.ai.voice.tts;
        if (!ref) throw new AppError(StatusCode.Conflict, 'api.engine.noVoice');
        const { engine, model } = this.ready(ref);
        const failed = (reason: string) => new AppError(StatusCode.BadGateway, 'api.engine.speechFailed', { params: { name: engine.name, reason } });
        const apiKey = await this.keyOf(engine);
        let response: Response;
        try {
            response = await fetch(`${engine.url}/v1/audio/speech`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Accept: 'audio/wav', ...authHeaders(apiKey) },
                body: JSON.stringify(speechBody(engine.kind, this.ai.voice.ttsOptions, model, text, options.voice ?? null)),
                signal: AbortSignal.any([signal, AbortSignal.timeout(CHAT_IDLE_MS)])
            });
        } catch (error) {
            if (signal.aborted) throw error;
            throw new AppError(StatusCode.BadGateway, 'api.engine.unreachable', { params: { name: engine.name, url: engine.url } });
        }
        if (!response.ok) {
            const reason = engineErrorText(await response.text().catch(() => '')) || `HTTP ${response.status}`;
            this.logger.warn({ engine: engine.id, model, status: response.status, reason }, 'The engine refused to speak.');
            throw failed(reason);
        }
        try {
            return parseWav(Buffer.from(await response.arrayBuffer()));
        } catch (error) {
            if (signal.aborted) throw error;
            throw failed((error as Error).message);
        }
    }

    /**
     * A live transcription with a model (`<engine>/<model>`, docs/dictation.md): the audio goes to it as it comes, and its
     * words come back to `handlers`. How depends on the engine's kind: audio.cpp's live endpoint, or OpenAI's Realtime API
     * (llama.cpp and the others). `ai.voice.sttOptions` go to audio.cpp. Throws `api.engine.notFound`, `starting` or
     * `notRunning`; a failure after it opens rejects `done`. Also gives the engine's name, for the messages.
     */
    public listen(ref: string, handlers: LiveHandlers): { transcription: LiveTranscription; engineName: string } {
        const { engine, model } = this.ready(ref);
        const target = { url: engine.url, apiKey: engine.apiKey, model, rate: DICTATION_SAMPLE_RATE };
        const transcription = engine.kind === 'audiocpp' ? audiocppLive({ ...target, options: this.ai.voice.sttOptions }, handlers) : realtimeLive(target, handlers);
        this.logger.debug({ engine: engine.id, model }, 'Live transcription opened.');
        return { transcription, engineName: engine.name };
    }

    /** Why a model reference can't be used now (`notFound`, `disabled`, `starting`, `notRunning`); null when its engine can answer. */
    public problem(ref: string): AppError | null {
        try {
            this.ready(ref);
            return null;
        } catch (error) {
            if (error instanceof AppError) return error;
            throw error;
        }
    }

    /** The engine and model id of a reference, when the engine can answer: throws `notFound`, `disabled`, `starting` or `notRunning` otherwise. */
    private ready(ref: string): { engine: EngineEntry; model: string } {
        const { engine: id, model } = splitModelRef(ref);
        const engine = this.ai.engines.find((entry) => entry.id === id);
        if (!engine) throw new AppError(StatusCode.NotFound, 'api.engine.notFound', { params: { id } });
        this.mustBeUsable(engine);
        const runtime = this.runtime(id);
        if (engine.command && !runtime.elsewhere) {
            if (runtime.status === 'starting') throw new AppError(StatusCode.Conflict, 'api.engine.starting', { params: { name: engine.name } });
            if (runtime.status !== 'running') throw new AppError(StatusCode.Conflict, 'api.engine.notRunning', { params: { name: engine.name } });
        }
        return { engine, model };
    }

    /** A model's context window, in tokens (`/props`). Null for an engine that doesn't say, or when asking fails: the reply is shown without it. */
    private async contextSize(engine: EngineEntry, model: string): Promise<number | null> {
        const listed = this.listedContextSize(engine, model);
        if (listed !== null || cloudProvider(engine)) return listed;
        if (engine.kind !== 'llamacpp' && engine.kind !== 'openai') return null;
        return (await this.props(engine, model, AbortSignal.timeout(PROBE_TIMEOUT_MS))).size;
    }

    /**
     * What llama.cpp says about a model on `/props?model=`: its context window (`n_ctx`) and the effort levels its chat
     * template lists. Kept for a minute (a failed answer for 10 s). Asking a router loads the model, so before a reply it waits as the reply
     * would (`signal`). When asking fails, it says nothing (no size, no levels), and that is kept only briefly.
     */
    private async props(engine: EngineEntry, model: string, signal: AbortSignal): Promise<{ size: number | null; levels: string[] }> {
        const key = `${engine.id}/${model}`;
        const known = this.modelProps.get(key);
        if (known && Date.now() - known.at < (known.size === null ? MODELS_TTL_MS : MODELS_TTL_MS * 6)) return known;
        let found = { size: null as number | null, levels: [] as string[] };
        try {
            const response = await fetch(`${engine.url}/props?model=${encodeURIComponent(model)}`, { headers: authHeaders(await this.quietKey(engine)), signal });
            if (response.ok) {
                const json: unknown = await response.json();
                found = { size: parseContextSize(json), levels: parseEffortLevels(json) };
            }
        } catch {
            // Not known: the reply goes on without it.
        }
        this.modelProps.set(key, { ...found, at: Date.now() });
        return found;
    }

    /** A model's context window as the engine's model list gave it (Anthropic's, OpenRouter's); null when it didn't. */
    private listedContextSize(engine: EngineEntry, model: string): number | null {
        return this.runtimes.get(engine.id)?.models?.find((item) => item.id === model)?.contextSize ?? null;
    }

    // API keys (docs/engines.md, Keys in the Vault).

    /**
     * The key to send an engine: its Vault key (`vaultKey`), else its `apiKey` from the file. Throws `api.engine.keyLocked`
     * while the Vault is locked, and `api.engine.noKey` when the Vault has none by that name.
     */
    private async keyOf(engine: EngineEntry): Promise<string | undefined> {
        if (engine.vaultKey === undefined) return engine.apiKey;
        if (this.keys?.locked()) throw new AppError(StatusCode.Locked, 'api.engine.keyLocked', { params: { name: engine.name } });
        const key = (await this.keys?.get(engine.vaultKey)) ?? null;
        if (key === null) throw new AppError(StatusCode.Conflict, 'api.engine.noKey', { params: { name: engine.name } });
        return key;
    }

    /** The key to send, for a check that goes on without one: none when it can't be had. */
    private async quietKey(engine: EngineEntry): Promise<string | undefined> {
        try {
            return await this.keyOf(engine);
        } catch {
            return undefined;
        }
    }

    /** How an engine's key is kept, for the screen: never the key. */
    private async keyState(engine: EngineEntry): Promise<EngineKeyState> {
        if (engine.vaultKey !== undefined) return (await this.keys?.has(engine.vaultKey)) ? 'vault' : 'missing';
        return engine.apiKey !== undefined ? 'config' : 'none';
    }

    // Internals.

    /** Reads the presets (llama.cpp's and audio.cpp's) of the engines that have one and aren't loaded yet. */
    private async loadPresets(): Promise<void> {
        for (const engine of this.ai.engines) {
            if (engine.kind === 'audiocpp') {
                if (this.audioPresets.has(engine.id)) continue;
                const preset = await this.db.ai.audioPreset.findOne(engine.id);
                if (preset) this.audioPresets.set(engine.id, preset);
            } else {
                if (this.presets.has(engine.id)) continue;
                const preset = await this.db.ai.preset.findOne(engine.id);
                if (preset) this.presets.set(engine.id, preset);
            }
        }
    }

    /** Reads the `ai` section of the config file. False when it is invalid (the previous engines stay). */
    /**
     * Takes back the engines a previous Jarvis started (recorded in the database) that aren't known yet. A run whose
     * process is gone is forgotten. A live one whose engine isn't in the settings (or has no command) is **left running**
     * with its record kept, and a warning says so: it may be a settings file that moved or has a typo, and stopping a
     * loaded model for that would lose it. It is taken back as soon as its engine is in the settings again. (An engine
     * removed from the settings while Jarvis runs is stopped by `reload()`: that was asked for.) A live one whose engine
     * is turned off (`enabled: false`) is stopped, not taken back: off was asked for.
     */
    private async claimRuns(): Promise<void> {
        for (const run of await this.db.ai.engine.findAll()) {
            if (this.runtimes.get(run.id)?.pid != null) continue;
            if (!isSameProcess(run.pid, run.startTime)) {
                await this.db.ai.engine.deleteOne(run.id);
                continue;
            }
            const engine = this.ai.engines.find((item) => item.id === run.id);
            if (!engine?.command) {
                this.logger.warn({ engine: run.id, pid: run.pid }, 'A running engine is not in the settings (ai.engines). Left running: add it back to manage it, or stop its process.');
                continue;
            }
            if (!this.usable(engine)) {
                this.logger.info(
                    { engine: run.id, pid: run.pid },
                    engine.enabled
                        ? 'A running engine’s kind needs a plugin that is off: stopping it, not taking it back.'
                        : 'A running engine is disabled (enabled: false in ai.engines): stopping it, not taking it back.'
                );
                const runtime = this.runtime(engine.id);
                Object.assign(runtime, newRuntime(), { status: 'running', pid: run.pid, startTime: run.startTime });
                await this.stopRuntime(engine.id, runtime);
                continue;
            }
            this.adopt(engine, run);
        }
    }

    /** Takes back a running engine: `starting` until its health check answers, then `running`. */
    private adopt(engine: EngineEntry, run: EngineRun): void {
        const runtime = this.runtime(engine.id);
        Object.assign(runtime, newRuntime(), {
            status: 'starting',
            pid: run.pid,
            startTime: run.startTime,
            startedAt: run.startedAt,
            spec: run.spec,
            deadline: Date.now() + engine.startTimeout
        });
        this.logger.info({ engine: engine.id, pid: run.pid }, 'Took back a running engine.');
    }

    /** Stops a running engine's process group, and forgets its run. */
    private async stopRuntime(id: string, runtime: Runtime): Promise<void> {
        const pid = runtime.pid!;
        runtime.status = 'stopping';
        const killed = await stopGroup(pid, this.stopGraceMs);
        Object.assign(runtime, newRuntime(), { status: 'stopped' });
        await this.db.ai.engine.deleteOne(id);
        this.logger.info({ engine: id, pid, killed }, killed ? 'Engine killed: it did not stop in time.' : 'Engine stopped.');
    }

    /** While this Jarvis runs, its own children report their exit at once. */
    private watchChild(id: string, runtime: Runtime, child: ChildProcess): void {
        child.once('exit', (code) => {
            if (runtime.child !== child) return;
            runtime.child = null;
            if (runtime.status === 'stopping') return;
            // After shutdown the database is closed: the run is forgotten at the next start instead.
            void this.exited(id, runtime, code).catch((error: unknown) => this.logger.warn({ err: error, engine: id }, 'The engine exited; its run could not be forgotten.'));
        });
    }

    /** An engine's process ended without being asked to. */
    private async exited(id: string, runtime: Runtime, code: number | null): Promise<void> {
        const pid = runtime.pid;
        Object.assign(runtime, newRuntime(), { status: 'failed', exitCode: code, error: 'api.engine.exited' });
        await this.db.ai.engine.deleteOne(id);
        this.logger.warn({ engine: id, pid, code }, 'The engine exited.');
    }

    /** One check of every engine: a starting one's health (or its timeout), a running one's process. */
    private async tick(): Promise<void> {
        if (this.ticking) return;
        this.ticking = true;
        try {
            for (const engine of this.ai.engines) {
                const runtime = this.runtimes.get(engine.id);
                if (!runtime || runtime.pid === null || (runtime.status !== 'starting' && runtime.status !== 'running')) continue;
                if (!isSameProcess(runtime.pid, runtime.startTime)) {
                    if (!runtime.child) await this.exited(engine.id, runtime, null);
                    continue;
                }
                if (runtime.status !== 'starting') continue;
                if (await this.healthy(engine)) {
                    runtime.status = 'running';
                    this.logger.info({ engine: engine.id }, 'Engine is up.');
                } else if (Date.now() > runtime.deadline) {
                    this.logger.warn({ engine: engine.id }, 'The engine did not come up in time; stopping it.');
                    await this.stopRuntime(engine.id, runtime);
                    Object.assign(runtime, { status: 'failed', error: 'api.engine.startTimeout' });
                }
            }
        } catch (error) {
            this.logger.error({ err: error }, 'Engine check failed.');
        } finally {
            this.ticking = false;
        }
    }

    /** Whether the engine's health check answers 200. */
    private async healthy(engine: EngineEntry): Promise<boolean> {
        return (await this.probe(engine)).error === null;
    }

    /**
     * The engine's health check, with why it failed: an i18n key (`api.engine.*`): no key, the Vault locked, the key refused,
     * or no answer. A cloud engine's check is its model list, so its models come with it.
     */
    private async probe(engine: EngineEntry, timeoutMs = PROBE_TIMEOUT_MS): Promise<{ error: string | null; models: ReportedModel[] | null; status?: number }> {
        let apiKey: string | undefined;
        try {
            apiKey = await this.keyOf(engine);
        } catch (error) {
            return { error: error instanceof AppError ? error.key : 'api.engine.unreachable', models: null };
        }
        if (cloudProvider(engine)) {
            const asked = await askModels(engine.kind, engine.url, apiKey, Math.max(timeoutMs, CLOUD_TIMEOUT_MS));
            return { ...asked, models: asked.models && this.cloudModels(engine, asked.models) };
        }
        try {
            const response = await fetch(engine.url + this.kinds.info(engine.kind).healthPath, { headers: engineHeaders(engine.kind, apiKey), signal: AbortSignal.timeout(timeoutMs) });
            await response.body?.cancel();
            return { error: response.ok ? null : response.status === 401 || response.status === 403 ? 'api.engine.keyRefused' : 'api.engine.testRefused', models: null, status: response.status };
        } catch {
            return { error: 'api.engine.unreachable', models: null };
        }
    }

    /** A cloud engine's models: an OpenAI list mixes every kind of model, so their task comes from their name. */
    private cloudModels(engine: EngineEntry, models: ReportedModel[]): ReportedModel[] {
        return engine.kind === 'openai' ? models.map((model) => ({ ...model, task: model.task ?? cloudTask(model.id) })) : models;
    }

    /**
     * Before a list, when old: the health of an engine Jarvis doesn't have running (an unmanaged one, or a stopped one
     * that may have been started outside Jarvis), and the models of one that answers.
     */
    private async refresh(engine: EngineEntry): Promise<void> {
        const runtime = this.runtime(engine.id);
        const now = Date.now();
        // Turned off, or its kind's plugin is: never asked anything (a cloud one is not called); its models are only what its preset says.
        if (!this.usable(engine)) {
            if (runtime.pid === null) Object.assign(runtime, { status: 'stopped', error: null, elsewhere: false });
            runtime.models = null;
            return;
        }
        // A cloud engine: no process; whether it answers is its model list, asked at most once a minute (docs/engines.md, Cloud engines).
        if (cloudProvider(engine)) {
            const stale = runtime.models === null ? now - runtime.probedAt > CLOUD_PROBE_TTL_MS : now - runtime.modelsAt > CLOUD_MODELS_TTL_MS;
            if (!stale && runtime.probedAt > 0) return;
            runtime.probedAt = now;
            const probed = await this.probe(engine);
            runtime.status = probed.error === null ? 'running' : 'unreachable';
            runtime.error = probed.error;
            runtime.models = probed.models;
            runtime.modelsAt = now;
            return;
        }
        const idle = runtime.status === 'stopped' || runtime.status === 'failed';
        if ((!engine.command || idle) && now - runtime.probedAt > PROBE_TTL_MS) {
            runtime.probedAt = now;
            const up = await this.healthy(engine);
            if (!engine.command) runtime.status = up ? 'running' : 'unreachable';
            else if (runtime.status === 'stopped' || runtime.status === 'failed') runtime.elsewhere = up;
        }
        if (!idle) runtime.elsewhere = false;
        if (runtime.status !== 'running' && !runtime.elsewhere) {
            runtime.models = null;
            return;
        }
        if (runtime.models !== null && now - runtime.modelsAt < MODELS_TTL_MS) return;
        runtime.modelsAt = now;
        try {
            const response = await fetch(`${engine.url}/v1/models`, { headers: engineHeaders(engine.kind, await this.quietKey(engine)), signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
            runtime.models = response.ok ? parseModels(await response.json()) : null;
        } catch {
            runtime.models = null;
        }
    }

    /** One engine as the screen sees it. */
    private view(engine: EngineEntry): EngineView {
        const runtime = this.runtime(engine.id);
        const directUrls = engineUrls(engine.url, engineApis(engine));
        const cloud = cloudProvider(engine);
        return {
            id: engine.id,
            name: engine.name,
            kind: engine.kind,
            cloud,
            key: runtime.key ?? (engine.vaultKey !== undefined ? 'vault' : engine.apiKey !== undefined ? 'config' : 'none'),
            managed: engine.command !== undefined,
            enabled: engine.enabled,
            plugin: this.kindPlugin(engine),
            autoStart: engine.autoStart,
            preset: engine.preset,
            status: runtime.status,
            elsewhere: runtime.elsewhere,
            outdated: runtime.spec !== null && engine.command !== undefined && runtime.spec !== this.runHash(engine),
            pid: runtime.pid,
            startedAt: runtime.startedAt,
            error: runtime.error,
            exitCode: runtime.exitCode,
            urls: this.gatewayUrls(engine) ?? directUrls,
            directUrls,
            models: this.models(engine, runtime)
        };
    }

    /**
     * The engine's models. A llama.cpp engine with a preset lists **every model of its preset**, on or off, with the
     * router's state for those it serves, and then any model the router reports that the preset doesn't have. Any other
     * engine lists what it reports while running, and nothing while it isn't: the models are the engine's own.
     */
    private models(engine: EngineEntry, runtime: Runtime): EngineModelInfo[] {
        const kindTask = this.kinds.info(engine.kind).task;

        if (engine.preset && engine.kind === 'audiocpp') {
            const reported = new Map((runtime.models ?? []).map((model) => [model.id, model]));
            const audioModels = this.audioPresets.get(engine.id)?.models ?? [];
            const list: EngineModelInfo[] = audioModels.map((model) => {
                // The server serves only the models that are on.
                const live = model.enabled ? reported.get(model.name) : undefined;
                return {
                    ref: `${engine.id}/${model.name}`,
                    id: model.name,
                    name: model.name,
                    aliases: [],
                    task: live?.task ?? audioTask(model.task),
                    state: live?.state ?? null,
                    source: live ? ('engine' as const) : ('file' as const),
                    enabled: model.enabled,
                    loadOnStartup: null,
                    listens: live?.listens ?? (audioTask(model.task) === 'stt' && model.mode === 'streaming'),
                    effort: null
                };
            });
            for (const live of runtime.models ?? []) {
                if (audioModels.some((model) => model.name === live.id)) continue;
                list.push({
                    ref: `${engine.id}/${live.id}`,
                    id: live.id,
                    name: live.id,
                    aliases: live.aliases,
                    task: live.task ?? kindTask,
                    state: live.state,
                    source: 'engine',
                    enabled: null,
                    loadOnStartup: null,
                    listens: live.listens,
                    effort: null
                });
            }
            return list;
        }

        if (engine.preset) {
            const reported = new Map((runtime.models ?? []).map((model) => [model.id, model]));
            const global = this.presets.get(engine.id)?.global ?? [];
            const presetModels = this.presets.get(engine.id)?.models ?? [];
            // The id the engine serves a model by: its name on llama.cpp, its alias on Basalt (docs/engine-plugins.md).
            const served = this.servedId(engine);
            const list: EngineModelInfo[] = presetModels.map((model) => {
                // The engine serves only the models that are on.
                const live = model.enabled ? reported.get(served(model)) : undefined;
                return {
                    ref: `${engine.id}/${served(model)}`,
                    id: served(model),
                    name: model.name,
                    aliases: live && live.aliases.length > 0 ? live.aliases : aliasList(model.alias).filter((alias) => alias !== served(model)),
                    task: live?.task ?? kindTask,
                    state: live?.state ?? null,
                    source: live ? ('engine' as const) : ('file' as const),
                    enabled: model.enabled,
                    // Only llama.cpp's router loads a model when it starts (its `load-on-startup`).
                    loadOnStartup: engine.kind === 'llamacpp' ? loadsOnStartup(model, global) : null,
                    listens: live?.listens ?? false,
                    effort: model.effort ?? null
                };
            });
            for (const live of runtime.models ?? []) {
                if (presetModels.some((model) => served(model) === live.id)) continue;
                list.push({
                    ref: `${engine.id}/${live.id}`,
                    id: live.id,
                    name: live.id,
                    aliases: live.aliases,
                    task: live.task ?? kindTask,
                    state: live.state,
                    source: 'engine',
                    enabled: null,
                    loadOnStartup: null,
                    listens: live.listens,
                    effort: null
                });
            }
            return list;
        }

        if (runtime.models !== null) {
            return runtime.models.map((model) => ({
                ref: `${engine.id}/${model.id}`,
                id: model.id,
                name: model.name ?? model.id,
                aliases: model.aliases,
                task: model.task ?? kindTask,
                state: model.state,
                source: 'engine' as const,
                enabled: null,
                loadOnStartup: null,
                listens: model.listens,
                effort: null
            }));
        }
        return [];
    }

    // Adding and editing engines on AI → Engines (docs/engines.md, Adding and editing engines on the screen). Each engine is
    // a settings record (docs/settings.md): checked with the rest of `ai` first, kept with its history, applied at once.

    /** An engine's settings as written (no `${NAME}` resolved, no key), and how its key is kept. */
    public async engineSettings(id: string): Promise<EngineSettingsView> {
        const block = this.block(id);
        if (!block) throw new AppError(StatusCode.NotFound, 'api.engine.notFound', { params: { id } });
        return { settings: formSettings(block), key: await this.blockKey(block) };
    }

    /** Adds an engine at the end of the list; a key typed with it goes in the Vault. */
    public async addEngine(input: EngineAdd): Promise<EngineSaved> {
        const store = this.requireSettings();
        const id = input.settings.id;
        if (this.block(id)) throw new AppError(StatusCode.Conflict, 'api.engine.duplicateId', { params: { id } });
        if (input.key) await this.storeKey(input.settings.name, id, input.key);
        await store.setEngine(id, cleanBlock({ ...input.settings, ...(input.key ? { vaultKey: id } : {}) }), 'api.engine.settingsInvalid');
        this.logger.info({ engine: id, kind: input.settings.kind, key: input.key ? 'vault' : 'none' }, 'An engine was added on AI → Engines.');
        return this.saved();
    }

    /**
     * Changes an engine, field by field (its id can't change; fields the dialog doesn't edit stay). `key` replaces its key
     * (kept in the Vault; a `${NAME}` `apiKey` is then removed); `removeKey` removes it.
     */
    public async changeEngine(id: string, input: EngineChange): Promise<EngineSaved> {
        if (input.settings.id !== id) throw new AppError(StatusCode.BadRequest, 'api.engine.idFixed');
        const store = this.requireSettings();
        const before = this.block(id);
        if (!before) throw new AppError(StatusCode.NotFound, 'api.engine.notFound', { params: { id } });
        const keyChanges = input.key !== undefined || input.removeKey === true;
        const fields: EngineBlock = { ...input.settings, ...(input.key ? { vaultKey: id } : {}) };
        const next = mergeBlock(before, fields, keyChanges ? [...ENGINE_FORM_FIELDS, 'apiKey', 'vaultKey'] : ENGINE_FORM_FIELDS);
        if (input.key) await this.storeKey(input.settings.name, id, input.key);
        await store.setEngine(id, next, 'api.engine.settingsInvalid');
        if (!input.key && input.removeKey && typeof before.vaultKey === 'string') await this.dropKey(before.vaultKey);
        this.logger.info({ engine: id, key: input.key ? 'replaced' : input.removeKey ? 'removed' : 'kept' }, 'An engine was changed on AI → Engines.');
        return this.saved();
    }

    /** Deletes an engine (a running one is stopped), and its key from the Vault. */
    public async deleteEngine(id: string): Promise<EngineSaved> {
        const store = this.requireSettings();
        const before = this.block(id);
        if (!before) throw new AppError(StatusCode.NotFound, 'api.engine.notFound', { params: { id } });
        await store.setEngine(id, null, 'api.engine.settingsInvalid');
        if (typeof before.vaultKey === 'string') await this.dropKey(before.vaultKey);
        this.logger.info({ engine: id }, 'An engine was deleted on AI → Engines.');
        return this.saved();
    }

    /**
     * Turns an engine on or off (the switch on its card): its `enabled` field (left out when on). One turned off is
     * stopped if Jarvis runs it. Turning one on doesn't start it.
     */
    public async setEngineEnabled(id: string, enabled: boolean): Promise<EngineSaved> {
        const store = this.requireSettings();
        const before = this.block(id);
        if (!before) throw new AppError(StatusCode.NotFound, 'api.engine.notFound', { params: { id } });
        await store.setEngine(id, mergeBlock(before, { enabled }, ['enabled']), 'api.engine.settingsInvalid');
        this.logger.info({ engine: id, enabled }, enabled ? 'An engine was turned on on AI → Engines.' : 'An engine was turned off on AI → Engines.');
        return this.saved();
    }

    /**
     * Asks an engine, as typed, for its models (`GET /v1/models`), with the key typed, or else the saved engine's, but only
     * when the URL is the saved engine's own: a saved key never goes anywhere else.
     */
    public async testEngine(input: EngineTest): Promise<EngineTestResult> {
        const url = input.settings.url.replace(/\/+$/, '');
        let apiKey = input.key;
        const saved = input.settings.id ? this.ai.engines.find((engine) => engine.id === input.settings.id) : undefined;
        if (apiKey === undefined && saved && saved.url === url) {
            try {
                apiKey = await this.keyOf(saved);
            } catch (error) {
                if (!(error instanceof AppError)) throw error;
                return { ok: false, models: 0, error: error.key, params: { ...error.params } };
            }
        }
        const asked = await askModels(input.settings.kind, url, apiKey, CLOUD_TIMEOUT_MS);
        const name = saved?.name ?? url;
        if (asked.error === null) return { ok: true, models: asked.models?.length ?? 0, error: null, params: {} };
        return { ok: false, models: 0, error: asked.error, params: { name, url, status: asked.status ?? 0 } };
    }

    private requireSettings(): EngineSettingsStore {
        if (!this.settings) throw new AppError(StatusCode.NotFound, 'api.settings.none');
        return this.settings;
    }

    /** An engine as written, by its id; undefined when there is none. */
    private block(id: string): EngineBlock | undefined {
        return this.settings?.engines().find((block) => block.id === id);
    }

    /** What a save answers: done, with the warnings the settings have now. */
    private async saved(): Promise<EngineSaved> {
        await this.reloading;
        return { success: true, issues: this.issues.filter((issue) => issue.level === 'warning').map((issue) => ({ ...issue })) };
    }

    /** How a block's key is kept, for the dialog: the `${NAME}` it names, never a value. */
    private async blockKey(block: EngineBlock): Promise<EngineSettingsKey> {
        if (typeof block.vaultKey === 'string') return { state: (await this.keys?.has(block.vaultKey)) ? 'vault' : 'missing', ref: null };
        if (typeof block.apiKey === 'string') {
            const ref = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.exec(block.apiKey.trim())?.[0] ?? null;
            return ref ? { state: 'env', ref } : { state: 'file', ref: null };
        }
        return { state: 'none', ref: null };
    }

    /** Keeps a key typed on the screen in the Vault. `api.engine.keyLocked` while it is locked; `api.engine.noVault` without one. */
    private async storeKey(name: string, id: string, key: string): Promise<void> {
        if (!this.keys) throw new AppError(StatusCode.Conflict, 'api.engine.noVault');
        if (this.keys.locked()) throw new AppError(StatusCode.Locked, 'api.engine.keyLocked', { params: { name } });
        await this.keys.set(id, key);
    }

    /** Removes a key from the Vault (marked removed, kept in its history). Locked: left there, and logged. */
    private async dropKey(name: string): Promise<void> {
        if (!this.keys) return;
        if (this.keys.locked()) {
            this.logger.warn({ key: name }, 'The Vault is locked: the engine’s key was left in it.');
            return;
        }
        await this.keys.remove(name);
    }

    // llama.cpp presets.

    /** An engine's preset (the models set up for llama.cpp's router), and the INI it writes. */
    public async preset(id: string): Promise<LlamaPresetView> {
        const engine = this.rowsEngine(id);
        const preset = this.presets.get(engine.id);
        const content = { global: preset?.global ?? [], models: preset?.models ?? [] };
        return {
            engine: engine.id,
            file: this.presetFile(engine),
            modelDir: presetBase(engine),
            ...structuredClone(content),
            text: this.presetText(engine),
            updatedAt: preset?.updatedAt ?? null
        };
    }

    /**
     * Saves an engine's preset and writes its INI. A running router keeps the preset it started with: `restart` says so.
     * Files that aren't there (a model's, or a file setting's) are warnings here, not errors: a disk may be unmounted, and a
     * model that is Off may wait. Starting the engine refuses them.
     */
    public async savePreset(id: string, input: LlamaPresetUpdate): Promise<LlamaPresetSaved> {
        const engine = this.rowsEngine(id);
        const problem = this.kindProblems(engine, input)[0];
        if (problem) throw new AppError(StatusCode.UnprocessableEntity, 'api.engine.presetInvalid', { params: { name: engine.name, reason: problem } });
        const preset: LlamaPreset = { engine: engine.id, global: input.global, models: input.models, updatedAt: new Date() };
        await this.db.ai.preset.replaceOne(preset);
        this.presets.set(engine.id, structuredClone(preset));
        const text = this.presetText(engine);
        await this.writePreset(engine, text);

        const warnings: EngineFileIssue[] = this.missingFiles(engine).map((ref) => ({ path: ref.path, message: `No such file: ${ref.file}`, level: 'warning' }));
        const runtime = this.runtimes.get(engine.id);
        const restart = this.isUp(engine.id) && runtime?.spec !== this.runHash(engine);
        // Its models are now different: ask again.
        if (runtime) runtime.modelsAt = 0;
        this.logger.info({ engine: engine.id, kind: engine.kind, models: input.models.length }, 'Models saved.');
        return { success: true, text, warnings, restart };
    }

    /**
     * Turns one model of the preset on or off (the On/Off button on its card), by name. Checked by the same rules as a
     * save: turning one on can make its alias clash with another that is on (`api.engine.presetInvalid`).
     */
    public async setModelEnabled(id: string, name: string, enabled: boolean): Promise<LlamaModelToggled> {
        const engine = this.presetEngine(id);
        if (engine.kind === 'audiocpp') return this.setAudioModelEnabled(engine, name, enabled);
        const preset = this.presets.get(engine.id);
        const model = preset?.models.find((item) => item.name === name);
        if (!preset || !model) throw new AppError(StatusCode.NotFound, 'api.engine.modelNotFound', { params: { name } });
        const next = { global: preset.global, models: preset.models.map((item) => (item === model ? { ...item, enabled } : item)) };
        const checked = LlamaPresetUpdateSchema.safeParse(next);
        const reason = checked.success ? this.kindProblems(engine, checked.data)[0] : (checked.error.issues[0]?.message ?? '');
        if (!checked.success || reason) throw new AppError(StatusCode.Conflict, 'api.engine.presetInvalid', { params: { name, reason } });
        const saved = await this.savePreset(id, checked.data);
        return { success: true, restart: saved.restart };
    }

    /**
     * Reads the engine's own file (a path on this machine) into models to look at, as its kind reads it (Basalt's
     * `basalt_config.json`); nothing is saved. What a save wouldn't accept is said as warnings. `api.engine.noImport` for a
     * kind that reads none, `api.engine.importFailed` when it can't be read.
     */
    public async importPreset(id: string, file: string): Promise<LlamaPresetImported> {
        const engine = this.rowsEngine(id);
        const reader = this.modelsOf(engine)?.import;
        if (!reader) throw new AppError(StatusCode.Conflict, 'api.engine.noImport', { params: { name: engine.name } });
        const where = path.resolve(file.startsWith('~/') ? path.join(os.homedir(), file.slice(2)) : file);
        let read: ReturnType<typeof reader>;
        try {
            read = reader(await fs.promises.readFile(where, 'utf8'), where);
        } catch (error) {
            throw new AppError(StatusCode.UnprocessableEntity, 'api.engine.importFailed', { params: { file, reason: (error as Error).message } });
        }
        const parsed = { global: read.global, models: read.models };
        const warnings = [...read.warnings];
        // What was read must be what a save accepts: say what it wouldn't, rather than fail later.
        const checked = LlamaPresetUpdateSchema.safeParse(parsed);
        if (!checked.success) warnings.push(...checked.error.issues.slice(0, 5).map((issue) => `${issue.path.join('.')}: ${issue.message}`));
        else warnings.push(...this.kindProblems(engine, checked.data));
        this.logger.info({ engine: engine.id, file: where, models: parsed.models.length }, 'Models read for an import.');
        return { ...structuredClone(parsed), warnings };
    }

    /**
     * Turns one model's `load-on-startup` on or off (the Startup button on its card), by name: its own setting is switched
     * On or Off, or added. The router reads it when it starts, so a running one needs a restart.
     */
    public async setModelStartup(id: string, name: string, loadOnStartup: boolean): Promise<LlamaModelToggled> {
        const engine = this.presetEngine(id, 'llamacpp');
        const preset = this.presets.get(engine.id);
        const model = preset?.models.find((item) => item.name === name);
        if (!preset || !model) throw new AppError(StatusCode.NotFound, 'api.engine.modelNotFound', { params: { name } });
        const next = { global: preset.global, models: preset.models.map((item) => (item === model ? { ...item, params: withLoadOnStartup(item, preset.global, loadOnStartup) } : item)) };
        const checked = LlamaPresetUpdateSchema.safeParse(next);
        if (!checked.success) throw new AppError(StatusCode.Conflict, 'api.engine.presetInvalid', { params: { name, reason: checked.error.issues[0]?.message ?? '' } });
        const saved = await this.savePreset(id, checked.data);
        return { success: true, restart: saved.restart };
    }

    // audio.cpp's models.

    /** An engine's audio.cpp models and the JSON file they make. */
    public async audioPreset(id: string): Promise<AudioPresetView> {
        const engine = this.presetEngine(id, 'audiocpp');
        const preset = this.audioPresets.get(engine.id);
        const content = { global: preset?.global ?? [], extras: preset?.extras ?? '', models: preset?.models ?? [] };
        return { engine: engine.id, file: this.presetFile(engine), modelDir: presetBase(engine), ...structuredClone(content), text: this.presetText(engine), updatedAt: preset?.updatedAt ?? null };
    }

    /**
     * Saves an engine's audio.cpp models and writes its JSON. A running server keeps the file it started with: `restart` says
     * so. A model file that isn't there is a warning here, not an error (a disk may be unmounted, a model Off may wait);
     * starting the engine refuses it.
     */
    public async saveAudioPreset(id: string, input: AudioPresetUpdate): Promise<AudioPresetSaved> {
        const engine = this.presetEngine(id, 'audiocpp');
        const preset: AudioPreset = { engine: engine.id, global: input.global, extras: input.extras, models: input.models, updatedAt: new Date() };
        await this.db.ai.audioPreset.replaceOne(preset);
        this.audioPresets.set(engine.id, structuredClone(preset));
        const text = this.presetText(engine);
        await this.writePreset(engine, text);

        const warnings = this.missingFiles(engine).map((ref) => ({ path: ref.path, message: `No such file: ${ref.file}`, level: 'warning' as const }));
        const runtime = this.runtimes.get(engine.id);
        const restart = this.isUp(engine.id) && runtime?.spec !== this.runHash(engine);
        if (runtime) runtime.modelsAt = 0;
        this.logger.info({ engine: engine.id, models: input.models.length }, 'audio.cpp models saved.');
        return { success: true, text, warnings, restart };
    }

    /** Reads an audio.cpp config file (a path on this machine) into models to look at; nothing is saved. `api.engine.importFailed` when it can't be read. */
    public async importAudio(id: string, file: string): Promise<AudioImported> {
        this.presetEngine(id, 'audiocpp');
        let text: string;
        try {
            text = await fs.promises.readFile(file.startsWith('~/') ? path.join(os.homedir(), file.slice(2)) : file, 'utf8');
        } catch (error) {
            throw new AppError(StatusCode.UnprocessableEntity, 'api.engine.importFailed', { params: { file, reason: (error as Error).message } });
        }
        try {
            const read = parseAudioConfig(text);
            const warnings = read.warnings;
            // The engine's arguments and URL set where it listens (and a command-line value beats the file's): keep them Off.
            const global = read.global.map((param) => (param.key === 'host' || param.key === 'port' ? { ...param, enabled: false } : param));
            if (global.some((param, index) => !param.enabled && read.global[index]!.enabled)) warnings.push('host and port are kept Off: the engine’s arguments and URL say where it listens');
            const parsed = { global, extras: read.extras, models: read.models };
            // What was read must be what a save accepts: say what it wouldn't, rather than fail later.
            const checked = AudioPresetUpdateSchema.safeParse(parsed);
            if (!checked.success) warnings.push(...checked.error.issues.slice(0, 5).map((issue) => `${issue.path.join('.')}: ${issue.message}`));
            return { ...structuredClone(parsed), warnings };
        } catch (error) {
            throw new AppError(StatusCode.UnprocessableEntity, 'api.engine.importFailed', { params: { file, reason: (error as Error).message } });
        }
    }

    /** Turns one audio.cpp model on or off, by name, and writes the file. */
    private async setAudioModelEnabled(engine: EngineEntry, name: string, enabled: boolean): Promise<LlamaModelToggled> {
        const preset = this.audioPresets.get(engine.id);
        const model = preset?.models.find((item) => item.name === name);
        if (!preset || !model) throw new AppError(StatusCode.NotFound, 'api.engine.modelNotFound', { params: { name } });
        const next = { global: preset.global, extras: preset.extras, models: preset.models.map((item) => (item === model ? { ...item, enabled } : item)) };
        const checked = AudioPresetUpdateSchema.safeParse(next);
        if (!checked.success) throw new AppError(StatusCode.Conflict, 'api.engine.presetInvalid', { params: { name, reason: checked.error.issues[0]?.message ?? '' } });
        const saved = await this.saveAudioPreset(engine.id, checked.data);
        return { success: true, restart: saved.restart };
    }

    /** The preset's files (resolved) that don't exist. */
    private missingFiles(engine: EngineEntry): ReturnType<typeof presetFiles> {
        if (engine.kind === 'audiocpp') {
            const preset = this.audioPresets.get(engine.id);
            const resolved = resolveAudioPaths({ global: preset?.global ?? [], extras: preset?.extras ?? '', models: preset?.models ?? [] }, presetBase(engine));
            return audioFiles(resolved).filter((ref) => !fs.existsSync(ref.file));
        }
        const preset = this.presets.get(engine.id);
        const keys = this.fileKeys(engine);
        const resolved = resolvePresetPaths({ global: preset?.global ?? [], models: preset?.models ?? [] }, presetBase(engine), keys);
        return presetFiles(resolved, keys).filter((ref) => !fs.existsSync(ref.file));
    }

    /** The file an engine's preset writes: llama.cpp's INI, or audio.cpp's JSON. Every path made absolute (relative ones start from `modelDir`, or the model file's folder). */
    private presetText(engine: EngineEntry): string {
        if (engine.kind === 'audiocpp') {
            const preset = this.audioPresets.get(engine.id);
            return audioConfigText(resolveAudioPaths({ global: preset?.global ?? [], extras: preset?.extras ?? '', models: preset?.models ?? [] }, presetBase(engine)));
        }
        const preset = this.presets.get(engine.id);
        const resolved = resolvePresetPaths({ global: preset?.global ?? [], models: preset?.models ?? [] }, presetBase(engine), this.fileKeys(engine));
        return (this.modelsOf(engine) ?? LLAMA_MODELS).file(resolved);
    }

    /** The engine, when it has a preset (and is of `kind`, when one is given); `api.engine.noPreset` otherwise. */
    private presetEngine(id: string, kind?: EngineEntry['kind']): EngineEntry {
        const engine = this.entry(id);
        if (!engine.preset || (kind !== undefined && engine.kind !== kind)) throw new AppError(StatusCode.Conflict, 'api.engine.noPreset', { params: { name: engine.name } });
        const plugin = this.kindOff(engine);
        if (plugin) throw new AppError(StatusCode.Conflict, 'api.engine.kindOff', { params: { name: engine.name, plugin: plugin.name } });
        return engine;
    }

    /** The engine, when its models are set up as rows (llama.cpp's, or a plugin's kind that does: docs/engine-plugins.md); `api.engine.noPreset` otherwise. */
    private rowsEngine(id: string): EngineEntry {
        const engine = this.presetEngine(id);
        if (!this.modelsOf(engine)) throw new AppError(StatusCode.Conflict, 'api.engine.noPreset', { params: { name: engine.name } });
        return engine;
    }

    /** How an engine's models become its file: its kind's (llama.cpp's INI, or a plugin's); null for audio.cpp, whose models are its own. */
    private modelsOf(engine: EngineEntry): EngineModelsDefinition | null {
        return engine.kind === 'audiocpp' ? null : (this.kinds.get(engine.kind)?.models ?? null);
    }

    /** The settings whose value is a file, for this engine's kind. */
    private fileKeys(engine: EngineEntry): ReadonlySet<string> {
        return new Set(this.modelsOf(engine)?.fileKeys ?? PRESET_PATH_KEYS);
    }

    /** The id an engine serves each of its models by: its name, unless its kind says otherwise (Basalt: its alias). */
    private servedId(engine: EngineEntry): (model: PresetModel) => string {
        const served = this.modelsOf(engine)?.served;
        return (model) => served?.(model) ?? model.name;
    }

    /** What the kind refuses in the models, beyond the rules every kind has: one alias only (Basalt), and its own checks. */
    private kindProblems(engine: EngineEntry, models: PresetData): string[] {
        const kind = this.modelsOf(engine);
        if (!kind) return [];
        const problems: string[] = [];
        if (kind.aliases === 'one') {
            for (const model of models.models) if (aliasList(model.alias).length > 1) problems.push(`${model.name}: one alias only`);
        }
        return [...problems, ...(kind.check?.(models) ?? [])];
    }

    private presetFile(engine: EngineEntry): string {
        return path.join(this.config.presetDir, `${engine.id}.${engine.kind === 'audiocpp' ? 'json' : (this.modelsOf(engine)?.extension ?? 'ini')}`);
    }

    private async writePreset(engine: EngineEntry, text: string): Promise<void> {
        await fs.promises.mkdir(this.config.presetDir, { recursive: true });
        const file = this.presetFile(engine);
        await fs.promises.writeFile(`${file}.tmp`, text);
        await fs.promises.rename(`${file}.tmp`, file);
    }

    /** What an engine runs now, and the preset INI it reads (empty without a preset). */
    private runSpec(engine: EngineEntry): { spec: ProcessSpec; text: string } {
        const text = engine.preset ? this.presetText(engine) : '';
        return { spec: engineSpec(engine, this.presetFile(engine)), text };
    }

    /** The hash of what an engine would run now: differs from a running one's when the file or its preset changed. */
    private runHash(engine: EngineEntry): string {
        const { spec, text } = this.runSpec(engine);
        return specHash(spec, this.effective(engine, text));
    }

    /** What an engine reads from its file: llama.cpp's INI without its comments, audio.cpp's JSON as it is. */
    private effective(engine: EngineEntry, text: string): string {
        if (engine.kind === 'audiocpp') return text;
        const effective = this.modelsOf(engine)?.effective;
        return effective ? effective(text) : text;
    }

    /** The engine in the config, or `api.engine.notFound`. */
    /** The engine's URLs through the gateway; null when the gateway isn't listening or the engine isn't offered there. */
    private gatewayUrls(engine: EngineEntry): EngineView['urls'] | null {
        return this.gateway && this.onGateway(engine) ? engineUrls(`${this.gateway.url}/${engine.id}`, engineApis(engine)) : null;
    }

    /**
     * Whether the gateway offers an engine: not when its settings say no or it is turned off, and never a cloud engine, so
     * its key is never lent (docs/engines.md, Cloud engines).
     */
    private onGateway(engine: EngineEntry): boolean {
        return this.usable(engine) && engine.gateway && cloudProvider(engine) === null;
    }

    /**
     * What the gateway forwards `/<id>/…` to: the engine, and its status as far as Jarvis knows (to say why it can't be
     * reached). Null for an engine that isn't in the settings, is kept out of the gateway (`gateway: false`), or is turned off.
     */
    public gatewayTarget(id: string): { engine: EngineEntry; status: EngineStatus } | null {
        const engine = this.ai.engines.find((item) => item.id === id);
        if (!engine || !this.onGateway(engine)) return null;
        return { engine, status: this.runtime(id).status };
    }

    /** The engines the gateway offers, for its root (`GET /`): their status as last seen, and their URLs through it. */
    public gatewayEngines(): { id: string; name: string; kind: EngineEntry['kind']; status: EngineStatus; urls: EngineView['urls'] }[] {
        return this.ai.engines
            .filter((engine) => this.onGateway(engine))
            .map((engine) => ({
                id: engine.id,
                name: engine.name,
                kind: engine.kind,
                status: this.runtime(engine.id).status,
                urls: this.gatewayUrls(engine) ?? engineUrls(engine.url, engineApis(engine))
            }));
    }

    /** The engine kinds, the core's and the plugins', with whether each plugin is on (the Add engine form). */
    public kindList(): EngineKindView[] {
        return this.kinds.list().map((kind) => ({
            kind: kind.kind,
            plugin: kind.plugin && { ...kind.plugin, on: this.pluginsOn === null || this.pluginsOn.has(kind.plugin.id) },
            apis: [...kind.apis],
            preset: kind.preset && { url: kind.preset.url, args: [...(kind.preset.args ?? [])] },
            models: kind.kind === 'audiocpp' || kind.models !== null,
            import: kind.kind === 'audiocpp' || kind.models?.import !== undefined
        }));
    }

    /** The plugin an engine's kind needs, when it is off (docs/engine-plugins.md); null when its kind needs none or it is on. */
    private kindOff(engine: EngineEntry): { id: string; name: string } | null {
        const plugin = this.kinds.get(engine.kind)?.plugin ?? null;
        return plugin && this.pluginsOn && !this.pluginsOn.has(plugin.id) ? plugin : null;
    }

    /** The plugin an engine's kind needs, and whether it is on; null for a kind of the core's. */
    private kindPlugin(engine: EngineEntry): EngineView['plugin'] {
        const plugin = this.kinds.get(engine.kind)?.plugin ?? null;
        return plugin && { ...plugin, on: this.kindOff(engine) === null };
    }

    /** Whether an engine may be used: turned on, and its kind's plugin on. */
    private usable(engine: EngineEntry): boolean {
        return engine.enabled && this.kindOff(engine) === null;
    }

    /** Throws `api.engine.disabled` for an engine turned off, and `api.engine.kindOff` for one whose kind's plugin is off. */
    private mustBeUsable(engine: EngineEntry): void {
        if (!engine.enabled) throw new AppError(StatusCode.Conflict, 'api.engine.disabled', { params: { name: engine.name } });
        const plugin = this.kindOff(engine);
        if (plugin) throw new AppError(StatusCode.Conflict, 'api.engine.kindOff', { params: { name: engine.name, plugin: plugin.name } });
    }

    private entry(id: string): EngineEntry {
        const engine = this.ai.engines.find((item) => item.id === id);
        if (!engine) throw new AppError(StatusCode.NotFound, 'api.engine.notFound', { params: { id } });
        return engine;
    }

    private runtime(id: string): Runtime {
        let runtime = this.runtimes.get(id);
        if (!runtime) {
            runtime = newRuntime();
            this.runtimes.set(id, runtime);
        }
        return runtime;
    }

    /** Whether Jarvis has the engine starting or running. */
    private isUp(id: string): boolean {
        const status = this.runtimes.get(id)?.status;
        return status === 'starting' || status === 'running';
    }

    private logFile(id: string): string {
        return path.join(this.config.logDir, `${id}.log`);
    }

    /** The size of an engine's log now; 0 when it has none. */
    private async logSize(id: string): Promise<number> {
        try {
            return (await fs.promises.stat(this.logFile(id))).size;
        } catch {
            return 0;
        }
    }

    /** What an engine's log says since byte `from`: its last `LOG_TAIL_BYTES` at most (the Engines screen's reader). */
    private async logSince(id: string, from: number): Promise<string> {
        return (await this.log(id, Math.max(from, (await this.logSize(id)) - LOG_TAIL_BYTES))).text;
    }

    /**
     * A refused reply, said with its cause (docs/engines.md, Why a reply failed): `outOfMemory` names the other engines Jarvis
     * has running, which may hold the memory; `contextFull` and the rest carry the engine's reason.
     */
    private refused(engine: EngineEntry, model: string, reason: string, cause: ReturnType<typeof replyFailureCause>): AppError {
        if (cause === 'outOfMemory') {
            const others = this.processes()
                .filter((other) => other.id !== engine.id)
                .map((other) => other.name);
            const params = { name: engine.name, model, reason };
            if (others.length === 0) return new AppError(StatusCode.BadGateway, 'api.engine.outOfMemory', { params });
            return new AppError(StatusCode.BadGateway, 'api.engine.outOfMemoryShared', { params: { ...params, others: others.join(', ') } });
        }
        if (cause === 'contextFull') return new AppError(StatusCode.BadGateway, 'api.engine.contextFull', { params: { name: engine.name, model, reason: reason.replace(/[.\s]+$/, '') } });
        return new AppError(StatusCode.BadGateway, 'api.engine.replyFailed', { params: { name: engine.name, reason } });
    }
}

/** Checks a config text as the Configuration page's save will (the server's rules): its first error, named, as `api.engine.settingsInvalid`. */
/** A block's fields the dialog edits, as written; anything of the wrong shape (a hand edit) is left out. */
function formSettings(block: EngineBlock): EngineSettings {
    const text = (key: string) => (typeof block[key] === 'string' ? (block[key] as string) : undefined);
    const flag = (key: string) => (typeof block[key] === 'boolean' || typeof block[key] === 'string' ? (block[key] as boolean | string) : undefined);
    const args = Array.isArray(block.args) ? block.args.filter((arg): arg is string => typeof arg === 'string') : undefined;
    const env =
        block.env !== null && typeof block.env === 'object' && !Array.isArray(block.env)
            ? Object.fromEntries(Object.entries(block.env as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
            : undefined;
    const apis = Array.isArray(block.apis) ? block.apis.filter((api): api is 'openai' | 'anthropic' => api === 'openai' || api === 'anthropic') : undefined;
    const kind = text('kind');
    const settings: EngineSettings = {
        id: text('id') ?? '',
        name: text('name') ?? '',
        kind: kind !== undefined && ENGINE_KINDS.has(kind) ? kind : 'openai',
        url: text('url') ?? ''
    };
    const optional: Partial<EngineSettings> = {
        command: text('command'),
        args,
        cwd: text('cwd'),
        modelDir: text('modelDir'),
        env,
        apis,
        enabled: flag('enabled'),
        gateway: flag('gateway'),
        preset: flag('preset'),
        autoStart: flag('autoStart'),
        startTimeout: text('startTimeout')
    };
    for (const [key, value] of Object.entries(optional)) if (value !== undefined) (settings as Record<string, unknown>)[key] = value;
    return settings;
}

/**
 * Asks an engine for its models (`GET <url>/v1/models`, Anthropic's with `?limit=1000`), with its key: the models, or why
 * not, as an i18n key: the key refused (401, 403), another refusal, or no answer.
 */
async function askModels(kind: EngineEntry['kind'], url: string, apiKey: string | undefined, timeoutMs: number): Promise<{ error: string | null; models: ReportedModel[] | null; status?: number }> {
    try {
        const response = await fetch(`${url}/v1/models${kind === 'anthropic' ? '?limit=1000' : ''}`, { headers: engineHeaders(kind, apiKey), signal: AbortSignal.timeout(timeoutMs) });
        if (!response.ok) {
            await response.body?.cancel();
            return { error: response.status === 401 || response.status === 403 ? 'api.engine.keyRefused' : 'api.engine.testRefused', models: null, status: response.status };
        }
        return { error: null, models: parseModels(await response.json()) };
    } catch {
        return { error: 'api.engine.unreachable', models: null };
    }
}
