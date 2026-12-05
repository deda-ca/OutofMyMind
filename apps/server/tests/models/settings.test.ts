import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dump, type HistoryDump } from '@jarvis/ledger-db';

import { Database, changesBy } from '../../src/db/index.ts';
import { SettingsModel, type SettingsContext } from '../../src/models/settings.ts';
import { AppError, createLogger } from '../../src/utility/index.ts';

// The settings set in the app (docs/settings.md): kept as records, checked by the settings' schemas on write and on read,
// a part that can't be read falling back to its defaults, and each change given to the models listening.

let dir: string;
let file: string;
let db: Database;

const open = async (): Promise<Database> => {
    const opened = new Database(file, createLogger({ console: false }));
    await opened.connect();
    return opened;
};

const make = async (options: Partial<SettingsContext> = {}): Promise<SettingsModel> => {
    const settings = new SettingsModel({ db, logger: createLogger({ console: false }), mode: 'test', env: {}, ...options });
    await settings.load();
    return settings;
};

/** The key of the AppError a promise rejects with, and its reason. */
const refused = async (promise: Promise<unknown>): Promise<{ key: string; reason: unknown } | null> => {
    try {
        await promise;
    } catch (error) {
        if (error instanceof AppError) return { key: error.key, reason: error.params?.reason };
        throw error;
    }
    return null;
};

/** The changes in the file, as the ledger keeps them: their meta. */
const changes = async (): Promise<Record<string, unknown>[]> => {
    const history = (await dump(file, { history: true })) as HistoryDump;
    return history.changes.map((change) => (change.body as { meta?: Record<string, unknown> }).meta ?? {}).filter((meta) => String(meta.action).startsWith('settings.'));
};

const engine = (id: string, fields: Record<string, unknown> = {}) => ({ id, name: id.toUpperCase(), kind: 'openai', url: `http://127.0.0.1:1/${id}`, ...fields });

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-settings-'));
    file = path.join(dir, 'db.ledger');
    db = await open();
});

