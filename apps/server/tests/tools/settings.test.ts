import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dump, type HistoryDump } from '@jarvis/ledger-db';

import { Database } from '../../src/db/index.ts';
import { SettingsModel } from '../../src/models/settings.ts';
import { ToolModel } from '../../src/models/tool.ts';
import { PLUGINS, pluginText } from '../../src/plugins/index.ts';
import { ClockProvider, SettingsProvider, Toolset, VaultProvider, neverSet, type SettingsBackend, type SettingsPluginView } from '../../src/tools/index.ts';
import { createLogger } from '../../src/utility/index.ts';
import type { EngineTestResult, VaultTryResult } from '../../src/types/index.ts';

// ⚙️ Settings (docs/setup-by-talking.md), called as the model would through a reply's toolset: reading the parts, a change
// by path asked with its diff and written as one change by Jarvis, the refusals, and the check.

let dir: string;
let file: string;
let db: Database;
let settings: SettingsModel;
const signal = new AbortController().signal;

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-settings-tools-'));
    file = path.join(dir, 'db.ledger');
    db = new Database(file, createLogger({ console: false }));
    await db.connect();
    await db.settings.setEngine('llama', { id: 'llama', name: 'llama.cpp', kind: 'llamacpp', url: 'http://127.0.0.1:5550' });
    settings = new SettingsModel({ db, logger: createLogger({ console: false }), mode: 'test', env: {} });
    await settings.load();
});

