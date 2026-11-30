import fs from 'node:fs';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';

import type { Config } from '../config.ts';
import type { JsonDB } from '../db/index.ts';
import { AppError, StatusCode, isSameProcess, portInUse, spawnDetached, stopGroup, type Logger } from '../utility/index.ts';
import { ENGINE_KIND_INFO, NO_ENGINES, authHeaders, engineApis, engineSpec, engineUrls, parseModels, readEnginesFile, specHash, type ReportedModel } from '../utility/engine.ts';
import type { EngineEntry, EngineFileIssue, EngineListView, EngineLogView, EngineModelInfo, EngineRun, EngineStatus, EngineView, EnginesFile } from '../types/index.ts';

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

/** What the engine model receives. */
export interface EngineContext {
    config: Config['ai']['engines'];
    db: JsonDB;
    logger: Logger;
    /** Where `${NAME}` in the engines file is read from. */
    env?: NodeJS.ProcessEnv;
    /** How long stopping waits after SIGTERM before SIGKILL. Tests shorten it. */
    stopGraceMs?: number;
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
        elsewhere: false
    };
}

/**
 * The AI engines (docs/engines.md): the engines file, starting and stopping the engines, their status, models and logs.
 *
 * Engines outlive Jarvis: each is spawned detached with its output to a log file, and recorded in the database, so a
 * later Jarvis (after a restart or a crash) takes it back. Stopping Jarvis stops them only when `stopOnExit` is on.
 */
export class EngineModel {
    private readonly config: Config['ai']['engines'];
    private readonly db: JsonDB;
    private readonly logger: Logger;
    private readonly env: NodeJS.ProcessEnv;
    private readonly stopGraceMs: number;
    private file: EnginesFile = NO_ENGINES;
    private exists = false;
    private issues: EngineFileIssue[] = [];
    private readonly runtimes = new Map<string, Runtime>();
    private timer: ReturnType<typeof setInterval> | null = null;
    private ticking = false;

    constructor(ctx: EngineContext) {
        this.config = ctx.config;
        this.db = ctx.db;
        this.logger = ctx.logger;
        this.env = ctx.env ?? process.env;
        this.stopGraceMs = ctx.stopGraceMs ?? 10_000;
    }

    /** Reads the engines file, takes back the engines a previous Jarvis started, starts the `autoStart` ones, and starts watching them. */
    public async start(): Promise<void> {
        this.read();
        await this.claimRuns();
        for (const engine of this.file.engines) {
            if (!engine.autoStart || !engine.command || this.isUp(engine.id)) continue;
            await this.startEngine(engine.id).catch((error: unknown) => this.logger.warn({ engine: engine.id, err: error }, 'An autoStart engine did not start.'));
        }
        this.timer = setInterval(() => void this.tick(), TICK_MS);
        this.timer.unref();
        this.logger.debug({ engines: this.file.engines.length }, 'Engine model started.');
    }

    /** Stops watching. Stops the running engines too when `stopOnExit` is on; otherwise they keep running for the next start. */
    public async stop(): Promise<void> {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
        if (!this.config.stopOnExit) return;
        const running = [...this.runtimes.entries()].filter(([, runtime]) => runtime.pid !== null && (runtime.status === 'starting' || runtime.status === 'running'));
        await Promise.all(running.map(([id]) => this.stopEngine(id).catch((error: unknown) => this.logger.warn({ engine: id, err: error }, 'An engine did not stop.'))));
    }

    /** Every engine, with its status and models. Running engines are asked for their models when the last answer is old. */
    public async list(): Promise<EngineListView> {
        await Promise.all(this.file.engines.map((engine) => this.refresh(engine)));
        return {
            file: this.config.file,
            exists: this.exists,
            issues: this.issues.map((issue) => ({ ...issue })),
            defaultModel: this.file.defaultModel ?? null,
            engines: this.file.engines.map((engine) => this.view(engine))
        };
    }

    /** Reads the engines file again. Invalid: the issues are returned and the previous engines stay. An engine removed from the file is stopped. */
    public async reload(): Promise<EngineFileIssue[]> {
        const before = new Set(this.file.engines.map((engine) => engine.id));
        if (!this.read()) return this.issues.map((issue) => ({ ...issue }));
        const now = new Set(this.file.engines.map((engine) => engine.id));
        for (const id of before) {
            if (now.has(id)) continue;
            const runtime = this.runtimes.get(id);
            if (runtime?.pid != null && (runtime.status === 'starting' || runtime.status === 'running')) {
                this.logger.info({ engine: id }, 'The engine was removed from the file; stopping it.');
                await this.stopRuntime(id, runtime);
            }
            this.runtimes.delete(id);
        }
        await this.claimRuns();
        this.logger.info({ engines: this.file.engines.length, issues: this.issues.length }, 'Engines file reloaded.');
        return this.issues.map((issue) => ({ ...issue }));
    }

