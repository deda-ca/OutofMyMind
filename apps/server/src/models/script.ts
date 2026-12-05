import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import { describeRepeat, type Repeat } from '@jarvis/shared';

import type { Database } from '../db/index.ts';
import { AppError, StatusCode, generateId, type Logger } from '../utility/index.ts';
import { FolderPathError, resolveInFolder, writeAtomic } from '../utility/workspace-folder.ts';
import { classifyCommand } from '../utility/command-line.ts';
import { parseHeader, type ScriptHeader } from '../utility/script-header.ts';
import { checkSandbox, cleanErrors, programInstalled, startSandbox, type SandboxCheck, type SandboxProcess, type SandboxResult, type SandboxSpec } from '../utility/script-sandbox.ts';
import { compareSnapshot, dropSnapshot, snapshotBytes, takeSnapshot, undoSnapshot } from '../utility/run-snapshot.ts';
import {
    COMMAND_MAX,
    SCRIPT_ERRORS_KEEP,
    SCRIPT_MAX_BYTES,
    SCRIPT_MEMORY_MAX,
    SCRIPT_NAME,
    SCRIPT_OUTPUT_KEEP,
    SCRIPT_QUEUE_MAX,
    SCRIPT_SNAPSHOT_MAX,
    SCRIPT_VERSIONS_KEEP,
    type Id,
    type Notification,
    type NotificationSend,
    type NotificationSource,
    type Schedule,
    type ScriptBy,
    type ScriptDetailView,
    type ScriptFolderView,
    type ScriptListView,
    type ScriptRule,
    type ScriptRun,
    type ScriptRunBody,
    type ScriptRunQuery,
    type ScriptScheduleView,
    type ScriptUndoView,
    type ScriptView
} from '../types/index.ts';

// Scripts and commands (docs/scripts.md): one runner, two ways in. Saved scripts in the workspace's `scripts/`, shell
// lines run once, and read-only one-offs, all in the same sandbox, with the same limits, queue, Stop, run records,
// rules and undo. What a run needs is worked out before it runs (`plan`): the programs (from a script's header, or by
// classifying a command), the network, whether it destroys; what has no rule yet; and so whether it asks you. The rules
// are yours: no tool or file edit makes one, only your Always on an approval, or Run on the screen.

/** The sandbox the model runs in: the real one, or a fake in tests. */
export interface ScriptSandbox {
    check(): SandboxCheck;
    start(spec: SandboxSpec): SandboxProcess;
}

/** The settings (docs/config.md, `script`): durations in milliseconds. */
export interface ScriptSettings {
    /** `<dataDir>/system/scripts`: `runs/`, `state/`, `versions/`, `undo/`. */
    dir: string;
    timeout: number;
    timeoutMax: number;
    memory: number;
    concurrent: number;
    wait: number;
    keepRuns: { script: number; oneoff: number; command: number };
    undoKeep: number;
    undoDays: number;
}

/** What the script model receives. `now`, `sandbox` and `installed` are for tests. */
export interface ScriptContext {
    logger: Logger;
    db: Database;
    /** The workspace: the sandbox folder and the scripts are in it. */
    workspaceDir: string;
    settings: ScriptSettings;
    /** A run handed to the background, or a schedule's, says how it ended. */
    notifier: { send(input: NotificationSend, source: NotificationSource): Promise<Notification> };
    /** The Vault's secrets out of what a run printed. */
    filter?: (text: string) => string;
    /** The switches as they are now (docs/scripts.md, Against the global switches): the External and Destructive effects, and the provider. */
    switches?: () => Promise<{ external: boolean; destructive: boolean; provider: boolean }>;
    /** Deletes a schedule (a deleted script's). */
    cancelSchedule?: (id: Id) => Promise<void>;
    /** Something changed (a run queued, started or ended, a script saved, a rule changed): the open screens reload. */
    onChange?: () => void;
    /** A run changed a file in the workspace, by its path there. */
    onFileChange?: (path: string) => void;
    sandbox?: ScriptSandbox;
    installed?: (program: string) => boolean;
    now?: () => Date;
}

/** Something that can't be done: an i18n key for the screen, and words for the model. */
export class ScriptError extends AppError {
    constructor(statusCode: StatusCode, key: string, words: string, params?: Record<string, string | number>) {
        super(statusCode, key, params ? { params } : {});
        this.message = words;
    }
}

/** What to run. */
export interface RunRequest {
    kind: 'script' | 'oneoff' | 'command';
    /** A script's name. */
    name?: string;
    /** A one-off's code. */
    code?: string;
    /** A command's line. */
    command?: string;
    args: string[];
    /** A command asks for the network. */
    network?: boolean;
    /** A command's time, in milliseconds. */
    timeoutMs?: number;
    /** A one-off's files to read, from the workspace. */
    read?: string[];
    by: ScriptBy;
    /** The reply had read from outside (docs/scripts.md, Untrusted input). */
    readOutside: boolean;
}

/** What a run needs, and whether it asks (docs/scripts.md, Permissions). */
export interface RunPlan {
    request: RunRequest;
    /** A script's file, a one-off's code or a command's line. */
    file: string | null;
    code: string;
    codeHash: string;
    needs: { programs: string[]; network: boolean; destructive: boolean; classified: boolean };
    timeoutMs: number;
    memoryMb: number;
    /** What has no rule yet. */
    missing: { programs: string[]; network: boolean };
    /** The rules that allow it. */
    rules: Id[];
    /** It asks you before it runs. */
    asks: boolean;
    /** Always can be offered: what it asks for is only what rules can give. */
    always: string | null;
    /** What will run and what it needs, for the approval. */
    summary: string;
    /** Why it can't run at all, in words; null: it can. */
    refused: string | null;
    /** A one-off's files to read, as full paths. */
    readFiles: string[];
}

/** A run under way. */
interface LiveRun {
    /** The script's name; null for a command or a one-off. */
    script: string | null;
    process: SandboxProcess | null;
    /** Stop was asked for before its process started. */
    stopRequested: boolean;
    /** Handed to the background: its end is notified. */
    background: boolean;
    done: Promise<ScriptRun>;
    stop: () => void;
}

/** A waiting run: what starts it. */
interface Queued {
    id: Id;
    plan: RunPlan;
    begin: (run: boolean) => void;
}

/** The scripts' own folder in `scripts/`: helpers, not scripts. */
const LIB = 'lib';

/**
 * Scripts and commands (docs/scripts.md). Started with Jarvis: makes `workspace/sandbox/` and the data folders, checks the
 * sandbox once, and marks runs a previous Jarvis left as stopped.
 */
export class ScriptModel {
    private readonly logger: Logger;
    private readonly db: Database;
    private readonly workspaceDir: string;
    private readonly scriptsDir: string;
    private settings: ScriptSettings;
    private readonly notifier: ScriptContext['notifier'];
    private readonly filter: (text: string) => string;
    private readonly switches: NonNullable<ScriptContext['switches']>;
    private readonly cancelSchedule: NonNullable<ScriptContext['cancelSchedule']>;
    private readonly onChange: () => void;
    private readonly onFileChange: (path: string) => void;
    private readonly sandbox: ScriptSandbox;
    private readonly installed: (program: string) => boolean;
    private readonly now: () => Date;
    private check: SandboxCheck = { ok: false, error: 'The sandbox hasn’t been checked yet.', bwrap: null, memory: 'prlimit' };
    private readonly live = new Map<Id, LiveRun>();
    private readonly queue: Queued[] = [];
    private running = 0;
    private stopping = false;

