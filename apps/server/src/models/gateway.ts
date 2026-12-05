import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

import type { Settings } from '../config.ts';
import { LOOPBACK_HOSTS } from '../config.ts';
import type { Logger } from '../utility/index.ts';
import { authHeaders } from '../utility/engine.ts';
import { hostAddress } from '../utility/backup.ts';
import type { EngineModel } from './engine.ts';

/** How long `stop()` lets requests in progress (streams, mostly) finish before cutting them. */
const STOP_GRACE_MS = 3000;

/** Headers that belong to one connection, never forwarded; and the client's key, which the engine's replaces. */
const DROPPED_HEADERS = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'host', 'authorization', 'x-api-key']);

/** The reasons the gateway answers on its own, and the HTTP status and error type for each. */
const FAILURES = {
    unauthorized: { status: 401, type: 'authentication_error' },
    notFound: { status: 404, type: 'not_found_error' },
    notRunning: { status: 503, type: 'api_error' },
    unreachable: { status: 502, type: 'api_error' }
} as const;

type Failure = keyof typeof FAILURES;

/** What the gateway model receives. */
export interface GatewayContext {
    config: Settings['ai']['gateway'];
    engines: EngineModel;
    logger: Logger;
}

/**
 * The gateway (docs/engines.md, The gateway): one entry point to the engines, by path, on its own plain HTTP port.
 * `/<engine>/v1/chat/completions` goes to that engine's `/v1/chat/completions`, unchanged: the body is piped both ways and
 * never read, so streams arrive exactly as sent. The client's key is checked and replaced with the engine's own, and a
 * client that goes away cancels the engine's request.
 */
export class GatewayModel {
    private config: Settings['ai']['gateway'];
    private readonly engines: EngineModel;
    private readonly logger: Logger;
    /** The keys' hashes, so a key is compared in constant time whatever its length. */
    private keyHashes: Buffer[];
    private server: http.Server | null = null;

    constructor(ctx: GatewayContext) {
        this.config = ctx.config;
        this.engines = ctx.engines;
        this.logger = ctx.logger;
        this.keyHashes = ctx.config.keys.map(hash);
    }

    /** The `ai.gateway` settings, read once the database is open: they apply when it starts (the next start, once it listens). */
    public applySettings(config: Settings['ai']['gateway']): void {
        this.config = config;
        this.keyHashes = config.keys.map(hash);
    }

    /** The port it listens on (the one given, or the one the system chose for port 0); null when it isn't listening. */
    public get port(): number | null {
        const address = this.server?.address();
        return address && typeof address === 'object' ? address.port : null;
    }

    /**
     * Listens, when enabled. A port that can't be taken is logged and the gateway stays off: Jarvis itself still starts,
     * and the Engines screen shows the engines' own URLs.
     */
    public async start(): Promise<void> {
        if (!this.config.enabled || this.server) return;
        const server = http.createServer((request, response) => this.handle(request, response));
        // A model swap can keep a request waiting for minutes: no time limit on a request's answer.
        server.requestTimeout = 0;
        try {
            await new Promise<void>((resolve, reject) => {
                server.once('error', reject);
                server.listen(this.config.port, this.config.host, () => {
                    server.off('error', reject);
                    resolve();
                });
            });
        } catch (error) {
            this.logger.error({ err: error, host: this.config.host, port: this.config.port }, `The gateway could not listen on ${this.config.host}:${this.config.port}; it is off.`);
            return;
        }
        server.on('error', (error) => this.logger.error({ err: error }, 'Gateway error.'));
        this.server = server;
        const network = !LOOPBACK_HOSTS.includes(this.config.host);
        const url = `http://${publicHost(this.config.host)}:${this.port}`;
        this.engines.gateway = { url, network, keyRequired: this.keyHashes.length > 0 };
        this.logger.info({ url, network, keys: this.keyHashes.length }, `Gateway listening on ${this.config.host}:${this.port}.`);
    }

    /** Stops listening. Requests in progress get a moment to finish, then their connections are cut (and the engines' requests with them). */
    public async stop(graceMs = STOP_GRACE_MS): Promise<void> {
        const server = this.server;
        if (!server) return;
        this.server = null;
        this.engines.gateway = null;
        const closed = new Promise<void>((resolve) => server.close(() => resolve()));
        server.closeIdleConnections();
        const timer = setTimeout(() => server.closeAllConnections(), graceMs);
        timer.unref();
        await closed;
        clearTimeout(timer);
        this.logger.debug('Gateway stopped.');
    }

