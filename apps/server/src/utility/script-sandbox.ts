import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The sandbox every script, command and one-off runs in (docs/scripts.md, The sandbox), ported from v1's
// plugins/scripts/runner.ts and widened. bubblewrap holds everything: a filesystem of its own (the system read-only, the
// allowed folders read-write, the scripts read-only, nothing else of the data folder or the home folder), no network
// unless asked for, its own process list, a clean environment, no privileges. A script also runs under Node's permission
// model, a second layer. There is no way to run without it: no bubblewrap, no run.

/** The most a run may print, stdout and stderr together: past it, it is killed (`output`). */
export const SANDBOX_OUTPUT_MAX = 1_000_000;
/** After SIGTERM, how long before SIGKILL. */
const KILL_AFTER_MS = 5_000;
/** The programs' search path inside. */
export const SANDBOX_PATH = '/usr/local/bin:/usr/bin:/bin';
/** From `/etc`, what programs need: bound read-only when it is there. */
const ETC_ALWAYS = ['alternatives', 'ld.so.cache', 'ld.so.conf', 'ld.so.conf.d', 'ssl', 'ca-certificates', 'localtime', 'fonts', 'mime.types', 'magic', 'mailcap'];
/** From `/etc`, what the network needs: only with it. */
const ETC_NETWORK = ['resolv.conf', 'hosts', 'nsswitch.conf', 'gai.conf', 'host.conf'];
/** The system's folders, read-only (or as the symbolic links they are: `/bin` → `usr/bin` on a merged `/usr`). */
const SYSTEM_DIRS = ['/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libx32'];
/** Where a one-off's code is, inside. */
const ONEOFF_FILE = '/run/jarvis/oneoff.ts';

/** What to run, and what it may reach. Every path is absolute. */
export interface SandboxSpec {
    /** A saved script (`file`), a one-off (`code`, read-only), or a command (`command`, under bash). */
    kind: 'script' | 'oneoff' | 'command';
    /** The workspace: the working folder, so `sandbox/…` paths are the Workspace tools' paths. */
    workspaceDir: string;
    /** The allowed folders (`workspace/sandbox/`): read-write, but read-only for a one-off. */
    folders: string[];
    /** `workspace/scripts/`, read-only. */
    scriptsDir: string;
    /** A script's file (under `scriptsDir`). */
    file?: string;
    /** A one-off's code. */
    code?: string;
    /** A command's line. */
    command?: string;
    args: string[];
    /** Whether the network is there (`--share-net`, and `--allow-net` for a script). */
    network: boolean;
    /** A script may start programs (`--allow-child-process`). */
    programs: boolean;
    timeoutMs: number;
    memoryMb: number;
    /** A script's own folder, kept between runs, read-write (`JARVIS_STATE`). */
    stateDir?: string;
    /** A one-off's files to read from the workspace, read-only, for this run only. */
    readFiles?: string[];
    /** Added to the environment (`JARVIS_SCRIPT`, `JARVIS_RUN`, `JARVIS_BY`). */
    env?: Record<string, string>;
    /** The time zone inside: Jarvis's own by default. */
    timeZone?: string;
}

/** How a run ended. */
export interface SandboxResult {
    exitCode: number | null;
    signal: NodeJS.Signals | null;
    /** `exit`: by itself; `timeout`, `output` (printed too much) and `stopped`: killed by Jarvis; `memory`: killed for its memory. */
    ended: 'exit' | 'timeout' | 'output' | 'stopped' | 'memory';
    ms: number;
    /** All it printed, to `SANDBOX_OUTPUT_MAX`. */
    stdout: string;
    stderr: string;
}

/** A run under way. */
export interface SandboxProcess {
    result: Promise<SandboxResult>;
    /** Stops it: SIGTERM to the whole group, SIGKILL 5 s later. */
    stop(): void;
}

/** What the sandbox found on this machine (`checkSandbox`). */
export interface SandboxCheck {
    ok: boolean;
    /** Why not, in words with what to do. */
    error: string | null;
    bwrap: string | null;
    /** How the whole tree's memory is held: a cgroup through the user's systemd, else `prlimit` on a command's shell. */
    memory: 'cgroup' | 'prlimit';
}

