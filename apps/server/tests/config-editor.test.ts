import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildConfig, describeSettings, type Setting } from '../src/config.ts';
import { checkConfigText, writeConfigExample } from '../src/utility/config-editor.ts';
import { CONFIG_BACKUPS_KEPT, versionOf } from '../src/models/config.ts';
import type { ConfigSaved, ConfigView } from '../src/types/index.ts';
import { startTestServer, type TestServer } from './helpers.ts';

// The config editor (docs/config-editor.md): the settings description, the example, the check, and the routes.

/** Every setting that isn't a section, with its path written out. */
function leaves(settings: Setting[], prefix = ''): { where: string; setting: Setting }[] {
    return settings.flatMap((setting) => {
        const where = prefix === '' ? setting.key : `${prefix}.${setting.key}`;
        if (setting.kind === 'section') return leaves(setting.fields!, where);
        if (setting.kind === 'list') return [{ where, setting }, ...leaves(setting.fields!, `${where}[]`)];
        return [{ where, setting }];
    });
}

describe('describeSettings', () => {
    it('gives every setting a description', () => {
        const missing = leaves(describeSettings())
            .filter(({ setting }) => !setting.description)
            .map(({ where }) => where);
        expect(missing).toEqual([]);
    });

    it('gives every optional setting a default or an example', () => {
        const missing = leaves(describeSettings())
            .filter(({ setting }) => !setting.required && setting.default === undefined && setting.example === undefined)
            .map(({ where }) => where);
        expect(missing).toEqual([]);
    });

    it('reads the kinds and the defaults as written in the file', () => {
        const byPath = new Map(leaves(describeSettings()).map(({ where, setting }) => [where, setting]));
        expect(byPath.get('port')).toMatchObject({ kind: 'int', default: 6080, min: 1, max: 65535 });
        expect(byPath.get('tls')).toMatchObject({ kind: 'bool', default: true });
        expect(byPath.get('auth.password.lockTimeout')).toMatchObject({ kind: 'duration', default: '15min' });
        expect(byPath.get('log.level')).toMatchObject({ kind: 'enum', default: 'info', options: expect.arrayContaining(['debug', 'error']) });
        expect(byPath.get('log.output')).toMatchObject({ kind: 'strings', default: ['console', 'file'] });
        expect(byPath.get('log.file')).toMatchObject({ kind: 'text', example: './system/logs/logs.log' });
        expect(byPath.get('log.file')).not.toHaveProperty('default');
        expect(byPath.get('backup.time')).toMatchObject({ kind: 'time', default: '03:30' });
        expect(byPath.get('restart')).toMatchObject({ kind: 'enum', default: 'auto', options: ['auto', 'relaunch', 'exit'] });
        expect(byPath.get('auth.user.email')).toMatchObject({ kind: 'email', example: 'you@example.com' });
        expect(byPath.get('auth.user.email')?.default).toBeUndefined();
    });
});

describe('config.example.jsonc', () => {
    const file = new URL('../config.example.jsonc', import.meta.url);

    it('is up to date with the schema', () => {
        // Out of date: run `npm run config-example` from the root.
        expect(fs.readFileSync(file, 'utf8')).toBe(writeConfigExample());
    });

    it('is valid, with no issues', () => {
        expect(checkConfigText(writeConfigExample())).toEqual([]);
    });

    it('lists every setting', () => {
        const text = writeConfigExample();
        for (const { setting } of leaves(describeSettings())) expect(text).toContain(`"${setting.key}":`);
    });
});

