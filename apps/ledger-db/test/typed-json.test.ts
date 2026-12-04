import { describe, expect, it } from 'vitest';

import { fromTyped, MemoryStorage, toTyped } from '../index.ts';
import { open, owner } from './helpers.ts';

const roundTrip = (value: unknown): unknown => fromTyped(JSON.parse(JSON.stringify(toTyped(value))));

describe('typed JSON', () => {
    it('carries what JSON cannot, and gives back equal values', () => {
        const value = {
            when: new Date('2026-12-04T10:00:00.000Z'),
            big: 12345678901234567890n,
            bytes: new Uint8Array([0, 1, 254, 255]),
            pattern: /^a+$/gi,
            map: new Map<unknown, unknown>([
                ['a', 1],
                [2, new Date(0)]
            ]),
            set: new Set([1, 'two']),
            odd: [NaN, Infinity, -Infinity, -0, undefined],
            plain: { nested: [1, 'x', null, true] }
        };
        const back = roundTrip(value) as typeof value;
        expect(back).toEqual(value);
        expect(back.when).toBeInstanceOf(Date);
        expect(back.pattern.flags).toBe('gi');
        expect(Object.is(back.odd[3], -0)).toBe(true);
        expect(toTyped(value.when)).toEqual({ $date: '2026-12-04T10:00:00.000Z' });
        expect(toTyped(value.big)).toEqual({ $bigint: '12345678901234567890' });
    });

    it('leaves plain JSON as it is', () => {
        const value = { a: 1, b: 'x', c: [true, null], d: { e: 2 } };
        expect(toTyped(value)).toEqual(value);
    });

    it("wraps an object of the caller's that looks like a tag in $literal", () => {
        const looksLikeATag = { $date: 'not a date' };
        expect(toTyped(looksLikeATag)).toEqual({ $literal: { $date: 'not a date' } });
        expect(roundTrip(looksLikeATag)).toEqual(looksLikeATag);
        const inside = { $bytes: new Date(0) };
        expect(roundTrip(inside)).toEqual(inside);
        expect(roundTrip({ $date: 'a', other: 1 })).toEqual({ $date: 'a', other: 1 }); // two keys: not a tag
    });

    it('leaves out a field set to undefined, as JSON does', () => {
        expect(toTyped({ a: undefined, b: 1 })).toEqual({ b: 1 });
    });

    it('refuses what it cannot carry, naming the field, and never changes it', () => {
        class Point {
            x = 1;
        }
        const cycle: Record<string, unknown> = {};
        cycle.self = cycle;
        expect(() => toTyped({ a: { f: () => 1 } })).toThrow(/a\.f: a function/);
        expect(() => toTyped({ s: Symbol('x') })).toThrow(/s: a symbol/);
        expect(() => toTyped({ p: new Point() })).toThrow(/p: a Point can't be stored/);
        expect(() => toTyped(cycle)).toThrow(/refers to itself/);
        const shared = { x: 1 };
        expect(roundTrip({ a: shared, b: shared })).toEqual({ a: { x: 1 }, b: { x: 1 } }); // the same object twice is not a cycle
    });
});

describe('a collection with no schema', () => {
    it('keeps dates, bigints, bytes, maps and sets across a restart', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        const doc = { when: new Date('2026-12-04T10:00:00.000Z'), big: 2n ** 70n, bytes: new Uint8Array([1, 2, 3]), tags: new Set(['a']), byKey: new Map([['k', 1]]) };
        const id = await db.as(owner).collection('notes').insertOne(doc);
        expect(storage.data.toString()).toContain('{"$date":"2026-12-04T10:00:00.000Z"}');
        const reopened = await open(storage);
        const back = await reopened.collection('notes').get(id);
        expect(back).toEqual({ _id: id, ...doc });
        expect(back!.when).toBeInstanceOf(Date);
        expect(await reopened.collection('notes').find({ when: new Date('2026-12-04T10:00:00.000Z') })).toHaveLength(1);
    });

    it('refuses a class instance, and writes nothing', async () => {
        const storage = new MemoryStorage();
        const db = await open(storage);
        const size = storage.size();
        class Thing {}
        await expect(db.as(owner).collection('notes').insertOne({ thing: new Thing() })).rejects.toMatchObject({ code: 'invalid' });
        expect(storage.size()).toBe(size);
        expect(db.listCollections().map((c) => c.name)).not.toContain('notes');
    });
});
