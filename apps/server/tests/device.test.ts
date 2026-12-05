import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';

import { startTestServer, storedRecords, type TestServer } from './helpers.ts';
import type { ListenClient, ScreenEvent } from '../src/models/index.ts';
import { PAIRING_CODE_TRIES } from '../src/models/device.ts';
import { publicAddress } from '../src/config.ts';

// Devices on a real server (docs/devices.md): pairing on the public route, the device token on the listen socket and
// nowhere else, Remove ending it, the APK's routes, and the last conversation opened, shared by every screen.

let t: TestServer;
let jwt: string;
/** The sessions the listen model was asked to run, with who was at the other end; their sockets stay open. */
let sessions: { ws: WebSocket; client: ListenClient | undefined }[];
/** What the open screens were told. */
let events: ScreenEvent[];

beforeEach(async () => {
    t = await startTestServer();
    const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
    jwt = ((await (await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } })).json()) as { jwt: string }).jwt;
    sessions = [];
    vi.spyOn(t.server.model.listen, 'run').mockImplementation((ws, client) => void sessions.push({ ws: ws as unknown as WebSocket, client }));
    events = [];
    t.server.model.event.connect(
        (event) => events.push(event),
        () => undefined
    );
});

afterEach(async () => {
    vi.restoreAllMocks();
    // The sessions stood in for never end on their own: the server waits for open sockets when it closes.
    for (const session of sessions) session.ws.terminate();
    await t?.close();
});

/** A call to the API with the access token (or `token`: another bearer). */
async function call(method: string, route: string, body?: unknown, token: string | null = jwt): Promise<{ status: number; body: Record<string, unknown> }> {
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(`${t.url}${route}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await response.text();
    return { status: response.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

/** A new pairing code, as AI → Devices makes one. */
async function newCode(): Promise<{ code: string; link: string; appUrl: string; expireAt: string }> {
    const { status, body } = await call('POST', '/ai/device/code');
    expect(status).toBe(201);
    return body as unknown as { code: string; link: string; appUrl: string; expireAt: string };
}

/** The phone's exchange: no access token. */
const pair = (code: string, name = 'Pixel 6') => call('POST', '/ai/device/pair', { code, name, app: '1.0.0' }, null);

/** A paired phone's token. */
async function paired(): Promise<{ token: string; id: number }> {
    const { body } = await pair((await newCode()).code);
    return { token: body.token as string, id: (body.device as { _id: number })._id };
}

/** A socket to `route`, with these protocols: its status when refused, or 101 once open. */
function connect(route: string, protocols: string[]): Promise<{ status: number; ws: WebSocket }> {
    const ws = new WebSocket(`${t.url.replace('http:', 'ws:')}${route}`, protocols);
    return new Promise((resolve, reject) => {
        ws.once('open', () => resolve({ status: 101, ws }));
        ws.once('unexpected-response', (_request, response) => resolve({ status: response.statusCode ?? 0, ws }));
        ws.once('error', reject);
    });
}

/** A different code from `code`, of six digits. */
const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

describe('publicAddress', () => {
    it('is the domain, with the port unless a proxy is in front or it is the scheme’s own', () => {
        expect(publicAddress({ domain: 'jarvis.example.com', port: 6080, tls: false, trustProxy: 1 })).toEqual({ host: 'jarvis.example.com', origin: 'https://jarvis.example.com' });
        expect(publicAddress({ domain: '192.168.1.5', port: 6080, tls: true, trustProxy: false })).toEqual({ host: '192.168.1.5:6080', origin: 'https://192.168.1.5:6080' });
        expect(publicAddress({ domain: 'jarvis.example.com', port: 443, tls: true, trustProxy: false })).toEqual({ host: 'jarvis.example.com', origin: 'https://jarvis.example.com' });
        expect(publicAddress({ domain: 'localhost', port: 6080, tls: false, trustProxy: false })).toEqual({ host: 'localhost:6080', origin: 'http://localhost:6080' });
    });
});

describe('pairing', () => {
    it('makes a code with its two links, exchanged once for a device token', async () => {
        const made = await newCode();
        expect(made.code).toMatch(/^\d{6}$/);
        expect(made.link).toBe(`jarvis://pair?host=localhost%3A6080&code=${made.code}`);
        expect(made.appUrl).toBe('http://localhost:6080/api/v1/android/app.apk');
        expect(new Date(made.expireAt).getTime() - Date.now()).toBeGreaterThan(9 * 60_000);

        const first = await pair(made.code);
        expect(first.status).toBe(201);
        expect(first.body.token).toMatch(/^[\w-]{43}$/);
        expect(first.body.device).toMatchObject({ kind: 'android', name: 'Pixel 6', app: '1.0.0', voiceTrained: false, online: false, lastSeenAt: null });
        expect(first.body.device).not.toHaveProperty('tokenHash');
        // Only its hash is kept.
        const stored = fs.readFileSync(path.join(t.dir, 'system/data/db.ledger'), 'utf8');
        expect(stored).not.toContain(first.body.token as string);
        expect(events).toContainEqual({ type: 'device' });

        // Good once.
        const again = await pair(made.code, 'Another');
        expect(again).toMatchObject({ status: 401, body: { key: 'api.device.invalidCode' } });
        const { body } = await call('GET', '/ai/device');
        expect((body.devices as unknown[]).length).toBe(1);
    });

    it('ends a code after too many wrong tries', async () => {
        const { code } = await newCode();
        for (let i = 0; i < PAIRING_CODE_TRIES; i++) expect((await pair(wrong(code))).status).toBe(401);
        expect(await pair(code)).toMatchObject({ status: 401, body: { key: 'api.device.invalidCode' } });
    });

    it('refuses a code after ten minutes', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            const { code } = await newCode();
            vi.setSystemTime(Date.now() + 10 * 60_000 + 1);
            expect(await pair(code)).toMatchObject({ status: 401, body: { key: 'api.device.invalidCode' } });
        } finally {
            vi.useRealTimers();
        }
    });

    it('needs the access token to make a code, and checks what the phone sends', async () => {
        expect((await call('POST', '/ai/device/code', undefined, null)).status).toBe(401);
        expect((await call('POST', '/ai/device/pair', { code: '12', name: 'Pixel' }, null)).status).toBe(400);
        expect((await call('POST', '/ai/device/pair', { code: '123456', name: '' }, null)).status).toBe(400);
    });

    it('rate limits the exchange per address', async () => {
        await t.close();
        t = await startTestServer({ rateLimit: { pair: { limit: 2, window: '15min' } } });
        for (let i = 0; i < 2; i++) expect((await pair('000000')).status).toBe(401);
        expect(await pair('000000')).toMatchObject({ status: 429, body: { key: 'api.error.tooManyRequests' } });
    });
});