/** bubblewrap's path, or null. */
export function findBwrap(): string | null {
    for (const candidate of ['/usr/bin/bwrap', '/bin/bwrap', '/usr/local/bin/bwrap']) if (fs.existsSync(candidate)) return candidate;
    return null;
}

/** The Node that runs scripts: Jarvis's own (Node 26). */
export function findNode(): string {
    return fs.realpathSync(process.execPath);
}

/**
 * Checks once that a sandbox starts here (bubblewrap installed, user namespaces allowed), as v1's `checkSandbox`; and
 * whether the user's systemd can hold a run's memory in a cgroup.
 */
export function checkSandbox(): SandboxCheck {
    const bwrap = findBwrap();
    const cgroup = canUseCgroup();
    if (!bwrap) return { ok: false, error: 'bubblewrap isn’t installed: sudo apt install bubblewrap', bwrap: null, memory: cgroup ? 'cgroup' : 'prlimit' };
    const test = spawnSync(bwrap, ['--ro-bind', '/', '/', '--unshare-all', '--die-with-parent', 'true'], { encoding: 'utf8', timeout: 5000 });
    if (test.status !== 0) {
        const why = (test.stderr || test.error?.message || `exit ${test.status}`).trim();
        return { ok: false, error: `bubblewrap can’t start a sandbox here: ${why}`, bwrap, memory: cgroup ? 'cgroup' : 'prlimit' };
    }
    return { ok: true, error: null, bwrap, memory: cgroup ? 'cgroup' : 'prlimit' };
}

/** Whether `systemd-run --user --scope` works (a user session with systemd). */
function canUseCgroup(): boolean {
    if (!fs.existsSync('/usr/bin/systemd-run')) return false;
    const test = spawnSync('/usr/bin/systemd-run', ['--user', '--scope', '--quiet', '--collect', '--expand-environment=no', '-p', 'MemoryMax=64M', 'true'], { encoding: 'utf8', timeout: 5000 });
    return test.status === 0;
}

/** Whether a program by name can run inside: found in the sandbox's `PATH` (what is installed in `/usr`). */
export function programInstalled(name: string): boolean {
    if (!/^[\w.+-]+$/.test(name)) return false;
    return SANDBOX_PATH.split(':').some((dir) => {
        try {
            fs.accessSync(path.join(dir, name), fs.constants.X_OK);
            return true;
        } catch {
            return false;
        }
    });
}

/**
 * bubblewrap's arguments for a run: the filesystem, the namespaces and the environment. `scratch` is a folder of the
 * host's for this run's made-up `/etc/passwd` and a one-off's code.
 */
export function sandboxArgs(spec: SandboxSpec, scratch: string): string[] {
    const args: string[] = [];
    // Empty first, so the binds below show through (a data folder may be under /tmp).
    args.push('--tmpfs', '/tmp');
    for (const dir of SYSTEM_DIRS) {
        const stat = lstat(dir);
        if (!stat) continue;
        if (stat.isSymbolicLink()) args.push('--symlink', fs.readlinkSync(dir), dir);
        else args.push('--ro-bind', dir, dir);
    }
    for (const name of [...ETC_ALWAYS, ...(spec.network ? ETC_NETWORK : [])]) args.push('--ro-bind-try', `/etc/${name}`, `/etc/${name}`);
    args.push('--ro-bind', path.join(scratch, 'passwd'), '/etc/passwd', '--ro-bind', path.join(scratch, 'group'), '/etc/group');
    // Node's own folder (~/.nvm/versions/node/v26…), unless it is under /usr already.
    const nodeHome = path.dirname(path.dirname(findNode()));
    if (!nodeHome.startsWith('/usr/')) args.push('--ro-bind', nodeHome, nodeHome);
    // The workspace holds only the allowed folders and the scripts.
    args.push('--dir', spec.workspaceDir);
    const readOnly = spec.kind === 'oneoff';
    for (const folder of spec.folders) args.push(readOnly ? '--ro-bind' : '--bind', folder, folder);
    if (fs.existsSync(spec.scriptsDir)) args.push('--ro-bind', spec.scriptsDir, spec.scriptsDir);
    for (const file of spec.readFiles ?? []) args.push('--ro-bind', file, file);
    if (spec.stateDir) args.push('--bind', spec.stateDir, spec.stateDir);
    if (spec.kind === 'oneoff') args.push('--ro-bind', path.join(scratch, 'oneoff.ts'), ONEOFF_FILE);
    args.push('--proc', '/proc', '--dev', '/dev');
    args.push('--unshare-all', ...(spec.network ? ['--share-net'] : []), '--die-with-parent', '--new-session', '--cap-drop', 'ALL', '--clearenv');
    const env: Record<string, string> = {
        PATH: SANDBOX_PATH,
        HOME: '/tmp',
        TMPDIR: '/tmp',
        LANG: process.env.LANG || 'C.UTF-8',
        TZ: spec.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
        USER: 'jarvis',
        ...(spec.stateDir ? { JARVIS_STATE: spec.stateDir } : {}),
        ...spec.env
    };
    for (const [name, value] of Object.entries(env)) args.push('--setenv', name, value);
    args.push('--chdir', spec.workspaceDir);
    return args;
}

