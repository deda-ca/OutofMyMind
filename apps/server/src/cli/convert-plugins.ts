// The one-off conversion of the rename "modules are plugins" (docs/v3-plugins.md, The rename): the owner's database and
// data folder, written before it, as this version reads them. Run once, by hand, with the server stopped and a backup
// taken; then delete this file and its test ("No migration code, unreleased").
//
//   node src/cli/convert-plugins.ts [--env <file>] [--config <file>] [--data <dataDir>]
//
// The data folder is the config's (`dataDir`), or --data. It does two things, each only when it is still to do, so a
// run stopped halfway can be run again:
//
// 1. The database (`system/data/db.ledger`): the collections `settings.module` and `modules.value` become
//    `settings.plugin` and `plugin.value`, and every version of their records has `plugin` for `module`, history kept.
//    The file is converted into db.ledger.converted beside it, checked (every block read, every record through today's
//    schemas, the current records the same as before but for the names), then put in place; the file as it was is kept
//    as db.ledger.pre-plugins. Empty `settings.plugin` and `plugin.value` collections, made by a start of this version
//    before the conversion, are left out; ones with records stop it.
// 2. The folders: the MCP servers in `system/plugins/<id>/` move to `system/mcp/<id>/` first (the plugins' folder takes
//    its name), their plugin.json becoming mcp.json; then each `system/modules/<id>/` becomes
//    `system/plugins/<id>/data/`. A `system/plugins/<id>/data/` left empty by a start of this version is taken out
//    first; one with files stops it.
//
// A database the server has open is refused, and so is a data folder already converted. Nothing is changed when a check
// fails.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { FileStorage, LedgerDB, MemoryStorage, check, dump, load, type CollectionDeclaration, type DumpBlock, type HistoryDump, type PlainDump } from '@jarvis/ledger-db';

import { loadConfig, loadConfigFile, loadEnvFile } from '../config.ts';
import { COLLECTIONS, PluginSettings, PluginValues } from '../db/collections.ts';
import { PLUGIN_IDS } from '../plugins/registry.ts';
import { DATA_PATHS, PLUGIN_DATA } from '../utility/data-layout.ts';
import { generateId, initIdGenerator } from '../utility/index.ts';

const USAGE = 'Usage: node src/cli/convert-plugins.ts [--env <file>] [--config <file>] [--data <dataDir>]';
const SYSTEM_META = { by: 'system', action: 'ledger.collections' };

/** The collections renamed, and the field their records had for the plugin's id. */
const RENAMED: readonly { from: string; to: CollectionDeclaration<any> }[] = [
    { from: 'settings.module', to: PluginSettings },
    { from: 'modules.value', to: PluginValues }
];
const OLD_FIELD = 'module';
const NEW_FIELD = 'plugin';

type DumpChange = HistoryDump['changes'][number];
type ChangeBody = { meta?: Record<string, unknown>; records: { c: number; i: number; v: number }[]; undoes?: number };
type CollectionRecordJson = Record<string, unknown> & { name?: unknown };

export interface PluginConversion {
    /** The database converted: the records renamed, by collection; null when it was converted already. */
    database: { records: Record<string, number>; kept: string } | null;
    /** The folders moved (from the data folder's top), in order; empty when they were moved already. */
    moved: { from: string; to: string }[];
}

/** The renamed collections' records as this version declares them: name, rules, schema version and JSON Schema. */
async function declaredRecords(): Promise<Map<string, Record<string, unknown>>> {
    const probe = await LedgerDB.open({ storage: new MemoryStorage(), collections: RENAMED.map((item) => item.to) });
    const out = new Map<string, Record<string, unknown>>();
    for (const { n: _n, documents: _documents, ...record } of probe.listCollections()) out.set(record.name, record);
    await probe.close();
    return out;
}

/** A record with `plugin` for `module`, in the same place among its fields. */
function renameField(doc: unknown): unknown {
    if (typeof doc !== 'object' || doc === null || Array.isArray(doc) || !(OLD_FIELD in doc)) return doc;
    return Object.fromEntries(Object.entries(doc).map(([key, value]) => [key === OLD_FIELD ? NEW_FIELD : key, value]));
}

/** The numbers of the collections a name has had in collection 0, at any version. */
function numbersOf(source: HistoryDump, name: string): Set<number> {
    const numbers = new Set<number>();
    for (const change of source.changes) for (const block of change.blocks) if (block.c === 0 && block.doc !== null && (block.doc as CollectionRecordJson).name === name) numbers.add(block.i);
    return numbers;
}

/**
 * The dump with the renamed collections under their new names, every version of their records with `plugin` for
 * `module`, and their collection records as this version declares them. Null when there is nothing to convert (no old
 * collection in the file). Exported for the tests.
 */