describe('checkConfigText', () => {
    it('takes an empty object, comments and trailing commas', () => {
        expect(checkConfigText('{}')).toEqual([]);
        expect(checkConfigText('// note\n{ "port": 8080, }')).toEqual([]);
    });

    it('reports bad JSON with its line, and a file that is not an object', () => {
        expect(checkConfigText('{\n  "port": 80\n  "tls": true\n}')).toEqual([{ path: '', message: expect.stringMatching(/^Line 3: /), level: 'error' }]);
        expect(checkConfigText('[1, 2]')).toEqual([{ path: '', message: expect.any(String), level: 'error' }]);
    });

    it('reports invalid values by path', () => {
        const issues = checkConfigText(JSON.stringify({ port: 70000, auth: { password: { lockTimeout: 'soon' } }, log: { level: 'loud' } }));
        expect(issues.map((issue) => [issue.path, issue.level])).toEqual([
            ['port', 'error'],
            ['auth.password.lockTimeout', 'error'],
            ['log.level', 'error']
        ]);
    });

    it('reports the token rule on its setting', () => {
        expect(checkConfigText(JSON.stringify({ auth: { token: { accessTokenExpiresIn: '40d' } } }))).toEqual([
            { path: 'auth.token.accessTokenExpiresIn', message: 'Must be shorter than refreshTokenExpiresIn', level: 'error' }
        ]);
    });

    it('warns about unknown keys', () => {
        const issues = checkConfigText(JSON.stringify({ prot: 1, log: { lvl: 'x' } }));
        expect(issues.map((issue) => `${issue.level} ${issue.path}`).sort()).toEqual(['warning log.lvl', 'warning prot']);
    });

    it('neither resolves nor checks a ${NAME} reference', () => {
        vi.stubEnv('JARVIS_TEST_PORT', 'not a number');
        try {
            expect(checkConfigText(JSON.stringify({ port: '${JARVIS_TEST_PORT}', tls: '${UNSET_ANYWHERE}' }))).toEqual([]);
        } finally {
            vi.unstubAllEnvs();
        }
    });
});

//////////////// The routes ////////////////

let t: TestServer | undefined;

afterEach(async () => {
    await t?.close();
    t = undefined;
});

/** Starts the server and returns a fetch that sends the user's access token. */
async function setup(): Promise<(url: string, init?: RequestInit) => Promise<Response>> {
    t = await startTestServer();
    const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
    const { jwt } = (await (await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } })).json()) as { jwt: string };
    return (url, init = {}) => fetch(`${t!.url}${url}`, { ...init, headers: { 'Content-Type': 'application/json', authorization: `Bearer ${jwt}`, ...init.headers } });
}

const backups = () => fs.readdirSync(path.join(t!.dir, 'system', 'backups', 'config')).sort();

