import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import z from 'zod';
import { FileStorage, LedgerDB, defineCollection, dump, type HistoryDump, type PlainDump } from '@jarvis/ledger-db';

import { convertPlugins } from '../src/cli/convert-plugins.ts';
import { COLLECTIONS, PluginSettings, PluginValues } from '../src/db/collections.ts';
import { Database } from '../src/db/index.ts';
import { IdSchema } from '../src/types/index.ts';
import { createLogger } from '../src/utility/index.ts';

// The one-off conversion of "modules are plugins" (src/cli/convert-plugins.ts): a data folder written before it, its
// collections `settings.module` and `modules.value` and its folders `system/modules/` (the plugins') and
// `system/plugins/` (the MCP servers'), becomes one this version reads.

/** The collections as they were before the rename. */
const OldSettings = defineCollection({ name: 'settings.module', schema: z.object({ _id: IdSchema, module: z.string().min(1), value: z.record(z.string(), z.json()) }) });
const OldValues = defineCollection({ name: 'modules.value', schema: z.object({ module: z.string().min(1), key: z.string().min(1), value: z.json() }), history: 'none' });
const OLD_COLLECTIONS = [...COLLECTIONS.filter((collection) => collection !== PluginSettings && collection !== PluginValues), OldSettings, OldValues];

const META = { by: 'system', action: 'ledger.collections' };
let dir: string;
let file: string;
const at = (...parts: string[]) => path.join(dir, ...parts);
const write = (relative: string, text: string) => {
    fs.mkdirSync(path.dirname(at(relative)), { recursive: true });
    fs.writeFileSync(at(relative), text);
};

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-convert-plugins-'));
    file = at('system/data/db.ledger');
    fs.mkdirSync(path.dirname(file), { recursive: true });
});

afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

/** A data folder as the code before the rename wrote it: two plugins' settings (one changed since), values, and the folders. */
async function writeOldFolder(): Promise<void> {
    const ledger = await LedgerDB.open({ storage: file, collections: OLD_COLLECTIONS, checkIdTime: false, systemMeta: META });
    await ledger.change({ by: 'owner', action: 'settings.setModule' }, async (tx) => {
        await tx.collection(OldSettings).insertMany([
            { _id: 101, module: 'web', value: { enabled: true, duckduckgo: true } },
            { _id: 102, module: 'telegram', value: { enabled: false } }
        ] as never);
        await tx.collection(OldValues).insertMany([
            { _id: 201, module: 'telegram', key: 'chat', value: { id: 42 } },
            { _id: 202, module: 'web', key: 'usage', value: [{ provider: 'brave', month: '2026-12', searches: 3 }] }
        ] as never);
        await tx
            .collection('assistant.agent')
            .insertOne({ _id: 50, name: 'Chef', icon: '', description: '', prompt: '', skills: [], builtIn: false, isDefault: false, createdAt: new Date(), updatedAt: new Date() });
    });
    await ledger
        .as({ by: 'owner', action: 'settings.setModule' })
        .collection(OldSettings)
        .replaceOne(102, { _id: 102, module: 'telegram', value: { enabled: true, voiceReplies: 'voice' } } as never);
    await ledger.close();
    write('system/modules/web/cache/page.html', '<p>a page</p>');
    write('system/modules/browser/sign-ins.json', '[]');
    write('system/modules/browser/profile/Default/Cookies', 'cookies');
    write('system/plugins/stocks/plugin.json', '{ "name": "Stocks" }');
    write('system/plugins/stocks/server.ts', '// an MCP server');
}

/** The current records of a collection, by id, as stored. */
async function records(name: string, source = file): Promise<Record<number, unknown>> {
    const plain = (await dump(source)) as PlainDump;
    const collection = plain.collections.find((item) => item.name === name);
    return Object.fromEntries((collection?.documents ?? []).map((item) => [item.id, item.doc]));
}