    constructor(ctx: ScriptContext) {
        this.logger = ctx.logger;
        this.db = ctx.db;
        this.workspaceDir = path.resolve(ctx.workspaceDir);
        this.scriptsDir = path.join(this.workspaceDir, 'scripts');
        this.settings = ctx.settings;
        this.notifier = ctx.notifier;
        this.filter = ctx.filter ?? ((text) => text);
        this.switches = ctx.switches ?? (async () => ({ external: true, destructive: true, provider: true }));
        this.cancelSchedule = ctx.cancelSchedule ?? (async () => undefined);
        this.onChange = ctx.onChange ?? (() => undefined);
        this.onFileChange = ctx.onFileChange ?? (() => undefined);
        this.sandbox = ctx.sandbox ?? { check: checkSandbox, start: (spec) => startSandbox(spec, this.check) };
        this.installed = ctx.installed ?? programInstalled;
        this.now = ctx.now ?? (() => new Date());
    }

    /** The `script` settings changed (docs/settings.md): the next run uses them (its folder stays). */
    public applySettings(settings: Omit<ScriptSettings, 'dir'>): void {
        this.settings = { ...settings, dir: this.settings.dir };
        this.pump();
    }

    public async start(): Promise<void> {
        for (const dir of ['runs', 'state', 'versions', 'undo']) await fs.mkdir(path.join(this.settings.dir, dir), { recursive: true, mode: 0o700 });
        await fs.mkdir(this.scriptsDir, { recursive: true });
        await fs.mkdir(path.join(this.workspaceDir, 'sandbox'), { recursive: true });
        if (!(await this.db.assistant.scriptFolder.findAll()).some((folder) => folder.path === 'sandbox'))
            await this.db.assistant.scriptFolder.insertOne({ _id: generateId(), path: 'sandbox', access: 'write', at: this.now() });
        this.check = this.sandbox.check();
        if (!this.check.ok) this.logger.warn({ error: this.check.error }, 'The sandbox can’t run here: scripts and commands won’t run.');
        // A run a previous Jarvis left: it was stopped with it.
        for (const run of await this.db.assistant.scriptRun.findAll()) {
            if (run.status !== 'queued' && run.status !== 'running') continue;
            await dropSnapshot(this.undoDir(run._id));
            await this.db.assistant.scriptRun.replaceOne({ ...run, status: 'stopped', endedAt: this.now(), note: 'Jarvis stopped while it ran.', undo: { ...run.undo, kept: false } });
        }
        await this.prune();
        this.logger.debug({ sandbox: this.check.ok, memory: this.check.memory }, 'Script model started.');
    }

    /** Stops every run, and waits for them. */
    public async stop(): Promise<void> {
        this.stopping = true;
        const done = [...this.live.values()].map((run) => {
            run.stop();
            return run.done.catch(() => undefined);
        });
        await Promise.all(done);
    }

    /** Whether the sandbox works here, and why not. */
    public status(): { ok: boolean; error: string | null } {
        return { ok: this.check.ok, error: this.check.error };
    }

    // ------------------------------------------------------------------ scripts

    /** Every script, the allowed folders, and the sandbox. */
    public async list(): Promise<ScriptListView> {
        const scripts = await Promise.all((await this.names()).map((name) => this.view(name)));
        const folders: ScriptFolderView[] = [];
        let undoBytes = 0;
        for (const run of await this.db.assistant.scriptRun.findAll()) if (run.undo.kept) undoBytes += await snapshotBytes(this.undoDir(run._id));
        for (const folder of await this.db.assistant.scriptFolder.findAll()) folders.push({ ...folder, undoBytes });
        return { scripts, folders, sandbox: this.status() };
    }

    /** A script with its code and its versions. Throws `api.script.notFound`. */
    public async get(name: string): Promise<ScriptDetailView> {
        const view = await this.view(name);
        return { script: view, code: await fs.readFile(this.file(name, view.language), 'utf8'), versions: await this.versions(name) };
    }

    /** A script as the screen and the tools see it. Throws `api.script.notFound`. */
    public async view(name: string): Promise<ScriptView> {
        const found = await this.find(name);
        const header = this.header(found.code);
        const problems = [...header.problems, ...found.problems];
        const missing = await this.missingFor(name, header);
        const record = await this.db.assistant.script.findOne(name);
        const runs = (await this.db.assistant.scriptRun.findAll()).filter((run) => run.kind === 'script' && run.script === name);
        const running = [...runs].reverse().find((run) => run.status === 'queued' || run.status === 'running') ?? null;
        const last = [...runs].reverse().find((run) => run.status !== 'queued' && run.status !== 'running') ?? null;
        return {
            name,
            path: `scripts/${name}.${found.language}`,
            language: found.language,
            description: header.description,
            args: header.args,
            needs: header.needs,
            missing,
            changedSinceAllowed: record?.allowedHash != null && record.allowedHash !== hash(found.code),
            problems,
            running,
            last,
            schedules: await this.schedulesOf(name),
            bytes: found.bytes,
            updatedAt: found.updatedAt
        };
    }

    /**
     * Makes or changes a script (`scripts__save`): the whole code, or edits (each `find` found once). Checks the name,
     * the header, and that it runs as TypeScript (types stripped); keeps the text it replaced as a version.
     */
    public async save(name: string, input: { code?: string; edits?: { find: string; replace: string }[]; language?: 'ts' | 'js' }): Promise<{ view: ScriptView; created: boolean }> {
        this.checkName(name);
        const existing = await this.find(name).catch((error: unknown) => {
            if (error instanceof AppError && error.key === 'api.script.notFound') return null;
            throw error;
        });
        let code: string;
        if (input.code !== undefined) code = input.code;
        else if (input.edits?.length) {
            if (!existing) throw new ScriptError(StatusCode.NotFound, 'api.script.notFound', `There is no script ${name} to edit: send its whole code.`);
            code = existing.code;
            for (const edit of input.edits) {
                const count = code.split(edit.find).length - 1;
                if (count !== 1)
                    throw new ScriptError(StatusCode.BadRequest, 'api.script.badEdit', `Nothing was saved: "${edit.find.slice(0, 60)}" is in the script ${count} times; it must be there once.`);
                code = code.replace(edit.find, () => edit.replace);
            }
        } else throw new ScriptError(StatusCode.BadRequest, 'api.script.noCode', 'Nothing was saved: give its code, or edits.');
        if (Buffer.byteLength(code) > SCRIPT_MAX_BYTES) throw new ScriptError(StatusCode.BadRequest, 'api.script.tooBig', `Nothing was saved: a script can be at most ${SCRIPT_MAX_BYTES / 1024} KB.`);
        const language = input.language ?? existing?.language ?? 'ts';
        const header = this.header(code);
        if (header.problems.length) throw new ScriptError(StatusCode.BadRequest, 'api.script.badHeader', `Nothing was saved. Its header: ${header.problems.join(' ')}`);
        try {
            stripTypeScriptTypes(code, { mode: 'strip' });
        } catch (error) {
            const why = (error as Error).message.split('\n')[0] ?? '';
            throw new ScriptError(
                StatusCode.BadRequest,
                'api.script.notTypeScript',
                `Nothing was saved: it can’t run as it is (${why}). Node strips types only: no enums, namespaces or parameter properties.`
            );
        }
        const missingPrograms = header.needs.programs.filter((program) => !this.installed(program));
        if (missingPrograms.length)
            throw new ScriptError(
                StatusCode.BadRequest,
                'api.script.notInstalled',
                `Nothing was saved: ${missingPrograms.join(', ')} ${missingPrograms.length === 1 ? 'isn’t' : 'aren’t'} installed where the sandbox can run ${missingPrograms.length === 1 ? 'it' : 'them'}: install with apt, or in /usr/local/bin.`
            );
        if (existing) await this.keepVersion(name, existing.code, existing.language);
        await fs.mkdir(this.scriptsDir, { recursive: true });
        await writeAtomic(this.file(name, language), code);
        if (existing && existing.language !== language) await fs.rm(this.file(name, existing.language), { force: true });
        this.onFileChange(`scripts/${name}.${language}`);
        this.logger.info({ script: name, created: !existing, bytes: Buffer.byteLength(code) }, existing ? 'Script changed.' : 'Script saved.');
        this.onChange();
        return { view: await this.view(name), created: !existing };
    }