describe('the config routes', () => {
    it('need the access token', async () => {
        t = await startTestServer();
        expect((await fetch(`${t.url}/system/config`)).status).toBe(401);
        expect((await fetch(`${t.url}/system/config/validate`, { method: 'POST' })).status).toBe(401);
        expect((await fetch(`${t.url}/system/config`, { method: 'PUT' })).status).toBe(401);
    });

    it('GET /system/config returns the file, its version, the settings and the example', async () => {
        const call = await setup();
        const view = (await (await call('/system/config')).json()) as ConfigView;
        const text = fs.readFileSync(t!.configFile, 'utf8');
        expect(view).toEqual({ file: t!.configFile, text, version: versionOf(text), settings: describeSettings(), example: writeConfigExample() });
    });

    it('POST /system/config/validate checks a text', async () => {
        const call = await setup();
        const response = await call('/system/config/validate', { method: 'POST', body: JSON.stringify({ text: '{ "port": 0 }' }) });
        expect(await response.json()).toEqual({ issues: [{ path: 'port', message: expect.any(String), level: 'error' }] });
    });

    it('PUT /system/config saves over the file, after a timestamped copy, and keeps its mode', async () => {
        const call = await setup();
        const before = (await (await call('/system/config')).json()) as ConfigView;
        const text = `// Changed.\n{ "env": "test", "port": 7000, "typo": 1 }\n`;
        const response = await call('/system/config', { method: 'PUT', body: JSON.stringify({ text, version: before.version }) });
        expect(response.status).toBe(200);
        const saved = (await response.json()) as ConfigSaved;

        expect(saved).toEqual({ version: versionOf(text), backup: expect.stringMatching(/^config-\d{8}-\d{6}\.jsonc$/), issues: [{ path: 'typo', message: expect.any(String), level: 'warning' }] });
        expect(fs.readFileSync(t!.configFile, 'utf8')).toBe(text);
        expect(fs.statSync(t!.configFile).mode & 0o777).toBe(0o600);
        expect(backups()).toEqual([saved.backup]);
        expect(fs.readFileSync(path.join(t!.dir, 'system', 'backups', 'config', saved.backup!), 'utf8')).toBe(before.text);
        // No temporary file left beside it.
        expect(fs.readdirSync(t!.dir).filter((name) => name.endsWith('.tmp'))).toEqual([]);

        // The same text again writes nothing.
        const again = (await (await call('/system/config', { method: 'PUT', body: JSON.stringify({ text, version: saved.version }) })).json()) as ConfigSaved;
        expect(again.backup).toBeNull();
        expect(backups()).toHaveLength(1);
    });

    it('PUT /system/config refuses a text with errors, and a file changed since it was read', async () => {
        const call = await setup();
        const { version, text } = (await (await call('/system/config')).json()) as ConfigView;

        const invalid = await call('/system/config', { method: 'PUT', body: JSON.stringify({ text: '{ "port": "x" }', version }) });
        expect(invalid.status).toBe(422);
        expect(await invalid.json()).toMatchObject({ key: 'api.config.invalid', params: { count: 1 } });

        fs.writeFileSync(t!.configFile, `${text}\n`);
        const stale = await call('/system/config', { method: 'PUT', body: JSON.stringify({ text: '{}', version }) });
        expect(stale.status).toBe(409);
        expect(await stale.json()).toMatchObject({ key: 'api.config.changed' });
        expect(fs.readFileSync(t!.configFile, 'utf8')).toBe(`${text}\n`);
        expect(fs.existsSync(path.join(t!.dir, 'system', 'backups', 'config'))).toBe(false);
    });

    it(`keeps the newest ${CONFIG_BACKUPS_KEPT} copies`, async () => {
        const call = await setup();
        const dir = path.join(t!.dir, 'system', 'backups', 'config');
        fs.mkdirSync(dir, { recursive: true });
        for (let day = 1; day <= CONFIG_BACKUPS_KEPT + 2; day++) fs.writeFileSync(path.join(dir, `config-200001${String(day).padStart(2, '0')}-120000.jsonc`), '{}');
        fs.writeFileSync(path.join(dir, 'notes.txt'), 'kept');

        const { version } = (await (await call('/system/config')).json()) as ConfigView;
        const saved = (await (await call('/system/config', { method: 'PUT', body: JSON.stringify({ text: '{ "env": "test" }', version }) })).json()) as ConfigSaved;

        const left = backups();
        expect(left).toHaveLength(CONFIG_BACKUPS_KEPT + 1);
        expect(left).toContain(saved.backup);
        expect(left).toContain('notes.txt');
        // The three oldest went.
        expect(left).not.toContain('config-20000101-120000.jsonc');
        expect(left).not.toContain('config-20000103-120000.jsonc');
        expect(left).toContain('config-20000104-120000.jsonc');
    });

    it('keeps the copies in backup.configDir: by default the config folder inside the backups folder, wherever that is', async () => {
        const base = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-configdir-'));
        try {
            const configDir = (backup: object) => buildConfig({ log: { output: [] }, backup }, { baseDir: base }).backup.configDir;
            expect(configDir({})).toBe(path.join(base, 'system', 'backups', 'config'));
            expect(configDir({ dir: '/mnt/zips' })).toBe('/mnt/zips/config');
            expect(configDir({ configDir: './copies' })).toBe(path.join(base, 'copies'));
        } finally {
            fs.rmSync(base, { recursive: true, force: true });
        }
    });

    it('saves the copy where backup.configDir says', async () => {
        t = await startTestServer({ backup: { configDir: './copies/config' } });
        const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
        const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
        const { jwt } = (await (await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } })).json()) as { jwt: string };
        const headers = { 'Content-Type': 'application/json', authorization: `Bearer ${jwt}` };
        const { version } = (await (await fetch(`${t.url}/system/config`, { headers })).json()) as ConfigView;
        const saved = (await (await fetch(`${t.url}/system/config`, { method: 'PUT', headers, body: JSON.stringify({ text: '{ "env": "test" }', version }) })).json()) as ConfigSaved;
        expect(fs.readdirSync(path.join(t.dir, 'copies', 'config'))).toEqual([saved.backup]);
        expect(fs.existsSync(path.join(t.dir, 'system', 'backups', 'config'))).toBe(false);
    });
});
