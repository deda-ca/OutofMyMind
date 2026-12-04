import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildConfig } from '../src/config.ts';
import { checkConfigText } from '../src/utility/config-editor.ts';

// The `log` section's defaults and `log.output` (docs/config.md, docs/logger.md).

const dirs: string[] = [];
function config(settings: Record<string, unknown>) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-logcfg-'));
    dirs.push(dir);
    return { dir, config: buildConfig(settings, { baseDir: dir }) };
}

afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('the log defaults', () => {
    it('log to the console and to <dataDir>/system/logs/logs.log, at info, with nothing in the config file', () => {
        const { dir, config: built } = config({});
        expect(built.log).toEqual({ level: 'info', console: true, file: path.join(dir, 'system', 'logs', 'logs.log'), fileSize: '10m', frequency: 'daily', fileLimit: 14, bufferSize: 5000 });
    });

    it('resolve a relative file from the config file folder', () => {
        const { dir, config: built } = config({ log: { file: './out/server.log' } });
        expect(built.log.file).toBe(path.join(dir, 'out', 'server.log'));
    });
});

describe('log.output', () => {
    it('picks the places: a list, or a comma-separated string (from a ${NAME} reference)', () => {
        expect(config({ log: { output: ['console'] } }).config.log).toMatchObject({ console: true, file: undefined });
        expect(config({ log: { output: ['file'] } }).config.log).toMatchObject({ console: false, file: expect.stringContaining('logs.log') });
        expect(config({ log: { output: 'file, console' } }).config.log).toMatchObject({ console: true, file: expect.any(String) });
        expect(config({ log: { output: [] } }).config.log).toMatchObject({ console: false, file: undefined });
        expect(config({ log: { output: '' } }).config.log).toMatchObject({ console: false, file: undefined });
    });

    it('is not decided by log.file: a file path with the file left out of output writes no file', () => {
        expect(config({ log: { output: ['console'], file: './x.log' } }).config.log.file).toBeUndefined();
    });

    it('refuses a place that is not one, naming the setting', () => {
        expect(checkConfigText(JSON.stringify({ log: { output: ['console', 'syslog'] } }))).toEqual([{ path: 'log.output[1]', message: expect.any(String), level: 'error' }]);
        expect(() => config({ log: { output: ['syslog'] } })).toThrow(/Invalid configuration/);
    });
});
