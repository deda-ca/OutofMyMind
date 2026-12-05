import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { dump, type PlainDump } from '@jarvis/ledger-db';

import { buildConfig } from '../src/config.ts';
import { SETTING_SECTIONS } from '../src/db/collections.ts';
import { Server } from '../src/server.ts';

/** The keys of a test's settings that are settings set in the app (docs/settings.md), not the config file's. */
const APP_SETTINGS: readonly string[] = [...SETTING_SECTIONS, 'modules'];

/** A test's settings, split: the config file's, and the app's (put in the database at start). */
export function splitSettings(settings: Record<string, unknown>): { file: Record<string, unknown>; app: Record<string, unknown> } {
    const file: Record<string, unknown> = {};
    const app: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(settings)) (APP_SETTINGS.includes(key) ? app : file)[key] = value;
    return { file, app };
}

/** A server on a temporary data folder, listening on a free port without TLS. */
export interface TestServer {
    server: Server;
    /** The API's base URL: `http://localhost:<port>/api/v1`. */
    url: string;
    /** The data folder. */
    dir: string;
    /** The user's generated password, read from `system/secrets/.admin-password`. */
    password: string;
    /** The user's email. */
    email: string;
    /** The config file: the settings, as JSON. */
    configFile: string;
    close(): Promise<void>;
}

/**
 * Starts a server for a test: its own data folder, the user created from `settings`, and a free port. The settings set in
 * the app (`ai`, `listen`, `modules`…) are put in the database once it is open, the rest in the config file.
 */
export async function startTestServer(settings: Record<string, unknown> = {}): Promise<TestServer> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-test-'));
    const email = 'admin@example.com';
    const { file: fileSettings, app } = splitSettings(settings);
    const all = { env: 'test', tls: false, log: { output: [] }, auth: { user: { email, firstName: 'Ada', lastName: 'Lovelace' } }, ...fileSettings };
    // The settings are written to config.jsonc too, so the config editor has a file to read and save.
    const file = path.join(dir, 'config.jsonc');
    fs.writeFileSync(file, `${JSON.stringify(all, null, 4)}\n`, { mode: 0o600 });
    const config = buildConfig(all, { baseDir: dir, file });
    const server = new Server({ config });

    // What `Server.start()` does, minus the lock and the fixed port.
    await server.db.connect();
    await server.model.settings.load();
    if (Object.keys(app).length > 0) await server.model.settings.replace(app);
    server.model.system.start();
    await server.model.auth.start();
    await server.model.agent.start();
    await server.model.vault.start();
    server.model.tool.start();
    await server.model.tool.ready();
    await server.model.engine.start();
    await server.model.voice.start();
    await server.model.dictation.start();
    await server.model.script.start();
    const listener = http.createServer(server.express);
    listener.on('upgrade', server.routes.upgrade);
    await new Promise<void>((resolve) => listener.listen(0, resolve));
    const { port } = listener.address() as { port: number };

    return {
        server,
        url: `http://localhost:${port}/api/v1`,
        dir,
        email,
        configFile: file,
        password: fs.readFileSync(path.join(dir, 'system/secrets/.admin-password'), 'utf8').split('\n')[1]!,
        close: async () => {
            await server.model.dictation.stop();
            await server.model.script.stop();
            await new Promise((resolve) => listener.close(resolve));
            server.model.auth.stop();
            server.model.vault.stop();
            // The test env stops the engines (ai.stopOnExit is on outside development).
            await server.model.engine.stop();
            await server.model.tool.stop();
            server.removeProcessErrorHandlers?.();
            await server.db.disconnect();
            await server.logger.$shutdown();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    };
}

/** The database file of a data folder. */
export const ledgerFile = (dir: string): string => path.join(dir, 'system', 'data', 'db.ledger');

/** The current records in a data folder's database, by collection, as the file has them (dates as ISO strings). */
export async function storedRecords(dir: string): Promise<Record<string, Record<string, unknown>[]>> {
    const plain = (await dump(ledgerFile(dir))) as PlainDump;
    return Object.fromEntries(plain.collections.map((collection) => [collection.name, collection.documents.map((item) => ({ _id: item.id, ...(item.doc as Record<string, unknown>) }))]));
}