    /**
     * Deletes a script (`scripts__delete`): its last version kept, its script rule and its runs gone, its schedules
     * cancelled. Returns the schedules' titles.
     */
    public async delete(name: string): Promise<{ schedules: string[] }> {
        const found = await this.find(name);
        if (this.activeRun(name)) throw new ScriptError(StatusCode.Conflict, 'api.script.running', `${name} is running: stop it first.`);
        await this.keepVersion(name, found.code, found.language);
        await fs.rm(this.file(name, found.language), { force: true });
        for (const rule of await this.db.assistant.scriptRule.findAll()) if (rule.kind === 'script' && rule.name === name) await this.db.assistant.scriptRule.deleteOne(rule._id);
        const runs = (await this.db.assistant.scriptRun.findAll()).filter((run) => run.kind === 'script' && run.script === name);
        await this.deleteRuns(runs);
        await this.db.assistant.script.deleteOne(name);
        const schedules = (await this.db.assistant.schedule.findAll()).filter((schedule) => schedule.kind === 'script' && schedule.script === name);
        for (const schedule of schedules) await this.cancelSchedule(schedule._id);
        this.onFileChange(`scripts/${name}.${found.language}`);
        this.logger.info({ script: name, schedules: schedules.length }, 'Script deleted.');
        this.onChange();
        return { schedules: schedules.map((schedule) => schedule.title) };
    }

    /** Brings back a version (the text there now kept as a version too); a deleted script's file comes back. Throws `api.script.versionNotFound`. */
    public async restore(name: string, version: string): Promise<void> {
        this.checkName(name);
        const dir = path.join(this.settings.dir, 'versions', name);
        const file = (await fs.readdir(dir).catch(() => [] as string[])).find((entry) => entry.replace(/\.(ts|js)$/, '') === version);
        if (!file) throw new ScriptError(StatusCode.NotFound, 'api.script.versionNotFound', `There is no version ${version} of ${name}.`);
        const code = await fs.readFile(path.join(dir, file), 'utf8');
        const language = file.endsWith('.js') ? 'js' : 'ts';
        const existing = await this.find(name).catch(() => null);
        if (existing) await this.keepVersion(name, existing.code, existing.language);
        await writeAtomic(this.file(name, language), code);
        if (existing && existing.language !== language) await fs.rm(this.file(name, existing.language), { force: true });
        this.onFileChange(`scripts/${name}.${language}`);
        this.logger.info({ script: name, version }, 'Script version restored.');
        this.onChange();
    }

    /** Whether a schedule may run this script: null, or why not in words (it must exist, have no problems, and have every rule it needs). */
    public async schedulable(name: string): Promise<string | null> {
        const found = await this.find(name).catch(() => null);
        if (!found) return `There is no script ${name}: scripts__list shows them.`;
        const header = this.header(found.code);
        const problems = [...header.problems, ...found.problems];
        if (problems.length) return `${name} has problems: ${problems.join(' ')}`;
        const missing = await this.missingFor(name, header);
        if (missing.programs.length || missing.network)
            return `${name} needs ${describeMissing(missing)}, which you haven’t allowed: run it once (scripts__run, or Run on the Scripts screen) and press Always.`;
        return null;
    }

    // ------------------------------------------------------------------ runs

    /** What a run needs and whether it asks (docs/scripts.md, Permissions). Never throws for the run itself: why it can't run is `refused`. */
    public async plan(request: RunRequest): Promise<RunPlan> {
        const plan: RunPlan = {
            request,
            file: null,
            code: '',
            codeHash: '',
            needs: { programs: [], network: false, destructive: false, classified: true },
            timeoutMs: this.settings.timeout,
            memoryMb: this.settings.memory,
            missing: { programs: [], network: false },
            rules: [],
            asks: false,
            always: null,
            summary: '',
            refused: null,
            readFiles: []
        };
        const rules = await this.db.assistant.scriptRule.findAll();
        const programRule = (name: string) => rules.find((rule) => rule.kind === 'program' && rule.name === name);
        if (request.kind === 'oneoff') {
            plan.code = request.code ?? '';
            plan.codeHash = hash(plan.code);
            if (Buffer.byteLength(plan.code) > SCRIPT_MAX_BYTES) plan.refused = `A one-off can be at most ${SCRIPT_MAX_BYTES / 1024} KB.`;
            for (const name of request.read ?? []) {
                try {
                    const file = await resolveInFolder(this.workspaceDir, name.replace(/^\.\/+/, ''));
                    const stat = await fs.stat(file).catch(() => null);
                    if (!stat?.isFile()) plan.refused ??= `There is no file ${name} to read: workspace__list shows them.`;
                    else plan.readFiles.push(file);
                } catch (error) {
                    if (!(error instanceof FolderPathError)) throw error;
                    plan.refused ??= `${name} isn’t in the workspace.`;
                }
            }
            plan.summary = 'Work something out (read-only).';
            return plan;
        }
        if (request.kind === 'script') {
            const found = await this.find(request.name ?? '').catch(() => null);
            if (!found) {
                plan.refused = `There is no script ${request.name}: scripts__list shows them.`;
                return plan;
            }
            const header = this.header(found.code);
            plan.file = this.file(found.name, found.language);
            plan.code = found.code;
            plan.codeHash = hash(found.code);
            plan.timeoutMs = header.needs.timeoutMs;
            plan.memoryMb = header.needs.memoryMb;
            plan.needs.programs = header.needs.programs;
            plan.needs.network = header.needs.network;
            const problems = [...header.problems, ...found.problems];
            if (problems.length) plan.refused = `${found.name} has problems and won’t run until they’re fixed: ${problems.join(' ')}`;
            const notInstalled = header.needs.programs.filter((program) => !this.installed(program));
            if (notInstalled.length) plan.refused ??= `${notInstalled.join(', ')} isn’t installed where the sandbox can run it: install it with apt, or in /usr/local/bin.`;
            const tooMany = request.args.length > header.args.length && !header.args.some((arg) => arg.name.startsWith('rest'));
            const required = header.args.filter((arg) => !arg.optional).length;
            if (request.args.length < required)
                plan.refused ??= `${found.name} needs ${required} argument${required === 1 ? '' : 's'} (${header.args.map((arg) => (arg.optional ? `[${arg.name}]` : arg.name)).join(', ')}).`;
            else if (tooMany && header.args.length > 0)
                plan.refused ??= `${found.name} takes at most ${header.args.length} argument${header.args.length === 1 ? '' : 's'} (${header.args.map((arg) => arg.name).join(', ')}).`;
            for (const program of header.needs.programs) {
                const rule = programRule(program);
                if (rule) plan.rules.push(rule._id);
                else plan.missing.programs.push(program);
            }
            if (header.needs.network) {
                const rule = rules.find((item) => item.kind === 'script' && item.name === found.name && item.network);
                if (rule) plan.rules.push(rule._id);
                else plan.missing.network = true;
            }
            plan.asks = plan.missing.programs.length > 0 || plan.missing.network || request.readOutside;
            plan.always = !request.readOutside && plan.asks ? alwaysLabel(plan.missing, found.name) : null;
            const needs = `${describePrograms(header.needs.programs, plan.missing.programs)} ${header.needs.network ? (plan.missing.network ? 'Network (new).' : 'Network.') : 'No network.'}`;
            plan.summary = `Run ${found.name}${request.args.length ? ` with ${request.args.map((arg) => `\`${arg}\``).join(', ')}` : ''}. ${needs}`;
        } else {
            const line = request.command ?? '';
            plan.code = line;
            plan.codeHash = hash(line);
            if (request.timeoutMs) plan.timeoutMs = request.timeoutMs;
            if (line.length > COMMAND_MAX) plan.refused = `A command can be at most ${COMMAND_MAX} characters: save a script instead.`;
            const found = classifyCommand(line, { exists: (file) => fsSync.existsSync(path.resolve(this.workspaceDir, file)), installed: this.installed });
            plan.needs = { programs: found.programs, network: request.network === true, destructive: found.destructive, classified: found.classified };
            if (found.refused) plan.refused ??= found.refused;
            for (const program of found.programs) {
                const rule = programRule(program);
                if (!rule) plan.missing.programs.push(program);
                else {
                    plan.rules.push(rule._id);
                    if (request.network && !rule.network) plan.missing.network = true;
                }
            }
            // The network is given by program: every program in the line must have it.
            plan.missing.network = request.network === true && found.programs.some((program) => !programRule(program)?.network);
            const always = !found.destructive && found.classified && !found.hidden && !request.readOutside;
            plan.asks = plan.missing.programs.length > 0 || plan.missing.network || !always;
            plan.always = always && plan.asks ? alwaysLabel(plan.missing, null) : null;
            const why = [...found.destroys, ...found.notes.map((note) => note[0]!.toUpperCase() + note.slice(1))].join('. ');
            plan.summary = `Run \`${shorten(line, 120)}\`. ${describePrograms(found.programs, plan.missing.programs)} ${request.network ? 'Network.' : 'No network.'}${why ? ` ${why}.` : ''}`;
        }
        if (request.readOutside && plan.asks) plan.summary += ' (This reply has read from outside, so it asks every time.)';
        if (plan.timeoutMs > this.settings.timeoutMax) plan.refused ??= `A run can take at most ${Math.round(this.settings.timeoutMax / 60_000)} minutes.`;
        if (plan.memoryMb > SCRIPT_MEMORY_MAX) plan.refused ??= `A run can have at most ${SCRIPT_MEMORY_MAX} MB.`;
        const switches = await this.switches();
        if (request.by.kind !== 'screen' && plan.needs.network && !switches.external) plan.refused ??= 'Not done: the External switch is off (AI → Tools), so nothing may use the network.';
        if (request.by.kind !== 'screen' && plan.needs.destructive && !switches.destructive)
            plan.refused ??= `Not done: this command destroys (${plan.summary.slice(0, 80)}…) and the Destructive switch is off (AI → Tools).`;
        return plan;
    }

