import { describe, expect, it } from 'vitest';

import { diff } from '../client/diff.ts';
import { fromHash, fromQuery, toHash, toQuery, type ViewerLocation } from '../client/location.ts';
import { ownText } from '../client/text.ts';
import { childrenOf, formatBytes, hexOf, kindOf, leafText, tagOf } from '../client/typed.ts';
import en from '../i18n/en.ts';

// The client's plain parts (docs/ledger-viewer.md, Order of work, step 5): reading the tags, the diff, the location.

describe('typed', () => {
    it('reads every tag, the viewer’s too', () => {
        const cases: [unknown, string][] = [
            [null, 'null'],
            ['a', 'string'],
            [1, 'number'],
            [true, 'boolean'],
            [[1], 'array'],
            [{ a: 1 }, 'object'],
            [{ $date: '2026-12-04T14:03:11.000Z' }, 'date'],
            [{ $bigint: '1' }, 'bigint'],
            [{ $bytes: 'AAE=', size: 2 }, 'bytes'],
            [{ $map: [] }, 'map'],
            [{ $set: [] }, 'set'],
            [{ $regex: ['a', 'g'] }, 'regex'],
            [{ $number: 'NaN' }, 'special'],
            [{ $undefined: true }, 'undefined'],
            [{ $literal: { $date: 'x' } }, 'literal'],
            [{ $masked: 'string', length: 3 }, 'masked'],
            [{ $cut: 'abc', more: 5 }, 'cut'],
            // Not a tag: a second field the tag doesn't take.
            [{ $date: 'x', other: 1 }, 'object']
        ];
        for (const [value, kind] of cases) expect(kindOf(value), JSON.stringify(value)).toBe(kind);
        expect(tagOf({ $bytes: 'AA==', size: 1 })).toBe('$bytes');
    });

    it('shows each as what it is', () => {
        expect(leafText({ $date: '2026-12-04T14:03:11.000Z' })).toMatchObject({ kind: 'date', title: '2026-12-04T14:03:11.000Z', badge: 'date' });
        expect(leafText({ $date: '2026-12-04T14:03:11.000Z' }).text).toMatch(/^2026-12-0[45] \d\d:03:11$/);
        expect(leafText({ $bigint: '12345678901234567890' })).toMatchObject({ text: '12345678901234567890', badge: 'bigint' });
        expect(leafText({ $bytes: Buffer.from([0, 1, 255]).toString('base64'), size: 300 })).toMatchObject({ text: '300 B  00 01 ff …', badge: 'bytes' });
        expect(leafText({ $regex: ['a+b', 'gi'] }).text).toBe('/a+b/gi');
        expect(leafText({ $number: '-0' })).toMatchObject({ text: '-0', badge: 'number' });
        expect(leafText({ $masked: 'string', length: 12 }, ownText)).toMatchObject({ text: 'masked (12 characters)', badge: 'string' });
        expect(leafText({ $cut: 'ab', more: 12345 }, ownText).text).toBe('"ab" + 12,345 more');
        expect(leafText('a"b').text).toBe('"a\\"b"');
        expect(childrenOf({ $literal: { $date: 'x' } })).toEqual([{ key: '$date', value: 'x' }]);
        expect(childrenOf({ $map: [[{ $bigint: '1' }, 'one']] })).toEqual([{ key: '1', value: 'one' }]);
        expect(childrenOf({ $set: ['a'] })).toEqual([{ key: '0', value: 'a' }]);
        expect(hexOf(Buffer.from([16, 32, 48]).toString('base64'), 2)).toBe('10 20');
        expect(formatBytes(512)).toBe('512 B');
        expect(formatBytes(1536)).toBe('1.5 KB');
        expect(formatBytes(2.4 * 1024 * 1024)).toBe('2.4 MB');
    });
});

