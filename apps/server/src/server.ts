import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import express from 'express';
import cookieParser from 'cookie-parser';

import { createViewer, loadMask, viewerHandler } from '@jarvis/ledger-viewer';

import type { LogModule } from '@jarvis/shared';
import { loadConfig, loadEnvFile, type Config, getOrCreateTlsCredentials } from './config.ts';
import { type Logger, createLogger, processErrorHandler, expressErrorHandler, InstanceLock, version } from './utility/index.ts';
import { Routes } from './router.ts';
import { type Model, createModels } from './models/index.ts';
import { Database } from './db/index.ts';
import { SecretFilter } from './secrets/filter.ts';
import { ATTACHMENT_MAX_BYTES } from './types/index.ts';

/** What the ledger viewer masks in Jarvis's database (docs/ledger-viewer.md, Masking): the sign-in and the Vault whole, and the secret fields. */
export const LEDGER_VIEWER_MASK = path.join(import.meta.dirname, 'db/ledger-viewer.mask.json');

/** How long `destroy()` waits for requests in progress before cutting their connections. */
const SHUTDOWN_GRACE_MS = 10_000;

/** Where the built client is looked for when `client.dir` isn't set: `client/` beside the server code (the deployed layout). */
export const DEFAULT_CLIENT_DIR = path.join(import.meta.dirname, '../client');

/** Hashed build files: their name changes with their content, so browsers may keep them for a year. */
const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';

/** The main class for starting the server. This will create and initialize all the different plugins. */
export class Server {
    /** The validated configuration. */
    config: Config;
    /** The express application. */
    express: express.Application;
    /** The http or https server. */
    httpServer: http.Server | https.Server | null = null;
    /** The root logger: only used to make each plugin's child logger, and to flush the log on shutdown. */
    logger: Logger;
    /** The server's own logger (module `Server`). */
    log: Logger;
    /** The database: one JSON file. */
    db: Database;
    /** The routes. */
    routes: Routes;
    /** The models. */
    model: Model;
    /** The Vault's secrets, replaced in tool results and the log (docs/vault.md, Never to the model). */
    filter: SecretFilter;

    /** Keeps a second server off the same data folder (see InstanceLock). Taken in `start()`, released in `destroy()`. */
    lock: InstanceLock;
    /** How long `start()` waits for a lock holder it can't stop (see InstanceLock) before failing. */
    lockWaitMs = 20_000;

    /** Removes the process error listeners added by `processErrorHandler()` in the constructor. */
    removeProcessErrorHandlers: (() => void) | null = null;

    /**
     * @param options.config The configuration. Omitted: read from the config file named by JARVIS_CONFIG_FILE, which
     * refers to the environment (see `create()`).
     */
    constructor(options: { config?: Config } = {}) {
        // Load the configuration.
        this.config = options.config ?? loadConfig(process.env);
        // Create the logger. The Vault's secrets are replaced in every record by the filter, told them while it is unlocked (docs/vault.md).
        this.filter = new SecretFilter();
        const filter = this.filter;
        this.logger = createLogger({ ...this.config.log, filter: (text) => filter.apply(text) });
        this.log = this.logger.child({ module: 'Server' satisfies LogModule });
        // Log errors that escape everything else (unhandled rejections, uncaught exceptions). Replace the listeners of
        // an earlier server so they're never registered twice.
        this.removeProcessErrorHandlers?.();
        this.removeProcessErrorHandlers = processErrorHandler(this.logger);
        // Create the database; it is read when the server starts.
        this.db = new Database(this.config.dbFile, this.logger.child({ module: 'DB' satisfies LogModule }));
        // Create the models; they start with the server.
        this.model = createModels(this.config, this.logger, this.db, version, this.filter);
        // The ledger viewer (System → Database, docs/ledger-viewer.md): the database read only, its secrets masked.
        const viewerLog = this.logger.child({ module: 'DB' satisfies LogModule });
        const viewer = createViewer({
            db: this.db.reader(),
            file: this.config.dbFile,
            mask: loadMask(LEDGER_VIEWER_MASK),
            meta: { columns: ['by', 'action'], filters: ['by'] },
            log: {
                info: (message, data) => viewerLog.info({ ...data }, message),
                warn: (message, data) => viewerLog.warn({ ...data }, message),
                error: (message, data) => viewerLog.error({ ...data }, message)
            }
        });
        // Create the routes.
        this.routes = new Routes({ logger: this.logger, config: this.config, model: this.model, database: viewerHandler(viewer) });

        this.lock = new InstanceLock(this.config.lockFile, this.log);

        this.express = express();
        // Behind a proxy, request.ip is the visitor's address taken from X-Forwarded-For.
        this.express.set('trust proxy', this.config.trustProxy);
        this.express.use(cookieParser());
        // The config editor sends the whole file: up to MAX_CONFIG_TEXT characters, escaped. Before the global parser.
        this.express.use('/api/v1/system/config', express.json({ limit: '512kb' }));
        this.express.use('/api/v1/system/settings', express.json({ limit: '512kb' }));
        // A new voice carries its recording (up to 5 MB) as base64.
        this.express.use('/api/v1/ai/voice', express.json({ limit: '8mb' }));
        // A text to read aloud: up to READING_TEXT_MAX characters, escaped.
        this.express.use('/api/v1/app/reading', express.json({ limit: '4mb' }));
        // A file saved from the Workspace screen: up to 256 KB of text, a little more once escaped as JSON.
        this.express.use('/api/v1/assistant/workspace', express.json({ limit: '1mb' }));
        // A v1 to-do file brought over whole (docs/todos.md).
        this.express.use('/api/v1/assistant/todo/list/import', express.json({ limit: '1mb' }));
        // A file given in a conversation is sent as it is, whatever its type. A little over the limit, so the model's own
        // check (with its message) is the one that answers.
        this.express.post('/api/v1/assistant/attachment', express.raw({ type: () => true, limit: ATTACHMENT_MAX_BYTES + 1024 }));
        this.express.use(express.json());

        // Add the routes.
        this.express.use('/api/v1', this.routes.getRouter());
        // Everything outside the API is the web client.
        this.serveClient();

        // Handle app and router errors.
        this.express.use(expressErrorHandler(this.logger.child({ module: 'Routes' satisfies LogModule })));
    }

