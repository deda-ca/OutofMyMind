import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { MemoryStorage } from '@jarvis/ledger-db';

import type { RecordsPage, ViewerSource } from '../api/index.ts';
import { createViewer, ViewerError } from '../server/index.ts';
import { defaultMask, loadMask, parseMask } from '../server/mask.ts';
import { items, jarvisMask, owner, sample, SECRETS, settings, type Sample } from './helpers.ts';

// The viewer's queries (docs/ledger-viewer.md, Order of work, step 2): on a database in memory, with every typed value,
// a collection read on demand, masked collections and fields, a purge; the file the same after every query.

function viewerOf(s: Sample, options: Partial<Parameters<typeof createViewer>[0]> = {}): ViewerSource {
    return createViewer({ db: s.db, mask: jarvisMask, meta: { columns: ['by', 'action'], filters: ['by'] }, ...options });
}

/** Every page of a collection's records, by following `next`. */
async function allPages(viewer: ViewerSource, name: string, order: 'asc' | 'desc', limit = 5): Promise<number[]> {
    const ids: number[] = [];
    let after: number | undefined;
    for (;;) {
        const page = await viewer.records(name, { order, limit, after });
        ids.push(...page.rows.map((row) => row.id));
        if (page.next === null) return ids;
        after = page.next;
    }
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
    await expect(promise).rejects.toBeInstanceOf(ViewerError);
    await expect(promise).rejects.toMatchObject({ code });
}

describe('collections', () => {
    it('lists every collection, 0 and 1 first, with counts, rules, children and the mask', async () => {
        const s = await sample();
        const view = await viewerOf(s).collections();
        expect(view.collections.slice(0, 2).map((row) => [row.n, row.name, row.kind])).toEqual([
            [0, 'system.collection', 'system'],
            [1, 'system.change', 'system']
        ]);
        const byName = Object.fromEntries(view.collections.map((row) => [row.name, row]));
        expect(byName['app.item']).toMatchObject({ load: 'demand', documents: 11, deleted: 1, parent: { field: 'listId', collection: 'app.list' }, masked: false });
        expect(byName['app.list'].children).toEqual(['app.item']);
        expect(byName['auth.user']).toMatchObject({ masked: true, history: 'none', documents: 1 });
        expect(byName['system.change'].documents).toBe((await s.db.listChanges()).length);
        expect(view.options).toMatchObject({ previews: true, meta: { columns: ['by', 'action'], filters: ['by'] }, page: 50, maxPage: 200, check: false });
        expect(view.file.size).toBe(s.storage.size());
    });
});

