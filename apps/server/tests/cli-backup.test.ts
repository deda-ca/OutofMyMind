import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

// The command line backup (docs/backup.md, Command line), run as a process.

const CLI = path.join(import.meta.dirname, '../src/cli/backup.ts');

let dir: string;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-cli-'));
    fs.writeFileSync(path.join(dir, 'config.jsonc'), '{ "log": { "console": false }, "backup": { "keep": { "daily": 2 } } }\n');
    fs.mkdirSync(path.join(dir, 'system', 'data'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'system', 'data', 'db.ledger'), '{"format":"ledger-db","version":2,"base":1764000000,"k":"00000000"}\n');
});

afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

function run(...args: string[]) {
    // No .env: an empty file, so the developer's own isn't read.
    const env = { ...process.env, JARVIS_CONFIG_FILE: '', DOTENV_CONFIG_PATH: path.join(dir, 'none.env') };
    return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env, cwd: dir });
}

it('backs up with the config file, and the flags change this run only', () => {
    const config = fs.readFileSync(path.join(dir, 'config.jsonc'), 'utf8');
    const zips = path.join(dir, 'elsewhere');
    const result = run('--config', path.join(dir, 'config.jsonc'), '--dir', zips, '--keep-daily', '5');
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/Zipped the data folder to .*elsewhere\/data-.*\.zip/);
    expect(fs.readdirSync(zips).filter((name) => name.endsWith('.zip'))).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir, 'config.jsonc'), 'utf8')).toBe(config);
});

it('uses ./config.jsonc and the backup folder in the data folder by default', () => {
    const result = run();
    expect(result.status).toBe(0);
    expect(fs.readdirSync(path.join(dir, 'system', 'backups')).filter((name) => name.endsWith('.zip'))).toHaveLength(1);
});

it('a bad flag fails with the usage', () => {
    const result = run('--keep-daily', '0');
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/--keep-daily must be a whole number/);
    expect(result.stderr).toMatch(/^Usage:/m);
    expect(run('--nope').status).toBe(1);
});

it('--help prints the usage', () => {
    const result = run('--help');
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^Usage: node src\/cli\/backup\.ts/);
});