describe('diff', () => {
    it('finds what was added, removed, changed and moved, nested, and counts the rest', () => {
        const before = { _id: 1, title: 'Buy milk', done: false, due: { at: { $date: '2026-12-04T00:00:00.000Z' } }, tags: ['a', 'b'], note: 'keep me' };
        const after = { _id: 1, title: 'Buy oat milk', done: false, due: { at: { $date: '2026-12-05T00:00:00.000Z' }, remind: true }, tags: ['a'], comment: 'keep me' };
        const result = diff(before, after);
        expect(result.lines).toEqual(
            expect.arrayContaining([
                { path: 'title', kind: 'changed', before: 'Buy milk', after: 'Buy oat milk' },
                { path: 'due.at', kind: 'changed', before: { $date: '2026-12-04T00:00:00.000Z' }, after: { $date: '2026-12-05T00:00:00.000Z' } },
                { path: 'due.remind', kind: 'added', after: true },
                { path: 'tags.1', kind: 'removed', before: 'b' },
                { path: 'comment', kind: 'moved', from: 'note', after: 'keep me' }
            ])
        );
        expect(result.lines).toHaveLength(5);
        expect(result.same).toBe(3);
    });

    it('compares typed values whole, and a masked field by the server’s word', () => {
        expect(diff({ when: { $date: 'a' } }, { when: { $date: 'a' } }).lines).toEqual([]);
        expect(diff({ big: { $bigint: '1' } }, { big: { $bigint: '2' } }).lines).toEqual([{ path: 'big', kind: 'changed', before: { $bigint: '1' }, after: { $bigint: '2' } }]);
        const masked = { $masked: 'string', length: 5 };
        expect(diff({ key: masked }, { key: masked }).lines).toEqual([]);
        expect(diff({ key: masked }, { key: masked }, ['key']).lines).toEqual([{ path: 'key', kind: 'changed', before: masked, after: masked }]);
        expect(diff({ env: { A: masked } }, { env: { A: masked } }, ['env']).lines).toHaveLength(1);
        expect(diff(undefined, { a: 1 }).lines).toEqual([{ path: '', kind: 'added', after: { a: 1 } }]);
        // A common value isn't taken for a move.
        expect(
            diff({ a: null }, { b: null })
                .lines.map((line) => line.kind)
                .sort()
        ).toEqual(['added', 'removed']);
    });
});

describe('location', () => {
    it('goes to query values and back, every part', () => {
        const locations: ViewerLocation[] = [
            { view: 'overview' },
            { view: 'records', collection: 'assistant.todo', filter: { kind: 'field', field: 'due.at', value: '"x"' }, order: 'asc', sort: 'title', id: 223633158776834 },
            { view: 'records', collection: 'app.item', filter: { kind: 'parent', parent: 5 } },
            { view: 'records', collection: 'app.item', filter: { kind: 'contains', text: 'milk & honey' } },
            { view: 'records', collection: 'app.item', filter: { kind: 'deleted' } },
            { view: 'records', collection: 'app.item', filter: { kind: 'id', id: 7 } },
            { view: 'changes', change: 12, changes: { collection: 'app.item', id: 3, meta: { by: 'owner' }, since: '2026-12-01', until: '2026-12-04' } },
            { view: 'schema', collection: 'app.note' },
            { view: 'health' }
        ];
        for (const location of locations) {
            expect(fromQuery(toQuery(location))).toEqual(location);
            expect(fromHash(toHash(location))).toEqual(location);
        }
    });

    it('leaves out what is malformed', () => {
        expect(fromQuery({ view: 'nope', id: '-3', change: 'x', f: 'id', fv: 'abc' })).toEqual({ view: 'overview' });
        expect(fromQuery({ c: 'app.item' })).toEqual({ view: 'records', collection: 'app.item' });
        expect(fromHash('')).toEqual({ view: 'overview' });
    });
});

describe('text', () => {
    it('fills placeholders from the package’s catalog, two levels deep', () => {
        expect(ownText('records.scanned', { scanned: 5000, total: '1,176,302', found: 3 })).toBe('Scanned 5000 of 1,176,302: 3 found.');
        expect(ownText('no.such')).toBe('no.such');
        for (const [domain, leaves] of Object.entries(en)) {
            for (const [leaf, text] of Object.entries(leaves)) expect(typeof text, `${domain}.${leaf}`).toBe('string');
        }
    });
});
