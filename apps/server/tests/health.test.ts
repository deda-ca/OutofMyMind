import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildConfig } from '../src/config.ts';
import { createLogger, toAppError, StatusCode } from '../src/utility/index.ts';
import { JsonDB } from '../src/db/index.ts';
import { createModels } from '../src/models/index.ts';
import { startTestServer } from './helpers.ts';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-test-'));

describe('config', () => {
    it('applies defaults', () => {
        const dir = temp();
        const c = buildConfig({}, { baseDir: dir });
        expect(c.port).toBe(6080);
        expect(c.dataDir).toBe(dir);
        expect(c.tlsPath).toBe(path.join(dir, 'tls/server'));
        expect(c.dbFile).toBe(path.join(dir, 'db.json'));
        expect(c.auth.token.accessTokenExpiresIn).toBe(10 * 60_000);
        fs.rmSync(dir, { recursive: true });
    });

    it('rejects invalid values', () => {
        expect(() => buildConfig({ port: 'abc' }, { baseDir: temp() })).toThrow(/Invalid configuration/);
    });

    it('needs the access token to be shorter than the session', () => {
        expect(() => buildConfig({ auth: { token: { accessTokenExpiresIn: '31d' } } }, { baseDir: temp() })).toThrow(/shorter/);
    });
});

describe('models', () => {
    it('reports system info', () => {
        const dir = temp();
        const c = buildConfig({ env: 'test' }, { baseDir: dir });
        const logger = createLogger({ console: false });
        const model = createModels(c, logger, new JsonDB(c.dbFile, logger), '1.2.3');
        expect(model.system.info()).toMatchObject({ name: 'jarvis', version: '1.2.3', env: 'test' });
        fs.rmSync(dir, { recursive: true });
    });
});

describe('server', () => {
    it('serves the health route without signing in', async () => {
        const t = await startTestServer();
        const res = await fetch(`${t.url}/health`);
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ status: 'ok', commit: null });
        await t.close();
    });
});

describe('errors', () => {
    it('turns unknown errors into server errors', () => {
        expect(toAppError(new Error('x')).statusCode).toBe(StatusCode.ServerError);
    });
});
