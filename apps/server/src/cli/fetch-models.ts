// Puts the voiceprint model in the data folder's `system/models` (docs/hands-free.md, Voiceprints), checked against its published
// SHA-256. The server reads it only from there, so Jarvis never depends on a download to run, and the backups keep it.
//
//   node src/cli/fetch-models.ts [--env <file>] [--config <file>] [--from <file>]
//
// --from copies a file you have (another machine's data folder, a backup); without it, a missing model is downloaded once
// from sherpa-onnx's release. Either way the file is checked. The data folder is the config's `dataDir`, found as the
// backup command finds it.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig, loadConfigFile, loadEnvFile } from '../config.ts';
import { VOICEPRINT_MODEL, VOICEPRINT_SHA256 } from '../utility/voiceprint.ts';

const RELEASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models';

export const USAGE = `Usage: node src/cli/fetch-models.ts [--env <file>] [--config <file>] [--from <file>]
  --env <file>        the .env file (default: DOTENV_CONFIG_PATH, else ./.env)
  --config <file>     the config file (default: JARVIS_CONFIG_FILE, else ./config.jsonc)
  --from <file>       copy this file instead of downloading`;

const sha256 = (file: string) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

try {
    const { values } = parseArgs({
        options: { env: { type: 'string' }, config: { type: 'string' }, from: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
        strict: true
    });
    if (values.help) {
        console.log(USAGE);
        process.exit(0);
    }
    loadEnvFile(values.env);
    const config = values.config ? loadConfigFile(values.config, process.env) : loadConfig(process.env);
    const target = path.join(config.modelsDir, VOICEPRINT_MODEL);
    fs.mkdirSync(path.dirname(target), { recursive: true });

    if (values.from) {
        if (sha256(values.from) !== VOICEPRINT_SHA256) throw new Error(`${values.from} isn't the expected model (its SHA-256 differs).`);
        fs.copyFileSync(values.from, target);
    } else if (!fs.existsSync(target)) {
        console.log(`Downloading ${VOICEPRINT_MODEL}…`);
        const response = await fetch(`${RELEASE}/${VOICEPRINT_MODEL}`);
        if (!response.ok) throw new Error(`The download failed: HTTP ${response.status}. Copy the file in with --from instead.`);
        fs.writeFileSync(`${target}.tmp`, new Uint8Array(await response.arrayBuffer()));
        fs.renameSync(`${target}.tmp`, target);
    }
    const actual = sha256(target);
    if (actual !== VOICEPRINT_SHA256) {
        fs.unlinkSync(target);
        throw new Error(`The file isn't the expected one (deleted): SHA-256 ${actual}, expected ${VOICEPRINT_SHA256}.`);
    }
    console.log(`OK: ${target}`);
} catch (error) {
    console.error(error instanceof Error ? `fetch-models failed: ${error.message}` : error);
    console.error(USAGE.split('\n')[0]);
    process.exit(1);
}