afterEach(async () => {
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('the settings model', () => {
    it('is every default when nothing is set, with an empty document', async () => {
        const settings = await make();
        expect(settings.document()).toEqual({});
        expect(settings.issues).toEqual([]);
        expect(settings.current.listen.pause).toBe(700);
        expect(settings.current.ai.engines).toEqual([]);
        expect(settings.current.ai.stopOnExit).toBe(true);
        expect(settings.current.notification.screen.enabled).toBe(true);
        expect(settings.current.plugins.weather?.enabled).toBe(true);
    });

    it('keeps a section as written, applies it as checked, tells its listeners, and reads it back after a reopen', async () => {
        const settings = await make();
        const told: unknown[] = [];
        const others: unknown[] = [];
        settings.onChange('schedule', (value) => void told.push(value));
        settings.onChange('listen', (value) => void others.push(value));
        await settings.setSection('schedule', { snooze: '10min' });
        expect(settings.section('schedule')).toEqual({ snooze: '10min' });
        expect(settings.current.schedule.snooze).toBe(600_000);
        expect(told).toEqual([{ ring: { every: 60_000, times: 15 }, snooze: 600_000 }]);
        expect(others).toEqual([]);
        // The same again writes nothing and tells no one.
        await settings.setSection('schedule', { snooze: '10min' });
        expect(told).toHaveLength(1);

        await db.disconnect();
        db = await open();
        const again = await make();
        expect(again.current.schedule.snooze).toBe(600_000);
        expect(again.document()).toEqual({ schedule: { snooze: '10min' } });
    });

    it('refuses a section its schema refuses, saying why, and writes nothing', async () => {
        const settings = await make();
        expect(await refused(settings.setSection('schedule', { snooze: '5s' }))).toEqual({ key: 'api.settings.invalid', reason: 'schedule.snooze: snooze must be from 1min to 1d' });
        expect(await refused(settings.setSection('listen', { nope: 1 }))).toMatchObject({ key: 'api.settings.invalid' });
        expect(settings.document()).toEqual({});
        expect(await changes()).toEqual([]);
    });

    it('keeps the engines in their order: a new one last, a changed one in its place, a removed one gone', async () => {
        const settings = await make();
        await settings.setEngine('a', engine('a'));
        await settings.setEngine('b', engine('b'));
        await settings.setEngine('c', engine('c'));
        await settings.setEngine('a', engine('a', { name: 'First' }));
        await settings.setEngine('b', null);
        expect(settings.engines().map((item) => [item.id, item.name])).toEqual([
            ['a', 'First'],
            ['c', 'C']
        ]);
        expect(settings.current.ai.engines.map((item) => item.id)).toEqual(['a', 'c']);
        expect((settings.document().ai as { engines: unknown[] }).engines).toHaveLength(2);
    });

    it('checks an engine with the rest of `ai`: an invalid one is refused with the caller’s key', async () => {
        const settings = await make();
        await settings.setSection('ai', { defaultModel: 'a/model' });
        expect(await refused(settings.setEngine('a', engine('a', { kind: 'vllm' }), 'api.engine.settingsInvalid'))).toMatchObject({ key: 'api.engine.settingsInvalid' });
        expect(await refused(settings.setEngine('a', engine('a', { preset: true }), 'api.engine.settingsInvalid'))).toEqual({
            key: 'api.engine.settingsInvalid',
            reason: 'ai.engines[0].preset: Only an engine whose kind sets up models has a preset: llamacpp, audiocpp, or a plugin’s kind that does'
        });
        expect(settings.engines()).toEqual([]);
    });

    it('keeps a ${NAME} as written, and uses its value', async () => {
        const settings = await make({ env: { KEY: 'secret' } });
        await settings.setEngine('a', engine('a', { apiKey: '${KEY}' }));
        expect(settings.engines()[0]!.apiKey).toBe('${KEY}');
        expect(settings.current.ai.engines[0]!.apiKey).toBe('secret');
    });

    it('never stops a start: a section, an engine or a plugin that can’t be read is its defaults, and listed', async () => {
        // Written as a hand edit or an older Jarvis could: past the model's checks.
        await db.settings.setSection('listen', { pause: 'soon' });
        await db.settings.setEngine('good', engine('good'));
        await db.settings.setEngine('bad', engine('bad', { kind: 'vllm' }));
        await db.settings.setEngine('missing', engine('missing', { apiKey: '${NOT_SET}' }));
        await db.settings.setPlugin('weather', { enabled: 'perhaps' });
        await db.settings.setPlugin('nothing', { enabled: true });
        const settings = await make();
        expect(settings.current.listen.pause).toBe(700);
        expect(settings.current.ai.engines.map((item) => item.id)).toEqual(['good']);
        expect(settings.current.plugins.weather?.enabled).toBe(false);
        expect([...new Set(settings.issues.map((issue) => `${issue.path} ${issue.level}`))]).toEqual([
            'listen.pause error',
            'listen.pauseMid error',
            'ai.engines[1].kind error',
            'ai.engines[2].apiKey: NOT_SET error',
            'plugins.weather.enabled error',
            'plugins.nothing warning'
        ]);
        // A setting already unreadable doesn't block a change to another.
        await settings.setSection('schedule', { snooze: '10min' });
        expect(settings.current.schedule.snooze).toBe(600_000);
    });

    it('in safe mode, starts no plugin and no MCP server, whatever the settings say', async () => {
        await db.settings.setPlugin('weather', { enabled: true });
        await db.settings.setSection('tools', { mcp: [{ id: 'stocks', command: 'node' }] });
        const settings = await make({ safeMode: true });
        expect(Object.values(settings.current.plugins).some((plugin) => plugin.enabled)).toBe(false);
        expect(settings.current.tools.mcp).toEqual([]);
        expect(settings.safe).toBe(true);
    });

    it('checks a document by the same rules: errors by path, an unknown key a warning, a ${NAME} not checked', async () => {
        const settings = await make();
        expect(settings.check([])).toEqual([{ path: '', message: 'The settings must be a JSON object: { ... }', level: 'error' }]);
        expect(settings.check({ ai: { engines: [engine('a'), engine('a', { name: 'Again' })] }, plugins: { weather: { home: 'Paris' } } })).toEqual([
            { path: 'ai.engines[1].id', message: 'Another engine is "a" already', level: 'error' }
        ]);
        expect(settings.check({ ai: { gateway: { port: '${PORT}' } }, listen: { nope: true } })).toEqual([
            { path: 'listen.nope', message: 'Not a setting: the server ignores it. It was removed, or misspelled.', level: 'warning' }
        ]);
    });

    it('replaces every setting with a document in one change, by the owner, dropping unknown keys', async () => {
        const settings = await make();
        await settings.setSection('memory', { budget: 900 });
        await settings.setPlugin('weather', { home: 'Paris' });
        const warnings = await changesBy({ by: 'owner' }, () =>
            settings.replace({ ai: { defaultModel: 'b/model', engines: [engine('b'), engine('a')] }, listen: { pause: '1s', extra: 1 }, plugins: { browser: { enabled: false } } })
        );
        expect(warnings.map((issue) => issue.path)).toEqual(['listen.extra']);
        expect(settings.document()).toEqual({
            ai: { defaultModel: 'b/model', engines: [engine('b'), engine('a')] },
            listen: { pause: '1s' },
            plugins: { browser: { enabled: false } }
        });
        expect(settings.current.memory.budget).toBe(3000);
        const metas = await changes();
        expect(metas.at(-1)).toMatchObject({ by: 'owner', action: 'settings.replaceAll' });
        expect(metas.filter((meta) => meta.action === 'settings.replaceAll')).toHaveLength(1);

        // An invalid document changes nothing.
        expect(await refused(settings.replace({ schedule: { snooze: 'never' } }))).toMatchObject({ key: 'api.settings.invalid' });
        expect(settings.document().listen).toEqual({ pause: '1s' });
    });

    it('sets a plugin’s settings, and tells the plugins’ listeners', async () => {
        const settings = await make();
        const told: boolean[] = [];
        settings.onChange('plugins', (plugins) => void told.push(plugins.weather!.enabled));
        await settings.setPlugin('weather', { ...settings.plugin('weather'), enabled: false });
        expect(settings.plugin('weather')).toEqual({ enabled: false });
        expect(told).toEqual([false]);
        expect(await refused(settings.setPlugin('weather', { enabled: 'no way' }, 'api.plugin.configInvalid'))).toMatchObject({ key: 'api.plugin.configInvalid' });
    });

    it('logs a listener that fails, and still tells the others', async () => {
        const settings = await make();
        const told: string[] = [];
        settings.onChange('memory', () => {
            throw new Error('boom');
        });
        settings.onChange('memory', (memory) => void told.push(memory.facts));
        await settings.setSection('memory', { facts: 'recall' });
        expect(told).toEqual(['recall']);
    });
});

describe('settings by path (docs/setup-by-talking.md)', () => {
    it('sets several paths as one change, by who made it, with what each was and is', async () => {
        await db.settings.setEngine('llama', engine('llama'));
        const settings = await make();
        const heard: unknown[] = [];
        settings.onChange('listen', (listen) => void heard.push(listen.pause));
        const applied = await changesBy({ by: 'jarvis', conversationId: 7 }, () =>
            settings.apply([
                { path: 'listen.pause', value: '1s' },
                { path: 'listen.followUp', value: '1min' },
                { path: 'plugins.weather.home', value: 'Ottawa, Ontario, Canada' },
                { path: 'ai.engines.llama.enabled', value: false }
            ])
        );
        expect(applied.map(({ path, part, field, before, after }) => ({ path, part, field, before, after }))).toEqual([
            { path: 'listen.pause', part: 'listen', field: 'pause', before: undefined, after: '1s' },
            { path: 'listen.followUp', part: 'listen', field: 'followUp', before: undefined, after: '1min' },
            { path: 'plugins.weather.home', part: 'plugins.weather', field: 'home', before: undefined, after: 'Ottawa, Ontario, Canada' },
            { path: 'ai.engines.llama.enabled', part: 'ai.engines.llama', field: 'enabled', before: undefined, after: false }
        ]);
        expect(applied[0]!.setting).toMatchObject({ kind: 'duration', default: '700ms' });
        expect(settings.current.listen.pause).toBe(1000);
        expect(settings.current.listen.followUp).toBe(60_000);
        expect(settings.current.ai.engines[0]!.enabled).toBe(false);
        expect(heard).toEqual([1000]);
        const metas = (await changes()).filter((meta) => meta.action === 'settings.replaceAll');
        expect(metas).toHaveLength(1);
        expect(metas[0]).toMatchObject({ by: 'jarvis', conversationId: 7 });
    });

    it('puts a setting back to its default with null, and previews without writing', async () => {
        const settings = await make();
        await settings.apply([{ path: 'listen.pause', value: '1s' }]);
        const preview = settings.preview([{ path: 'listen.pause', value: null }]);
        expect(preview.applied[0]).toMatchObject({ before: '1s', after: undefined });
        expect(preview.errors).toEqual([]);
        expect(settings.current.listen.pause).toBe(1000);
        expect(settings.preview([{ path: 'listen.pause', value: '10s' }]).errors[0]).toMatchObject({ path: 'listen.pause', level: 'error' });
        await settings.apply([{ path: 'listen.pause', value: null }]);
        expect(settings.document().listen).toBeUndefined();
        expect(settings.current.listen.pause).toBe(700);
    });

    it('refuses a path that isn’t a setting, and a value that isn’t valid, changing nothing', async () => {
        const settings = await make();
        for (const path of ['listen.nope', 'nope', 'plugins', 'plugins.nope.home', 'listen.pause.more', 'ai.engines.ghost.enabled'])
            expect(await refused(settings.apply([{ path, value: 1 }])), path).toMatchObject({ key: 'api.settings.pathNotFound' });
        expect(
            await refused(
                settings.apply([
                    { path: 'listen.pause', value: '1s' },
                    { path: 'listen.followUp', value: '1h' }
                ])
            )
        ).toMatchObject({ key: 'api.settings.invalid' });
        expect(settings.document()).toEqual({});
    });

    it('turns a plugin on by its enabled, the plugins’ listeners told before it resolves', async () => {
        const settings = await make();
        const told: boolean[] = [];
        settings.onChange('plugins', async (plugins) => {
            await new Promise((resolve) => setTimeout(resolve, 5));
            told.push(plugins.mail!.enabled);
        });
        told.length = 0;
        await settings.apply([{ path: 'plugins.mail.enabled', value: true }]);
        expect(told).toEqual([true]);
        expect(settings.plugin('mail')).toEqual({ enabled: true });
    });

    it('describes ownerOnly and setup from the schemas', async () => {
        const settings = await make();
        const listen = settings.describe().find((setting) => setting.key === 'listen')!;
        expect(listen.setup).toContain('voice');
        expect(listen.fields!.find((setting) => setting.key === 'speakerThreshold')!.ownerOnly).toBe(true);
        const plugins = settings.describe().find((setting) => setting.key === 'plugins')!;
        expect(plugins.fields!.find((setting) => setting.key === 'mail')!.setup).toContain('vault__add_account');
        const web = plugins.fields!.find((setting) => setting.key === 'web')!;
        expect(web.fields!.find((setting) => setting.key === 'providers')!.ownerOnly).toBe(true);
    });
});