    /** One request: the root's list, an answer of its own, or the engine's answer piped back. */
    private handle(request: http.IncomingMessage, response: http.ServerResponse): void {
        const started = Date.now();
        // Read now: once the client has gone, its socket no longer says.
        const from = request.socket.remoteAddress;
        const url = request.url ?? '/';
        const match = /^\/([^/?#]+)(.*)$/.exec(url);
        const id = match?.[1] ?? '';
        const rest = match?.[2] ?? '';
        // The answer's dialect: Anthropic's error shape for its messages routes, OpenAI's for the rest.
        const anthropic = /^\/v1\/messages(?:[/?]|$)/.test(rest);
        const fail = (failure: Failure, message: string) => {
            sendError(response, failure, message, anthropic);
            this.logged(request, from, id, url, FAILURES[failure].status, started);
        };

        if (!this.authorized(request)) return fail('unauthorized', 'Missing or wrong key. Send a gateway key as "Authorization: Bearer <key>" or "x-api-key".');

        if (url === '/' || url.startsWith('/?')) {
            if (request.method !== 'GET' && request.method !== 'HEAD') return fail('notFound', 'Ask for an engine: /<engine>/v1/…');
            response.writeHead(200, { 'Content-Type': 'application/json' });
            response.end(JSON.stringify({ engines: this.engines.gatewayEngines() }));
            return this.logged(request, from, '', url, 200, started);
        }

        // `/llama` and `/llama/…` and `/llama?…`, but not `/llamas`.
        if (!match || (rest !== '' && !rest.startsWith('/') && !rest.startsWith('?'))) return fail('notFound', 'Ask for an engine: /<engine>/v1/…');
        const target = this.engines.gatewayTarget(decodeSafe(id));
        if (!target) return fail('notFound', `There is no engine "${id}" on this gateway. GET / lists them.`);
        const { engine } = target;

        const base = new URL(engine.url);
        const path = base.pathname.replace(/\/+$/, '') + (rest.startsWith('?') ? `/${rest}` : rest || '/');
        const headers: http.OutgoingHttpHeaders = {};
        for (const [name, value] of Object.entries(request.headers)) {
            if (value !== undefined && !DROPPED_HEADERS.has(name)) headers[name] = value;
        }
        Object.assign(headers, authHeaders(engine.apiKey));

        const client = base.protocol === 'https:' ? https : http;
        const upstream = client.request({ protocol: base.protocol, hostname: base.hostname, port: base.port, method: request.method, path, headers }, (answer) => {
            const out: http.OutgoingHttpHeaders = {};
            for (const [name, value] of Object.entries(answer.headers)) {
                if (value !== undefined && !DROPPED_HEADERS.has(name)) out[name] = value;
            }
            response.writeHead(answer.statusCode ?? 502, answer.statusMessage, out);
            // Sent as it arrives, a token at a time for a stream.
            response.flushHeaders();
            answer.pipe(response);
            answer.on('error', () => response.destroy());
            response.on('finish', () => this.logged(request, from, id, url, answer.statusCode ?? 502, started));
        });
        upstream.on('error', (error: NodeJS.ErrnoException) => {
            if (response.headersSent) return void response.destroy();
            // Nothing answers at its URL: is it stopped, still starting, or just not there?
            const refused = error.code === 'ECONNREFUSED';
            const status = this.engines.gatewayTarget(engine.id)?.status;
            if (refused && engine.command && status !== 'running') {
                return fail('notRunning', status === 'starting' ? `${engine.name} is still starting. Try again in a moment.` : `${engine.name} is not running. Start it on Jarvis's AI → Engines.`);
            }
            fail('unreachable', `${engine.name} could not be reached: ${error.message}`);
        });

        // The client went away before the answer ended: cancel the engine's request, so a generation stops.
        response.on('close', () => {
            if (!response.writableFinished) {
                upstream.destroy();
                this.logged(request, from, id, url, 499, started);
            }
        });
        request.pipe(upstream);
    }

    /** Whether the request carries one of the keys (always, when there are none). */
    private authorized(request: http.IncomingMessage): boolean {
        if (this.keyHashes.length === 0) return true;
        const bearer = /^Bearer\s+(.+)$/i.exec(request.headers.authorization ?? '')?.[1]?.trim();
        const header = request.headers['x-api-key'];
        const sent = bearer ?? (typeof header === 'string' ? header.trim() : undefined);
        if (!sent) return false;
        const sentHash = hash(sent);
        // Every key is compared, so the time taken doesn't say which matched.
        let found = false;
        for (const keyHash of this.keyHashes) found = crypto.timingSafeEqual(sentHash, keyHash) || found;
        return found;
    }

    /**
     * One line per request: the engine, the method, the path, the status and how long it took. Never a body. 499: the
     * client went away before the answer ended.
     */
    private logged(request: http.IncomingMessage, from: string | undefined, engine: string, url: string, status: number, started: number): void {
        const path = url.split('?')[0];
        this.logger.info({ engine: engine || null, method: request.method, path, status, ms: Date.now() - started, from }, `${request.method} ${path} ${status}`);
    }
}

/** A key's SHA-256. */
function hash(key: string): Buffer {
    return crypto.createHash('sha256').update(key).digest();
}

/** A path segment decoded, or as it is when it isn't valid. */
function decodeSafe(segment: string): string {
    try {
        return decodeURIComponent(segment);
    } catch {
        return segment;
    }
}

/** An error the gateway answers itself, in the shape the client expects: Anthropic's for its routes, else OpenAI's. */
function sendError(response: http.ServerResponse, failure: Failure, message: string, anthropic: boolean): void {
    const { status, type } = FAILURES[failure];
    const body = anthropic ? { type: 'error', error: { type, message } } : { error: { message, type, code: status } };
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body));
}

/**
 * The host other programs use: the listening address, or this machine's network address when it listens on every
 * interface (0.0.0.0, ::). An IPv6 address is bracketed for a URL.
 */
export function publicHost(host: string): string {
    const any = host === '0.0.0.0' || host === '::';
    const shown = any ? (hostAddress() ?? '127.0.0.1') : host;
    return net.isIPv6(shown) ? `[${shown}]` : shown;
}