    /** Initialize the server. */
    async init() {}

    /** Start the server. */
    async start() {
        // If the http server is already started, return.
        if (this.httpServer) return this.log.warn('Server is already started.');

        this.log.info('Starting server.');

        // Only one server per data folder.
        try {
            await this.lock.acquire({ waitMs: this.lockWaitMs });
        } catch (error) {
            // Also in the log file: the process manager may only keep stderr.
            this.log.error({ err: error }, 'Could not take the data folder lock; not starting.');
            throw error;
        }
        try {
            await this.startServices();
        } catch (error) {
            this.lock.release();
            throw error;
        }
    }

    /** Starts the models and listens. Runs while the lock is held. */
    private async startServices() {
        // Read the database, then start the models (the auth model needs it).
        await this.db.connect();
        // The settings set in the app, before any model that uses them starts (docs/settings.md).
        await this.model.settings.load();
        this.model.system.start();
        await this.model.auth.start();
        this.model.log.start();
        this.model.debug.start();
        this.model.backup.start();
        this.model.maintenance.start();
        this.model.monitor.start();
        this.model.config.start();
        // Seeds the built-in agent (Jarvis) and the shared instructions in a new database.
        await this.model.agent.start();
        // The Vault: its key made or read, opened when there is no passphrase, the connected accounts moved in. Before the
        // plugins, which read their accounts from it.
        await this.model.vault.start();
        // Finds the MCP servers and starts them, without waiting for them.
        this.model.tool.start();
        this.model.conversation.start();
        // Takes back the engines a previous run left running, and starts the autoStart ones (without waiting for them to load).
        await this.model.engine.start();
        await this.model.voice.start();
        this.model.reading.start();
        await this.model.workspace.start();
        await this.model.attachment.start();
        await this.model.dictation.start();
        await this.model.listen.start();
        this.model.device.start();
        await this.model.person.start();
        await this.model.transcript.start();
        // Other programs' entry point to the engines, on its own port. One that can't listen is logged, and Jarvis starts anyway.
        await this.model.gateway.start();
        // Starts the channels (Telegram receives by long polling), and the repeats of notifications still waiting.
        this.model.event.start();
        await this.model.notification.start();
        // The messengers (docs/messengers.md): Telegram's messages from the owner answered, by the same bot as its notifications.
        this.model.messenger.start();
        // The clock of timers, alarms, reminders and tasks: what was missed while Jarvis was off goes off now.
        // Scripts before the schedules: a script schedule may run at once (docs/scripts.md).
        await this.model.script.start();
        await this.model.schedule.start();
        this.model.todo.start();
        this.model.record.start();
        this.model.view.start();
        this.model.change.start();

        // Log the server start.
        this.log.info(`Starting server on port ${this.config.port}...`);
        if (this.config.tls) {
            const { key, cert } = getOrCreateTlsCredentials(this.config.tlsPath);
            this.httpServer = https.createServer({ key, cert }, this.express);
        } else {
            // Plain HTTP behind a TLS-terminating proxy.
            this.httpServer = http.createServer(this.express);
        }

        // The dictation WebSocket (docs/dictation.md) arrives as an upgrade, not a request.
        this.httpServer.on('upgrade', this.routes.upgrade);

        // Start the server.
        await new Promise<boolean>((resolve, reject) => {
            this.httpServer!.listen(this.config.port, () => {
                this.log.info(`Server is running at ${this.config.tls ? 'https' : 'http'}://localhost:${this.config.port}`);
                resolve(true);
            });
            this.httpServer!.on('error', (error: Error) => {
                this.log.fatal({ error }, `Unable to start the server: ${error.message}`);
                reject(error);
            });
        });
    }