    /**
     * Starts a run, queued at once (docs/scripts.md, How it runs). `approval`: how you allowed it, when it asked (`once`,
     * `always`: rules are saved for what it needs; `screen`: your Run, rules saved with `always`). A run that asks and
     * wasn't allowed is refused. Throws `ScriptError`: `api.script.refused` (why in words), `api.script.sandbox`,
     * `api.script.running` (the same script), `api.script.busy` (too many waiting).
     */
    public async run(plan: RunPlan, approval: { how: 'once' | 'always' | 'screen' | null; always?: boolean; by?: ScriptRule['by'] }): Promise<ScriptRun> {
        const request = plan.request;
        if (plan.refused) {
            this.logger.warn({ kind: request.kind, script: request.name, by: request.by.kind, why: plan.refused }, 'A run was refused.');
            throw new ScriptError(StatusCode.BadRequest, 'api.script.refused', plan.refused, { reason: plan.refused });
        }
        if (plan.asks && approval.how === null) throw new ScriptError(StatusCode.Forbidden, 'api.script.notAllowed', 'Not done: this needs your OK, and it wasn’t given.');
        if (!this.check.ok) throw new ScriptError(StatusCode.ServiceUnavailable, 'api.script.sandbox', `Scripts can’t run here: ${this.check.error}`, { reason: this.check.error ?? '' });
        if (this.stopping) throw new ScriptError(StatusCode.ServiceUnavailable, 'api.script.sandbox', 'Jarvis is stopping.', { reason: 'Jarvis is stopping.' });
        if (request.kind === 'script' && this.activeRun(request.name!))
            throw new ScriptError(StatusCode.Conflict, 'api.script.running', `${request.name} is running already: wait for it, or stop it.`);
        if (this.queue.length >= SCRIPT_QUEUE_MAX) throw new ScriptError(StatusCode.TooManyRequests, 'api.script.busy', 'Too many runs are waiting: try again when some have ended.');

        // Always (your answer, or Run on the screen with it ticked): rules for what had none.
        const saveRules = (approval.how === 'always' && plan.always !== null) || (approval.how === 'screen' && approval.always === true);
        const ruleBy: ScriptRule['by'] = approval.by ?? (request.by.kind === 'conversation' ? { kind: 'conversation', ...(request.by.id ? { id: request.by.id } : {}) } : { kind: 'screen' });
        const ruleIds = [...plan.rules];
        if (saveRules) ruleIds.push(...(await this.saveRules(plan, ruleBy)));
        await this.useRules(ruleIds);
        const how: ScriptRun['approval']['how'] = approval.how ?? (request.kind === 'oneoff' || ruleIds.length === 0 ? 'none' : 'rules');
        if (request.kind === 'script' && (approval.how !== null || plan.rules.length > 0))
            await this.db.assistant.script.upsert({ name: request.name!, allowedHash: plan.codeHash, allowedAt: this.now() });

        const run: ScriptRun = {
            _id: generateId(),
            kind: request.kind,
            script: request.kind === 'script' ? request.name! : '',
            code: request.kind === 'script' ? null : plan.code,
            codeHash: plan.codeHash,
            args: request.args,
            by: request.by,
            needs: plan.needs,
            approval: { how, rules: [...new Set(ruleIds)] },
            readOutside: request.readOutside,
            status: 'queued',
            exitCode: null,
            queuedAt: this.now(),
            startedAt: null,
            endedAt: null,
            durationMs: null,
            output: '',
            errors: '',
            changes: { created: [], changed: [], deleted: [], inPlace: [] },
            undo: { kept: false, undoneAt: null, note: '', files: 0, ms: null },
            note: '',
            notificationId: null
        };
        await this.db.assistant.scriptRun.insertOne(run);
        let begin!: (run: boolean) => void;
        const started = new Promise<boolean>((resolve) => (begin = resolve));
        const entry: LiveRun = {
            script: request.kind === 'script' ? request.name! : null,
            process: null,
            stopRequested: false,
            background: false,
            done: null as unknown as Promise<ScriptRun>,
            stop: () => undefined
        };
        entry.stop = () => {
            entry.stopRequested = true;
            const at = this.queue.findIndex((item) => item.id === run._id);
            if (at >= 0) {
                // Still waiting its turn: it never starts.
                this.queue.splice(at, 1);
                begin(false);
            }
            entry.process?.stop();
        };
        entry.done = started.then((ran) => (ran ? this.execute(run, plan, entry) : this.finishRefused(run._id, 'stopped', 'Stopped before it started.')));
        this.live.set(run._id, entry);
        void entry.done.finally(() => {
            this.live.delete(run._id);
            this.pump();
        });
        this.queue.push({ id: run._id, plan, begin });
        this.logger.info({ runId: run._id, kind: run.kind, script: run.script || undefined, line: run.kind === 'command' ? shorten(plan.code, 60) : undefined, by: run.by.kind }, 'Run queued.');
        this.onChange();
        this.pump();
        return run;
    }