export function convertPluginCollections(source: HistoryDump, declared: Map<string, Record<string, unknown>>): { dump: HistoryDump; renamed: Map<number, string> } | null {
    const dump = structuredClone(source);
    const renamed = new Map<number, string>();
    const dropped = new Set<number>();
    for (const { from, to } of RENAMED) {
        const old = numbersOf(dump, from);
        if (old.size === 0) continue;
        if (old.size > 1) throw new Error(`${from} is more than one collection in the file (${[...old].join(', ')}): not something this conversion knows.`);
        for (const n of numbersOf(dump, to.name)) {
            // Made by a start of this version before the conversion: taken out when it holds nothing.
            if (dump.changes.some((change) => change.blocks.some((block) => block.c === n)))
                throw new Error(`${to.name} has records already (written by this version before the conversion): merge them into ${from} by hand, or take them out, then convert.`);
            dropped.add(n);
        }
        renamed.set([...old][0]!, to.name);
    }
    if (renamed.size === 0) return null;

    const changes: DumpChange[] = [];
    for (const change of dump.changes) {
        const blocks: DumpBlock[] = [];
        for (const block of change.blocks) {
            if (block.c === 0 && dropped.has(block.i)) continue;
            if (block.c === 0 && block.doc !== null && renamed.has(block.i)) {
                const name = renamed.get(block.i)!;
                blocks.push({ ...block, doc: { ...(block.doc as object), ...declared.get(name)!, name } });
            } else if (renamed.has(block.c) && block.doc !== null) blocks.push({ ...block, doc: renameField(block.doc) });
            else blocks.push(block);
        }
        if (blocks.length === change.blocks.length) {
            changes.push({ ...change, blocks });
            continue;
        }
        // It wrote the dropped collections' records in collection 0: they go from its list, and the change goes with
        // them when that was all it wrote (the start's own change: nothing undoes it).
        const body = change.body as ChangeBody;
        if (blocks.length === 0) {
            if (dump.changes.some((other) => (other.body as ChangeBody | null)?.undoes === change.id)) throw new Error(`Change ${change.id} would be left empty, and an undo names it.`);
            continue;
        }
        changes.push({ ...change, blocks, body: { ...body, records: blocks.map(({ c, i, v }) => ({ c, i, v })) } });
    }
    dump.changes = changes;
    return { dump, renamed };
}

/** The current records, by collection and id, under today's names and fields: what must be the same after. */
function current(plain: PlainDump, renamed: ReadonlyMap<string, string>): Map<string, string> {
    const out = new Map<string, string>();
    for (const collection of plain.collections) {
        const name = renamed.get(collection.name) ?? collection.name;
        for (const { id, doc } of collection.documents) out.set(`${name} ${id}`, JSON.stringify(renamed.has(collection.name) ? renameField(doc) : doc));
    }
    return out;
}

/** Converts the database at `file`, the server stopped; null when there is nothing to convert. */
async function convertDatabase(file: string): Promise<PluginConversion['database']> {
    const converted = `${file}.converted`;
    const kept = `${file}.pre-plugins`;
    const source = (await dump(file, { history: true })) as HistoryDump;
    const result = convertPluginCollections(source, await declaredRecords());
    if (!result) return null;
    for (const other of [converted, kept]) if (fs.existsSync(other)) throw new Error(`${other} is there already: move it away first.`);
    initIdGenerator(Math.max(0, ...source.changes.flatMap((change) => [change.id, ...change.blocks.map((block) => block.i)])));
    const byName = new Map(RENAMED.map(({ from, to }) => [from, to.name]));
    const records: Record<string, number> = {};
    try {
        await load(result.dump, converted, { collections: COLLECTIONS, newId: generateId, systemMeta: SYSTEM_META });
        const report = await check(converted, { collections: COLLECTIONS });
        if (report.damaged.length || report.unfinished || report.invalid.length)
            throw new Error(`The converted file doesn't check: ${JSON.stringify({ damaged: report.damaged, invalid: report.invalid })}`);
        const plainBefore = (await dump(file)) as PlainDump;
        const before = current(plainBefore, byName);
        // The empty collections a start of this version made are left out: nothing of them is in `before`.
        const after = current((await dump(converted)) as PlainDump, new Map());
        for (const [key, value] of before) if (after.get(key) !== value) throw new Error(`${key} isn't the same after the conversion.`);
        if (after.size !== before.size) throw new Error(`The converted file has ${after.size} records, not ${before.size}.`);
        for (const collection of plainBefore.collections) if (byName.has(collection.name)) records[byName.get(collection.name)!] = collection.documents.length;
    } catch (error) {
        fs.rmSync(converted, { force: true });
        throw error;
    }
    fs.renameSync(file, kept);
    fs.renameSync(converted, file);
    return { records, kept };
}

/** Whether a folder holds no file, at any depth. */
function emptyTree(folder: string): boolean {
    return fs.readdirSync(folder, { withFileTypes: true }).every((item) => item.isDirectory() && emptyTree(path.join(folder, item.name)));
}

/**
 * Moves the folders (step 2 above); returns what it moved. Checks first, then moves: what isn't a plugin's in
 * `system/plugins/` is an MCP server's (a plugin's id was never one an MCP server could take), moved to `system/mcp/`
 * before each `system/modules/<id>/` becomes `system/plugins/<id>/data/`. What was moved already is passed over, so a
 * run that stopped halfway goes on from there. Exported for the tests.
 */
