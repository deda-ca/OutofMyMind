import { z } from 'zod';

import { defineCollection, LedgerDB, MemoryStorage, type LedgerStorage } from '@jarvis/ledger-db';

import { makeMask } from '../server/mask.ts';

// A database with a little of everything the viewer shows: typed values, a parent and its children read on demand, a
// masked collection, a masked field at depth, a purge, an undo, a change of a collection's record.

export const SECRET = 'hunter2-very-secret';
export const SECRET_HASH = 'scrypt$c0ffee-hash-of-the-password';
export const SECRET_ENV = 'sk-live-0123456789';

export const users = defineCollection({ name: 'auth.user', schema: z.object({ _id: z.number(), email: z.string(), passwordHash: z.string() }), history: 'none' });
export const settings = defineCollection({
    name: 'settings.section',
    schema: z.object({ _id: z.number(), key: z.string(), value: z.record(z.string(), z.unknown()) })
});
export const lists = defineCollection({ name: 'app.list', schema: z.object({ _id: z.number(), title: z.string() }) });
export const items = defineCollection({
    name: 'app.item',
    schema: z.object({ _id: z.number(), listId: z.number(), text: z.string() }),
    load: 'demand',
    parent: { field: 'listId', collection: 'app.list' }
});

export const owner = { by: 'owner', action: 'test.change' };
export const jarvis = { by: 'jarvis', action: 'test.tool', conversationId: 7 };

/** The mask Jarvis gives (apps/server/src/db/ledger-viewer.mask.json). */
export const jarvisMask = makeMask({ collections: ['auth.*', 'vault.*'], fields: ['password*', '*secret*', '*token*', '*Hash', 'apiKey', 'privateKey', 'env'] });

let nextId = 223633158776000;
export const newId = (): number => ++nextId;

export interface Sample {
    db: LedgerDB;
    storage: MemoryStorage;
    ids: { list: number; items: number[]; thing: number; user: number; settings: number; purged: number; undone: number };
}

/**
 * Opens the sample on a storage (memory by default). `bytes: false` under jsdom, whose `Uint8Array` isn't the one
 * `structuredClone` gives back.
 */
export async function sample(storage: LedgerStorage | string = new MemoryStorage(), itemCount = 12, options: { bytes?: boolean } = {}): Promise<Sample & { storage: MemoryStorage }> {
    let second = 0;
    const db = await LedgerDB.open({ storage, collections: [users, settings, lists, items], newId, clock: () => new Date(Date.UTC(2026, 11, 4, 9, 0, second++)) });
    const user = await db.as(owner).collection(users).insertOne({ email: 'owner@example.com', passwordHash: SECRET_HASH });
    await db
        .as(owner)
        .collection(users)
        .updateOne(user, { passwordHash: `${SECRET_HASH}-2` });
    const settingsId = await db
        .as(owner)
        .collection(settings)
        .insertOne({ key: 'tools', value: { mcp: { files: { command: 'npx', env: { TOKEN: SECRET_ENV } } }, apiKey: SECRET } });
    const list = await db.as(owner).collection(lists).insertOne({ title: 'Groceries' });
    const itemIds = await db
        .as(jarvis)
        .collection(items)
        .insertMany(Array.from({ length: itemCount }, (_, k) => ({ listId: list, text: `Item ${k}` })));
    await db.as(owner).collection(items).updateOne(itemIds[0], { text: 'Item 0, changed' });
    await db.as(owner).collection(items).deleteOne(itemIds[1]);
    const thing = await db
        .as(owner)
        .collection('app.thing')
        .insertOne({
            when: new Date('2026-12-04T14:03:11.000Z'),
            big: 12345678901234567890n,
            ...(options.bytes === false ? {} : { bytes: new Uint8Array(Array.from({ length: 300 }, (_, k) => k % 256)) }),
            map: new Map<unknown, unknown>([['a', 1]]),
            set: new Set([1, 2]),
            regex: /a+b/gi,
            nan: Number.NaN,
            negativeZero: -0,
            missing: undefined,
            tagLike: { $date: 'not a date' },
            long: 'x'.repeat(12_000),
            nested: { deeper: { deepest: true } }
        } as never);
    const purged = await db
        .as(owner)
        .collection('app.thing')
        .insertOne({ text: 'forget me' } as never);
    await db.as(owner).collection('app.thing').purge([purged]);
    const undone = await db.as(owner).collection(lists).insertOne({ title: 'Undone' });
    const [made] = await db.listChanges({ limit: 1 });
    await db.as(owner).undo(made.id);
    await db.as(owner).createCollection('app.note', { schema: { type: 'object', properties: { text: { type: 'string' } } } });
    await db.as(owner).updateCollection('app.note', { history: 'none' });
    return { db, storage: storage as MemoryStorage, ids: { list, items: itemIds, thing, user, settings: settingsId, purged, undone } };
}

/** Every secret the sample holds. */
export const SECRETS = [SECRET, SECRET_HASH, `${SECRET_HASH}-2`, SECRET_ENV];