    /** Starts an engine. Returns once its process is running; it is `starting` until its health check answers. */
    public async startEngine(id: string): Promise<void> {
        const engine = this.entry(id);
        if (!engine.command) throw new AppError(StatusCode.Conflict, 'api.engine.unmanaged', { params: { name: engine.name } });
        const runtime = this.runtime(id);
        if (runtime.status === 'starting' || runtime.status === 'running' || runtime.status === 'stopping') {
            throw new AppError(StatusCode.Conflict, 'api.engine.alreadyRunning', { params: { name: engine.name } });
        }
        if (await portInUse(engine.url)) throw new AppError(StatusCode.Conflict, 'api.engine.portInUse', { params: { name: engine.name, url: engine.url } });

        const spec = engineSpec(engine);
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
            spec: specHash(spec),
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

    // Internals.

    /** Reads the engines file. False when it is invalid (the previous engines stay). */
    private read(): boolean {
        const read = readEnginesFile(this.config.file, this.env);
        this.issues = read.issues;
        if (read.data === null) {
            this.logger.warn({ file: this.config.file, issues: read.issues }, 'The engines file is invalid; the previous engines stay.');
            return false;
        }
        this.exists = read.exists;
        this.file = read.data;
        for (const issue of read.issues) this.logger.warn({ file: this.config.file, ...issue }, 'Engines file warning.');
        return true;
    }

    /**
     * Takes back the engines a previous Jarvis started (recorded in the database) that aren't known yet. A run whose
     * process is gone is forgotten. A live one whose engine is no longer in the file (or has no command) is stopped.
     */
    private async claimRuns(): Promise<void> {
        for (const run of await this.db.ai.engine.findAll()) {
            if (this.runtimes.get(run.id)?.pid != null) continue;
            if (!isSameProcess(run.pid, run.startTime)) {
                await this.db.ai.engine.deleteOne(run.id);
                continue;
            }
            const engine = this.file.engines.find((item) => item.id === run.id);
            if (!engine?.command) {
                this.logger.info({ engine: run.id, pid: run.pid }, 'A running engine is no longer in the file; stopping it.');
                await stopGroup(run.pid, this.stopGraceMs);
                await this.db.ai.engine.deleteOne(run.id);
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
            void this.exited(id, runtime, code);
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
            for (const engine of this.file.engines) {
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
        try {
            const response = await fetch(engine.url + ENGINE_KIND_INFO[engine.kind].healthPath, { headers: authHeaders(engine.apiKey), signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
            await response.body?.cancel();
            return response.ok;
        } catch {
            return false;
        }
    }

    /**
     * Before a list, when old: the health of an engine Jarvis doesn't have running (an unmanaged one, or a stopped one
     * that may have been started outside Jarvis), and the models of one that answers.
     */
    private async refresh(engine: EngineEntry): Promise<void> {
        const runtime = this.runtime(engine.id);
        const now = Date.now();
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
            const response = await fetch(`${engine.url}/v1/models`, { headers: authHeaders(engine.apiKey), signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
            runtime.models = response.ok ? parseModels(await response.json()) : null;
        } catch {
            runtime.models = null;
        }
    }

    /** One engine as the screen sees it. */
    private view(engine: EngineEntry): EngineView {
        const runtime = this.runtime(engine.id);
        const urls = engineUrls(engine.url, engineApis(engine));
        return {
            id: engine.id,
            name: engine.name,
            kind: engine.kind,
            managed: engine.command !== undefined,
            autoStart: engine.autoStart,
            status: runtime.status,
            elsewhere: runtime.elsewhere,
            outdated: runtime.spec !== null && engine.command !== undefined && runtime.spec !== specHash(engineSpec(engine)),
            pid: runtime.pid,
            startedAt: runtime.startedAt,
            error: runtime.error,
            exitCode: runtime.exitCode,
            urls,
            directUrls: { ...urls },
            models: this.models(engine, runtime)
        };
    }

    /** The engine's models: what it reports while running (named and tasked from the file), else what the file declares. */
    private models(engine: EngineEntry, runtime: Runtime): EngineModelInfo[] {
        const declared = new Map(engine.models.map((model) => [model.id, model]));
        const kindTask = ENGINE_KIND_INFO[engine.kind].task;
        if (runtime.models !== null) {
            return runtime.models.map((model) => ({
                ref: `${engine.id}/${model.id}`,
                id: model.id,
                name: declared.get(model.id)?.name ?? model.id,
                task: declared.get(model.id)?.task ?? model.task ?? kindTask,
                state: model.state,
                source: 'engine' as const
            }));
        }
        return engine.models.map((model) => ({
            ref: `${engine.id}/${model.id}`,
            id: model.id,
            name: model.name ?? model.id,
            task: model.task ?? kindTask,
            state: null,
            source: 'file' as const
        }));
    }

    /** The engine in the file, or `api.engine.notFound`. */
    private entry(id: string): EngineEntry {
        const engine = this.file.engines.find((item) => item.id === id);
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
}