describe('records', () => {
    it('pages by cursor, newest or oldest first, and back', async () => {
        const s = await sample();
        const viewer = viewerOf(s);
        const current = s.ids.items.filter((id) => id !== s.ids.items[1]);
        expect(await allPages(viewer, 'app.item', 'asc')).toEqual(current);
        expect(await allPages(viewer, 'app.item', 'desc')).toEqual([...current].reverse());
        const first = await viewer.records('app.item', { order: 'asc', limit: 5 });
        expect(first.prev).toBeNull();
        const second = await viewer.records('app.item', { order: 'asc', limit: 5, after: first.next! });
        expect(second.prev).toBe(second.rows[0].id);
        const back = await viewer.records('app.item', { order: 'asc', limit: 5, before: second.prev! });
        expect(back.rows.map((row) => row.id)).toEqual(first.rows.map((row) => row.id));
        expect(back.prev).toBeNull();
        expect(back.next).toBe(first.rows.at(-1)!.id);
        expect(first.total).toBe(11);
    });

    it('gives rows from the headers: no body read without previews; 50 bodies at most with them', async () => {
        const s = await sample(new MemoryStorage(), 120);
        const viewer = viewerOf(s);
        const before = s.storage.bytesRead;
        const page = await viewer.records('app.item', {});
        expect(s.storage.bytesRead).toBe(before);
        expect(page.rows).toHaveLength(50);
        expect(page.rows[0]).toEqual({ id: expect.any(Number), v: 1, at: expect.any(String), change: expect.any(Number), bytes: expect.any(Number), deleted: false, parent: s.ids.list });
        expect(page.rows[0].preview).toBeUndefined();
        const withPreviews = await viewer.records('app.item', { previews: true });
        const read = s.storage.bytesRead - before;
        const bodies = withPreviews.rows.reduce((sum, row) => sum + row.bytes, 0);
        expect(read).toBeGreaterThanOrEqual(bodies);
        expect(read).toBeLessThan(bodies + 50 * 200);
        expect(withPreviews.rows[0].preview).toMatch(/^\{"_id":\d+,"listId":\d+,"text":"Item 119"\}$/);
    });

    it('turns previews off when the host does', async () => {
        const s = await sample();
        const page = await viewerOf(s, { limits: { previews: false } }).records('app.item', { previews: true });
        expect(page.rows[0].preview).toBeUndefined();
        expect((await viewerOf(s, { limits: { previews: false } }).collections()).options.previews).toBe(false);
    });

    it('filters one way at a time: id, parent, deleted, field, text', async () => {
        const s = await sample();
        const viewer = viewerOf(s);
        const [, deleted] = s.ids.items;
        expect((await viewer.records('app.item', { filter: { kind: 'id', id: deleted } })).rows).toEqual([expect.objectContaining({ id: deleted, deleted: true, v: 2 })]);
        expect((await viewer.records('app.item', { filter: { kind: 'deleted' } })).rows.map((row) => row.id)).toEqual([deleted]);
        expect((await viewer.records('app.item', { filter: { kind: 'parent', parent: s.ids.list }, limit: 200 })).total).toBe(11);
        const field = await viewer.records('app.item', { filter: { kind: 'field', field: 'text', value: 'Item 5' } });
        expect(field.rows.map((row) => row.id)).toEqual([s.ids.items[5]]);
        expect(field.scanned).toBe(11);
        expect(field.more).toBe(false);
        const text = await viewer.records('app.item', { filter: { kind: 'contains', text: 'CHANGED' } });
        expect(text.rows.map((row) => row.id)).toEqual([s.ids.items[0]]);
        // In memory: a field of a typed value, by its text.
        const typed = await viewer.records('app.thing', { filter: { kind: 'field', field: 'when', value: '2026-12-04T14:03:11.000Z' } });
        expect(typed.rows.map((row) => row.id)).toEqual([s.ids.thing]);
        expect(typed.scanned).toBeUndefined();
        expect((await viewer.records('app.thing', { filter: { kind: 'field', field: 'nested.deeper.deepest', value: 'true' } })).rows).toHaveLength(1);
    });

    it('sorts by a field in a collection held in memory, and refuses it on demand', async () => {
        const s = await sample();
        const viewer = viewerOf(s);
        await s.db.as({ by: 'owner' }).collection('app.list').insertOne({ title: 'Archive' });
        const sorted = await viewer.records('app.list', { sort: 'title', order: 'asc' });
        expect(sorted.rows.map((row) => row.id)).toHaveLength(2);
        const titles = [];
        for (const row of sorted.rows) titles.push(((await viewer.record('app.list', row.id)).value as { title: string }).title);
        expect(titles).toEqual(['Archive', 'Groceries']);
        await expectCode(viewer.records('app.item', { sort: 'text' }), 'bad-request');
    });

    it('holds a page to its limits', async () => {
        const s = await sample();
        const viewer = viewerOf(s);
        await expectCode(viewer.records('app.item', { limit: 201 }), 'too-large');
        await expectCode(viewer.records('app.none', {}), 'not-found');
    });
});

