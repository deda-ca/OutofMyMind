import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Database } from '../../src/db/index.ts';
import { ScriptModel, type RunRequest, type ScriptSandbox } from '../../src/models/script.ts';
import type { Notification, NotificationSend, NotificationSource, Schedule } from '../../src/types/index.ts';
import { AppError, createLogger, generateId } from '../../src/utility/index.ts';
import type { SandboxCheck, SandboxProcess, SandboxResult, SandboxSpec } from '../../src/utility/script-sandbox.ts';

// The script model (docs/scripts.md) with a fake sandbox: what a run needs and whether it asks, rules, the queue, the
// background hand-off, Stop, undo, pruning, schedules' runs, and the Vault filter. The fake runs a function on the
// host instead of a sandbox, so a run can write into sandbox/ as a real one would.

/** A run the fake holds until the test lets it end. */
interface Held {
    spec: SandboxSpec;
    end: (result?: Partial<SandboxResult>) => void;
}

class FakeSandbox implements ScriptSandbox {
    ok = true;
    specs: SandboxSpec[] = [];
    held: Held[] = [];
    /** What a run does; resolves with its result. Default: prints "ok". */
    behave: (spec: SandboxSpec) => Promise<Partial<SandboxResult>> | 'hold' = async () => ({ stdout: 'ok\n' });

    check(): SandboxCheck {
        return this.ok
            ? { ok: true, error: null, bwrap: '/usr/bin/bwrap', memory: 'cgroup' }
            : { ok: false, error: 'bubblewrap isn’t installed: sudo apt install bubblewrap', bwrap: null, memory: 'prlimit' };
    }

    start(spec: SandboxSpec): SandboxProcess {
        this.specs.push(spec);
        const full = (partial: Partial<SandboxResult>): SandboxResult => ({ exitCode: 0, signal: null, ended: 'exit', ms: 12, stdout: '', stderr: '', ...partial });
        const behaviour = this.behave(spec);
        if (behaviour === 'hold') {
            let end!: (result?: Partial<SandboxResult>) => void;
            const result = new Promise<SandboxResult>((resolve) => (end = (partial = {}) => resolve(full(partial))));
            this.held.push({ spec, end });
            return { result, stop: () => end({ ended: 'stopped', exitCode: null, signal: 'SIGTERM' }) };
        }
        return { result: behaviour.then(full), stop: () => undefined };
    }
}

class FakeNotifier {
    sent: { input: NotificationSend; source: NotificationSource }[] = [];
    async send(input: NotificationSend, source: NotificationSource): Promise<Notification> {
        this.sent.push({ input, source });
        return { _id: this.sent.length } as Notification;
    }
}

let dir: string;
let files: string;
let db: Database;
let sandbox: FakeSandbox;
let notifier: FakeNotifier;
let model: ScriptModel;
let switches = { external: true, destructive: true, provider: true };
let cancelled: number[];

const settings = (scriptDir: string) => ({
    dir: scriptDir,
    timeout: 60_000,
    timeoutMax: 3_600_000,
    memory: 512,
    concurrent: 2,
    wait: 30_000,
    keepRuns: { script: 3, oneoff: 2, command: 2 },
    undoKeep: 20,
    undoDays: 7
});

const EXTRACT = `/**
 * Extracts the audio of a video.
 *
 * @arg video  The video.
 * @arg [format]  mp3 or flac.
 * @programs ffmpeg ffprobe
 * @timeout 30m
 */
console.log('ok');
`;

const SITE_CHECK = `/** Checks the site.\n * @network\n */\nawait fetch('https://example.com');\n`;

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-script-'));
    files = path.join(dir, 'files');
    db = new Database(path.join(dir, 'db.json'), createLogger({ console: false }));
    await db.connect();
    sandbox = new FakeSandbox();
    notifier = new FakeNotifier();
    switches = { external: true, destructive: true, provider: true };
    cancelled = [];
    model = new ScriptModel({
        logger: createLogger({ console: false }),
        db,
        workspaceDir: files,
        settings: settings(path.join(dir, 'script')),
        notifier,
        filter: (text) => text.replaceAll('hunter2', '[secret]'),
        switches: async () => switches,
        cancelSchedule: async (id) => void cancelled.push(id),
        sandbox,
        installed: (name) => name !== 'yt-dlp'
    });
    await model.start();
});

