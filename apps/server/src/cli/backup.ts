// Backs up the data folder now, from the command line (docs/backup.md, Command line). The server runs the same backups
// on its own schedule; this is for a person who wants one now. It sits in src/ so a deploy ships it.
//
//   node src/cli/backup.ts [--env <file>] [--config <file>] [--dir <folder>] [--keep-daily <n>] [--keep-weekly <n>] [--keep-monthly <n>]
//
// The .env file is --env, else DOTENV_CONFIG_PATH, else ./.env; the config file is --config, else JARVIS_CONFIG_FILE. Its
// backup section and dataDir are used; the flags change this run only, never the file. Safe while the server runs.
// Prints what was written and deleted; exits 1 on failure.
import path from 'node:path';
import { parseArgs } from 'node:util';

import { loadConfig, loadConfigFile, loadEnvFile } from '../config.ts';
import { hostAddress, runBackup } from '../utility/backup.ts';

export const USAGE = `Usage: node src/cli/backup.ts [--env <file>] [--config <file>] [--dir <folder>]
                           [--keep-daily <n>] [--keep-weekly <n>] [--keep-monthly <n>]

  --env <file>        the .env file (default: DOTENV_CONFIG_PATH, else ./.env)
  --config <file>     the config file (default: JARVIS_CONFIG_FILE, else ./config.jsonc)
  --dir <folder>      where the zips go, for this run
  --keep-daily <n>    days of copies kept, counting back from the newest (1 or more)
  --keep-weekly <n>   Sunday copies kept (1 or more)
  --keep-monthly <n>  calendar months kept, the newest copy of each (1 or more)`;

/** A flag's value as a count of 1 or more. */
function count(name: string, value: string | undefined, fallback: number): number {
    if (value === undefined) return fallback;
    if (!/^\d+$/.test(value) || Number(value) < 1) throw new Error(`--${name} must be a whole number, 1 or more (got "${value}").`);
    return Number(value);
}

try {
    const { values } = parseArgs({
        options: {
            env: { type: 'string' },
            config: { type: 'string' },
            dir: { type: 'string' },
            'keep-daily': { type: 'string' },
            'keep-weekly': { type: 'string' },
            'keep-monthly': { type: 'string' },
            help: { type: 'boolean', short: 'h' }
        },
        strict: true
    });
    if (values.help) {
        console.log(USAGE);
        process.exit(0);
    }

    // The config file refers to .env variables (${NAME}), so they're loaded first.
    loadEnvFile(values.env);
    const config = values.config ? loadConfigFile(values.config, process.env) : loadConfig(process.env);

    const result = await runBackup({
        dataDir: config.dataDir,
        dbFile: config.dbFile,
        dir: values.dir ? path.resolve(values.dir) : config.backup.dir,
        keep: {
            daily: count('keep-daily', values['keep-daily'], config.backup.keep.daily),
            weekly: count('keep-weekly', values['keep-weekly'], config.backup.keep.weekly),
            monthly: count('keep-monthly', values['keep-monthly'], config.backup.keep.monthly)
        },
        exclude: config.backup.exclude,
        origin: { env: config.env, domain: config.domain, address: hostAddress(), port: config.port },
        manual: true
    });

    console.log(`Zipped the data folder to ${result.archive}`);
    for (const name of result.deleted) console.log(`Deleted ${name}`);
    console.log(`Done in ${(result.durationMs / 1000).toFixed(1)}s.`);
} catch (error) {
    console.error(error instanceof Error ? `Backup failed: ${error.message}` : error);
    console.error(USAGE.split('\n')[0]);
    process.exit(1);
}