describe('a collection of 100,000 read on demand', () => {
    it('reads 50 bodies a page with previews, and a scan stops at its budget and goes on from its cursor', async () => {
        const s = await sample();
        const big = Array.from({ length: 100_000 }, (_, k) => ({ listId: s.ids.list, text: `Row ${k}` }));
        await s.db.as({ by: 'owner' }).collection(items).insertMany(big);
        const viewer = viewerOf(s);
        const reads = s.storage.bytesRead;
        const page = await viewer.records('app.item', { previews: true });
        expect(page.rows).toHaveLength(50);
        expect(s.storage.bytesRead - reads).toBeLessThan(50 * 100);
        const scan: RecordsPage = await viewer.records('app.item', { filter: { kind: 'contains', text: 'no such text' } });
        expect(scan.scanned).toBe(5000);
        expect(scan.more).toBe(true);
        expect(scan.rows).toEqual([]);
        expect(scan.total).toBe(100_011);
        const goOn = await viewer.records('app.item', { filter: { kind: 'contains', text: 'no such text' }, after: scan.next! });
        expect(goOn.scanned).toBe(5000);
        expect(goOn.next!).toBeLessThan(scan.next!);
        // Found ones: the page fills, and the next request starts after the last scanned.
        const found = await viewer.records('app.item', { filter: { kind: 'contains', text: 'Row 9999' }, limit: 5 });
        expect(found.rows).toHaveLength(5);
        expect(found.more).toBe(true);
    }, 60_000);

    it('stops a scan at its time budget', async () => {
        const s = await sample(new MemoryStorage(), 50);
        let time = 0;
        const viewer = viewerOf(s, { now: () => (time += 100), limits: { scanMs: 1000 } });
        const scan = await viewer.records('app.item', { filter: { kind: 'contains', text: 'nothing' } });
        expect(scan.scanned).toBeLessThan(15);
        expect(scan.more).toBe(true);
    });
});

describe('a record', () => {
    it('shows typed values as tags, bytes and long strings cut', async () => {
        const s = await sample();
        const record = await viewerOf(s).record('app.thing', s.ids.thing);
        const value = record.value as Record<string, unknown>;
        expect(value.when).toEqual({ $date: '2026-12-04T14:03:11.000Z' });
        expect(value.big).toEqual({ $bigint: '12345678901234567890' });
        expect(value.bytes).toEqual({ $bytes: Buffer.from(Array.from({ length: 256 }, (_, k) => k)).toString('base64'), size: 300 });
        expect(value.map).toEqual({ $map: [['a', 1]] });
        expect(value.set).toEqual({ $set: [1, 2] });
        expect(value.regex).toEqual({ $regex: ['a+b', 'gi'] });
        expect(value.nan).toEqual({ $number: 'NaN' });
        expect(value.negativeZero).toEqual({ $number: '-0' });
        expect(value.tagLike).toEqual({ $literal: { $date: 'not a date' } });
        expect(value.long).toEqual({ $cut: 'x'.repeat(10_000), more: 2000 });
        expect(record.header).toMatchObject({ v: 1, schemaVersion: 0, currentSchema: 0, type: 'json' });
        expect(record.cut).toBe(false);
    });

    it('cuts a value over the limit whole, and says so', async () => {
        const s = await sample();
        const record = await viewerOf(s, { limits: { valueChars: 100 } }).record('app.thing', s.ids.thing);
        expect(record.cut).toBe(true);
        expect(record.value).toMatchObject({ $cut: expect.any(String), more: expect.any(Number) });
    });

    it('lists its versions from the index, with their change’s meta; one version on demand', async () => {
        const s = await sample();
        const viewer = viewerOf(s);
        const record = await viewer.record('app.item', s.ids.items[0]);
        expect(record.versions.map((v) => [v.v, v.meta?.by])).toEqual([
            [1, 'jarvis'],
            [2, 'owner']
        ]);
        expect(record.parent).toEqual({ collection: 'app.list', id: s.ids.list });
        expect(record.keepsHistory).toBe(true);
        const first = await viewer.version('app.item', s.ids.items[0], 1);
        expect(first.value).toMatchObject({ text: 'Item 0' });
        expect(first.meta).toMatchObject({ by: 'jarvis', conversationId: 7 });
        const deleted = await viewer.record('app.item', s.ids.items[1]);
        expect(deleted.value).toBeNull();
        expect(deleted.versions.at(-1)).toMatchObject({ deleted: true });
        await expectCode(viewer.version('app.item', s.ids.items[0], 9), 'not-found');
    });

    it('counts its children by collection, from the index', async () => {
        const s = await sample();
        const record = await viewerOf(s).record('app.list', s.ids.list);
        expect(record.children).toEqual([{ collection: 'app.item', field: 'listId', count: 11 }]);
    });

    it('shows an undo’s version as such', async () => {
        const s = await sample();
        const record = await viewerOf(s).record('app.list', s.ids.undone);
        expect(record.versions.at(-1)).toMatchObject({ deleted: true, undoes: expect.any(Number) });
    });

    it('is only its purge when purged', async () => {
        const s = await sample();
        const viewer = viewerOf(s);
        const record = await viewer.record('app.thing', s.ids.purged);
        expect(record.purged).toEqual({ change: expect.any(Number), at: expect.any(String), meta: { by: 'owner', action: 'test.change' } });
        expect(record.value).toBeNull();
        expect(JSON.stringify(record)).not.toContain('forget me');
        await expectCode(viewer.record('app.thing', 404), 'not-found');
    });
});