afterEach(async () => {
    await model.stop();
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

const conversation = (request: Partial<RunRequest>): RunRequest => ({ kind: 'script', args: [], by: { kind: 'conversation', id: 7 }, readOutside: false, ...request });

/** Plans and runs, as the tool does with your answer, and waits for the end. */
async function runToEnd(request: RunRequest, how: 'once' | 'always' | null = null) {
    const plan = await model.plan(request);
    const run = await model.run(plan, { how });
    return (await model.wait(run._id, 5000)).run;
}

describe('start', () => {
    it('makes sandbox/ and scripts/, and lists sandbox as the one allowed folder', async () => {
        expect(fs.statSync(path.join(files, 'sandbox')).isDirectory()).toBe(true);
        expect(fs.statSync(path.join(files, 'scripts')).isDirectory()).toBe(true);
        const list = await model.list();
        expect(list.folders.map((folder) => [folder.path, folder.access])).toEqual([['sandbox', 'write']]);
        expect(list.sandbox).toEqual({ ok: true, error: null });
    });

    it('without the sandbox, says why, and no run starts', async () => {
        sandbox.ok = false;
        await model.start();
        expect(model.status().error).toMatch(/bubblewrap/);
        await expect(model.run(await model.plan(conversation({ kind: 'oneoff', code: '1' })), { how: null })).rejects.toMatchObject({ key: 'api.script.sandbox' });
    });
});

describe('save', () => {
    it('saves a script, checks it, and keeps what it replaced as a version', async () => {
        const saved = await model.save('extract-audio', { code: EXTRACT });
        expect(saved.created).toBe(true);
        expect(saved.view).toMatchObject({
            name: 'extract-audio',
            path: 'scripts/extract-audio.ts',
            description: 'Extracts the audio of a video.',
            missing: { programs: ['ffmpeg', 'ffprobe'], network: false }
        });
        await model.save('extract-audio', { edits: [{ find: "console.log('ok');", replace: "console.log('done');" }] });
        const detail = await model.get('extract-audio');
        expect(detail.code).toContain("console.log('done');");
        expect(detail.versions).toHaveLength(1);
        await model.restore('extract-audio', detail.versions[0]!.id);
        expect((await model.get('extract-audio')).code).toContain("console.log('ok');");
    });

    it('refuses a bad name, a header with problems, code that doesn’t run as TypeScript, and a program that isn’t installed', async () => {
        await expect(model.save('Bad Name', { code: EXTRACT })).rejects.toMatchObject({ key: 'api.script.badName' });
        await expect(model.save('lib', { code: EXTRACT })).rejects.toMatchObject({ key: 'api.script.badName' });
        await expect(model.save('x', { code: 'console.log(1);' })).rejects.toMatchObject({ key: 'api.script.badHeader' });
        await expect(model.save('x', { code: '/** Hi. */\nenum A { B }\n' })).rejects.toMatchObject({ key: 'api.script.notTypeScript' });
        await expect(model.save('x', { code: '/** Hi.\n@programs yt-dlp */\n' })).rejects.toMatchObject({ key: 'api.script.notInstalled' });
        await expect(model.save('x', { edits: [{ find: 'a', replace: 'b' }] })).rejects.toMatchObject({ key: 'api.script.notFound' });
    });

    it('a file changed by hand with a problem is listed with it and refuses to run', async () => {
        fs.writeFileSync(path.join(files, 'scripts', 'broken.ts'), '/** Broken.\n@writes sandbox */\n');
        expect((await model.view('broken')).problems).toEqual([expect.stringMatching(/@writes/)]);
        const plan = await model.plan(conversation({ name: 'broken' }));
        expect(plan.refused).toMatch(/has problems/);
        await expect(model.run(plan, { how: 'once' })).rejects.toMatchObject({ key: 'api.script.refused' });
    });

    it('delete keeps its last version, takes its script rule and runs, and cancels its schedules', async () => {
        await model.save('site-check', { code: SITE_CHECK });
        await runToEnd(conversation({ name: 'site-check' }), 'always');
        const scheduleId = generateId();
        await db.assistant.schedule.insertOne(scriptSchedule(scheduleId, 'site-check'));
        const result = await model.delete('site-check');
        expect(result.schedules).toEqual(['site-check']);
        expect(cancelled).toEqual([scheduleId]);
        expect(await model.rules()).toEqual([]);
        expect(await model.runs()).toEqual([]);
        expect(fs.readdirSync(path.join(dir, 'script', 'versions', 'site-check'))).toHaveLength(1);
    });
});

describe('what asks (docs/scripts.md, Permissions)', () => {
    it('a script with programs asks until Always makes a rule for each; fewer never asks', async () => {
        await model.save('extract-audio', { code: EXTRACT });
        const first = await model.plan(conversation({ name: 'extract-audio', args: ['sandbox/v.mp4'] }));
        expect(first).toMatchObject({ asks: true, always: 'Always allow ffmpeg, ffprobe', missing: { programs: ['ffmpeg', 'ffprobe'], network: false } });
        expect(first.summary).toBe('Run extract-audio with `sandbox/v.mp4`. Programs: ffmpeg (new), ffprobe (new). No network.');
        const run = await runToEnd(first.request, 'always');
        expect(run).toMatchObject({ status: 'done', approval: { how: 'always' }, output: 'ok\n' });
        expect((await model.rules()).map((rule) => [rule.kind, rule.name, rule.by.kind])).toEqual([
            ['program', 'ffprobe', 'conversation'],
            ['program', 'ffmpeg', 'conversation']
        ]);
        const again = await model.plan(conversation({ name: 'extract-audio', args: ['sandbox/v.mp4', 'flac'] }));
        expect(again.asks).toBe(false);
        const ran = await runToEnd(again.request);
        expect(ran.approval.how).toBe('rules');
        // One rule per program: a command with ffmpeg doesn't ask either.
        expect((await model.plan(conversation({ kind: 'command', command: 'ffmpeg -n -i sandbox/a.mp4 sandbox/a.mp3' }))).asks).toBe(false);
        expect((await model.rules()).find((rule) => rule.name === 'ffmpeg')?.uses).toBe(2);
    });

    it('a script with @network asks for its own rule', async () => {
        await model.save('site-check', { code: SITE_CHECK });
        const plan = await model.plan(conversation({ name: 'site-check' }));
        expect(plan).toMatchObject({ asks: true, always: 'Always allow site-check the network', missing: { programs: [], network: true } });
        await runToEnd(plan.request, 'always');
        expect((await model.rules()).map((rule) => [rule.kind, rule.name, rule.network])).toEqual([['script', 'site-check', true]]);
        expect(sandbox.specs.at(-1)).toMatchObject({ kind: 'script', network: true, programs: false });
    });

    it('a script with neither, and a one-off, never ask', async () => {
        await model.save('count', { code: '/** Counts. */\nconsole.log(1);\n' });
        expect((await model.plan(conversation({ name: 'count' }))).asks).toBe(false);
        const oneoff = await model.plan(conversation({ kind: 'oneoff', code: 'console.log(1 + 1)', readOutside: true }));
        expect(oneoff.asks).toBe(false);
        const run = await runToEnd(oneoff.request);
        expect(run).toMatchObject({ kind: 'oneoff', approval: { how: 'none' }, readOutside: true, code: 'console.log(1 + 1)' });
        expect(sandbox.specs.at(-1)).toMatchObject({ kind: 'oneoff', code: 'console.log(1 + 1)' });
    });

    it('a one-off may read files it names from the workspace', async () => {
        fs.writeFileSync(path.join(files, 'weight.md'), '80\n81\n');
        const plan = await model.plan(conversation({ kind: 'oneoff', code: 'x', read: ['weight.md'] }));
        expect(plan.readFiles).toEqual([path.join(files, 'weight.md')]);
        expect((await model.plan(conversation({ kind: 'oneoff', code: 'x', read: ['../db.json'] }))).refused).toMatch(/isn’t in the workspace/);
        expect((await model.plan(conversation({ kind: 'oneoff', code: 'x', read: ['nope.md'] }))).refused).toMatch(/no file nope.md/);
    });

    it('commands: every program, destructive and unreadable lines ask every time with no Always', async () => {
        const ls = await model.plan(conversation({ kind: 'command', command: 'ls sandbox | wc -l' }));
        expect(ls).toMatchObject({ asks: true, always: 'Always allow ls, wc' });
        await runToEnd(ls.request, 'always');
        expect((await model.plan(ls.request)).asks).toBe(false);
        const rm = await model.plan(conversation({ kind: 'command', command: 'ls && rm sandbox/old.tmp' }));
        expect(rm).toMatchObject({ asks: true, always: null, needs: { destructive: true } });
        expect(rm.summary).toMatch(/Deletes sandbox\/old\.tmp/);
        const hidden = await model.plan(conversation({ kind: 'command', command: 'bash x.sh' }));
        expect(hidden).toMatchObject({ asks: true, always: null });
        const unread = await model.plan(conversation({ kind: 'command', command: 'echo "open' }));
        expect(unread).toMatchObject({ asks: true, always: null, needs: { classified: false } });
    });

    it('a command with the network asks for it once per program', async () => {
        const plan = await model.plan(conversation({ kind: 'command', command: 'curl -s https://example.com', network: true }));
        expect(plan).toMatchObject({ asks: true, always: 'Always allow curl with the network' });
        await runToEnd(plan.request, 'always');
        expect((await model.rules())[0]).toMatchObject({ kind: 'program', name: 'curl', network: true });
        expect((await model.plan(plan.request)).asks).toBe(false);
        expect(sandbox.specs.at(-1)).toMatchObject({ kind: 'command', network: true });
    });

    it('refuses root, system packages and programs that aren’t installed, with the reason', async () => {
        expect((await model.plan(conversation({ kind: 'command', command: 'sudo ls' }))).refused).toMatch(/never run as root/);
        expect((await model.plan(conversation({ kind: 'command', command: 'apt install x' }))).refused).toMatch(/packages/);
        expect((await model.plan(conversation({ kind: 'command', command: 'yt-dlp x' }))).refused).toMatch(/yt-dlp isn’t installed/);
    });

    it('after reading from outside, everything that can change or send asks, with no Always', async () => {
        await model.save('count', { code: '/** Counts. */\nconsole.log(1);\n' });
        const script = await model.plan(conversation({ name: 'count', readOutside: true }));
        expect(script).toMatchObject({ asks: true, always: null });
        await runToEnd(conversation({ kind: 'command', command: 'ls' }), 'always');
        const command = await model.plan(conversation({ kind: 'command', command: 'ls', readOutside: true }));
        expect(command).toMatchObject({ asks: true, always: null });
        // Always isn't saved when it wasn't offered.
        await runToEnd(command.request, 'always');
        expect((await model.rules()).map((rule) => rule.name)).toEqual(['ls']);
    });

    it('the switches: External off refuses the network, Destructive off a destructive command', async () => {
        switches = { external: false, destructive: false, provider: true };
        expect((await model.plan(conversation({ kind: 'command', command: 'curl x', network: true }))).refused).toMatch(/External switch is off/);
        expect((await model.plan(conversation({ kind: 'command', command: 'rm sandbox/x' }))).refused).toMatch(/Destructive switch is off/);
    });

    it('a run that asks isn’t run without your OK', async () => {
        const plan = await model.plan(conversation({ kind: 'command', command: 'ls' }));
        await expect(model.run(plan, { how: null })).rejects.toMatchObject({ key: 'api.script.notAllowed' });
    });

    it('Run on the screen allows what it needs, saving rules when Always is ticked', async () => {
        await model.save('extract-audio', { code: EXTRACT });
        const run = await model.runFromScreen('extract-audio', { args: ['a.mp4'], always: true });
        await model.wait(run._id, 5000);
        expect((await db.assistant.scriptRun.findOne(run._id))?.approval.how).toBe('screen');
        expect((await model.rules()).every((rule) => rule.by.kind === 'screen')).toBe(true);
        expect((await model.view('extract-audio')).changedSinceAllowed).toBe(false);
        fs.appendFileSync(path.join(files, 'scripts', 'extract-audio.ts'), '// changed\n');
        expect((await model.view('extract-audio')).changedSinceAllowed).toBe(true);
    });
});

describe('running', () => {
    it('keeps the output filtered, its errors without Node’s internals, the whole output in a log, and what it changed', async () => {
        fs.writeFileSync(path.join(files, 'sandbox', 'old.tmp'), 'old\n');
        sandbox.behave = async (spec) => {
            fs.writeFileSync(path.join(spec.workspaceDir, 'sandbox', 'made.txt'), 'made\n');
            fs.rmSync(path.join(spec.workspaceDir, 'sandbox', 'old.tmp'));
            return { stdout: 'the key is hunter2\n', stderr: 'Error: boom hunter2\n    at x (node:internal/modules/run_main:1:1)\nNode.js v26.0.0\n', exitCode: 1 };
        };
        const run = await runToEnd(conversation({ kind: 'command', command: 'rm sandbox/old.tmp' }), 'once');
        expect(run).toMatchObject({ status: 'failed', exitCode: 1, output: 'the key is [secret]\n', errors: 'Error: boom [secret]' });
        expect(run.changes).toEqual({ created: ['sandbox/made.txt'], changed: [], deleted: ['sandbox/old.tmp'], inPlace: [] });
        expect(run.undo).toMatchObject({ kept: true, files: 1 });
        const detail = await model.runDetail(run._id);
        expect(detail.output).toContain('the key is [secret]');
        expect(detail.output).not.toContain('hunter2');

        expect(await model.undoPlan(run._id)).toBe(`Undo run ${run._id} (rm sandbox/old.tmp): Deletes sandbox/made.txt; brings back sandbox/old.tmp; can’t restore: none.`);
        const undone = await model.undo(run._id);
        expect(undone).toMatchObject({ restored: ['sandbox/old.tmp'], deleted: ['sandbox/made.txt'] });
        expect(fs.readFileSync(path.join(files, 'sandbox', 'old.tmp'), 'utf8')).toBe('old\n');
        await expect(model.undo(run._id)).rejects.toMatchObject({ key: 'api.script.undoGone' });
    });

    it('a one-off takes no snapshot; a run that changed nothing keeps none', async () => {
        const oneoff = await runToEnd(conversation({ kind: 'oneoff', code: '1' }));
        expect(oneoff.undo).toMatchObject({ kept: false, ms: null });
        const command = await runToEnd(conversation({ kind: 'command', command: 'ls' }), 'once');
        expect(command.undo).toMatchObject({ kept: false, note: 'nothing changed' });
        expect(command.undo.ms).not.toBeNull();
    });

    it('a run past the wait goes on in the background and notifies when it ends', async () => {
        await model.save('extract-audio', { code: EXTRACT });
        sandbox.behave = () => 'hold';
        const plan = await model.plan(conversation({ name: 'extract-audio', args: ['a.mp4'] }));
        const run = await model.run(plan, { how: 'always' });
        await until(() => sandbox.held.length === 1);
        const waited = await model.wait(run._id, 20);
        expect(waited.ended).toBe(false);
        expect(waited.run.status).toBe('running');
        sandbox.held[0]!.end({ stdout: 'Wrote sandbox/a.mp3 (38.2 MB).\n', ms: 108_000 });
        await until(() => notifier.sent.length === 1);
        expect(notifier.sent[0]).toMatchObject({
            input: { title: '📜 extract-audio', text: 'finished in 1 min 48 s: Wrote sandbox/a.mp3 (38.2 MB).' },
            source: { kind: 'script', id: run._id }
        });
    });

    it('one run per script, a limit at once, and Stop for running and waiting runs', async () => {
        await model.save('a', { code: '/** A. */\n' });
        await model.save('b', { code: '/** B. */\n' });
        await model.save('c', { code: '/** C. */\n' });
        sandbox.behave = () => 'hold';
        const runA = await model.run(await model.plan(conversation({ name: 'a' })), { how: null });
        await expect(model.run(await model.plan(conversation({ name: 'a' })), { how: null })).rejects.toMatchObject({ key: 'api.script.running' });
        const runB = await model.run(await model.plan(conversation({ name: 'b' })), { how: null });
        const runC = await model.run(await model.plan(conversation({ name: 'c' })), { how: null });
        await until(() => sandbox.held.length === 2);
        // Two at once: c waits its turn.
        expect((await db.assistant.scriptRun.findOne(runC._id))?.status).toBe('queued');
        expect(await model.stopRun(runC._id)).toBe(true);
        expect((await model.wait(runC._id, 1000)).run).toMatchObject({ status: 'stopped', note: 'Stopped before it started.' });
        expect(await model.stopScript('a')).toBe(runA._id);
        expect((await model.wait(runA._id, 1000)).run.status).toBe('stopped');
        sandbox.held[1]!.end();
        expect((await model.wait(runB._id, 1000)).run.status).toBe('done');
    });

    it('a reply stopped while it waits stops the run', async () => {
        sandbox.behave = () => 'hold';
        const run = await model.run(await model.plan(conversation({ kind: 'oneoff', code: 'for(;;){}' })), { how: null });
        await until(() => sandbox.held.length === 1);
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 10);
        const waited = await model.wait(run._id, 5000, controller.signal);
        expect(waited).toMatchObject({ ended: true, run: { status: 'stopped' } });
    });

    it('keeps the last runs of each kind, and deletes older ones with their logs', async () => {
        for (let index = 0; index < 4; index++) await runToEnd(conversation({ kind: 'oneoff', code: String(index) }));
        const runs = await model.runs({ kind: 'oneoff' });
        expect(runs.map((run) => run.code)).toEqual(['3', '2']);
        expect(fs.readdirSync(path.join(dir, 'script', 'runs'))).toHaveLength(2);
    });

    it('a run left by a previous Jarvis is marked stopped at start', async () => {
        sandbox.behave = () => 'hold';
        const run = await model.run(await model.plan(conversation({ kind: 'oneoff', code: '1' })), { how: null });
        await until(() => sandbox.held.length === 1);
        const other = new ScriptModel({ logger: createLogger({ console: false }), db, workspaceDir: files, settings: settings(path.join(dir, 'script')), notifier, sandbox });
        await other.start();
        expect((await db.assistant.scriptRun.findOne(run._id))?.status).toBe('stopped');
        sandbox.held[0]!.end();
    });
});

describe('rules and schedules', () => {
    it('removing a rule says which schedules will now be refused', async () => {
        await model.save('extract-audio', { code: EXTRACT });
        await runToEnd(conversation({ name: 'extract-audio', args: ['a'] }), 'always');
        await db.assistant.schedule.insertOne(scriptSchedule(generateId(), 'extract-audio'));
        const ffmpeg = (await model.rules()).find((rule) => rule.name === 'ffmpeg')!;
        expect(await model.removeRule(ffmpeg._id)).toEqual({ schedules: ['extract-audio'] });
        await expect(model.removeRule(ffmpeg._id)).rejects.toMatchObject({ key: 'api.script.ruleNotFound' });
        expect(await model.schedulable('extract-audio')).toMatch(/needs ffmpeg, which you haven’t allowed/);
    });

    it('a schedule runs only a script whose rules are all there; else a refused record at once', async () => {
        await model.save('site-check', { code: SITE_CHECK });
        const refused = await model.runScheduled('site-check', [], 5);
        expect(refused).toMatchObject({ status: 'refused', by: { kind: 'schedule', id: 5 } });
        expect(refused?.note).toMatch(/needs the network/);
        await runToEnd(conversation({ name: 'site-check' }), 'always');
        expect(await model.schedulable('site-check')).toBeNull();
        const ran = await model.runScheduled('site-check', [], 5);
        expect(ran).toMatchObject({ status: 'done', approval: { how: 'rules' } });
        switches = { ...switches, provider: false };
        expect(await model.runScheduled('site-check', [], 5)).toBeNull();
    });
});

describe('errors for the screen and words for the model', () => {
    it('a ScriptError is an AppError with a key, and words', async () => {
        const error = await model.view('nope').catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(AppError);
        expect(error).toMatchObject({ key: 'api.script.notFound', message: 'There is no script nope: scripts__list shows them.' });
    });
});

/** A script schedule in the database, as `schedule__set` makes one. */
function scriptSchedule(id: number, script: string): Schedule {
    const now = new Date();
    return {
        _id: id,
        createdAt: now,
        updatedAt: now,
        kind: 'script',
        title: script,
        message: '',
        instructions: '',
        start: now,
        repeat: { every: 'minute', interval: 15 },
        next: new Date(now.getTime() + 60_000),
        enabled: true,
        duration: null,
        pausedLeft: null,
        notify: { untilAcknowledged: false },
        snooze: 300_000,
        agent: null,
        allowChanges: false,
        conversationId: null,
        script,
        args: [],
        notifyOn: 'failure',
        failures: 0,
        source: { kind: 'conversation' },
        last: null
    };
}

/** Waits for a condition the model reaches on its own. */
async function until(check: () => boolean): Promise<void> {
    for (let tries = 0; tries < 200 && !check(); tries++) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(check()).toBe(true);
}