    /** Your run from the Scripts screen: what the header needs is allowed by it; with `always`, saved as rules. */
    public async runFromScreen(name: string, body: ScriptRunBody): Promise<ScriptRun> {
        await this.find(name);
        const plan = await this.plan({ kind: 'script', name, args: body.args, by: { kind: 'screen' }, readOutside: false });
        return this.run(plan, { how: 'screen', always: body.always, by: { kind: 'screen' } });
    }

    /**
     * A schedule's run: only a saved script whose rules are all there; else a `refused` record, at once. Resolves when
     * it has ended. The provider off: `null` (skipped).
     */
    public async runScheduled(name: string, args: string[], scheduleId: Id): Promise<ScriptRun | null> {
        if (!(await this.switches()).provider) return null;
        const plan = await this.plan({ kind: 'script', name, args, by: { kind: 'schedule', id: scheduleId }, readOutside: false });
        if (!plan.refused && plan.asks) plan.refused = `${name} needs ${describeMissing(plan.missing)}, which isn’t allowed now: run it once and press Always.`;
        if (plan.refused) return this.recordRefused(plan, plan.refused);
        const run = await this.run(plan, { how: null });
        return this.live.get(run._id)?.done ?? run;
    }

    /**
     * Waits up to `ms` for a run to end. Not ended by then: it goes on in the background, and its end is notified.
     * `signal` aborted while waiting (the reply stopped): the run is stopped.
     */
    public async wait(id: Id, ms: number, signal?: AbortSignal): Promise<{ run: ScriptRun; ended: boolean }> {
        const entry = this.live.get(id);
        if (!entry) return { run: await this.runRecord(id), ended: true };
        let timer: ReturnType<typeof setTimeout> | undefined;
        let onAbort: (() => void) | undefined;
        const outcome = await Promise.race([
            entry.done.then((run) => ({ run, ended: true })),
            new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), ms))),
            new Promise<null>((resolve) => {
                if (!signal) return;
                onAbort = () => {
                    entry.stop();
                    resolve(null);
                };
                if (signal.aborted) onAbort();
                else signal.addEventListener('abort', onAbort, { once: true });
            })
        ]);
        clearTimeout(timer);
        if (onAbort) signal?.removeEventListener('abort', onAbort);
        if (outcome) return outcome;
        if (signal?.aborted) return { run: await entry.done, ended: true };
        entry.background = true;
        return { run: await this.runRecord(id), ended: false };
    }

    /** When the run of a script going now started (or was queued); null when none is. */
    public async runningSince(name: string): Promise<Date | null> {
        const id = this.activeRun(name);
        if (!id) return null;
        const run = await this.db.assistant.scriptRun.findOne(id);
        return run ? (run.startedAt ?? run.queuedAt) : null;
    }

    /** Stops a run waiting or running. False when it isn't. Throws `api.script.runNotFound`. */
    public async stopRun(id: Id): Promise<boolean> {
        await this.runRecord(id);
        const entry = this.live.get(id);
        if (!entry) return false;
        entry.stop();
        this.logger.info({ runId: id }, 'Run stopped.');
        return true;
    }

    /** Stops the run of a script, if one is going. */
    public async stopScript(name: string): Promise<Id | null> {
        const run = this.activeRun(name);
        if (!run) return null;
        await this.stopRun(run);
        return run;
    }

    /** The runs, newest first. */
    public async runs(query: Partial<ScriptRunQuery> = {}): Promise<ScriptRun[]> {
        const all = (await this.db.assistant.scriptRun.findAll()).filter((run) => (!query.kind || run.kind === query.kind) && (!query.script || run.script === query.script));
        return all.reverse().slice(0, query.limit ?? 100);
    }

    /** A run and its whole output (the log file). Throws `api.script.runNotFound`. */
    public async runDetail(id: Id): Promise<{ run: ScriptRun; output: string }> {
        const run = await this.runRecord(id);
        const output = await fs.readFile(this.logFile(id), 'utf8').catch(() => '');
        return { run, output };
    }

    /** What Undo would do, in words, before it does it. Throws `api.script.runNotFound`, `api.script.undoGone`. */
    public async undoPlan(id: Id): Promise<string> {
        const run = await this.undoable(id);
        const { created, changed, deleted, inPlace } = run.changes;
        const parts = [`Deletes ${list(created) || 'nothing'}`, `brings back ${list([...deleted, ...changed]) || 'nothing'}`, `can’t restore: ${list(inPlace) || 'none'}`];
        return `Undo run ${id} (${run.script || shorten(run.code ?? '', 60)}): ${parts.join('; ')}.`;
    }

    /** Undoes a run's changes in the allowed folders (docs/scripts.md, Undo and history). Throws `api.script.runNotFound`, `api.script.undoGone`, `api.script.running`. */
    public async undo(id: Id): Promise<ScriptUndoView & { cannot: string[] }> {
        const run = await this.undoable(id);
        const result = await undoSnapshot(this.workspaceDir, this.undoDir(id), run.changes);
        await dropSnapshot(this.undoDir(id));
        await this.db.assistant.scriptRun.replaceOne({ ...run, undo: { ...run.undo, kept: false, undoneAt: this.now() } });
        for (const file of [...result.restored, ...result.deleted]) this.onFileChange(file);
        this.logger.info({ runId: id, restored: result.restored.length, deleted: result.deleted.length, skipped: result.skipped.length }, 'Run undone.');
        this.onChange();
        return result;
    }

    // ------------------------------------------------------------------ rules

    /** Your rules, newest first. */
    public async rules(): Promise<ScriptRule[]> {
        return (await this.db.assistant.scriptRule.findAll()).reverse();
    }

    /** Takes a rule back at once (a run going isn't stopped). Returns the schedules that will now be refused. Throws `api.script.ruleNotFound`. */
    public async removeRule(id: Id): Promise<{ schedules: string[] }> {
        const rule = await this.db.assistant.scriptRule.findOne(id);
        if (!rule) throw new ScriptError(StatusCode.NotFound, 'api.script.ruleNotFound', `There is no rule ${id}.`);
        await this.db.assistant.scriptRule.deleteOne(id);
        const affected: string[] = [];
        for (const schedule of await this.db.assistant.schedule.findAll()) {
            if (schedule.kind !== 'script' || !schedule.next) continue;
            const found = await this.find(schedule.script).catch(() => null);
            if (!found) continue;
            const needs = this.header(found.code).needs;
            const hit = rule.kind === 'program' ? needs.programs.includes(rule.name) : rule.name === schedule.script && needs.network;
            if (hit) affected.push(schedule.title);
        }
        this.logger.info({ ruleId: id, kind: rule.kind, name: rule.name }, 'Rule removed.');
        this.onChange();
        return { schedules: affected };
    }

    // ------------------------------------------------------------------ running

    /** Starts what is waiting, as many as may run at once. */
    private pump(): void {
        while (this.running < this.settings.concurrent && this.queue.length > 0) {
            const next = this.queue.shift()!;
            this.running++;
            next.begin(true);
        }
    }

    /** Runs one: the snapshot, the sandbox, the changes, the record, the log, and (in the background) the notification. */
    private async execute(queued: ScriptRun, plan: RunPlan, entry: LiveRun): Promise<ScriptRun> {
        let run: ScriptRun = { ...queued, status: 'running', startedAt: this.now() };
        try {
            await this.db.assistant.scriptRun.replaceOne(run);
            this.onChange();
            const folders = await this.folders();
            const writes = run.kind !== 'oneoff';
            if (writes) {
                const taken = await takeSnapshot(this.workspaceDir, folders, this.undoDir(run._id), SCRIPT_SNAPSHOT_MAX);
                run.undo = { ...run.undo, kept: taken.taken, note: taken.note, files: taken.files, ms: taken.ms };
                this.logger.debug({ runId: run._id, files: taken.files, ms: taken.ms, taken: taken.taken }, 'Undo snapshot taken.');
            }
            const stateDir = run.kind === 'script' ? path.join(this.settings.dir, 'state', run.script) : undefined;
            if (stateDir) await fs.mkdir(stateDir, { recursive: true });
            const spec: SandboxSpec = {
                kind: run.kind,
                workspaceDir: this.workspaceDir,
                folders,
                scriptsDir: this.scriptsDir,
                args: run.args,
                network: plan.needs.network,
                programs: run.kind === 'script' ? plan.needs.programs.length > 0 : true,
                timeoutMs: plan.timeoutMs,
                memoryMb: plan.memoryMb,
                env: { JARVIS_RUN: String(run._id), JARVIS_BY: run.by.kind, ...(run.kind === 'script' ? { JARVIS_SCRIPT: run.script } : {}) },
                ...(plan.file ? { file: plan.file } : {}),
                ...(run.kind === 'oneoff' ? { code: plan.code, readFiles: plan.readFiles } : {}),
                ...(run.kind === 'command' ? { command: plan.code } : {}),
                ...(stateDir ? { stateDir } : {})
            };
            this.logger.info({ runId: run._id, kind: run.kind, script: run.script || undefined, line: run.kind === 'command' ? shorten(plan.code, 60) : undefined, by: run.by.kind }, 'Run started.');
            let result: SandboxResult;
            try {
                if (entry.stopRequested) throw new Error('Stopped before it started.');
                entry.process = this.sandbox.start(spec);
                result = await entry.process.result;
            } catch (error) {
                if (entry.stopRequested) result = { exitCode: null, signal: null, ended: 'stopped', ms: 0, stdout: '', stderr: '' };
                else result = { exitCode: null, signal: null, ended: 'exit', ms: 0, stdout: '', stderr: (error as Error).message };
            }
            run = { ...run, ...this.outcome(result) };
            if (writes && run.undo.kept) {
                run.changes = await compareSnapshot(this.workspaceDir, folders, this.undoDir(run._id));
                const undoable = run.changes.created.length + run.changes.changed.length + run.changes.deleted.length > 0;
                if (!undoable) {
                    await dropSnapshot(this.undoDir(run._id));
                    run.undo = { ...run.undo, kept: false, note: run.changes.inPlace.length ? 'changed in place only: nothing to undo' : 'nothing changed' };
                }
            }
            await this.writeLog(run, result);
            for (const file of [...run.changes.created, ...run.changes.changed, ...run.changes.deleted, ...run.changes.inPlace]) this.onFileChange(file);
        } catch (error) {
            this.logger.error({ err: error, runId: run._id }, 'A run failed to run.');
            run = { ...run, status: 'failed', endedAt: this.now(), note: `It couldn’t run: ${(error as Error).message}`.slice(0, 1000) };
        } finally {
            this.running--;
        }
        if (entry.background && run.by.kind !== 'schedule') run.notificationId = await this.notifyEnd(run);
        await this.db.assistant.scriptRun.replaceOne(run);
        this.logger.info(
            { runId: run._id, kind: run.kind, script: run.script || undefined, status: run.status, exitCode: run.exitCode, durationMs: run.durationMs, snapshotMs: run.undo.ms },
            'Run ended.'
        );
        this.onChange();
        await this.prune(run._id).catch((error: unknown) => this.logger.warn({ err: error }, 'Pruning the runs failed.'));
        return run;
    }

    /** How a run ended, as its record says it. */
    private outcome(result: SandboxResult): Partial<ScriptRun> {
        const errors = cleanErrors(result.stderr);
        const status: ScriptRun['status'] =
            result.ended === 'timeout'
                ? 'timeout'
                : result.ended === 'output'
                  ? 'output'
                  : result.ended === 'stopped'
                    ? 'stopped'
                    : result.ended === 'memory' || result.exitCode !== 0
                      ? 'failed'
                      : 'done';
        const notes: string[] = [];
        if (result.ended === 'timeout') notes.push('It took too long and was stopped.');
        if (result.ended === 'output') notes.push('It printed too much and was stopped.');
        if (result.ended === 'stopped') notes.push('Stopped.');
        if (result.ended === 'memory') notes.push('It ran out of memory and was stopped.');
        if (/ERR_ACCESS_DENIED|EROFS|Read-only file system/.test(result.stderr))
            notes.push('The sandbox refused something: runs read and write only sandbox/ (scripts/ read-only), and reach the network or start programs only as allowed.');
        const output = this.filter(result.stdout);
        const filtered = this.filter(errors);
        return {
            status,
            exitCode: result.exitCode,
            endedAt: this.now(),
            durationMs: result.ms,
            output: output.length > SCRIPT_OUTPUT_KEEP ? `${output.slice(0, SCRIPT_OUTPUT_KEEP)}\n… (${output.length - SCRIPT_OUTPUT_KEEP} more characters in its log)` : output,
            errors: filtered.length > SCRIPT_ERRORS_KEEP ? `(… ${filtered.length - SCRIPT_ERRORS_KEEP} characters cut)\n${filtered.slice(-SCRIPT_ERRORS_KEEP)}` : filtered,
            note: notes.join(' ')
        };
    }

    /** The whole output, filtered, beside the record: `<dir>/runs/<id>.log`. */
    private async writeLog(run: ScriptRun, result: SandboxResult): Promise<void> {
        const text = [`# run ${run._id} · ${run.kind} ${run.script || shorten(run.code ?? '', 200)}`, '', '## stdout', this.filter(result.stdout), '', '## stderr', this.filter(result.stderr)].join(
            '\n'
        );
        await fs.writeFile(this.logFile(run._id), text, { mode: 0o600 });
    }

    /** A run handed to the background has ended: a notification says how, linked to it. */
    private async notifyEnd(run: ScriptRun): Promise<Id | null> {
        try {
            const sent = await this.notifier.send({ title: `📜 ${runTitle(run)}`, text: endText(run) }, { kind: 'script', id: run._id });
            return sent._id;
        } catch (error) {
            this.logger.warn({ err: error, runId: run._id }, 'A run’s end couldn’t be notified.');
            return null;
        }
    }

    /** A run that never ran: a record saying why (a schedule's, refused). */
    private async recordRefused(plan: RunPlan, why: string): Promise<ScriptRun> {
        const now = this.now();
        const run: ScriptRun = {
            _id: generateId(),
            kind: plan.request.kind,
            script: plan.request.name ?? '',
            code: plan.request.kind === 'script' ? null : plan.code,
            codeHash: plan.codeHash,
            args: plan.request.args,
            by: plan.request.by,
            needs: plan.needs,
            approval: { how: 'none', rules: plan.rules },
            readOutside: plan.request.readOutside,
            status: 'refused',
            exitCode: null,
            queuedAt: now,
            startedAt: null,
            endedAt: now,
            durationMs: null,
            output: '',
            errors: '',
            changes: { created: [], changed: [], deleted: [], inPlace: [] },
            undo: { kept: false, undoneAt: null, note: '', files: 0, ms: null },
            note: why.slice(0, 1000),
            notificationId: null
        };
        await this.db.assistant.scriptRun.insertOne(run);
        this.logger.warn({ runId: run._id, script: run.script, by: run.by.kind, why }, 'A run was refused.');
        this.onChange();
        return run;
    }

    /** A queued run that won't run: stopped, with why. */
    private async finishRefused(id: Id, status: 'stopped' | 'refused', note: string): Promise<ScriptRun> {
        const run = await this.runRecord(id);
        const ended: ScriptRun = { ...run, status, endedAt: this.now(), note };
        await this.db.assistant.scriptRun.replaceOne(ended);
        this.onChange();
        return ended;
    }

    // ------------------------------------------------------------------ parts

    /** The allowed folders, as full paths (made when missing). */
    private async folders(): Promise<string[]> {
        const folders = await this.db.assistant.scriptFolder.findAll();
        const out: string[] = [];
        for (const folder of folders.filter((item) => item.access === 'write')) {
            const full = path.join(this.workspaceDir, folder.path);
            await fs.mkdir(full, { recursive: true });
            out.push(full);
        }
        return out;
    }

    /** Saves rules for what the plan needs and has none: a program rule each, a script rule for a script's network. */
    private async saveRules(plan: RunPlan, by: ScriptRule['by']): Promise<Id[]> {
        const ids: Id[] = [];
        const rules = await this.db.assistant.scriptRule.findAll();
        const command = plan.request.kind === 'command';
        for (const program of plan.needs.programs) {
            const rule = rules.find((item) => item.kind === 'program' && item.name === program);
            if (!rule) {
                const created: ScriptRule = { _id: generateId(), kind: 'program', name: program, network: command && plan.needs.network, at: this.now(), by, lastUsedAt: null, uses: 0 };
                await this.db.assistant.scriptRule.insertOne(created);
                ids.push(created._id);
            } else if (command && plan.needs.network && !rule.network) await this.db.assistant.scriptRule.replaceOne({ ...rule, network: true, at: this.now(), by });
        }
        if (plan.request.kind === 'script' && plan.needs.network && !rules.some((item) => item.kind === 'script' && item.name === plan.request.name && item.network)) {
            const created: ScriptRule = { _id: generateId(), kind: 'script', name: plan.request.name!, network: true, at: this.now(), by, lastUsedAt: null, uses: 0 };
            await this.db.assistant.scriptRule.insertOne(created);
            ids.push(created._id);
        }
        if (ids.length) {
            this.logger.info({ rules: ids.length, by: by.kind }, 'Rules given with Always.');
            this.onChange();
        }
        return ids;
    }

    private async useRules(ids: Id[]): Promise<void> {
        for (const id of new Set(ids)) {
            const rule = await this.db.assistant.scriptRule.findOne(id);
            if (rule) await this.db.assistant.scriptRule.replaceOne({ ...rule, uses: rule.uses + 1, lastUsedAt: this.now() });
        }
    }

    /** What a script needs that has no rule. */
    private async missingFor(name: string, header: ScriptHeader): Promise<{ programs: string[]; network: boolean }> {
        const rules = await this.db.assistant.scriptRule.findAll();
        return {
            programs: header.needs.programs.filter((program) => !rules.some((rule) => rule.kind === 'program' && rule.name === program)),
            network: header.needs.network && !rules.some((rule) => rule.kind === 'script' && rule.name === name && rule.network)
        };
    }

    /** The script schedules that run it. */
    private async schedulesOf(name: string): Promise<ScriptScheduleView[]> {
        return (await this.db.assistant.schedule.findAll())
            .filter((schedule: Schedule) => schedule.kind === 'script' && schedule.script === name)
            .map((schedule) => ({
                id: schedule._id,
                title: schedule.title,
                next: schedule.next,
                repeat: schedule.repeat ? describeRepeat(schedule.repeat as Repeat, schedule.start) : '',
                notifyOn: schedule.notifyOn,
                enabled: schedule.enabled
            }));
    }

    /** The scripts' names: `scripts/<name>.ts` and `.js`, `lib/` and other folders left alone. */
    private async names(): Promise<string[]> {
        const entries = await fs.readdir(this.scriptsDir, { withFileTypes: true }).catch(() => []);
        const names = entries.filter((entry) => entry.isFile() && /\.(ts|js)$/.test(entry.name)).map((entry) => entry.name.replace(/\.(ts|js)$/, ''));
        return [...new Set(names)].filter((name) => SCRIPT_NAME.test(name)).sort();
    }

    /** A script's file and code; `api.script.notFound`. Two files of one name (`.ts` and `.js`) is a problem. */
    private async find(name: string): Promise<{ name: string; language: 'ts' | 'js'; code: string; bytes: number; updatedAt: Date; problems: string[] }> {
        if (!SCRIPT_NAME.test(name) || name === LIB) throw new ScriptError(StatusCode.NotFound, 'api.script.notFound', `There is no script ${name}: scripts__list shows them.`);
        const found: { language: 'ts' | 'js'; stat: fsSync.Stats }[] = [];
        for (const language of ['ts', 'js'] as const) {
            const stat = await fs.stat(this.file(name, language)).catch(() => null);
            if (stat?.isFile()) found.push({ language, stat });
        }
        const first = found[0];
        if (!first) throw new ScriptError(StatusCode.NotFound, 'api.script.notFound', `There is no script ${name}: scripts__list shows them.`);
        const problems = found.length > 1 ? [`There are two files, ${name}.ts and ${name}.js: delete one.`] : [];
        if (first.stat.size > SCRIPT_MAX_BYTES) problems.push(`It is larger than ${SCRIPT_MAX_BYTES / 1024} KB.`);
        const code = first.stat.size > SCRIPT_MAX_BYTES ? '' : await fs.readFile(this.file(name, first.language), 'utf8');
        return { name, language: first.language, code, bytes: first.stat.size, updatedAt: first.stat.mtime, problems };
    }

    private header(code: string): ScriptHeader {
        return parseHeader(code, { timeoutMs: this.settings.timeout, timeoutMaxMs: this.settings.timeoutMax, memoryMb: this.settings.memory, memoryMaxMb: SCRIPT_MEMORY_MAX });
    }

    private checkName(name: string): void {
        if (!SCRIPT_NAME.test(name) || name === LIB)
            throw new ScriptError(StatusCode.BadRequest, 'api.script.badName', `"${name}" can’t be a script’s name: lowercase letters, digits, - and _, up to 64, and not "lib".`);
    }

    private file(name: string, language: 'ts' | 'js'): string {
        return path.join(this.scriptsDir, `${name}.${language}`);
    }

    /** Keeps a script's text as a version (`<dir>/versions/<name>/<ms>.<ext>`), the last 20. */
    private async keepVersion(name: string, code: string, language: 'ts' | 'js'): Promise<void> {
        const dir = path.join(this.settings.dir, 'versions', name);
        await fs.mkdir(dir, { recursive: true });
        let at = this.now().getTime();
        while (fsSync.existsSync(path.join(dir, `${at}.ts`)) || fsSync.existsSync(path.join(dir, `${at}.js`))) at++;
        await fs.writeFile(path.join(dir, `${at}.${language}`), code, { mode: 0o600 });
        const versions = await this.versions(name);
        for (const old of versions.slice(SCRIPT_VERSIONS_KEEP)) for (const ext of ['ts', 'js']) await fs.rm(path.join(dir, `${old.id}.${ext}`), { force: true });
    }

    /** A script's versions, newest first. */
    private async versions(name: string): Promise<{ id: string; at: Date; bytes: number }[]> {
        const dir = path.join(this.settings.dir, 'versions', name);
        const entries = await fs.readdir(dir).catch(() => [] as string[]);
        const versions = await Promise.all(
            entries
                .filter((entry) => /^\d+\.(ts|js)$/.test(entry))
                .map(async (entry) => {
                    const id = entry.replace(/\.(ts|js)$/, '');
                    return { id, at: new Date(Number(id)), bytes: (await fs.stat(path.join(dir, entry))).size };
                })
        );
        return versions.sort((a, b) => Number(b.id) - Number(a.id));
    }

    /** The run waiting or going for a script, if any. */
    private activeRun(name: string): Id | null {
        for (const [id, entry] of this.live) if (entry.script === name) return id;
        return null;
    }

    private async runRecord(id: Id): Promise<ScriptRun> {
        const run = await this.db.assistant.scriptRun.findOne(id);
        if (!run) throw new ScriptError(StatusCode.NotFound, 'api.script.runNotFound', `There is no run ${id}: scripts__runs lists them.`);
        return run;
    }

    /** A run whose changes can be undone now. */
    private async undoable(id: Id): Promise<ScriptRun> {
        const run = await this.runRecord(id);
        if (this.live.has(id)) throw new ScriptError(StatusCode.Conflict, 'api.script.running', `Run ${id} is still going: stop it or wait for it first.`);
        if (run.undo.undoneAt) throw new ScriptError(StatusCode.Gone, 'api.script.undoGone', `Run ${id} was undone already.`);
        if (!run.undo.kept) throw new ScriptError(StatusCode.Gone, 'api.script.undoGone', `Run ${id} can’t be undone: ${run.undo.note || 'its snapshot isn’t kept any more'}.`);
        return run;
    }

    private undoDir(id: Id): string {
        return path.join(this.settings.dir, 'undo', String(id));
    }

    private logFile(id: Id): string {
        return path.join(this.settings.dir, 'runs', `${id}.log`);
    }

    /** Deletes runs with their log and undo. */
    private async deleteRuns(runs: ScriptRun[]): Promise<void> {
        for (const run of runs) {
            await fs.rm(this.logFile(run._id), { force: true });
            await dropSnapshot(this.undoDir(run._id));
        }
        await this.db.assistant.scriptRun.deleteMany(runs.map((run) => run._id));
    }

    /**
     * Keeps the last runs of each script, one-offs and commands (`keepRuns`); and undo for the last `undoKeep` runs that
     * wrote, or `undoDays` days, whichever keeps more.
     */
    private async prune(ended?: Id): Promise<void> {
        const all = (await this.db.assistant.scriptRun.findAll()).filter((run) => run._id === ended || (!this.live.has(run._id) && run.status !== 'queued' && run.status !== 'running'));
        const groups = new Map<string, ScriptRun[]>();
        for (const run of all) {
            const key = run.kind === 'script' ? `script:${run.script}` : run.kind;
            groups.set(key, [...(groups.get(key) ?? []), run]);
        }
        const old: ScriptRun[] = [];
        for (const [key, runs] of groups) {
            const keep = key.startsWith('script:') ? this.settings.keepRuns.script : this.settings.keepRuns[key as 'oneoff' | 'command'];
            old.push(...runs.slice(0, Math.max(0, runs.length - keep)));
        }
        if (old.length) await this.deleteRuns(old);
        const gone = new Set(old.map((run) => run._id));
        const kept = all.filter((run) => !gone.has(run._id) && run.undo.kept).reverse();
        const cutoff = this.now().getTime() - this.settings.undoDays * 86_400_000;
        for (const [index, run] of kept.entries()) {
            if (index < this.settings.undoKeep || (run.endedAt ?? run.queuedAt).getTime() >= cutoff) continue;
            await dropSnapshot(this.undoDir(run._id));
            await this.db.assistant.scriptRun.replaceOne({ ...run, undo: { ...run.undo, kept: false, note: 'its snapshot was let go' } });
        }
    }
}