describe('convert-plugins', () => {
    it('renames the collections and their records’ field, history kept, and moves the folders, the MCP servers’ first', async () => {
        await writeOldFolder();
        const result = await convertPlugins(dir);

        expect(result.database).toEqual({ records: { 'settings.plugin': 2, 'plugin.value': 2 }, kept: `${file}.pre-plugins` });
        expect(result.moved).toEqual([
            { from: 'system/plugins/stocks', to: 'system/mcp/stocks' },
            { from: 'system/mcp/stocks/plugin.json', to: 'system/mcp/stocks/mcp.json' },
            { from: 'system/modules/browser', to: 'system/plugins/browser/data' },
            { from: 'system/modules/web', to: 'system/plugins/web/data' }
        ]);

        // The database: what this version reads, every record through its schemas.
        const ledger = await LedgerDB.open({ storage: file, collections: COLLECTIONS, checkIdTime: false, systemMeta: META });
        const names = ledger.listCollections().map((item) => item.name);
        expect(names).toEqual(expect.arrayContaining(['settings.plugin', 'plugin.value']));
        expect(names).not.toContain('settings.module');
        expect(names).not.toContain('modules.value');
        expect(await ledger.collection(PluginSettings).find({}, { sort: { _id: 1 } })).toEqual([
            { _id: 101, plugin: 'web', value: { enabled: true, duckduckgo: true } },
            { _id: 102, plugin: 'telegram', value: { enabled: true, voiceReplies: 'voice' } }
        ]);
        expect(await ledger.collection(PluginValues).findOne({ plugin: 'telegram', key: 'chat' })).toMatchObject({ value: { id: 42 } });
        // Its history is kept, each version under the new field, with who made it.
        const history = await ledger.collection(PluginSettings).history(102);
        expect(history.map((item) => item.value)).toEqual([
            { _id: 102, plugin: 'telegram', value: { enabled: false } },
            { _id: 102, plugin: 'telegram', value: { enabled: true, voiceReplies: 'voice' } }
        ]);
        expect((await ledger.getChange(history[1]!.change))?.meta).toEqual({ by: 'owner', action: 'settings.setModule' });
        expect(await ledger.collection('assistant.agent').findOne({ _id: 50 })).toMatchObject({ name: 'Chef' });
        await ledger.close();
        // The file as it was is kept, unchanged.
        expect(Object.keys(await records('settings.module', `${file}.pre-plugins`))).toEqual(['101', '102']);

        // The folders.
        expect(fs.readFileSync(at('system/plugins/web/data/cache/page.html'), 'utf8')).toBe('<p>a page</p>');
        expect(fs.readFileSync(at('system/plugins/browser/data/profile/Default/Cookies'), 'utf8')).toBe('cookies');
        expect(fs.readFileSync(at('system/mcp/stocks/mcp.json'), 'utf8')).toBe('{ "name": "Stocks" }');
        expect(fs.existsSync(at('system/mcp/stocks/plugin.json'))).toBe(false);
        expect(fs.existsSync(at('system/modules'))).toBe(false);
        expect(fs.readdirSync(at('system/plugins')).sort()).toEqual(['browser', 'web']);

        // Twice: refused, changing nothing.
        await expect(convertPlugins(dir)).rejects.toThrow(/converted already/);
    });

    it('is refused while the server has the database open, and changes nothing', async () => {
        await writeOldFolder();
        const before = fs.readFileSync(file);
        const server = new FileStorage(file);
        await server.open();
        try {
            await expect(convertPlugins(dir)).rejects.toThrow(/is open in process/);
        } finally {
            await server.close();
        }
        expect(fs.readFileSync(file)).toEqual(before);
        expect(fs.existsSync(at('system/modules/web/cache/page.html'))).toBe(true);
        expect(fs.existsSync(at('system/plugins/stocks/server.ts'))).toBe(true);
        expect(fs.existsSync(at('system/mcp'))).toBe(false);
    });

    it('takes a start of this version before it: the old data left alone, the empty new collections and folders taken out', async () => {
        await writeOldFolder();
        // This version started on the old data: it makes its own collections, empty, and its plugins' data folders.
        const db = new Database(file, createLogger({ console: false }));
        await db.connect();
        expect((await db.settings.findAll()).plugins).toEqual({});
        await db.disconnect();
        fs.mkdirSync(at('system/plugins/web/data'), { recursive: true });
        fs.mkdirSync(at('system/plugins/weather/data/cache'), { recursive: true });
        // The old records are still there, untouched.
        expect(await records('settings.module')).toMatchObject({ 101: { module: 'web' } });
        expect(await records('modules.value')).toMatchObject({ 201: { module: 'telegram' } });

        const result = await convertPlugins(dir);
        expect(result.database?.records).toEqual({ 'settings.plugin': 2, 'plugin.value': 2 });
        const plain = (await dump(file)) as PlainDump;
        expect(plain.collections.filter((item) => item.name === 'settings.plugin')).toHaveLength(1);
        expect(await records('settings.plugin')).toMatchObject({ 101: { plugin: 'web' }, 102: { plugin: 'telegram' } });
        expect(fs.readdirSync(at('system/plugins')).sort()).toEqual(['browser', 'web']);
        expect(fs.readdirSync(at('system/mcp'))).toEqual(['stocks']);
    });

    it('stops when the new collections have records already, changing nothing', async () => {
        await writeOldFolder();
        const db = new Database(file, createLogger({ console: false }));
        await db.connect();
        await db.settings.setPlugin('web', { enabled: false });
        await db.disconnect();
        const before = fs.readFileSync(file);
        await expect(convertPlugins(dir)).rejects.toThrow(/settings\.plugin has records already/);
        expect(fs.readFileSync(file)).toEqual(before);
        expect(fs.existsSync(`${file}.converted`)).toBe(false);
        expect(fs.existsSync(at('system/modules/web'))).toBe(true);
    });

    it('goes on from where a run stopped: the database converted, the folders not yet', async () => {
        await writeOldFolder();
        const folders = path.join(dir, 'later');
        fs.renameSync(at('system/modules'), folders);
        fs.renameSync(at('system/plugins'), `${folders}-mcp`);
        expect((await convertPlugins(dir)).moved).toEqual([]);
        // The folders come back, as if their move hadn't happened: the database is passed over, the folders moved.
        fs.renameSync(folders, at('system/modules'));
        fs.renameSync(`${folders}-mcp`, at('system/plugins'));
        const history = (await dump(file, { history: true })) as HistoryDump;
        const result = await convertPlugins(dir);
        expect(result.database).toBeNull();
        expect(result.moved.map((item) => item.to)).toEqual(['system/mcp/stocks', 'system/mcp/stocks/mcp.json', 'system/plugins/browser/data', 'system/plugins/web/data']);
        expect(((await dump(file, { history: true })) as HistoryDump).changes).toHaveLength(history.changes.length);
    });
});
