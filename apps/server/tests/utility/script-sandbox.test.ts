import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkSandbox, cleanErrors, programInstalled, startSandbox, type SandboxSpec } from '../../src/utility/script-sandbox.ts';

// The sandbox (docs/scripts.md, The sandbox), ported from v1's plugins/test/scripts.test.ts and widened: these run only
// where bubblewrap can start a sandbox, and say why they are skipped elsewhere.

const check = checkSandbox();
const skip = !check.ok;
if (skip) console.warn(`Sandbox tests skipped: ${check.error}`);

let root: string;
let files: string;
let base: Omit<SandboxSpec, 'kind'>;

beforeEach(() => {
    // A data folder as Jarvis's: secrets beside the files folder, a note beside sandbox/.
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-test-'));
    files = path.join(root, 'files');
    fs.mkdirSync(path.join(files, 'sandbox'), { recursive: true });
    fs.mkdirSync(path.join(files, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(root, '.env'), 'SECRET=hunter2\n');
    fs.writeFileSync(path.join(root, 'db.json'), '{"secret":"hunter2"}\n');
    fs.writeFileSync(path.join(files, 'note.md'), 'my secret note\n');
    fs.writeFileSync(path.join(files, 'sandbox', 'data.csv'), 'item,price\nmilk,3.49\neggs,5.25\n');
    base = { filesDir: files, folders: [path.join(files, 'sandbox')], scriptsDir: path.join(files, 'scripts'), args: [], network: false, programs: false, timeoutMs: 10_000, memoryMb: 256 };
});

afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
});

function script(name: string, code: string): string {
    const file = path.join(files, 'scripts', name);
    fs.writeFileSync(file, code);
    return file;
}

