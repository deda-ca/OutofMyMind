import { afterEach, describe, expect, it } from 'vitest';

import { startTestServer, type TestServer } from './helpers.ts';
import type { ChangeSummary, RecordCollectionView, RecordQueryResult, RecordRow } from '../src/types/index.ts';

// Records through the API (docs/records.md, Routes): looking and tidying, each write answering with Jarvis-Change, and
// nothing outside user.* reachable. The rules are tested in tests/models/record.test.ts.

let t: TestServer | null = null;

afterEach(async () => {
    await t?.close();
    t = null;
});

async function signedIn(): Promise<{ t: TestServer; headers: Record<string, string> }> {
    t = await startTestServer();
    const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
    const jwt = ((await (await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } })).json()) as { jwt: string }).jwt;
    return { t, headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' } };
}

describe('/assistant/record', () => {
    it('lists, finds, adds, changes and deletes, each write with its change for Undo', async () => {
        const { t, headers } = await signedIn();
        const at = (path: string, method = 'GET', body?: unknown) => fetch(`${t.url}/assistant/record${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
        await t.server.model.record.createCollection({
            name: 'meal',
            description: 'Meals',
            fields: [
                { name: 'at', kind: 'datetime', required: true, default: 'now' },
                { name: 'food', kind: 'text', required: true },
                { name: 'calories', kind: 'number', unit: 'kcal' }
            ]
        });
        expect(((await (await at('')).json()) as { collections: RecordCollectionView[] }).collections.map((item) => item.name)).toEqual(['user.meal']);

        const added = await at('/user.meal', 'POST', { records: [{ food: 'Apple', calories: 95, at: '2026-12-05T08:00' }] });
        expect(added.status).toBe(200);
        expect(Number(added.headers.get('Jarvis-Change'))).toBeGreaterThan(0);
        const [apple] = ((await added.json()) as { records: RecordRow[] }).records;
        expect(apple).toMatchObject({ food: 'Apple', calories: 95 });
        expect(new Date(apple!.at as string).getHours()).toBe(8); // without a zone: the owner's

        const found = (await (await at('/user.meal/find', 'POST', { sum: 'calories' })).json()) as RecordQueryResult;
        expect(found).toEqual({ kind: 'figure', value: 95, count: 1 });
        const bad = await at('/user.meal/find', 'POST', { where: { food: { gt: 1 } } });
        expect(bad.status).toBe(400);
        expect(await bad.json()).toMatchObject({ key: 'api.record.queryInvalid', issues: [{ code: 'custom' }] });

        const changed = await at('/user.meal', 'PATCH', { changes: [{ id: apple!._id, fields: { calories: null } }] });
        expect(((await changed.json()) as { records: RecordRow[] }).records[0]).not.toHaveProperty('calories');
        expect((await at('/user.meal', 'PATCH', { changes: [{ id: 42, fields: { food: 'x' } }] })).status).toBe(404);
        const invalid = await at('/user.meal', 'POST', { records: [{ calories: 'many' }] });
        expect(invalid.status).toBe(422);
        expect(((await invalid.json()) as { issues: { message: string }[] }).issues.map((item) => item.message)).toEqual([
            'user.meal: food is required',
            "user.meal: calories must be a number (got 'many')"
        ]);

        const deleted = await at('/user.meal/delete', 'POST', { ids: [apple!._id] });
        const change = Number(deleted.headers.get('Jarvis-Change'));
        const [line] = (await t.server.model.change.list({ limit: 1, by: ['owner'] })).changes as ChangeSummary[];
        expect(line!.id).toBe(change);
        expect(line).toMatchObject({ by: 'owner', line: { verb: 'deleted', noun: 'record', nounText: ['meal', 'meals'], title: 'Apple' } });
    });

    it('deletes a collection (undone with undo) and purges one only with its name typed', async () => {
        const { t, headers } = await signedIn();
        const at = (path: string, method = 'GET', body?: unknown) => fetch(`${t.url}/assistant/record${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
        await t.server.model.record.createCollection({ name: 'test', description: 'Test', fields: [{ name: 'a', kind: 'text' }] });
        const dropped = await at('/user.test', 'DELETE');
        expect(dropped.status).toBe(200);
        await t.server.model.change.undo(Number(dropped.headers.get('Jarvis-Change')));
        expect((await at('/user.test')).status).toBe(200);
        expect((await at('/user.test/purge', 'POST', { confirm: 'test' })).status).toBe(400);
        expect((await at('/user.test/purge', 'POST', { confirm: 'user.test' })).status).toBe(200);
        expect((await at('/user.test')).status).toBe(404);
    });

    it('answers a collection that isn’t user.* as one that isn’t there', async () => {
        const { t, headers } = await signedIn();
        for (const name of ['assistant.todo', 'auth.user', 'user.', 'user.Meal', 'user.nope'])
            expect(await (await fetch(`${t.url}/assistant/record/${encodeURIComponent(name)}`, { headers })).json()).toMatchObject({ key: 'api.record.collectionNotFound' });
        expect((await fetch(`${t.url}/assistant/record/assistant.todo/find`, { method: 'POST', headers, body: '{}' })).status).toBe(404);
        expect((await fetch(`${t.url}/assistant/record`)).status).toBe(401);
    });
});
