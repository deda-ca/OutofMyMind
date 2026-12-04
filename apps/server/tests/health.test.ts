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
        expect(c.tlsPath).toBe(path.join(dir, 'system/secrets/tls/server'));
        expect(c.dbFile).toBe(path.join(dir, 'system', 'data', 'db.json'));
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
            db: at('system/data/db.json'),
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