describe('the device token', () => {
    it('opens the listen socket, whose session knows its device; the device is online and seen', async () => {
        const { token, id } = await paired();
        const { status, ws } = await connect('/assistant/listen', ['jarvis', `device.${token}`]);
        expect(status).toBe(101);
        expect(ws.protocol).toBe('jarvis');
        expect(sessions).toHaveLength(1);
        expect(sessions[0]!.client?.device).toMatchObject({ _id: id, name: 'Pixel 6', kind: 'android' });
        // Seen is written as the socket opens, without holding it up: it lands a moment later.
        await vi.waitFor(async () => {
            const listed = (await call('GET', '/ai/device')).body.devices as { online: boolean; lastSeenAt: string | null }[];
            expect(listed[0]).toMatchObject({ online: true });
            expect(listed[0]!.lastSeenAt).not.toBeNull();
        });

        const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()));
        ws.close();
        await closed;
        await vi.waitFor(async () => expect(((await call('GET', '/ai/device')).body.devices as { online: boolean }[])[0]!.online).toBe(false));
    });

    it('keeps the browser’s bearer token on the listen socket', async () => {
        const { status } = await connect('/assistant/listen', ['jarvis', `bearer.${jwt}`]);
        expect(status).toBe(101);
        expect(sessions[0]!.client).toBeUndefined();
    });

    it('opens nothing else: no other socket, no route', async () => {
        const { token } = await paired();
        expect((await connect('/assistant/dictation', ['jarvis', `device.${token}`])).status).toBe(401);
        expect([401, 404]).toContain((await connect('/plugin/web/socket', ['jarvis', `device.${token}`])).status);
        // A device token with a bearer one too opens only the listen socket.
        expect((await connect('/assistant/dictation', ['jarvis', `device.${token}`, `bearer.${jwt}`])).status).toBe(401);
        expect((await connect('/assistant/listen', ['jarvis', `bearer.${token}`])).status).toBe(401);
        for (const route of ['/ai/device', '/system/info', '/assistant/conversation', '/assistant/conversation/last']) expect((await call('GET', route, undefined, token)).status).toBe(401);
        expect((await call('POST', '/ai/device/code', undefined, token)).status).toBe(401);
        expect((await connect('/assistant/listen', ['jarvis', 'device.not-a-token'])).status).toBe(401);
        expect((await connect('/assistant/listen', ['jarvis', 'device.'])).status).toBe(401);
        expect(sessions).toHaveLength(0);
    });

    it('is ended by Remove, which closes its socket', async () => {
        const { token, id } = await paired();
        const { ws } = await connect('/assistant/listen', ['jarvis', `device.${token}`]);
        const closed = new Promise<number>((resolve) => ws.once('close', (code) => resolve(code)));
        expect((await call('DELETE', `/ai/device/${id}`)).status).toBe(200);
        expect(await closed).toBe(4001);
        expect((await connect('/assistant/listen', ['jarvis', `device.${token}`])).status).toBe(401);
        expect((await call('GET', '/ai/device')).body.devices).toEqual([]);
        expect((await call('DELETE', `/ai/device/${id}`)).body.key).toBe('api.device.notFound');
    });

    it('renames a device', async () => {
        const { id } = await paired();
        expect((await call('PUT', `/ai/device/${id}`, { name: '  Kitchen phone ' })).status).toBe(200);
        expect(((await call('GET', '/ai/device')).body.devices as { name: string }[])[0]!.name).toBe('Kitchen phone');
        expect((await call('PUT', `/ai/device/${id}`, { name: '' })).status).toBe(400);
        expect((await call('PUT', '/ai/device/1', { name: 'Nobody' })).body.key).toBe('api.device.notFound');
    });
});

