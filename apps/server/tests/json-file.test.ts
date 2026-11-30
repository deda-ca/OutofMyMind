import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import z from 'zod';
import { JsonFile } from '../src/db/index.ts';
import { IsoDate } from '../src/types/index.ts';

const Schema = z.object({ name: z.string().max(10), at: IsoDate, items: z.array(z.number()) });

let dir: string;
let file: JsonFile<typeof Schema>;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-json-file-'));
    file = new JsonFile(path.join(dir, 'nested', 'value.json'), Schema);
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const value = () => ({ name: 'a', at: new Date('2026-11-30T00:00:00Z'), items: [] as number[] });

describe('JsonFile', () => {
    it('reads null when there is no file', async () => {
        expect(await file.read()).toBeNull();
    });

    it('writes through the schema, owner-only, and reads back with dates', async () => {
        const bytes = await file.write(value());
        expect(bytes).toBe(fs.statSync(file.file).size);
        expect(JSON.parse(fs.readFileSync(file.file, 'utf8')).at).toBe('2026-11-30T00:00:00.000Z');
        expect((fs.statSync(file.file).mode & 0o777).toString(8)).toBe('600');
        expect((fs.statSync(path.dirname(file.file)).mode & 0o777).toString(8)).toBe('700');
        expect(await file.read()).toEqual(value());
    });

    it('refuses an invalid value at once and writes nothing', async () => {
        expect(() => file.write({ ...value(), name: 'far too long a name' })).toThrow();
        expect(fs.existsSync(file.file)).toBe(false);
    });

    it('throws on a file that is not JSON or not valid, and leaves it', async () => {
        fs.mkdirSync(path.dirname(file.file));
        fs.writeFileSync(file.file, '{ nope');
        await expect(file.read()).rejects.toThrow(/not valid JSON/);
        fs.writeFileSync(file.file, JSON.stringify({ name: 'a', at: 'yesterday', items: [] }));
        await expect(file.read()).rejects.toThrow(/not valid/);
        expect(JSON.parse(fs.readFileSync(file.file, 'utf8')).at).toBe('yesterday');
    });

    it('runs updates in order on the latest value, so none is lost', async () => {
        await file.write(value());
        await Promise.all(Array.from({ length: 25 }, (_, i) => file.update((current) => void current.items.push(i))));
        expect((await file.read())?.items).toEqual(Array.from({ length: 25 }, (_, i) => i));
        expect(fs.existsSync(`${file.file}.tmp`)).toBe(false);
    });

    it('updates nothing when there is no file, and nothing when the change is invalid', async () => {
        expect(await file.update((current) => void current.items.push(1))).toBeNull();
        expect(fs.existsSync(file.file)).toBe(false);
        await file.write(value());
        await expect(file.update((current) => void (current.name = 'far too long a name'))).rejects.toThrow();
        expect((await file.read())?.name).toBe('a');
        // The queue carries on after a failure.
        expect(await file.update((current) => void current.items.push(7))).toBeGreaterThan(0);
    });

    it('deletes after the writes in line', async () => {
        const writing = file.write(value());
        const deleting = file.delete();
        await writing;
        expect(await deleting).toBe(true);
        expect(fs.existsSync(file.file)).toBe(false);
        expect(await file.delete()).toBe(false);
    });
});