describe('changes', () => {
    it('pages newest first by cursor, with marks, filtered by the meta, a record, a time', async () => {
        const s = await sample();
        const viewer = viewerOf(s);
        const all = await s.db.listChanges();
        const seen: number[] = [];
        let before: number | undefined;
        for (;;) {
            const page = await viewer.changes({ before, limit: 4 });
            seen.push(...page.rows.map((row) => row.id));
            if (page.next === null) break;
            before = page.next;
        }
        expect(seen).toEqual(all.map((change) => change.id));
        const rows = (await viewer.changes({ limit: 200 })).rows;
        expect(rows.find((row) => row.purge)).toMatchObject({ collections: ['app.thing'] });
        expect(rows.find((row) => row.undoes)).toBeTruthy();
        expect(rows.find((row) => row.system)).toBeTruthy();
        const byJarvis = await viewer.changes({ meta: { by: 'jarvis' }, limit: 200 });
        expect(byJarvis.rows.map((row) => row.meta?.by)).toEqual(['jarvis']);
        await expectCode(viewer.changes({ meta: { action: 'x' } }), 'bad-request');
        const ofRecord = await viewer.changes({ collection: 'app.item', id: s.ids.items[0] });
        expect(ofRecord.rows).toHaveLength(2);
        const early = await viewer.changes({ until: '2026-12-04T09:00:01.000Z', limit: 200 });
        expect(early.rows.length).toBeGreaterThan(0);
        expect(early.rows.every((row) => row.at! <= '2026-12-04T09:00:01.000Z')).toBe(true);
    });

    it('opens a change: each record before and after, a page at a time', async () => {
        const s = await sample();
        const viewer = viewerOf(s);
        const [update] = await s.db.listChanges({ collection: 'app.item', id: s.ids.items[0] });
        const view = await viewer.change(update.id);
        expect(view.records).toEqual([
            {
                collection: 'app.item',
                id: s.ids.items[0],
                v: 2,
                before: expect.objectContaining({ text: 'Item 0' }),
                after: expect.objectContaining({ text: 'Item 0, changed' }),
                masked: false,
                maskedChanged: []
            }
        ]);
        const [insert] = (await s.db.listChanges({ collection: 'app.item' })).slice(-1);
        const first = await viewer.change(insert.id, { limit: 5 });
        expect(first.records).toHaveLength(5);
        expect(first.records[0].before).toBeNull();
        expect(first.next).toBe(5);
        const second = await viewer.change(insert.id, { after: 5, limit: 50 });
        expect(second.records).toHaveLength(7);
        expect(second.next).toBeNull();
        const purge = (await viewer.changes({ purges: true })).rows[0];
        expect((await viewer.change(purge.id)).purged).toEqual([{ collection: 'app.thing', id: s.ids.purged }]);
        await expectCode(viewer.change(404), 'not-found');
    });
});

describe('schema', () => {
    it('gives the schema now and each version of the collection’s record, with what changed', async () => {
        const s = await sample();
        const schema = await viewerOf(s).schema('app.note');
        expect(schema).toMatchObject({ collection: 'app.note', kind: 'file', version: 1, schema: { type: 'object' } });
        expect(schema.history.map((item) => [item.v, item.changed])).toEqual([
            [1, ['name', 'kind', 'history', 'load', 'version', 'schema']],
            [2, ['history']]
        ]);
        expect(schema.history[1].meta).toEqual({ by: 'owner', action: 'test.change' });
    });
});

