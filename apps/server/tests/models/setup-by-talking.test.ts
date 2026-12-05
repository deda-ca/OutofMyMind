import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { A2uiAction } from '@jarvis/a2ui';
import type { PluginAccountHooks } from '@jarvis/plugin';

import { Database } from '../../src/db/index.ts';
import { ConversationModel, EngineResponder, type ChatEngines, type ReplyAgents, type ReplyEvents, type ReplyTools } from '../../src/models/conversation.ts';
import { SettingsModel } from '../../src/models/settings.ts';
import { VaultModel } from '../../src/models/vault.ts';
import { PLUGINS, pluginText } from '../../src/plugins/index.ts';
import { SettingsProvider, Toolset, VaultProvider, ACCOUNT_PASSWORD_SLOT, type SettingsBackend, type SettingsPluginView, type ToolProvider } from '../../src/tools/index.ts';
import { SecretFilter } from '../../src/secrets/filter.ts';
import { Vault, pluginSecretId } from '../../src/vault/index.ts';
import { createLogger, type Logger } from '../../src/utility/index.ts';
import type { ChatPiece } from '../../src/utility/engine.ts';
import type { ChatMessage } from '../../src/models/engine.ts';
import type { Agent, Conversation, ToolCallView } from '../../src/types/index.ts';

// Setting up by talking (docs/setup-by-talking.md) through a reply, with a scripted model: a plugin's secret and an
// account's password typed in the password box reach the Vault and nothing else: no record, history, log line, stream or
// request to the model.

const PASSWORD = 'abcd-efgh-ijkl-mnop';
const TOKEN = '7012345678:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';

let dir: string;
let db: Database;
let filter: SecretFilter;
let logger: Logger;
let vault: Vault;
let settings: SettingsModel;
/** What the fake Mail plugin was given to try an account with. */
let tried: { email: string; password: string | null }[];

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-setup-'));
    filter = new SecretFilter();
    logger = createLogger({ console: false, filter: (text) => filter.apply(text) });
    db = new Database(path.join(dir, 'db.ledger'), logger);
    await db.connect();
    vault = new Vault({
        logger,
        db,
        secret: crypto.randomBytes(32).toString('hex'),
        filter,
        google: null,
        lockAfterMs: null,
        maxTries: 5,
        lockTimeoutMs: 60_000,
        notify: async () => undefined,
        onChange: () => undefined,
        scrypt: { n: 2 ** 10, r: 8, p: 1 }
    });
    await vault.start();
    settings = new SettingsModel({ db, logger, mode: 'test', env: {} });
    await settings.load();
    await settings.apply([{ path: 'plugins.telegram.enabled', value: true }]);
    tried = [];
});

afterEach(async () => {
    vault.stop();
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

/** Mail's try, as a plugin's hook: signed in when the password is the one typed. */
const mailHooks: PluginAccountHooks = {
    try: async (account, secrets) => {
        const password = await secrets.password(account.id, 'imap.gmail.com');
        tried.push({ email: account.email, password });
        return [
            {
                server: 'imap',
                ok: password === PASSWORD,
                key: password === PASSWORD ? 'plugin.mail.tryInbox' : 'plugin.mail.tryFailed',
                params: { host: 'imap.gmail.com', count: 1204, server: 'imap', error: 'refused' }
            }
        ];
    }
};

function vaultModel(): VaultModel {
    return new VaultModel({
        logger,
        vault,
        plugins: () => ({ accountHooks: () => [{ plugin: { id: 'mail', name: 'Mail', icon: '📧' }, access: { uses: ['mail'] }, hooks: mailHooks }], signInPage: () => null }),
        onChange: () => undefined
    });
}

/** The Settings backend over the real settings and Vault; the plugins as the settings say. */
function settingsBackend(): SettingsBackend {
    return {
        document: () => settings.document() as Record<string, unknown>,
        engines: () => settings.engines(),
        describe: () => settings.describe(),
        issues: () => settings.issues,
        preview: (changes) => settings.preview(changes),
        apply: (changes) => settings.apply(changes),
        plugins: async () =>
            Promise.all(
                PLUGINS.map(async (definition): Promise<SettingsPluginView> => {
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
                        notices: [],
                        secrets: await Promise.all(
                            (definition.secrets ?? []).map(async (secret) => ({
                                name: secret.name,
                                label: pluginText(secret.label)!,
                                hint: secret.hint ? pluginText(secret.hint) : null,
                                set: on ? await vault.hasApiKey(pluginSecretId(definition.id, secret.name)) : null
                            }))
                        ),
                        uses: [...(definition.vault?.uses ?? [])]
                    };
                })
            ),
        accounts: async () => [],
        vaultLocked: () => vault.locked,
        setSecret: (plugin, name, value) => vault.setApiKey(pluginSecretId(plugin, name), value),
        tryAccounts: async () => [],
        testEngine: async () => null
    };
}

const call = (id: string, name: string, args: unknown) => ({ id, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } });
const toolCalls = (...calls: ReturnType<typeof call>[]): ChatPiece[] => [{ toolCalls: calls, cutOff: false } as ChatPiece];

