import fs from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { CollectionsView, HealthView, RecordsPage, RecordView } from '@jarvis/ledger-viewer/api';
import { ledgerFile, startTestServer, type TestServer } from './helpers.ts';

// The ledger viewer mounted at /system/database (docs/ledger-viewer.md) on a real server: behind the access token, GET only,
// Jarvis's mask file applied, its refusals as `api.database.*`, and the file left as it was.

let t: TestServer;

afterEach(async () => {
    await t?.close();
});

async function token(): Promise<string> {
    t = await startTestServer();
    const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
    const refresh = await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } });
    return ((await refresh.json()) as { jwt: string }).jwt;
}

describe('/system/database', () => {
    it('needs the access token', async () => {
        await token();
        expect((await fetch(`${t.url}/system/database/collections`)).status).toBe(401);
    });

    it('lists the collections, the sign-in masked, and no secret in any answer', async () => {
        const jwt = await token();
        const headers = { authorization: `Bearer ${jwt}` };
        const before = fs.readFileSync(ledgerFile(t.dir));
        const collections = await fetch(`${t.url}/system/database/collections`, { headers });
        expect(collections.status).toBe(200);
        const view = (await collections.json()) as CollectionsView;
        const names = view.collections.map((collection) => collection.name);
        expect(names.slice(0, 2)).toEqual(['system.collection', 'system.change']);
        expect(names).toContain('auth.user');
        expect(view.collections.find((collection) => collection.name === 'auth.user')?.masked).toBe(true);
        expect(view.collections.find((collection) => collection.name === 'assistant.agent')?.masked).toBe(false);
        expect(view.options.meta.columns).toEqual(['by', 'action']);

        const page = (await (await fetch(`${t.url}/system/database/collections/auth.user/records?previews=1`, { headers })).json()) as RecordsPage;
        expect(page.rows).toHaveLength(1);
        const user = await fetch(`${t.url}/system/database/collections/auth.user/records/${page.rows[0]!.id}`, { headers });
        expect(user.status).toBe(200);
        const text = await user.text();
        const record = JSON.parse(text) as RecordView;
        expect(record.value).toMatchObject({ passwordHash: { $masked: 'string' } });
        expect(text).not.toContain(t.email);
        expect(text).not.toContain('scrypt');
        expect(text).not.toContain('Lovelace');
        // The changes, and Check (Jarvis gives it the file).
        expect((await fetch(`${t.url}/system/database/changes`, { headers })).status).toBe(200);
        const health = (await (await fetch(`${t.url}/system/database/health?check=1`, { headers })).json()) as HealthView;
        expect(health.damage).toEqual([]);
        expect(health.check).toMatchObject({ damaged: [], invalid: [] });
        expect(fs.readFileSync(ledgerFile(t.dir)).equals(before)).toBe(true);
    });

    it('refuses with Jarvis’s keys, and has no write', async () => {
        const jwt = await token();
        const headers = { authorization: `Bearer ${jwt}` };
        const missing = await fetch(`${t.url}/system/database/collections/no.such/records`, { headers });
        expect(missing.status).toBe(404);
        expect(await missing.json()).toMatchObject({ key: 'api.database.notFound' });
        const masked = await fetch(`${t.url}/system/database/collections/auth.user/records?contains=scrypt`, { headers });
        expect(masked.status).toBe(403);
        expect(await masked.json()).toMatchObject({ key: 'api.database.masked' });
        const bad = await fetch(`${t.url}/system/database/collections/auth.user/records?limit=abc`, { headers });
        expect(bad.status).toBe(400);
        expect(await bad.json()).toMatchObject({ key: 'api.database.badRequest' });
        for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
            const write = await fetch(`${t.url}/system/database/collections/auth.user/records`, { method, headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}' });
            expect(write.status, method).toBe(404);
        }
    });
});
