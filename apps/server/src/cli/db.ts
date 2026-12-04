// Reads and looks after the database, `db.ledger`, from the command line (docs/database.md, By hand).
//
//   node src/cli/db.ts dump [--history] [--env <file>] [--config <file>]   the records as JSON, on stdout
//   node src/cli/db.ts check [--env <file>] [--config <file>]               damage, unfinished changes, space, refused records
//   node src/cli/db.ts compact [--env <file>] [--config <file>]             takes back the space of what is no longer wanted
//
// The .env file is --env, else DOTENV_CONFIG_PATH, else ./.env; the config file is --config, else JARVIS_CONFIG_FILE: its
// dataDir says where the file is. dump and check only read, and are safe while the server runs; compact writes, and
// waits for the server to let go of the file (it refuses after a few seconds while the server runs). Exits 1 on failure,
// or when check finds a problem.
import { parseArgs } from 'node:util';
import { check, dump, LedgerDB } from '@jarvis/ledger-db';

import { loadConfig, loadConfigFile, loadEnvFile } from '../config.ts';
import { COLLECTIONS } from '../db/collections.ts';
import { generateId } from '../utility/index.ts';

export const USAGE = `Usage: node src/cli/db.ts <dump | check | compact> [--history] [--env <file>] [--config <file>]

  dump        prints the current records as JSON, by collection (--history: every change, in order)
  check       reads every block and record, and reports what is wrong and what takes space
  compact     rewrites the file without what is no longer wanted (not while the server runs)
  --env       the .env file (default: DOTENV_CONFIG_PATH, else ./.env)
  --config    the config file (default: JARVIS_CONFIG_FILE, else ./config.jsonc)`;

try {
    const { values, positionals } = parseArgs({
        options: { env: { type: 'string' }, config: { type: 'string' }, history: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
        allowPositionals: true,
        strict: true
    });
    if (values.help) {
        console.log(USAGE);
        process.exit(0);
    }
    const [command] = positionals;
    loadEnvFile(values.env);
    const config = values.config ? loadConfigFile(values.config, process.env) : loadConfig(process.env);
    const file = config.dbFile;

    if (command === 'dump') {
        process.stdout.write(`${JSON.stringify(await dump(file, { history: values.history === true }), null, 2)}\n`);
    } else if (command === 'check') {
        const report = await check(file, { collections: COLLECTIONS });
        console.log(JSON.stringify(report, null, 2));
        if (report.damaged.length > 0 || report.unfinished > 0 || report.invalid.length > 0) process.exit(1);
    } else if (command === 'compact') {
        const db = await LedgerDB.open({ storage: file, collections: COLLECTIONS, newId: generateId, checkIdTime: false, systemMeta: { by: 'system', action: 'ledger.collections' } });
        const before = db.stats().size;
        await db.compact();
        const after = db.stats().size;
        await db.close();
        console.log(`Compacted ${file}: ${before} bytes to ${after}.`);
    } else {
        throw new Error(command ? `There is no command "${command}".` : 'Say what to do: dump, check or compact.');
    }
} catch (error) {
    console.error(error instanceof Error ? `db: ${error.message}` : error);
    console.error(USAGE.split('\n')[0]);
    process.exit(1);
}