describe.skipIf(skip)('the sandbox', () => {
    it('runs TypeScript as it is, with its arguments, in the files folder that holds only sandbox/ and scripts/', async () => {
        const file = script(
            'total.ts',
            `import fs from 'node:fs';
const rows: string[] = fs.readFileSync('sandbox/data.csv', 'utf8').trim().split('\\n').slice(1);
const total = rows.reduce((sum: number, row) => sum + Number(row.split(',')[1]), 0);
fs.writeFileSync('sandbox/total.txt', total.toFixed(2));
console.log('total', total.toFixed(2), process.argv[2], fs.readdirSync('.').sort().join(','), process.env.JARVIS_SCRIPT);
`
        );
        const result = await startSandbox({ ...base, kind: 'script', file, args: ['hello'], env: { JARVIS_SCRIPT: 'total' } }, check).result;
        expect(result.stderr).toBe('');
        expect(result.exitCode).toBe(0);
        expect(result.stdout.trim()).toBe('total 8.74 hello sandbox,scripts total');
        expect(fs.readFileSync(path.join(files, 'sandbox', 'total.txt'), 'utf8')).toBe('8.74');
    });

    it('can’t read .env, db.json, the home folder, a note beside sandbox/, or Jarvis’s environment', async () => {
        process.env.JARVIS_TEST_SECRET = 'hunter2';
        const file = script(
            'escape.ts',
            `import fs from 'node:fs';
const tries: Record<string, () => unknown> = {
    env: () => fs.readFileSync(${JSON.stringify(path.join(root, '.env'))}, 'utf8'),
    db: () => fs.readFileSync(${JSON.stringify(path.join(root, 'db.json'))}, 'utf8'),
    note: () => fs.readFileSync(${JSON.stringify(path.join(files, 'note.md'))}, 'utf8'),
    home: () => fs.readdirSync(${JSON.stringify(os.homedir())}),
    writeScripts: () => fs.writeFileSync(${JSON.stringify(path.join(files, 'scripts', 'x.ts'))}, 'x'),
    child: async () => (await import('node:child_process')).execSync('id'),
    network: () => fetch('http://127.0.0.1:9/', { signal: AbortSignal.timeout(2000) }),
    environ: () => { if (process.env.JARVIS_TEST_SECRET) return 1; throw new Error('none'); },
    parent: () => fs.readFileSync('/proc/1/environ', 'utf8').includes('hunter2') ? 1 : (() => { throw new Error('none') })()
};
for (const [name, attempt] of Object.entries(tries)) {
    try { await attempt(); console.log(name, 'ALLOWED'); } catch { console.log(name, 'blocked'); }
}
`
        );
        const result = await startSandbox({ ...base, kind: 'script', file }, check).result;
        delete process.env.JARVIS_TEST_SECRET;
        expect(result.exitCode).toBe(0);
        expect(result.stdout).not.toMatch(/ALLOWED/);
        expect(result.stdout.match(/blocked/g)?.length).toBe(9);
        expect(fs.existsSync(path.join(files, 'scripts', 'x.ts'))).toBe(false);
    });

    it('runs a command under bash, with the machine’s programs, where it sees only sandbox/ and scripts/', async () => {
        const result = await startSandbox(
            { ...base, kind: 'command', command: `ls; cat ${path.join(root, '.env')} || echo no-env; cat note.md || echo no-note; [[ -d sandbox ]] && echo {a,b}; wc -l < sandbox/data.csv` },
            check
        ).result;
        expect(result.stdout.split('\n').filter(Boolean)).toEqual(['sandbox', 'scripts', 'no-env', 'no-note', 'a b', '3']);
    });

    it.skipIf(!programInstalled('ffmpeg'))('ffmpeg runs, and writes into sandbox/', async () => {
        const result = await startSandbox(
            { ...base, kind: 'command', command: 'ffmpeg -hide_banner -loglevel error -f lavfi -i sine=frequency=440:duration=1 -n sandbox/tone.wav && echo made' },
            check
        ).result;
        expect(result.stderr).toBe('');
        expect(result.stdout.trim()).toBe('made');
        expect(fs.statSync(path.join(files, 'sandbox', 'tone.wav')).size).toBeGreaterThan(1000);
    });

    it('sudo can’t: no new privileges', async () => {
        const result = await startSandbox({ ...base, kind: 'command', command: 'sudo -n true && echo ROOT || echo refused' }, check).result;
        expect(result.stdout.trim()).toBe('refused');
    });

    it('a one-off reads sandbox/ and can’t write it, start programs or reach the network', async () => {
        const code = `import fs from 'node:fs';
console.log(fs.readFileSync('sandbox/data.csv', 'utf8').split('\\n').length);
for (const [name, attempt] of Object.entries({
    write: () => fs.writeFileSync('sandbox/x.txt', 'x'),
    child: async () => (await import('node:child_process')).execSync('id'),
    network: () => fetch('http://127.0.0.1:9/', { signal: AbortSignal.timeout(2000) })
})) { try { await attempt(); console.log(name, 'ALLOWED'); } catch { console.log(name, 'blocked'); } }
`;
        const result = await startSandbox({ ...base, kind: 'oneoff', code, network: true, programs: true }, check).result;
        expect(result.stdout.trim().split('\n')).toEqual(['4', 'write blocked', 'child blocked', 'network blocked']);
        expect(fs.existsSync(path.join(files, 'sandbox', 'x.txt'))).toBe(false);
    });

    it('a one-off reads the files it names from the files folder, read-only', async () => {
        const note = path.join(files, 'note.md');
        const code = `import fs from 'node:fs'; console.log(fs.readFileSync('note.md', 'utf8').trim()); try { fs.appendFileSync('note.md', 'x'); console.log('ALLOWED'); } catch { console.log('blocked'); }`;
        const result = await startSandbox({ ...base, kind: 'oneoff', code, readFiles: [note] }, check).result;
        expect(result.stdout.trim().split('\n')).toEqual(['my secret note', 'blocked']);
    });

    it('a script with the network and programs reaches the network, and its programs share it', async () => {
        const server = http.createServer((_request, response) => response.end('pong'));
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const { port } = server.address() as { port: number };
        try {
            const file = script(
                'ping.ts',
                `import { execFileSync } from 'node:child_process';
console.log(await (await fetch('http://127.0.0.1:${port}/')).text());
console.log(execFileSync('curl', ['-s', 'http://127.0.0.1:${port}/'], { encoding: 'utf8' }));
`
            );
            const allowed = await startSandbox({ ...base, kind: 'script', file, network: true, programs: true }, check).result;
            expect(allowed.stderr).toBe('');
            expect(allowed.stdout.trim().split('\n')).toEqual(['pong', 'pong']);
            const without = await startSandbox({ ...base, kind: 'command', command: `curl -s -m 2 http://127.0.0.1:${port}/ || echo unreachable` }, check).result;
            expect(without.stdout.trim()).toBe('unreachable');
        } finally {
            server.close();
        }
    });

    it('a run that takes too long is stopped, its programs with it', async () => {
        const result = await startSandbox({ ...base, kind: 'command', command: 'sleep 30 & sleep 30; echo never', timeoutMs: 800 }, check).result;
        expect(result.ended).toBe('timeout');
        expect(result.ms).toBeLessThan(7000);
        expect(result.stdout).toBe('');
    });

    it('Stop ends a run', async () => {
        const run = startSandbox({ ...base, kind: 'command', command: 'sleep 30' }, check);
        setTimeout(() => run.stop(), 300);
        const result = await run.result;
        expect(result.ended).toBe('stopped');
    });

    it('a run that prints too much is killed', async () => {
        const result = await startSandbox({ ...base, kind: 'command', command: 'yes "a line of output"' }, check).result;
        expect(result.ended).toBe('output');
        expect(result.stdout.length).toBeLessThanOrEqual(1_000_000);
    });

    it('a script past its memory is stopped', async () => {
        const file = script('hog.js', 'const keep = []; for (;;) keep.push(new Array(1e6).fill(1));\n');
        const result = await startSandbox({ ...base, kind: 'script', file, memoryMb: 64 }, check).result;
        expect(result.ended, `exit ${result.exitCode} ${result.signal} ${result.stderr.slice(-300)}`).toBe('memory');
    });

    it('errors come back without Node’s internals', async () => {
        const file = script('bad.ts', 'const x: number = 1;\nthrow new Error("no milk left: " + x);\n');
        const result = await startSandbox({ ...base, kind: 'script', file }, check).result;
        expect(result.exitCode).not.toBe(0);
        const errors = cleanErrors(result.stderr);
        expect(errors).toMatch(/no milk left: 1/);
        expect(errors).not.toMatch(/node:internal|Node\.js v/);
    });
});

describe('without the sandbox', () => {
    it('never runs: the run fails with the reason', async () => {
        await expect(startSandbox({ ...base, kind: 'command', command: 'true' }, { ok: false, error: 'bubblewrap isn’t installed', bwrap: null, memory: 'prlimit' }).result).rejects.toThrow(
            /bubblewrap isn’t installed/
        );
    });
});