/** What runs inside bubblewrap: Node under its permissions, or bash. */
export function innerCommand(spec: SandboxSpec): string[] {
    if (spec.kind === 'command') return ['/bin/bash', '--noprofile', '--norc', '-c', spec.command ?? '', 'jarvis', ...spec.args];
    const readOnly = spec.kind === 'oneoff';
    const nodeHome = path.dirname(path.dirname(findNode()));
    const reads = [...spec.folders, spec.scriptsDir, '/tmp', nodeHome, ...(spec.stateDir ? [spec.stateDir] : []), ...(spec.readFiles ?? []), ...(readOnly ? [ONEOFF_FILE] : [])];
    const writes = readOnly ? ['/tmp'] : [...spec.folders, '/tmp', ...(spec.stateDir ? [spec.stateDir] : [])];
    return [
        findNode(),
        '--permission',
        ...reads.map((dir) => `--allow-fs-read=${dir}`),
        ...writes.map((dir) => `--allow-fs-write=${dir}`),
        ...(spec.network && !readOnly ? ['--allow-net'] : []),
        ...(spec.programs && !readOnly ? ['--allow-child-process'] : []),
        `--max-old-space-size=${spec.memoryMb}`,
        '--disable-warning=ExperimentalWarning',
        '--disable-warning=SecurityWarning',
        readOnly ? ONEOFF_FILE : (spec.file ?? ''),
        ...spec.args
    ];
}

/**
 * Starts a run in the sandbox. Never without it: `check` must say it works. The run is its own process group (bwrap,
 * and everything inside dies with it), started with `nice`; its memory is held by a cgroup where the user's systemd is
 * there, else (a command) by `prlimit`; and it is killed past its time or its output.
 */