const agents: ReplyAgents = {
    resolve: async () =>
        ({ _id: 10, name: 'Jarvis', icon: '🤖', description: '', prompt: '', skills: [], builtIn: false, isDefault: true, createdAt: new Date(), updatedAt: new Date() }) as unknown as Agent,
    systemPrompt: async () => 'system',
    fill: (_agent, text) => text
};

/** A conversation model replying with the scripted model and the Settings and Vault tools, the filter learning secrets. */
function setup(rounds: ChatPiece[][]) {
    const sent: string[] = [];
    const engines: ChatEngines = {
        defaultModel: () => 'fake/model',
        async *chat(_ref: string, messages: ChatMessage[]) {
            sent.push(JSON.stringify(messages));
            for (const piece of rounds.shift() ?? [{ text: 'Done.' }]) yield piece;
        }
    };
    const accounts = vaultModel();
    const providers: ToolProvider[] = [
        new SettingsProvider(() => settingsBackend()),
        new VaultProvider(() => ({ locked: () => vault.locked, discover: (email, ispdb) => accounts.discover({ email, ispdb }), add: (input) => accounts.add(input) }))
    ];
    const tools: ReplyTools = {
        toolset: async (_agent, _fill, conversationId) =>
            new Toolset({
                tools: providers.flatMap((provider) => provider.tools().map((tool) => ({ provider, tool }))),
                ...(conversationId !== undefined ? { conversationId } : {}),
                filter: (text) => filter.apply(text)
            })
    };
    const model = new ConversationModel({
        logger,
        db,
        responder: new EngineResponder(engines, agents, undefined, tools),
        learnSecret: (key, name, value) => filter.set(key, name, [value], 'a form')
    });
    return { model, sent };
}

/** Events that keep the calls as they came, and answer a waiting one. */
function events(onWaiting: (call: ToolCallView, conversationId: number) => void) {
    const calls: ToolCallView[] = [];
    let conversationId = 0;
    const handlers: ReplyEvents = {
        saved: (_message, id) => (conversationId = id),
        delta: () => undefined,
        tool: (view) => {
            calls.push(structuredClone(view));
            if (view.status === 'waiting') setTimeout(() => onWaiting(view, conversationId), 0);
        }
    };
    return { calls, handlers };
}

const save = (surfaceId: string, context: Record<string, unknown>): A2uiAction => ({
    name: 'submit',
    surfaceId,
    sourceComponentId: 'form_submit',
    timestamp: new Date().toISOString(),
    context,
    userMessage: 'Save'
});

const lastReply = (conversation: Conversation) => conversation.messages.filter((message) => message.role === 'assistant').at(-1)!;

/** That a secret is nowhere but the Vault: the stream, the model's requests, the log, the database's files (every version, encrypted). */
async function nowhere(secret: string, calls: ToolCallView[], sent: string[]): Promise<void> {
    expect(JSON.stringify(calls)).not.toContain(secret);
    expect(sent.join('\n')).not.toContain(secret);
    expect(JSON.stringify(logger.recent())).not.toContain(secret);
    await db.disconnect();
    for (const file of fs.readdirSync(dir, { recursive: true }) as string[]) {
        const full = path.join(dir, file);
        if (fs.statSync(full).isFile()) expect(fs.readFileSync(full).includes(secret), file).toBe(false);
    }
    await db.connect();
}

describe('settings__secret', () => {
    it('asks for a plugin’s secret in the box, keeps it in the Vault, and lets it reach nothing else', async () => {
        const { model, sent } = setup([toolCalls(call('c1', 'settings__secret', { plugin: 'telegram', name: 'bot-token' })), [{ text: 'Saved.' }]]);
        const seen = events((view, id) => model.approve(id, view.id, true, false, { action: save('secret_telegram', {}), secrets: { 'plugin.telegram.bot-token': TOKEN } }));
        const end = await model.create({ text: 'Send notifications to my phone' }, seen.handlers, new AbortController().signal);

        const waiting = seen.calls.find((view) => view.status === 'waiting')!;
        expect(waiting.approval?.summary).toBe('Set Telegram’s Bot token (kept in the Vault)');
        const field = waiting.form!.surface.createSurface.components.find((component) => component.component === 'SecretField')!;
        expect(field).toMatchObject({ label: 'Bot token', slot: 'plugin.telegram.bot-token', hint: expect.stringContaining('@BotFather') });

        expect(await vault.apiKey(pluginSecretId('telegram', 'bot-token'))).toBe(TOKEN);
        const saved = lastReply(await model.get(end._id)).tools![0]!;
        expect(saved).toMatchObject({ isError: false, approval: { decision: 'allowed', secret: true } });
        expect(saved.result).toContain('Telegram’s Bot token is kept in the Vault.');
        await nowhere(TOKEN, seen.calls, sent);
    });

    it('refuses before asking for a plugin that is off, or a secret it doesn’t declare', async () => {
        await settings.apply([{ path: 'plugins.telegram.enabled', value: false }]);
        const { model } = setup([toolCalls(call('c1', 'settings__secret', { plugin: 'telegram', name: 'bot-token' }), call('c2', 'settings__secret', { plugin: 'weather', name: 'key' }))]);
        const seen = events(() => {
            throw new Error('It asked.');
        });
        const end = await model.create({ text: 'Set the token' }, seen.handlers, new AbortController().signal);
        const [off, none] = lastReply(await model.get(end._id)).tools!;
        expect(off).toMatchObject({ isError: true, result: expect.stringContaining('Telegram is off: turn it on first') });
        expect(none).toMatchObject({ isError: true, result: expect.stringContaining('Weather has no secret "key"') });
    });
});

