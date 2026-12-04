import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { startTestServer, type TestServer } from './helpers.ts';
import type { ChatPiece } from '../src/utility/engine.ts';

// Adding and editing engines on AI → Engines (docs/engines.md, Adding and editing engines on the screen), with keys in the
// Vault, and a reply through the Anthropic dialect from a fake Messages API in this process.

const KEY = 'sk-ant-test-0123456789abcdef';

/** What the fake Anthropic API was sent. */
interface Seen {
    method: string;
    url: string;
    key: string | null;
    authorization: string | null;
    version: string | null;
    body: Record<string, unknown> | null;
}

let t: TestServer;
let jwt: string;
let fake: http.Server | null = null;
let seen: Seen[] = [];

afterEach(async () => {
    await t?.close();
    if (fake) await new Promise((resolve) => fake!.close(resolve));
    fake = null;
    seen = [];
});

/** A fake Messages API: `/v1/models` and a streamed `/v1/messages` (refusing `temperature`, as the newest models do), only with `KEY`. */
async function startFake(): Promise<string> {
    fake = http.createServer((request, response) => {
        let raw = '';
        request.on('data', (chunk: Buffer) => (raw += chunk.toString()));
        request.on('end', () => {
            const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
            seen.push({
                method: request.method ?? '',
                url: request.url ?? '',
                key: (request.headers['x-api-key'] as string | undefined) ?? null,
                authorization: (request.headers.authorization as string | undefined) ?? null,
                version: (request.headers['anthropic-version'] as string | undefined) ?? null,
                body
            });
            const json = (status: number, value: unknown) => {
                response.writeHead(status, { 'Content-Type': 'application/json' });
                response.end(JSON.stringify(value));
            };
            if (request.headers['x-api-key'] !== KEY) return json(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
            if (request.url?.startsWith('/v1/models')) {
                return json(200, { data: [{ type: 'model', id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', max_input_tokens: 1_000_000 }], has_more: false });
            }
            if (request.url === '/v1/messages') {
                if (body && 'temperature' in body) return json(400, { type: 'error', error: { type: 'invalid_request_error', message: 'temperature: not supported for this model' } });
                response.writeHead(200, { 'Content-Type': 'text/event-stream' });
                const events = [
                    { type: 'message_start', message: { usage: { input_tokens: 12, output_tokens: 1 } } },
                    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
                    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'A greeting.' } },
                    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig' } },
                    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
                    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hello ' } },
                    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'there.' } },
                    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } },
                    { type: 'message_stop' }
                ];
                for (const event of events) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
                return response.end();
            }
            json(404, { type: 'error', error: { type: 'not_found_error', message: 'Not found' } });
        });
    });
    await new Promise<void>((resolve) => fake!.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(fake.address() as { port: number }).port}`;
}

/** A server with one engine in its config file, written as a person would, with a comment. */
async function setup(): Promise<void> {
    t = await startTestServer({ ai: { engines: [{ id: 'lab', name: 'Lab box', kind: 'openai', url: 'http://127.0.0.1:1' }] } });
    const text = fs.readFileSync(t.configFile, 'utf8').replace('"ai": {', '"ai": {\n        // My engines.');
    fs.writeFileSync(t.configFile, text);
    const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
    jwt = ((await (await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } })).json()) as { jwt: string }).jwt;
}

const call = (route: string, init: { method?: string; body?: unknown; token?: boolean } = {}) =>
    fetch(`${t.url}/ai/engine${route}`, {
        method: init.method ?? 'GET',
        headers: { ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(init.token === false ? {} : { authorization: `Bearer ${jwt}` }) },
        body: init.body === undefined ? undefined : JSON.stringify(init.body)
    });

/** Every file in the data folder, as text: where a key must never be. */
function dataText(): string {
    const out: string[] = [];
    const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else out.push(fs.readFileSync(full, 'utf8'));
        }
    };
    walk(t.dir);
    return out.join('\n');
}

describe('engines on the screen', () => {
    it('needs the access token', async () => {
        await setup();
        for (const [route, method] of [
            ['', 'POST'],
            ['/test', 'POST'],
            ['/lab/settings', 'GET'],
            ['/lab', 'PUT'],
            ['/lab', 'DELETE'],
            ['/lab/enabled', 'POST']
        ] as const) {
            expect((await call(route, { method, token: false })).status).toBe(401);
        }
    });

    it('adds an Anthropic engine with its key in the Vault, never in the file or an answer, and replies through it', async () => {
        await setup();
        const url = await startFake();
        const added = await call('', { method: 'POST', body: { settings: { id: 'claude', name: 'Claude', kind: 'anthropic', url }, key: KEY } });
        expect(added.status).toBe(200);
        expect(await added.json()).toEqual({ success: true, issues: [] });

        // The file: the new block names the Vault's key, the comment and the other engine stay, and a copy was kept.
        const text = fs.readFileSync(t.configFile, 'utf8');
        expect(text).toContain('// My engines.');
        expect(text).toContain('"vaultKey": "claude"');
        expect(text).not.toContain(KEY);
        expect(fs.readdirSync(path.join(t.dir, 'system', 'backups', 'config')).length).toBe(1);

        // The list and the settings say a key is set, never what it is.
        const listed = await call('');
        const list = (await listed.json()) as { engines: { id: string; kind: string; key: string; cloud: string | null; status: string; models: { name: string }[] }[] };
        expect(list.engines.map((engine) => engine.id)).toEqual(['lab', 'claude']);
        expect(list.engines[1]).toMatchObject({ kind: 'anthropic', key: 'vault', cloud: null, status: 'running', models: [{ name: 'Claude Opus 5.5' }] });
        const settings = await call('/claude/settings');
        const view = await settings.json();
        expect(view).toEqual({ index: 1, settings: { id: 'claude', name: 'Claude', kind: 'anthropic', url }, key: { state: 'vault', ref: null } });
        expect(JSON.stringify(view) + JSON.stringify(list)).not.toContain(KEY);

        // Only x-api-key and the version go to Anthropic, never a Bearer.
        const asked = seen.find((item) => item.url.startsWith('/v1/models'))!;
        expect(asked).toMatchObject({ key: KEY, authorization: null, version: '2023-06-01' });

        // A reply: the Messages API, the temperature refused and sent again without it, the stream read into pieces.
        const pieces: ChatPiece[] = [];
        for await (const piece of t.server.model.engine.chat('claude/claude-opus-5-5', [{ role: 'user', content: 'Hi' }], new AbortController().signal, { effort: 'high', temperature: 0.7 }))
            pieces.push(piece);
        expect(pieces).toEqual([{ thinking: 'A greeting.' }, { text: 'Hello ' }, { text: 'there.' }, { stats: { inputTokens: 12, outputTokens: 7, contextSize: 1_000_000 } }]);
        const sent = seen.filter((item) => item.url === '/v1/messages');
        expect(sent).toHaveLength(2);
        expect(sent[0]!.body).toMatchObject({ model: 'claude-opus-5-5', stream: true, temperature: 0.7, thinking: { type: 'adaptive' } });
        expect(sent[1]!.body).not.toHaveProperty('temperature');
        expect(sent[1]!.body).toMatchObject({ messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }] });

        // Nowhere in the data folder (db.json holds it encrypted; the log goes nowhere in tests).
        expect(dataText()).not.toContain(KEY);
    });

    it('tests an engine with the saved key only at its own URL', async () => {
        await setup();
        const url = await startFake();
        await call('', { method: 'POST', body: { settings: { id: 'claude', name: 'Claude', kind: 'anthropic', url }, key: KEY } });
        seen = [];

        const own = (await (await call('/test', { method: 'POST', body: { settings: { id: 'claude', kind: 'anthropic', url } } })).json()) as { ok: boolean; models: number };
        expect(own).toMatchObject({ ok: true, models: 1 });
        expect(seen[0]!.key).toBe(KEY);

        // Another URL (here the same server by another name): the saved key isn't sent, so it is refused.
        const other = url.replace('127.0.0.1', 'localhost');
        const elsewhere = (await (await call('/test', { method: 'POST', body: { settings: { id: 'claude', kind: 'anthropic', url: other } } })).json()) as { ok: boolean; error: string };
        expect(elsewhere).toMatchObject({ ok: false, error: 'api.engine.keyRefused' });
        expect(seen[1]!.key).toBeNull();

        const typed = (await (await call('/test', { method: 'POST', body: { settings: { kind: 'anthropic', url: other }, key: KEY } })).json()) as { ok: boolean };
        expect(typed.ok).toBe(true);
    });

    it('changes an engine field by field, replaces and removes its key, and deletes it', async () => {
        await setup();
        const url = await startFake();
        await call('', { method: 'POST', body: { settings: { id: 'claude', name: 'Claude', kind: 'anthropic', url }, key: KEY } });

        // The id can't change.
        const moved = await call('/claude', { method: 'PUT', body: { settings: { id: 'other', name: 'Claude', kind: 'anthropic', url } } });
        expect(moved.status).toBe(400);
        expect(((await moved.json()) as { key: string }).key).toBe('api.engine.idFixed');

        // A new name; the key is kept.
        expect((await call('/claude', { method: 'PUT', body: { settings: { id: 'claude', name: 'Claude Opus', kind: 'anthropic', url } } })).status).toBe(200);
        let text = fs.readFileSync(t.configFile, 'utf8');
        expect(text).toContain('"name": "Claude Opus"');
        expect(text).toContain('"vaultKey": "claude"');

        // Replaced: the new key is used.
        const replaced = 'sk-ant-replaced-key-000000';
        expect((await call('/claude', { method: 'PUT', body: { settings: { id: 'claude', name: 'Claude Opus', kind: 'anthropic', url }, key: replaced } })).status).toBe(200);
        expect(await t.server.model.vault.vault.apiKey('claude')).toBe(replaced);

        // Removed: the block no longer names it, and the Vault has none.
        expect((await call('/claude', { method: 'PUT', body: { settings: { id: 'claude', name: 'Claude Opus', kind: 'anthropic', url }, removeKey: true } })).status).toBe(200);
        text = fs.readFileSync(t.configFile, 'utf8');
        expect(text).not.toContain('vaultKey');
        expect(await t.server.model.vault.vault.hasApiKey('claude')).toBe(false);

        // Deleted: gone from the file and the list; the other engine and the comment stay.
        expect((await call('/claude', { method: 'DELETE' })).status).toBe(200);
        text = fs.readFileSync(t.configFile, 'utf8');
        expect(text).not.toContain('"claude"');
        expect(text).toContain('// My engines.');
        const list = (await (await call('')).json()) as { engines: { id: string }[] };
        expect(list.engines.map((engine) => engine.id)).toEqual(['lab']);
        expect((await call('/claude', { method: 'DELETE' })).status).toBe(404);
    });

    it('turns an engine off and on with its switch: written to the file (left out when on), applied at once', async () => {
        await setup();
        const off = await call('/lab/enabled', { method: 'POST', body: { enabled: false } });
        expect(off.status).toBe(200);
        expect(await off.json()).toMatchObject({ success: true });
        let text = fs.readFileSync(t.configFile, 'utf8');
        expect(text).toContain('"enabled": false');
        expect(text).toContain('// My engines.');
        let list = (await (await call('')).json()) as { engines: { id: string; enabled: boolean; status: string }[] };
        expect(list.engines[0]).toMatchObject({ id: 'lab', enabled: false, status: 'stopped' });
        expect(((await (await call('/lab/settings')).json()) as { settings: { enabled?: boolean } }).settings.enabled).toBe(false);

        // Start is refused while it is off.
        const refused = await call('/lab/start', { method: 'POST' });
        expect(refused.status).toBe(409);
        expect(((await refused.json()) as { key: string }).key).toBe('api.engine.disabled');

        expect((await call('/lab/enabled', { method: 'POST', body: { enabled: true } })).status).toBe(200);
        text = fs.readFileSync(t.configFile, 'utf8');
        expect(text).not.toContain('"enabled"');
        list = (await (await call('')).json()) as { engines: { id: string; enabled: boolean; status: string }[] };
        expect(list.engines[0]).toMatchObject({ id: 'lab', enabled: true });

        expect((await call('/nope/enabled', { method: 'POST', body: { enabled: false } })).status).toBe(404);
        expect((await call('/lab/enabled', { method: 'POST', body: { enabled: 'off' } })).status).toBe(400);
    });

    it('refuses a duplicate id, invalid settings, and a key field in the settings', async () => {
        await setup();
        const duplicate = await call('', { method: 'POST', body: { settings: { id: 'lab', name: 'Again', kind: 'openai', url: 'http://127.0.0.1:2' } } });
        expect(duplicate.status).toBe(409);
        expect(((await duplicate.json()) as { key: string }).key).toBe('api.engine.duplicateId');

        const invalid = await call('', { method: 'POST', body: { settings: { id: 'bad', name: 'Bad', kind: 'openai', url: 'not a url' } } });
        expect(invalid.status).toBe(422);
        expect(await invalid.json()).toMatchObject({ key: 'api.engine.settingsInvalid', params: { reason: expect.stringContaining('ai.engines[1].url') } });

        const sneaky = await call('', { method: 'POST', body: { settings: { id: 'gpt', name: 'GPT', kind: 'openai', url: 'https://api.openai.com', apiKey: 'sk-plain' } } });
        expect(sneaky.status).toBe(400);
        expect(fs.readFileSync(t.configFile, 'utf8')).not.toContain('sk-plain');
    });
});
