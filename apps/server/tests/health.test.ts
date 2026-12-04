import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildConfig } from '../src/config.ts';
import { createLogger, toAppError, StatusCode } from '../src/utility/index.ts';
import { Database } from '../src/db/index.ts';
import { createModels } from '../src/models/index.ts';
import { isLoopbackAddress } from '../src/router.ts';
import { startTestServer } from './helpers.ts';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-test-'));

describe('config', () => {
    it('applies defaults', () => {
        const dir = temp();
        const c = buildConfig({}, { baseDir: dir });
        expect(c.port).toBe(6080);
        expect(c.dataDir).toBe(dir);
        expect(c.tlsPath).toBe(path.join(dir, 'system/secrets/tls/server'));
        expect(c.dbFile).toBe(path.join(dir, 'system', 'data', 'db.ledger'));
        expect(c.auth.token.accessTokenExpiresIn).toBe(10 * 60_000);
        fs.rmSync(dir, { recursive: true });
    });

    it('lays out the data folder: workspace/ for the user, system/ for Jarvis, grouped by what it is', () => {
        const dir = temp();
        const c = buildConfig({}, { baseDir: dir });
        const at = (...parts: string[]) => path.join(dir, ...parts);
        expect({
            workspace: c.workspaceDir,
            db: c.dbFile,
            conversations: c.conversationDir,
            readings: c.readingDir,
            transcripts: c.transcriptDir,
            attachments: c.attachmentDir,
            dictations: c.dictationDir,
            people: c.peopleDir,
            voices: c.voiceDir,
            modules: c.modulesDir,
            scripts: c.script.dir,
            plugins: c.pluginsDir,
            models: c.modelsDir,
            engines: c.ai.presetDir,
            key: c.auth.keyEncryptionFile,
            password: c.auth.adminPasswordFile,
            tls: c.tlsPath,
            log: c.log.file,
            engineLogs: c.ai.logDir,
            restartLog: c.restartLog,
            backups: c.backup.dir,
            configCopies: c.backup.configDir,
            lock: c.lockFile
        }).toEqual({
            workspace: at('workspace'),
            db: at('system/data/db.ledger'),
            conversations: at('system/data/conversations'),
            readings: at('system/data/readings'),
            transcripts: at('system/data/transcripts'),
            attachments: at('system/media/attachments'),
            dictations: at('system/media/dictations'),
            people: at('system/media/people'),
            voices: at('system/media/voices'),
            modules: at('system/modules'),
            scripts: at('system/scripts'),
            plugins: at('system/plugins'),
            models: at('system/models'),
            engines: at('system/engines'),
            key: at('system/secrets/.key-encryption.key'),
            password: at('system/secrets/.admin-password'),
            tls: at('system/secrets/tls/server'),
            log: at('system/logs/logs.log'),
            engineLogs: at('system/logs/engines'),
            restartLog: at('system/logs/restart.log'),
            backups: at('system/backups'),
            configCopies: at('system/backups/config'),
            lock: at('system/server.lock')
        });
        // Only the key is made: nothing else at the top but what the config file names.
        expect(fs.readdirSync(dir)).toEqual(['system']);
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
        const model = createModels(c, logger, new Database(c.dbFile, logger), '1.2.3');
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

    it('tells the internet only the status; the machine itself and a signed-in caller get the versions', async () => {
        // Behind one proxy: the forwarded address is the caller's.
        const t = await startTestServer({ trustProxy: 1 });
        const from = (address: string, headers: Record<string, string> = {}) => fetch(`${t.url}/health`, { headers: { 'X-Forwarded-For': address, ...headers } });
        try {
            expect(await (await from('203.0.113.9')).json()).toEqual({ status: 'ok' });
            // A token that isn't valid changes nothing, and isn't refused.
            const wrong = await from('203.0.113.9', { Authorization: 'Bearer nonsense' });
            expect(wrong.status).toBe(200);
            expect(await wrong.json()).toEqual({ status: 'ok' });

            // Forwarded from this machine (a client on it, through the proxy), or not through the proxy at all.
            const full = { status: 'ok', version: expect.any(String), commit: null, startedAt: expect.any(String) };
            expect(await (await from('127.0.0.1')).json()).toMatchObject(full);
            expect(await (await fetch(`${t.url}/health`)).json()).toMatchObject(full);

            // Signed in, from anywhere.
            const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
            const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
            const { jwt } = (await (await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } })).json()) as { jwt: string };
            expect(await (await from('203.0.113.9', { Authorization: `Bearer ${jwt}` })).json()).toMatchObject(full);
        } finally {
            await t.close();
        }
    });

    it('with trustProxy off, goes by the socket: a forwarded address claimed by anyone is ignored', async () => {
        const t = await startTestServer({ trustProxy: false });
        try {
            const res = await fetch(`${t.url}/health`, { headers: { 'X-Forwarded-For': '203.0.113.9' } });
            expect(await res.json()).toMatchObject({ status: 'ok', startedAt: expect.any(String) });
        } finally {
            await t.close();
        }
    });
});

describe('isLoopbackAddress', () => {
    it('knows the machine itself', () => {
        for (const ip of ['127.0.0.1', '127.1.2.3', '::1', '::ffff:127.0.0.1']) expect(isLoopbackAddress(ip)).toBe(true);
        for (const ip of [undefined, '', '10.0.0.1', '203.0.113.9', '::ffff:203.0.113.9', '2001:db8::1', '::']) expect(isLoopbackAddress(ip)).toBe(false);
    });
});

describe('errors', () => {
    it('turns unknown errors into server errors', () => {
        expect(toAppError(new Error('x')).statusCode).toBe(StatusCode.ServerError);
    });
});