describe('masking', () => {
    /** Every answer the viewer gives for the sample, as text. */
    async function everything(s: Sample): Promise<string> {
        const viewer = viewerOf(s);
        const out: unknown[] = [await viewer.collections(), await viewer.health()];
        for (const name of ['auth.user', 'settings.section', 'app.item', 'app.thing']) {
            out.push(await viewer.records(name, { previews: true }), await viewer.schema(name));
            for (const row of (await viewer.records(name, { previews: true, limit: 200 })).rows) {
                const record = await viewer.record(name, row.id);
                out.push(record);
                for (const version of record.versions) if (!version.deleted) out.push(await viewer.version(name, row.id, version.v));
            }
        }
        for (const row of (await viewer.changes({ limit: 200 })).rows) out.push(row, await viewer.change(row.id));
        return JSON.stringify(out);
    }

    it('lets no secret out, in any answer', async () => {
        const s = await sample();
        const text = await everything(s);
        for (const secret of SECRETS) expect(text).not.toContain(secret);
        expect(text).toContain('Groceries');
    });

    it('shows a masked collection whole, every value masked but _id; a masked field by its shape', async () => {
        const s = await sample();
        const viewer = viewerOf(s);
        const user = await viewer.record('auth.user', s.ids.user);
        expect(user.masked).toBe(true);
        expect(user.value).toEqual({ _id: s.ids.user, email: { $masked: 'string', length: 17 }, passwordHash: { $masked: 'string', length: SECRETS[2].length } });
        const settings = (await viewer.record('settings.section', s.ids.settings)).value as { value: { mcp: { files: { command: string; env: unknown } }; apiKey: unknown } };
        expect(settings.value.mcp.files.command).toBe('npx');
        expect(settings.value.mcp.files.env).toEqual({ TOKEN: { $masked: 'string', length: SECRETS[3].length } });
        expect(settings.value.apiKey).toEqual({ $masked: 'string', length: SECRETS[0].length });
    });

    it('says a masked field changed, never its values', async () => {
        const s = await sample();
        const viewer = viewerOf(s);
        await s.db
            .as(owner)
            .collection(settings)
            .updateOne(s.ids.settings, (doc) => ({ ...doc, value: { ...doc.value, apiKey: `${SECRETS[0]}-new` } }));
        const [update] = await s.db.listChanges({ limit: 1 });
        const view = await viewer.change(update.id);
        expect(view.records[0]).toMatchObject({ masked: false, maskedChanged: ['value.apiKey'] });
        expect(JSON.stringify(view)).not.toContain(SECRETS[0]);
        // A collection that keeps no history has no version before to compare with.
        const [user] = await s.db.listChanges({ collection: 'auth.user', limit: 1 });
        expect((await viewer.change(user.id)).records[0]).toMatchObject({ masked: true, maskedChanged: [] });
    });

    it('refuses filters on what is masked', async () => {
        const s = await sample();
        const viewer = viewerOf(s);
        await expectCode(viewer.records('auth.user', { filter: { kind: 'field', field: 'email', value: 'owner@example.com' } }), 'masked');
        await expectCode(viewer.records('auth.user', { filter: { kind: 'contains', text: 'scrypt' } }), 'masked');
        await expectCode(viewer.records('settings.section', { filter: { kind: 'field', field: 'value.apiKey', value: SECRETS[0] } }), 'masked');
        await expectCode(viewer.records('settings.section', { filter: { kind: 'field', field: 'value.mcp.files.env.TOKEN', value: SECRETS[3] } }), 'masked');
        // A text filter searches what can be seen: a masked value never matches.
        expect((await viewer.records('settings.section', { filter: { kind: 'contains', text: 'sk-live' } })).rows).toEqual([]);
        expect((await viewer.records('settings.section', { filter: { kind: 'contains', text: 'npx' } })).rows).toHaveLength(1);
        // An id or the deleted, from the index, is no guess at a value.
        expect((await viewer.records('auth.user', { filter: { kind: 'id', id: s.ids.user } })).rows).toHaveLength(1);
    });

    it('reads a mask file, and refuses one that isn’t', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-viewer-'));
        try {
            const file = path.join(dir, 'mask.json');
            fs.writeFileSync(file, JSON.stringify({ collections: ['auth.*'], fields: ['*Hash'] }));
            const mask = loadMask(file);
            expect(mask.collection('AUTH.user')).toBe(true);
            expect(mask.collection('app.auth')).toBe(false);
            expect(mask.field('passwordHash')).toBe(true);
            expect(mask.field('hash')).toBe(true);
            expect(mask.field('hashes')).toBe(false);
            fs.writeFileSync(file, '{ "collections": "auth.*" }');
            expect(() => loadMask(file)).toThrow(/not a mask file/);
            expect(() => parseMask('{ not json')).toThrow(/not JSON/);
            expect(() => parseMask('{ "collection": [] }')).toThrow(/not a mask file/);
            expect(() => parseMask('{ "fields": [""] }')).toThrow(/not a mask file/);
            expect(() => loadMask(path.join(dir, 'none.json'))).toThrow();
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('uses the package’s default with none given: the common secret names', async () => {
        const mask = defaultMask();
        expect(mask.file.collections).toEqual([]);
        for (const name of ['password', 'passwordHash', 'clientSecret', 'accessToken', 'tokenHash', 'apiKey', 'privateKey']) expect(mask.field(name), name).toBe(true);
        expect(mask.field('title')).toBe(false);
        const s = await sample();
        const viewer = createViewer({ db: s.db });
        const settings = (await viewer.record('settings.section', s.ids.settings)).value as { value: { apiKey: unknown } };
        expect(settings.value.apiKey).toMatchObject({ $masked: 'string' });
        expect((await viewer.record('auth.user', s.ids.user)).value).toMatchObject({ email: 'owner@example.com', passwordHash: { $masked: 'string' } });
    });
});

describe('read only', () => {
    it('leaves the file as it was after every query', async () => {
        const s = await sample();
        const viewer = viewerOf(s);
        const before = Buffer.from(s.storage.data);
        const [lastBefore] = await s.db.listChanges({ limit: 1 });
        const queries: (() => Promise<unknown>)[] = [
            () => viewer.collections(),
            () => viewer.schema('app.note'),
            () => viewer.records('app.item', { previews: true }),
            () => viewer.records('app.item', { filter: { kind: 'contains', text: 'Item' } }),
            () => viewer.records('app.list', { sort: 'title' }),
            () => viewer.record('app.item', s.ids.items[0]),
            () => viewer.record('app.thing', s.ids.purged),
            () => viewer.version('app.item', s.ids.items[0], 1),
            () => viewer.changes({ limit: 200 }),
            () => viewer.change(lastBefore.id),
            () => viewer.health()
        ];
        for (const query of queries) {
            await query();
            expect(s.storage.data.equals(before)).toBe(true);
        }
        const [lastAfter] = await s.db.listChanges({ limit: 1 });
        expect(lastAfter.id).toBe(lastBefore.id);
    });
});

describe('health', () => {
    const dirs: string[] = [];
    afterEach(() => {
        for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
    });

    it('gives the index’s figures at once, and Check on request, one at a time, its report kept', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-viewer-'));
        dirs.push(dir);
        const file = path.join(dir, 'db.ledger');
        const s = await sample(file);
        const viewer = viewerOf(s, { file });
        const health = await viewer.health();
        expect(health).toMatchObject({ size: fs.statSync(file).size, purgePending: false, damage: [], check: null, checking: false });
        expect(health.collections.find((row) => row.name === 'app.item')).toMatchObject({ documents: 11, deleted: 1 });
        const mtime = fs.statSync(file).mtimeMs;
        const [checked, busy] = await Promise.allSettled([viewer.health(true), viewer.health(true)]);
        expect(checked.status).toBe('fulfilled');
        expect(busy).toMatchObject({ status: 'rejected', reason: { code: 'busy' } });
        const report = (checked as PromiseFulfilledResult<Awaited<ReturnType<ViewerSource['health']>>>).value.check!;
        expect(report).toMatchObject({ damaged: [], invalid: [], unfinished: 0, at: expect.any(String) });
        expect((await viewer.health()).check).toEqual(report);
        expect(fs.statSync(file).mtimeMs).toBe(mtime);
        await s.db.close();
        await expectCode(
            viewerOf(s)
                .health(true)
                .catch((error) => Promise.reject(error)),
            'bad-request'
        );
    });
});