    /**
     * Stops the server and all services and listeners: stops taking requests and waits for the ones in progress, then
     * stops the models. Safe to call twice.
     */
    async destroy() {
        // Live log streams never end on their own: end them, or closing the HTTP server waits on them.
        this.logger.endStreams();
        // The screens' event streams too.
        this.model.event.stop();
        // A dictation's socket isn't a request the HTTP server waits for: end them first (their recordings are saved).
        await this.model.dictation.stop();
        await this.model.listen.stop();
        this.model.device.stop();
        this.model.transcript.stop();
        await this.closeHttpServer();
        await this.model.gateway.stop();
        await this.model.schedule.stop();
        await this.model.script.stop();
        this.model.vault.stop();
        this.model.todo.stop();
        this.model.record.stop();
        this.model.view.stop();
        await this.model.messenger.stop();
        await this.model.notification.stop();
        // Stop the models. A backup in progress finishes before the database closes.
        // The engines keep running for the next start, unless ai.engines.stopOnExit (docs/engines.md).
        this.model.attachment.stop();
        await this.model.workspace.stop();
        this.model.reading.stop();
        this.model.voice.stop();
        await this.model.engine.stop();
        this.model.conversation.stop();
        await this.model.tool.stop();
        this.model.agent.stop();
        this.model.config.stop();
        this.model.monitor.stop();
        this.model.maintenance.stop();
        await this.model.backup.stop();
        this.model.debug.stop();
        this.model.log.stop();
        this.model.auth.stop();
        this.model.system.stop();
        // After the models: a write in line finishes first.
        await this.db.disconnect();
        this.lock.release();
        // Remove the process error listeners.
        this.removeProcessErrorHandlers?.();
        this.removeProcessErrorHandlers = null;
    }

    /**
     * Serves the built client from `client.dir` (or DEFAULT_CLIENT_DIR): its files, and `index.html` for any other page
     * so client routes such as /sign-in load. Paths under /api are never the client. Without a built client (in
     * development, Vite serves it), nothing is served.
     */
    private serveClient() {
        const dir = this.config.client.dir ?? DEFAULT_CLIENT_DIR;
        const indexFile = path.join(dir, 'index.html');
        if (!fs.existsSync(indexFile)) {
            if (this.config.client.dir) this.log.warn({ dir }, 'client.dir has no index.html; the web client is not served.');
            return;
        }
        this.log.info({ dir }, 'Serving the web client.');

        // Express matches routes case-insensitively, so `/API/...` is the API too.
        const isApi = (url: string) => url.toLowerCase() === '/api' || url.toLowerCase().startsWith('/api/');
        const files = express.static(dir, {
            index: false,
            setHeaders: (response, file) => {
                const relative = path.relative(dir, file).split(path.sep).join('/');
                response.setHeader('Cache-Control', relative.startsWith('assets/') ? IMMUTABLE_CACHE : 'no-cache');
            }
        });
        this.express.use((request, response, next) => (isApi(request.path) ? next() : files(request, response, next)));

        // A missing asset (an old build's script) is a 404, not the page: browsers ask for scripts with Accept: */*, and an
        // open tab reloads on that 404 after a deploy. Another missing file is the page only when a browser opens it as
        // one (Accept names text/html, e.g. an old site's `/app/laundry/landlord/index.html`); the client sends it home.
        const isAsset = (url: string) => url.startsWith('/assets/');
        const isFile = (url: string) => /\.[^/]*$/.test(url);
        const opensPage = (accept: string | undefined) => accept?.includes('text/html') ?? false;
        // Any other page: the client's index.html, never cached so a deploy is picked up at once.
        this.express.use((request, response, next) => {
            if ((request.method !== 'GET' && request.method !== 'HEAD') || isApi(request.path) || isAsset(request.path) || !request.accepts('html')) return next();
            if (isFile(request.path) && !opensPage(request.headers.accept)) return next();
            response.setHeader('Cache-Control', 'no-cache');
            response.sendFile(indexFile, (error) => error && next(error));
        });
    }

    /**
     * Closes the HTTP server: idle keep-alive connections at once, the rest when their request ends. Connections still
     * open after `graceMs` are cut.
     */
    private async closeHttpServer(graceMs = SHUTDOWN_GRACE_MS) {
        const httpServer = this.httpServer;
        if (!httpServer) return;
        this.httpServer = null;
        this.log.info('Closing the HTTP server.');
        const closed = new Promise<void>((resolve) => httpServer.close(() => resolve()));
        httpServer.closeIdleConnections();
        const timer = setTimeout(() => {
            this.log.warn(`Requests still open after ${graceMs}ms; closing their connections.`);
            httpServer.closeAllConnections();
        }, graceMs);
        timer.unref();
        await closed;
        clearTimeout(timer);
    }

    /** Creates and initialize the server and starts if specified. */
    static async create(options: Partial<{ start: boolean; envPath: string; config: Config }> = {}) {
        const { start = true, envPath, config } = options;

        // The config file refers to these variables (${NAME}), so they're loaded before it's read. A relative
        // JARVIS_CONFIG_FILE is from the .env file's folder.
        console.log('Load ENV variables.');
        loadEnvFile(envPath);
        console.log('Creating Server.');
        const server = new Server({ config });
        await server.init();
        if (start) await server.start();
        return server;
    }
}