describe('the APK', () => {
    it('is a 404 until the release puts it there, then a download, with its version', async () => {
        const missing = await fetch(`${t.url}/android/app.apk`);
        expect(missing.status).toBe(404);
        expect(((await missing.json()) as { key: string }).key).toBe('api.device.noApp');
        expect((await call('GET', '/android/version', undefined, null)).body).toEqual({ available: false, version: null, versionCode: null });

        const dir = path.join(t.dir, 'system/android');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'jarvis.apk'), Buffer.from('PK\u0003\u0004apk'));
        fs.writeFileSync(path.join(dir, 'jarvis.json'), JSON.stringify({ version: '2.1.0', versionCode: 21 }));
        const found = await fetch(`${t.url}/android/app.apk`);
        expect(found.status).toBe(200);
        expect(found.headers.get('content-type')).toBe('application/vnd.android.package-archive');
        expect(found.headers.get('content-disposition')).toContain('jarvis.apk');
        expect(Buffer.from(await found.arrayBuffer()).toString()).toBe('PK\u0003\u0004apk');
        expect((await call('GET', '/android/version', undefined, null)).body).toEqual({ available: true, version: '2.1.0', versionCode: 21 });
    });
});

describe('the last conversation opened', () => {
    /** A conversation in the database, without a reply. */
    async function conversation(id: number): Promise<number> {
        const now = new Date();
        await t.server.db.assistant.conversation.insertOne({ _id: id, title: '', pinned: false, createdAt: now, updatedAt: now, messages: [] });
        return id;
    }

    it('is set, read, told to the screens, and cleared when it is deleted', async () => {
        expect((await call('GET', '/assistant/conversation/last')).body).toEqual({ conversation: null });
        const first = await conversation(1001);
        const second = await conversation(1002);

        expect((await call('PUT', '/assistant/conversation/last', { conversation: first })).status).toBe(200);
        expect((await call('GET', '/assistant/conversation/last')).body).toEqual({ conversation: first });
        expect(events).toContainEqual({ type: 'lastConversation', conversation: first });

        // The same again tells no one.
        events.length = 0;
        await call('PUT', '/assistant/conversation/last', { conversation: first });
        expect(events).toEqual([]);

        // New.
        await call('PUT', '/assistant/conversation/last', { conversation: null });
        expect(events).toEqual([{ type: 'lastConversation', conversation: null }]);
        expect((await call('GET', '/assistant/conversation/last')).body).toEqual({ conversation: null });

        // Deleting another leaves it; deleting it clears it.
        await call('PUT', '/assistant/conversation/last', { conversation: second });
        await call('DELETE', `/assistant/conversation/${first}`);
        expect((await call('GET', '/assistant/conversation/last')).body).toEqual({ conversation: second });
        events.length = 0;
        await call('DELETE', `/assistant/conversation/${second}`);
        expect((await call('GET', '/assistant/conversation/last')).body).toEqual({ conversation: null });
        expect(events).toContainEqual({ type: 'lastConversation', conversation: null });
    });

    it('refuses a conversation that does not exist', async () => {
        expect((await call('PUT', '/assistant/conversation/last', { conversation: 999 })).body.key).toBe('api.conversation.notFound');
        expect((await call('PUT', '/assistant/conversation/last', {})).status).toBe(400);
    });

    it('survives a restart of the database', async () => {
        const id = await conversation(1003);
        await call('PUT', '/assistant/conversation/last', { conversation: id });
        expect((await storedRecords(t.dir)).state).toEqual([expect.objectContaining({ key: 'lastConversation', value: id })]);
    });
});