/** sha256 of a text, hex. */
function hash(text: string): string {
    return crypto.createHash('sha256').update(text).digest('hex');
}

function shorten(text: string, max: number): string {
    const line = text.replace(/\s+/g, ' ').trim();
    return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function list(items: string[]): string {
    if (items.length <= 5) return items.join(', ');
    return `${items.slice(0, 5).join(', ')} and ${items.length - 5} more`;
}

/** "Programs: ffmpeg, ffprobe (new)." */
function describePrograms(programs: string[], missing: string[]): string {
    if (programs.length === 0) return 'No programs.';
    return `Programs: ${programs.map((program) => (missing.includes(program) ? `${program} (new)` : program)).join(', ')}.`;
}

/** "ffmpeg and the network". */
function describeMissing(missing: { programs: string[]; network: boolean }): string {
    const parts = [...missing.programs, ...(missing.network ? ['the network'] : [])];
    return parts.length <= 1 ? (parts[0] ?? 'nothing') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/** What Always will make: "Always allow ffmpeg, ffprobe", "Always allow site-check the network". */
function alwaysLabel(missing: { programs: string[]; network: boolean }, script: string | null): string {
    if (missing.programs.length && missing.network && script) return `Always allow ${missing.programs.join(', ')} and ${script}’s network`;
    if (missing.programs.length && missing.network) return `Always allow ${missing.programs.join(', ')} with the network`;
    if (missing.network && script) return `Always allow ${script} the network`;
    if (missing.network) return 'Always allow the network';
    return `Always allow ${missing.programs.join(', ')}`;
}

/** A run's name in a notification: the script, or the start of the line. */
export function runTitle(run: ScriptRun): string {
    if (run.kind === 'script') return run.script;
    if (run.kind === 'command') return shorten(run.code ?? '', 50);
    return 'a one-off';
}

/** How a run ended, in a line: "finished in 1 min 48 s: Wrote …", "failed: …". */
export function endText(run: ScriptRun): string {
    const took = run.durationMs !== null ? ` in ${duration(run.durationMs)}` : '';
    const first = (text: string) => text.trim().split('\n').at(0)?.slice(0, 300) ?? '';
    if (run.status === 'done') return `finished${took}${run.output.trim() ? `: ${first(run.output)}` : ', nothing printed.'}`;
    if (run.status === 'refused') return `was refused: ${run.note}`;
    if (run.status === 'stopped') return `was stopped${took}.`;
    if (run.status === 'timeout') return `took too long and was stopped${took}.`;
    if (run.status === 'output') return `printed too much and was stopped${took}.`;
    const why =
        first(
            run.errors
                .split('\n')
                .filter((line) => line.trim())
                .at(-1) ?? ''
        ) ||
        run.note ||
        `exit ${run.exitCode}`;
    return `failed${took}: ${why}`;
}

/** "1 min 48 s", "0.4 s". */
export function duration(ms: number): string {
    if (ms < 10_000) return `${(ms / 1000).toFixed(1)} s`;
    const seconds = Math.round(ms / 1000);
    if (seconds < 60) return `${seconds} s`;
    const minutes = Math.floor(seconds / 60);
    return `${minutes} min${seconds % 60 ? ` ${seconds % 60} s` : ''}`;
}