describe('vault__add_account', () => {
    it('asks one form, the address and uses from the model and changeable, adds the account found and tried, the password nowhere else', async () => {
        await settings.apply([{ path: 'plugins.mail.enabled', value: true }]);
        const { model, sent } = setup([toolCalls(call('c1', 'vault__add_account', { email: 'alex@gmail.com', uses: ['mail'] })), [{ text: 'Added.' }]]);
        const seen = events((view, id) =>
            model.approve(id, view.id, true, false, { action: save('vault_account', { email: 'alex.brox42@gmail.com', uses: ['mail', 'calendar'] }), secrets: { [ACCOUNT_PASSWORD_SLOT]: PASSWORD } })
        );
        const end = await model.create({ text: 'Set up my email' }, seen.handlers, new AbortController().signal);

        const waiting = seen.calls.find((view) => view.status === 'waiting')!;
        expect(waiting.approval?.summary).toBe('Add alex@gmail.com (Gmail) for Mail');
        const components = waiting.form!.surface.createSurface.components;
        expect(components.find((component) => component.component === 'SecretField')).toMatchObject({
            label: 'App password for alex@gmail.com',
            slot: ACCOUNT_PASSWORD_SLOT,
            link: { label: 'Make one', url: 'https://myaccount.google.com/apppasswords' }
        });
        expect(waiting.form!.surface.createSurface.dataModel).toEqual({ email: 'alex@gmail.com', uses: ['mail'] });

        // The form's address and uses, the servers from Jarvis's list, tried with the password typed.
        expect(tried).toEqual([{ email: 'alex.brox42@gmail.com', password: PASSWORD }]);
        const [account] = (await vaultModel().view()).accounts;
        expect(account).toMatchObject({ name: 'alex.brox42@gmail.com', email: 'alex.brox42@gmail.com', provider: 'gmail', uses: ['mail', 'calendar'], servers: { imap: { host: 'imap.gmail.com' } } });

        const saved = lastReply(await model.get(end._id)).tools![0]!;
        expect(saved).toMatchObject({ isError: false, approval: { decision: 'allowed', secret: true } });
        expect(saved.result).toContain('Added alex.brox42@gmail.com (Gmail) for Mail and Calendar. Mail: signed in to imap.gmail.com, the inbox has 1204 emails.');
        expect(JSON.parse(saved.args)).toEqual({ email: 'alex.brox42@gmail.com', uses: ['mail', 'calendar'] });
        await nowhere(PASSWORD, seen.calls, sent);
    });

    it('saves nothing when the try fails, and says so', async () => {
        const { model } = setup([toolCalls(call('c1', 'vault__add_account', { email: 'alex@gmail.com', uses: ['mail'] }))]);
        const seen = events((view, id) =>
            model.approve(id, view.id, true, false, { action: save('vault_account', { email: 'alex@gmail.com', uses: ['mail'] }), secrets: { [ACCOUNT_PASSWORD_SLOT]: 'wrong-password' } })
        );
        const end = await model.create({ text: 'Set up my email' }, seen.handlers, new AbortController().signal);
        expect(lastReply(await model.get(end._id)).tools![0]).toMatchObject({ isError: true, result: expect.stringContaining('Not added: it didn’t work.') });
        expect((await vaultModel().view()).accounts).toEqual([]);
    });

    it('refuses before asking when the Vault is locked, and after the reply read from outside', async () => {
        await vault.setPassphrase('a long passphrase here');
        vault.lock();
        const { model } = setup([toolCalls(call('c1', 'vault__add_account', { email: 'alex@gmail.com', uses: ['mail'] }))]);
        const seen = events(() => {
            throw new Error('It asked.');
        });
        const end = await model.create({ text: 'Set up my email' }, seen.handlers, new AbortController().signal);
        expect(lastReply(await model.get(end._id)).tools![0]).toMatchObject({ isError: true, result: expect.stringContaining('the Vault is locked') });

        const provider = new VaultProvider(() => ({ locked: () => false, discover: async () => null as never, add: async () => null as never }));
        const outside = new Toolset({ tools: provider.tools().map((tool) => ({ provider, tool })), readOutside: true });
        const args = JSON.stringify({ email: 'alex@gmail.com', uses: ['mail'] });
        expect(await outside.approval('vault__add_account', args)).toBeNull();
        expect((await outside.run('vault__add_account', args, new AbortController().signal)).result).toContain('read from outside');
    });
});
