// The one-off conversion of Ledger DB step 6 (docs/ledger-db.md, Order of work): each memory's history array becomes
// versions of the memory. Run once, by hand, with the server stopped and a backup taken; then delete this file and
// memory-conversion.ts.
//
//   node src/cli/convert-memories.ts [--env <file>] [--config <file>] [--file <db.ledger>]
//
// The file is the config's (`dataDir`'s system/data/db.ledger), or --file. It is converted into db.ledger.converted
// beside it, checked (every record through today's schemas, every block read, the current records the same as before
// but for the memories' array), then put in place; the file as it was is kept as db.ledger.pre-memory-versions. A file
// the server has open is refused, and so is one already converted. Nothing is changed when anything fails.
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { FileStorage, LedgerDB, MemoryStorage, check, dump, load, type HistoryDump, type PlainDump } from '@jarvis/ledger-db';

import { loadConfig, loadConfigFile, loadEnvFile } from '../config.ts';
import { COLLECTIONS, Memories } from '../db/collections.ts';
import { generateId, initIdGenerator } from '../utility/index.ts';
import { convertMemoryHistory } from './memory-conversion.ts';

const USAGE = 'Usage: node src/cli/convert-memories.ts [--env <file>] [--config <file>] [--file <db.ledger>]';
const SYSTEM_META = { by: 'system', action: 'ledger.collections' };

/** The memory collection's record as the code declares it now: its schema version and JSON Schema. */
async function memorySchema(): Promise<{ version: number; schema: unknown }> {
    const probe = await LedgerDB.open({ storage: new MemoryStorage(), collections: [Memories] });
    const info = probe.listCollections().find((collection) => collection.name === Memories.name)!;
    await probe.close();
    return { version: info.version, schema: info.schema };
}

/** The current records, by collection: what must be the same after, the memories' array aside. */
function current(plain: PlainDump): Map<string, string> {
    const out = new Map<string, string>();
    for (const collection of plain.collections)
        for (const { id, doc } of collection.documents) {
            let kept = doc;
            if (collection.name === Memories.name) {
                const { history: _history, ...rest } = doc as Record<string, unknown>;
                kept = rest;
            }
            out.set(`${collection.name} ${id}`, JSON.stringify(kept));
        }
    return out;
}

/** Converts `file`; returns what it did. Exported for the tests. */
export async function convertMemories(file: string): Promise<{ memories: number; versions: number; kept: string }> {
    if (!fs.existsSync(file)) throw new Error(`There is no ${file}.`);
    const converted = `${file}.converted`;
    const kept = `${file}.pre-memory-versions`;
    for (const other of [converted, kept]) if (fs.existsSync(other)) throw new Error(`${other} is there already: move it away first.`);
    // Held throughout: a server that has the file open is refused, and none can open it meanwhile.
    const holder = new FileStorage(file, { lockWait: 0 });
    await holder.open();
    try {
        const source = (await dump(file, { history: true })) as HistoryDump;
        initIdGenerator(Math.max(0, ...source.changes.flatMap((change) => [change.id, ...change.blocks.map((block) => block.i)])));
        const result = convertMemoryHistory(source, { newId: generateId, schema: await memorySchema() });
        try {
            await load(result.dump, converted, { collections: COLLECTIONS, newId: generateId, systemMeta: SYSTEM_META });
            const report = await check(converted, { collections: COLLECTIONS });
            if (report.damaged.length || report.unfinished || report.invalid.length)
                throw new Error(`The converted file doesn't check: ${JSON.stringify({ damaged: report.damaged, invalid: report.invalid })}`);
            const before = current((await dump(file)) as PlainDump);
            const after = current((await dump(converted)) as PlainDump);
            for (const [key, value] of before) if (after.get(key) !== value) throw new Error(`${key} isn't the same after the conversion.`);
            if (after.size !== before.size) throw new Error(`The converted file has ${after.size} records, not ${before.size}.`);
        } catch (error) {
            fs.rmSync(converted, { force: true });
            throw error;
        }
        fs.renameSync(file, kept);
        fs.renameSync(converted, file);
        return { memories: result.memories, versions: result.versions, kept };
    } finally {
        await holder.close();
    }
}

if (import.meta.main) {
    try {
        const { values } = parseArgs({ options: { env: { type: 'string' }, config: { type: 'string' }, file: { type: 'string' } }, strict: true });
        let file = values.file;
        if (!file) {
            loadEnvFile(values.env);
            file = (values.config ? loadConfigFile(values.config, process.env) : loadConfig(process.env)).dbFile;
        }
        const { memories, versions, kept } = await convertMemories(file);
        console.log(`Converted ${file}: ${memories} memories, ${versions} versions. The file as it was is ${kept}.`);
    } catch (error) {
        console.error(error instanceof Error ? `convert-memories: ${error.message}` : error);
        console.error(USAGE);
        process.exit(1);
    }
}