export function movePluginFolders(dataDir: string, pluginIds: readonly string[] = PLUGIN_IDS): PluginConversion['moved'] {
    const at = (relative: string) => path.join(dataDir, relative);
    const modules = 'system/modules';
    const list = (relative: string) => (fs.existsSync(at(relative)) ? fs.readdirSync(at(relative), { withFileTypes: true }) : []);
    const old = list(modules);
    const stray = old.find((item) => !item.isDirectory());
    if (stray) throw new Error(`${modules}/${stray.name} isn't a plugin's folder: move it away first.`);
    const servers = list(DATA_PATHS.plugins).filter((item) => !pluginIds.includes(item.name));
    for (const item of servers)
        if (fs.existsSync(at(`${DATA_PATHS.mcp}/${item.name}`)))
            throw new Error(`${DATA_PATHS.mcp}/${item.name} is there already, and so is ${DATA_PATHS.plugins}/${item.name}: merge them by hand first.`);
    for (const item of old) {
        const to = `${DATA_PATHS.plugins}/${item.name}/${PLUGIN_DATA}`;
        if (fs.existsSync(at(to)) && !emptyTree(at(to)))
            throw new Error(`${to}/ has files already (written by this version before the conversion?), and so has ${modules}/${item.name}/: merge them by hand first.`);
    }

    const moved: PluginConversion['moved'] = [];
    // The MCP servers first: the plugins' folder is theirs until then.
    for (const item of servers) {
        const from = `${DATA_PATHS.plugins}/${item.name}`;
        const to = `${DATA_PATHS.mcp}/${item.name}`;
        fs.mkdirSync(at(DATA_PATHS.mcp), { recursive: true });
        fs.renameSync(at(from), at(to));
        moved.push({ from, to });
    }
    // Their descriptor is mcp.json now (it was plugin.json).
    for (const item of list(DATA_PATHS.mcp)) {
        const from = `${DATA_PATHS.mcp}/${item.name}/plugin.json`;
        const to = `${DATA_PATHS.mcp}/${item.name}/mcp.json`;
        if (!item.isDirectory() || !fs.existsSync(at(from)) || fs.existsSync(at(to))) continue;
        fs.renameSync(at(from), at(to));
        moved.push({ from, to });
    }
    if (!fs.existsSync(at(modules))) return moved;
    // The plugins' folders a start of this version made, empty, go; then each plugin's own folder becomes its data.
    for (const item of list(DATA_PATHS.plugins))
        if (item.isDirectory() && emptyTree(at(`${DATA_PATHS.plugins}/${item.name}`))) fs.rmSync(at(`${DATA_PATHS.plugins}/${item.name}`), { recursive: true });
    for (const item of old) {
        const from = `${modules}/${item.name}`;
        const to = `${DATA_PATHS.plugins}/${item.name}/${PLUGIN_DATA}`;
        fs.mkdirSync(path.dirname(at(to)), { recursive: true });
        fs.renameSync(at(from), at(to));
        moved.push({ from, to });
    }
    fs.rmdirSync(at(modules));
    return moved;
}

/** Converts the data folder `dataDir` (its database at `file`); throws, changing nothing, when there is nothing to do. */
export async function convertPlugins(dataDir: string, file = path.join(dataDir, DATA_PATHS.db)): Promise<PluginConversion> {
    if (!fs.existsSync(file)) throw new Error(`There is no ${file}.`);
    // Held throughout: a server that has the file open is refused, and none can open it meanwhile.
    const holder = new FileStorage(file, { lockWait: 0 });
    await holder.open();
    try {
        const database = await convertDatabase(file);
        const moved = movePluginFolders(dataDir);
        if (!database && moved.length === 0) throw new Error(`${dataDir} is converted already: no ${RENAMED.map((item) => item.from).join(' or ')} collection, and no system/modules/ folder.`);
        return { database, moved };
    } finally {
        await holder.close();
    }
}

if (import.meta.main) {
    try {
        const { values } = parseArgs({ options: { env: { type: 'string' }, config: { type: 'string' }, data: { type: 'string' } }, strict: true });
        let dataDir = values.data ? path.resolve(values.data) : undefined;
        let file = dataDir ? path.join(dataDir, DATA_PATHS.db) : undefined;
        if (!dataDir) {
            loadEnvFile(values.env);
            const config = values.config ? loadConfigFile(values.config, process.env) : loadConfig(process.env);
            dataDir = config.dataDir;
            file = config.dbFile;
        }
        const { database, moved } = await convertPlugins(dataDir, file);
        if (database) console.log(`Converted ${file}: ${JSON.stringify(database.records)} records renamed. The file as it was is ${database.kept}.`);
        else console.log(`${file} was converted already.`);
        for (const item of moved) console.log(`Moved ${item.from}/ to ${item.to}/.`);
    } catch (error) {
        console.error(error instanceof Error ? `convert-plugins: ${error.message}` : error);
        console.error(USAGE);
        process.exit(1);
    }
}
