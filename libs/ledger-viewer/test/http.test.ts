import { describe, expect, it } from 'vitest';

import { ERROR_STATUS, httpSource, matchRoute, routePath, type RecordsPage, type RecordView } from '../api/index.ts';
import { createViewer, viewerHandler } from '../server/index.ts';
import { jarvisMask, sample } from './helpers.ts';

// The handler (docs/ledger-viewer.md, Order of work, steps 3 and 5): requests to queries, zod, codes, 405; and the API
// client, httpSource, against it.

async function handlerOf() {
    const s = await sample();
    const handle = viewerHandler(createViewer({ db: s.db, mask: jarvisMask, meta: { columns: ['by'], filters: ['by'] } }));
    const get = (path: string, query: Record<string, unknown> = {}) => handle({ method: 'GET', path, query });
    return { s, handle, get };
}

describe('routes', () => {
    it('fills and matches its paths, names encoded', () => {
        expect(routePath('version', { name: 'app.item', id: 4, v: 2 })).toBe('/collections/app.item/records/4/versions/2');
        expect(routePath('records', { name: 'a b/c' })).toBe('/collections/a%20b%2Fc/records');
        expect(matchRoute('/collections/a%20b%2Fc/records')).toEqual({ route: 'records', params: { name: 'a b/c' } });
        expect(matchRoute('/changes/12/')).toEqual({ route: 'change', params: { id: '12' } });
        expect(matchRoute('/collections//records')).toBeNull();
        expect(matchRoute('/nothing')).toBeNull();
        expect(() => routePath('record', { name: 'x' })).toThrow();
    });
});

describe('viewerHandler', () => {
    it('answers GET only', async () => {
        const { handle } = await handlerOf();
        for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) expect(await handle({ method, path: '/collections', query: {} })).toEqual({ status: 405, body: { error: 'bad-request' } });
    });

    it('answers each route', async () => {
        const { s, get } = await handlerOf();
        expect((await get('/collections')).status).toBe(200);
        expect((await get('/collections/app.note/schema')).status).toBe(200);
        const records = await get('/collections/app.item/records', { limit: '3', order: 'asc', previews: '1' });
        expect(records.status).toBe(200);
        expect((records.body as RecordsPage).rows.map((row) => row.id)).toEqual(s.ids.items.slice(0, 1).concat(s.ids.items.slice(2, 4)));
        expect((records.body as RecordsPage).rows[0].preview).toBeDefined();
        const record = await get(`/collections/app.item/records/${s.ids.items[0]}`);
        expect((record.body as RecordView).versions).toHaveLength(2);
        expect((await get(`/collections/app.item/records/${s.ids.items[0]}/versions/1`)).status).toBe(200);
        expect((await get('/changes', { 'meta.by': 'owner', limit: '2' })).status).toBe(200);
        const [change] = await s.db.listChanges({ limit: 1 });
        expect((await get(`/changes/${change.id}`, { after: '0', limit: '10' })).status).toBe(200);
        expect((await get('/health')).status).toBe(200);
    });

    it('answers a refusal with its code and status, never a sentence', async () => {
        const { get } = await handlerOf();
        const cases: [string, Record<string, unknown>, string][] = [
            ['/nothing', {}, 'not-found'],
            ['/collections/app.none/records', {}, 'not-found'],
            ['/collections/app.item/records/404', {}, 'not-found'],
            ['/collections/app.item/records/abc', {}, 'bad-request'],
            ['/collections/app.item/records', { limit: 'many' }, 'bad-request'],
            ['/collections/app.item/records', { limit: '500' }, 'too-large'],
            ['/collections/app.item/records', { id: '5', contains: 'x' }, 'bad-request'],
            ['/collections/app.item/records', { value: 'x' }, 'bad-request'],
            ['/collections/app.item/records', { after: '5', before: '6' }, 'bad-request'],
            ['/collections/app.item/records', { order: 'up' }, 'bad-request'],
            ['/collections/app.item/records', { unknown: '1' }, 'bad-request'],
            ['/collections/app.item/records', { contains: ['a', 'b'] }, 'bad-request'],
            ['/collections/auth.user/records', { contains: 'scrypt' }, 'masked'],
            ['/collections/settings.section/records', { field: 'value.apiKey', value: 'x' }, 'masked'],
            ['/changes', { 'meta.action': 'x' }, 'bad-request'],
            ['/changes', { since: 'yesterday' }, 'bad-request'],
            ['/changes/404', {}, 'not-found'],
            ['/health', { check: '1' }, 'bad-request'],
            ['/collections', { x: '1' }, 'bad-request']
        ];
        for (const [path, query, code] of cases) {
            const answer = await get(path, query);
            expect(answer, `${path} ${JSON.stringify(query)}`).toEqual({ status: ERROR_STATUS[code as keyof typeof ERROR_STATUS], body: { error: code } });
        }
    });

    it('lets an error that isn’t a refusal through, for the host', async () => {
        const { s, get } = await handlerOf();
        await s.db.close();
        await expect(get('/collections/app.item/records')).rejects.toThrow(/closed/);
    });
});

describe('httpSource', () => {
    it('asks the handler for each route, and gives its answers', async () => {
        const { s, handle } = await handlerOf();
        const asked: { path: string; query: Record<string, string> }[] = [];
        const source = httpSource(async (path, query) => {
            asked.push({ path, query });
            const answer = await handle({ method: 'GET', path, query });
            if (answer.status !== 200) throw new Error((answer.body as { error: string }).error);
            return answer.body;
        });
        const view = await source.collections();
        expect(view.collections.length).toBeGreaterThan(4);
        const page = await source.records('app.item', { filter: { kind: 'field', field: 'text', value: 'Item 3' }, order: 'asc', previews: true });
        expect(page.rows.map((row) => row.id)).toEqual([s.ids.items[3]]);
        expect(asked.at(-1)).toEqual({ path: '/collections/app.item/records', query: { order: 'asc', previews: '1', field: 'text', value: 'Item 3' } });
        await source.records('app.item', { filter: { kind: 'deleted' } });
        expect(asked.at(-1)!.query).toEqual({ deleted: '1' });
        await source.records('app.item', { filter: { kind: 'parent', parent: s.ids.list }, after: 5 });
        expect(asked.at(-1)!.query).toEqual({ after: '5', parent: String(s.ids.list) });
        expect((await source.record('app.item', s.ids.items[0])).id).toBe(s.ids.items[0]);
        expect((await source.version('app.item', s.ids.items[0], 2)).v).toBe(2);
        const changes = await source.changes({ meta: { by: 'jarvis' }, limit: 5 });
        expect(asked.at(-1)!.query).toEqual({ limit: '5', 'meta.by': 'jarvis' });
        expect(changes.rows).toHaveLength(1);
        expect((await source.change(changes.rows[0].id, { limit: 3 })).records).toHaveLength(3);
        expect((await source.schema('app.note')).collection).toBe('app.note');
        expect((await source.health()).size).toBeGreaterThan(0);
        expect(asked.at(-1)).toEqual({ path: '/health', query: {} });
        await expect(source.records('auth.user', { filter: { kind: 'contains', text: 'x' } })).rejects.toThrow('masked');
    });
});