afterEach(async () => {
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

/** The backend over the real settings model, with the plugins as the settings say (Mail missing its account) and fakes for the rest. */
function backend(extra: Partial<SettingsBackend> = {}): SettingsBackend & { kept: Record<string, string>; tried: string[][] } {
    const kept: Record<string, string> = {};
    const tried: string[][] = [];
    return {
        kept,
        tried,
        document: () => settings.document() as Record<string, unknown>,
        engines: () => settings.engines(),
        describe: () => settings.describe(),
        issues: () => settings.issues,
        preview: (changes) => settings.preview(changes),
        apply: (changes) => settings.apply(changes),
        plugins: async () =>
            PLUGINS.map((definition): SettingsPluginView => {
                const on = settings.current.plugins[definition.id]!.enabled;
                return {
                    id: definition.id,
                    name: definition.name,
                    icon: definition.icon,
                    description: definition.description,
                    setup: definition.setup ?? null,
                    on,
                    status: on ? 'ready' : 'off',
                    error: null,
                    notices: on && definition.id === 'mail' ? [pluginText('plugin.mail.noAccounts')!] : [],
                    secrets: (definition.secrets ?? []).map((secret) => ({
                        name: secret.name,
                        label: pluginText(secret.label)!,
                        hint: null,
                        set: on ? `${definition.id}/${secret.name}` in kept : null
                    })),
                    uses: [...(definition.vault?.uses ?? [])]
                };
            }),
        accounts: async () => [{ name: 'Personal', email: 'alex@gmail.com', uses: ['mail', 'calendar'], signIn: 'password', needsReconnect: false }],
        vaultLocked: () => false,
        setSecret: async (plugin, name, value) => {
            kept[`${plugin}/${name}`] = value;
        },
        tryAccounts: async (uses) => {
            tried.push([...uses]);
            const result: VaultTryResult = {
                ok: true,
                checks: [{ plugin: { id: 'mail', name: 'Mail', icon: '📧' }, server: 'imap', ok: true, key: 'plugin.mail.tryInbox', params: { host: 'imap.gmail.com', count: 1204 } }]
            };
            return [{ name: 'Personal', email: 'alex@gmail.com', tried: result }];
        },
        testEngine: async (id): Promise<EngineTestResult | null> => (id === 'llama' ? { ok: true, models: 3, error: null, params: {} } : null),
        ...extra
    };
}

/** A reply's toolset with the Settings tools. */
function toolset(provider: SettingsProvider, options: { readOutside?: boolean; unattended?: boolean; ask?: 'never' } = {}): Toolset {
    return new Toolset({
        tools: provider.tools().map((tool) => ({ provider, tool, ...(options.ask ? { ask: options.ask } : {}) })),
        conversationId: 7,
        ...(options.readOutside ? { readOutside: true } : {}),
        ...(options.unattended ? { unattended: true } : {})
    });
}

/** The settings changes in the ledger: their meta. */
async function changes(): Promise<Record<string, unknown>[]> {
    const history = (await dump(file, { history: true })) as HistoryDump;
    return history.changes.map((change) => (change.body as { meta?: Record<string, unknown> }).meta ?? {}).filter((meta) => String(meta.action).startsWith('settings.replaceAll'));
}

const set = (...changes: { path: string; value: unknown }[]) => JSON.stringify({ changes });

describe('settings__list and settings__read', () => {
    it('lists the sections, the plugins on or off with what they miss, and the engines', async () => {
        await settings.apply([{ path: 'plugins.mail.enabled', value: true }]);
        const run = await toolset(new SettingsProvider(() => backend())).run('settings__list', '{}', signal);
        expect(run.isError).toBe(false);
        expect(run.result).toContain('- listen (Hands-free):');
        expect(run.result).toContain('- tools (Tools) [the owner’s only]');
        expect(run.result).toContain('- plugins.mail (📧 Mail): on. No account yet');
        expect(run.result).toContain('- plugins.telegram (✈️ Telegram): off.');
        expect(run.result).toContain('- ai.engines.llama (llama.cpp): on.');
    });

    it('reads a part: each setting by path with its value as written and default, the owner’s marked, its setup notes', async () => {
        await settings.apply([{ path: 'listen.pause', value: '1s' }]);
        const tools = toolset(new SettingsProvider(() => backend()));
        const listen = (await tools.run('settings__read', JSON.stringify({ part: 'listen' }), signal)).result;
        expect(listen).toContain('How it is set up: Hands-free needs a listening model');
        expect(listen).toContain('- listen.pause [duration]: The pause that ends a phrase');
        expect(listen).toContain('Now: "1s"; default "700ms".');
        expect(listen).toMatch(/- listen\.speakerThreshold \[number, min 0\.2, max 0\.9\] \[the owner’s only\]/);
        expect(listen).toContain('- listen.autoSleep.after [duration]');

        const telegram = (await tools.run('settings__read', JSON.stringify({ part: 'telegram' }), signal)).result;
        expect(telegram).toContain('✈️ Telegram (plugins.telegram)');
        expect(telegram).toContain('@BotFather');
        expect(telegram).toContain('Secret bot-token (Bot token): turn the plugin on to set it');

        const mail = (await tools.run('settings__read', JSON.stringify({ part: 'plugins.mail' }), signal)).result;
        expect(mail).toContain('Accounts in the Vault for mail: Personal <alex@gmail.com> (mail, calendar).');

        const engine = (await tools.run('settings__read', JSON.stringify({ part: 'ai.engines.llama' }), signal)).result;
        expect(engine).toContain('- ai.engines.llama.url [text] [the owner’s only]');
        expect(engine).toContain('- ai.engines.llama.enabled [bool]');

        expect(await tools.run('settings__read', JSON.stringify({ part: 'listen.pause' }), signal)).toMatchObject({ isError: true, result: expect.stringContaining('is not a part') });
    });
});

describe('settings__set', () => {
    it('asks with the diff built by the code, writes one change by Jarvis in the conversation, and says it back with undo', async () => {
        const tools = toolset(new SettingsProvider(() => backend()));
        const args = set({ path: 'listen.pause', value: '1s' }, { path: 'listen.followUp', value: '1min' });
        expect(await tools.approval('settings__set', args)).toEqual({ summary: 'Change Hands-free: pause 700ms → 1s; follow up 30s → 1min', always: null });
        const run = await tools.run('settings__set', args, signal, 'once');
        expect(run).toMatchObject({ isError: false, result: 'Done. Changed Hands-free: pause 700ms → 1s; follow up 30s → 1min. Applied now. Say undo to put it back.' });
        expect(settings.current.listen.pause).toBe(1000);
        const metas = await changes();
        expect(metas).toHaveLength(1);
        expect(metas[0]).toMatchObject({ by: 'jarvis', conversationId: 7 });
    });

    it('turns plugins on, the ask saying what they reach, the answer what they miss', async () => {
        const tools = toolset(new SettingsProvider(() => backend()));
        const args = set({ path: 'plugins.mail.enabled', value: true }, { path: 'plugins.calendar.enabled', value: true });
        const asked = await tools.approval('settings__set', args);
        expect(asked?.summary).toBe('Turn on Mail and Calendar (Mail: your email accounts through IMAP and SMTP; Calendar: your calendars over CalDAV)');
        const run = await tools.run('settings__set', args, signal, 'once');
        expect(run.result).toContain('Done. Turned on Mail and Calendar. Applied now.');
        expect(run.result).toContain('Mail is on. No account yet');
        expect(settings.current.plugins.mail!.enabled).toBe(true);
        expect(await changes()).toHaveLength(1);
    });

    it('runs without asking when the owner set it to Never, and says when nothing changes', async () => {
        const tools = toolset(new SettingsProvider(() => backend()), { ask: 'never' });
        const args = set({ path: 'plugins.weather.units', value: 'fahrenheit' });
        expect(await tools.approval('settings__set', args)).toBeNull();
        expect((await tools.run('settings__set', args, signal)).result).toContain('Changed Weather: units celsius → fahrenheit');
        expect((await tools.run('settings__set', args, signal)).result).toBe('Nothing to change: plugins.weather.units is "fahrenheit" already.');
    });

    it('refuses without asking what only the owner sets, a reference to .env, after reading from outside, and unattended', async () => {
        const cases: [Toolset, string, string][] = [];
        const plain = toolset(new SettingsProvider(() => backend()));
        for (const path of [
            'tools.mcp',
            'ai.gateway.enabled',
            'vault.lockAfter',
            'accounts',
            'listen.speakerThreshold',
            'ai.engines.llama.url',
            'ai.engines.llama.command',
            'plugins.web.providers',
            'plugins.browser.private'
        ])
            cases.push([plain, set({ path, value: path === 'tools.mcp' ? [] : true }), 'owner’s']);
        cases.push([plain, set({ path: 'ai.engines.claude', value: { kind: 'anthropic', url: 'https://example.com' } }), 'AI → Engines']);
        cases.push([plain, set({ path: 'plugins.weather.home', value: '${TELEGRAM_TOKEN}' }), '.env']);
        cases.push([plain, set({ path: 'listen.nope', value: 1 }), 'not a setting']);
        cases.push([plain, set({ path: 'listen.pause', value: '10s' }), 'listen.pause: pause must be from 200ms to 3s']);
        cases.push([toolset(new SettingsProvider(() => backend()), { readOutside: true }), set({ path: 'listen.pause', value: '1s' }), 'read from outside']);
        cases.push([toolset(new SettingsProvider(() => backend()), { unattended: true, ask: 'never' }), set({ path: 'listen.pause', value: '1s' }), 'no one is here']);
        for (const [tools, args, words] of cases) {
            if (!args.includes('unattended')) expect(await tools.approval('settings__set', args), args).toBeNull();
            const run = await tools.run('settings__set', args, signal);
            expect(run.isError, args).toBe(true);
            expect(run.result, args).toContain(words);
        }
        expect(settings.document()).toEqual({ ai: { engines: [{ id: 'llama', name: 'llama.cpp', kind: 'llamacpp', url: 'http://127.0.0.1:5550' }] } });
        expect(await changes()).toHaveLength(0);
    });

    it('lets an engine be turned off, and lists the parts and plugins in its description', async () => {
        const provider = new SettingsProvider(() => backend());
        const tools = toolset(provider);
        expect((await tools.run('settings__set', set({ path: 'ai.engines.llama.enabled', value: false }), signal, 'once')).result).toContain('Changed the engine llama: enabled true → false');
        const described = await provider.tools().find((tool) => tool.name === 'set')!.describe!();
        expect(described).toContain('Parts: ai, notification, schedule, script, memory, listen, workspace, todo;');
        expect(described).toContain('weather (on)');
        expect(described).toContain('telegram (off)');
    });
});

describe('neverSet', () => {
    it('opens what isn’t marked, and refuses what is or holds a mark', () => {
        const described = settings.describe();
        expect(neverSet('listen.pause', described)).toBeNull();
        expect(neverSet('plugins.weather.home', described)).toBeNull();
        expect(neverSet('ai.voice.stt', described)).toBeNull();
        expect(neverSet('ai.engines.llama.enabled', described)).toBeNull();
        // The to-do stages are Jarvis's to set too (docs/todos.md, Stages): "add a Review stage after Doing".
        expect(neverSet('todo.stages', described)).toBeNull();
        expect(neverSet('todo', described)).toBeNull();
        expect(neverSet('listen', described)).toContain('marked as theirs');
        expect(neverSet('plugins.web', described)).toContain('marked as theirs');
        expect(neverSet('ai.engines', described)).toContain('AI → Engines');
        expect(neverSet('tools', described)).toContain('System → Configuration');
    });
});

describe('settings__check', () => {
    it('tries a plugin’s accounts, asks an engine for its models, and reads a section’s problems', async () => {
        await settings.apply([{ path: 'plugins.mail.enabled', value: true }]);
        const fake = backend();
        const tools = toolset(new SettingsProvider(() => fake));
        const mail = await tools.run('settings__check', JSON.stringify({ part: 'plugins.mail' }), signal);
        expect(mail.result).toContain('Personal <alex@gmail.com>: works. Mail: signed in to imap.gmail.com, the inbox has 1204 emails.');
        expect(fake.tried).toEqual([['mail']]);
        expect((await tools.run('settings__check', JSON.stringify({ part: 'ai.engines.llama' }), signal)).result).toBe('llama answers: 3 models.');
        expect((await tools.run('settings__check', JSON.stringify({ part: 'listen' }), signal)).result).toContain('read without a problem');
        // It reaches outside: the reply can't write settings after it.
        expect((await tools.run('settings__set', set({ path: 'listen.pause', value: '1s' }), signal, 'once')).result).toContain('read from outside');
    });
});

describe('who gets these tools', () => {
    it('are not among the tools a new built-in agent starts with: the owner ticks them', async () => {
        const model = new ToolModel({
            logger: createLogger({ console: false }),
            db,
            workspaceDir: dir,
            mcpDir: path.join(dir, 'mcp'),
            mcp: [],
            skills: async () => [],
            builtIn: [
                new ClockProvider(),
                new SettingsProvider(() => backend()),
                new VaultProvider(() => ({ locked: () => false, discover: async () => null as never, add: async () => null as never }))
            ]
        });
        expect(model.builtInToolNames()).toEqual(['clock__now', 'clock__days_between']);
        // Listed, an agent has them.
        const listed = await model.toolset({ tools: ['settings__read', 'vault__add_account'] });
        expect(listed.names).toEqual(['settings__read', 'vault__add_account']);
        expect((await model.toolset({ tools: [] })).names).toEqual([]);
    });
});