export function startSandbox(spec: SandboxSpec, check: SandboxCheck): SandboxProcess {
    if (!check.ok || !check.bwrap) {
        const error = new Error(check.error ?? 'The sandbox isn’t available.');
        return { result: Promise.reject(error), stop: () => undefined };
    }
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-run-'));
    const uid = process.getuid?.() ?? 1000;
    const gid = process.getgid?.() ?? 1000;
    fs.writeFileSync(path.join(scratch, 'passwd'), `jarvis:x:${uid}:${gid}:Jarvis:/tmp:/bin/bash\nnobody:x:65534:65534:nobody:/nonexistent:/usr/sbin/nologin\n`);
    fs.writeFileSync(path.join(scratch, 'group'), `jarvis:x:${gid}:\nnogroup:x:65534:\n`);
    if (spec.kind === 'oneoff') fs.writeFileSync(path.join(scratch, 'oneoff.ts'), spec.code ?? '');
    const bwrap = [check.bwrap, ...sandboxArgs(spec, scratch), ...innerCommand(spec)];
    const limited =
        check.memory === 'cgroup'
            ? ['/usr/bin/systemd-run', '--user', '--scope', '--quiet', '--collect', '--expand-environment=no', '-p', `MemoryMax=${spec.memoryMb}M`, '-p', 'MemorySwapMax=0', '--', ...bwrap]
            : spec.kind === 'command'
              ? ['/usr/bin/prlimit', `--data=${spec.memoryMb * 1024 * 1024}`, '--', ...bwrap]
              : bwrap;
    const [command, ...args] = ['/usr/bin/nice', '-n', '10', ...limited];

    const started = Date.now();
    const child = spawn(command!, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: hostEnv() });
    const output = new Output();
    let ended: SandboxResult['ended'] | null = null;
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    const signalGroup = (signal: NodeJS.Signals) => {
        try {
            if (child.pid) process.kill(-child.pid, signal);
        } catch {
            // Gone already.
        }
    };
    const end = (why: Exclude<SandboxResult['ended'], 'exit' | 'memory'>) => {
        if (ended) return;
        ended = why;
        signalGroup('SIGTERM');
        killTimer = setTimeout(() => signalGroup('SIGKILL'), KILL_AFTER_MS);
        killTimer.unref?.();
    };
    const timer = setTimeout(() => end('timeout'), spec.timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => output.add('out', chunk) || end('output'));
    child.stderr.on('data', (chunk: Buffer) => output.add('err', chunk) || end('output'));

    const result = new Promise<SandboxResult>((resolve, reject) => {
        child.once('error', (error) => {
            clearTimeout(timer);
            fs.rmSync(scratch, { recursive: true, force: true });
            reject(error);
        });
        child.once('close', (code, signal) => {
            clearTimeout(timer);
            if (killTimer) clearTimeout(killTimer);
            // Whatever is left of the group (a program that left bwrap's group can't: it is in bwrap's namespace).
            signalGroup('SIGKILL');
            fs.rmSync(scratch, { recursive: true, force: true });
            // Killed with nothing of ours asking: its memory (the cgroup's OOM killer, or Node's heap). When the OOM killer
            // takes a process of the scope, systemd stops the scope too (its OOMPolicy), and that is a SIGTERM to us.
            const oomStop = check.memory === 'cgroup' && (signal === 'SIGTERM' || code === 143);
            const memory = !ended && (signal === 'SIGKILL' || code === 137 || oomStop || /JavaScript heap out of memory|Reached heap limit/.test(output.err()));
            resolve({ exitCode: code, signal, ended: ended ?? (memory ? 'memory' : 'exit'), ms: Date.now() - started, stdout: output.out(), stderr: output.err() });
        });
    });
    return { result, stop: () => end('stopped') };
}

/** A run's output, up to `SANDBOX_OUTPUT_MAX` in all; `add` says false once it is past it. */
class Output {
    private readonly chunks: { out: Buffer[]; err: Buffer[] } = { out: [], err: [] };
    private size = 0;

    add(stream: 'out' | 'err', chunk: Buffer): boolean {
        const room = SANDBOX_OUTPUT_MAX - this.size;
        if (room > 0) this.chunks[stream].push(chunk.length > room ? chunk.subarray(0, room) : chunk);
        this.size += chunk.length;
        return this.size <= SANDBOX_OUTPUT_MAX;
    }

    out(): string {
        return Buffer.concat(this.chunks.out).toString('utf8');
    }

    err(): string {
        return Buffer.concat(this.chunks.err).toString('utf8');
    }
}

/** Node's stack traces without the lines from its own internals, and without its version line. */
export function cleanErrors(stderr: string): string {
    return stderr
        .split('\n')
        .filter((line) => !/^\s+at .*(node:internal|\(node:)/.test(line) && !/^Node\.js v\d/.test(line))
        .join('\n')
        .trim();
}

function lstat(file: string): fs.Stats | null {
    try {
        return fs.lstatSync(file);
    } catch {
        return null;
    }
}

/** The environment of the programs that start the sandbox (systemd-run reaches the user's systemd with it); bwrap clears it inside. */
function hostEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {};
    for (const name of ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']) if (process.env[name]) env[name] = process.env[name];
    return env;
}
