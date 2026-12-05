import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from '../../src/db/index.ts';
import { MAX_READINGS, ReadingModel } from '../../src/models/reading.ts';
import { AppError, createLogger } from '../../src/utility/index.ts';

let dir: string;
let db: Database;
let model: ReadingModel;

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-reading-'));
    db = new Database(path.join(dir, 'db.json'), createLogger({ console: false }));
    await db.connect();
    model = new ReadingModel({ logger: createLogger({ console: false }), db });
    model.start();
});

afterEach(async () => {
    vi.useRealTimers();
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

const key = async (promise: Promise<unknown>) => {
    try {
        await promise;
    } catch (error) {
        return error instanceof AppError ? `${error.statusCode} ${error.key}` : String(error);
    }
    return 'no error';
};

describe('ReadingModel', () => {
    it('creates an empty text, or one with its text, read from the start', async () => {
        const empty = await model.get(await model.create({}));
        expect(empty).toMatchObject({ title: '', text: '', sentence: 0 });
        const full = await model.get(await model.create({ text: 'Hello. There.' }));
        expect(full.text).toBe('Hello. There.');
    });

    it('lists the most recently changed first; moving through a text does not move it up', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-11-30T10:00:00Z'));
        const first = await model.create({ text: 'One.' });
        vi.setSystemTime(new Date('2026-11-30T10:01:00Z'));
        const second = await model.create({ text: 'Two.' });
        expect((await model.list()).map((item) => item._id)).toEqual([second, first]);

        vi.setSystemTime(new Date('2026-11-30T10:02:00Z'));
        await model.update(first, { sentence: 4 });
        expect((await model.list()).map((item) => item._id)).toEqual([second, first]);
        await model.update(first, { text: 'One, changed.' });
        expect((await model.list()).map((item) => item._id)).toEqual([first, second]);
    });

    it('lists pinned texts first, and pinning does not change when a text was changed', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-11-30T10:00:00Z'));
        const first = await model.create({ text: 'One.' });
        vi.setSystemTime(new Date('2026-11-30T10:01:00Z'));
        const second = await model.create({ text: 'Two.' });
        vi.setSystemTime(new Date('2026-11-30T10:02:00Z'));
        await model.update(first, { pinned: true });
        const list = await model.list();
        expect(list.map((item) => [item._id, item.pinned])).toEqual([
            [first, true],
            [second, false]
        ]);
        expect(list[0]!.updatedAt).toEqual(new Date('2026-11-30T10:00:00Z'));
        await model.update(first, { pinned: false });
        expect((await model.list()).map((item) => item._id)).toEqual([second, first]);
    });

    it('goes back to the first sentence when the text changes, unless a sentence comes with it', async () => {
        const id = await model.create({ text: 'A. B. C.' });
        await model.update(id, { sentence: 2 });
        await model.update(id, { title: 'Named' });
        expect(await model.get(id)).toMatchObject({ sentence: 2, title: 'Named' });
        await model.update(id, { text: 'New. Text.' });
        expect((await model.get(id)).sentence).toBe(0);
        await model.update(id, { text: 'New. Text!', sentence: 1 });
        expect((await model.get(id)).sentence).toBe(1);
    });

    it('answers notFound for a missing text', async () => {
        expect(await key(model.get(5))).toBe('404 api.reading.notFound');
        expect(await key(model.update(5, { sentence: 1 }))).toBe('404 api.reading.notFound');
        expect(await key(model.delete(5))).toBe('404 api.reading.notFound');
    });

    it(`keeps the newest ${MAX_READINGS}, and the pinned ones however old`, async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const ids: number[] = [];
        for (let index = 0; index <= MAX_READINGS; index++) {
            vi.setSystemTime(new Date(Date.UTC(2026, 0, 1, 0, 0, index)));
            ids.push(await model.create({ text: `Text ${index}.` }));
            if (index === 0) await model.update(ids[0]!, { pinned: true });
        }
        const listed = (await model.list()).map((item) => item._id);
        expect(listed).toHaveLength(MAX_READINGS);
        expect(listed[0]).toBe(ids[0]);
        expect(listed).not.toContain(ids[1]);
    }, 30_000);
});

describe('where reading stopped', () => {
    // Kept by the model in memory, never written to the database (docs/reading.md, Storage).
    it('is kept in memory, writes nothing, goes back to the start for a new text, and is the start again after a restart', async () => {
        const id = await model.create({ text: 'One. Two. Three.' });
        const before = fs.readFileSync(path.join(dir, 'db.json'));
        await model.update(id, { sentence: 2 });
        expect((await model.get(id)).sentence).toBe(2);
        expect(fs.readFileSync(path.join(dir, 'db.json')).equals(before)).toBe(true);
        expect(await db.app.reading.findOne(id)).not.toHaveProperty('sentence');
        await model.update(id, { text: 'And again.', sentence: 1 });
        expect((await model.get(id)).sentence).toBe(1);

        // A new model, as after a restart: from the start.
        expect((await new ReadingModel({ logger: createLogger({ console: false }), db }).get(id)).sentence).toBe(0);
    });
});
