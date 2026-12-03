import crypto from 'node:crypto';
import http from 'node:http';

import { AppError, StatusCode } from '../utility/index.ts';

// One OAuth sign-in (docs/accounts.md, The flow; now Sign in with Google in the Vault, docs/vault.md): PKCE, a state, and a listener of its own on 127.0.0.1 for Google's
// loopback redirect, made for this sign-in and closed after it (or after 10 minutes). The address Google's page went to
// may also be pasted, from another device: the same code and state, read from it.

/** How long a sign-in waits for Google's answer. */
export const SIGN_IN_TIMEOUT_MS = 10 * 60_000;

/** How a sign-in ended. */
export type SignInEnd = 'connected' | 'refused' | 'failed' | 'cancelled' | 'expired';

export interface OAuthSignInOptions {
    /** Google's consent page, for this sign-in's redirect address, state and PKCE challenge. */
    consentUrl(params: { redirectUri: string; state: string; challenge: string }): string;
    /**
     * Swaps the code for the tokens and keeps them: what the sign-in is for. Throws an `AppError` when it fails
     * (`api.vault.googleExchangeFailed`); the sign-in ends either way, since a code is good once.
     */
    exchange(code: string, verifier: string, redirectUri: string): Promise<void>;
    /** Called once, when it ends (connected, refused, failed, cancelled or expired). */
    onEnd?(end: SignInEnd): void;
    /** Default: 10 minutes. */
    timeoutMs?: number;
}

/** What the redirect (or the pasted address) said: a code, or Google's error (`access_denied`: Cancel was pressed). */
interface Answer {
    state: string | null;
    code: string | null;
    error: string | null;
}

/**
 * A sign-in waiting for Google's answer. `start()` listens on 127.0.0.1, on a port the system picks; the answer comes to
 * that listener (Google's page on this machine) or through `finish(address)` (pasted from another device).
 */
export class OAuthSignIn {
    /** Names it in the routes; not the state (that stays between Jarvis and Google's redirect). */
    readonly id = crypto.randomBytes(12).toString('base64url');
    readonly expiresAt: Date;
    private readonly options: OAuthSignInOptions;
    private readonly state = crypto.randomBytes(24).toString('base64url');
    private readonly verifier = crypto.randomBytes(48).toString('base64url');
    private readonly server = http.createServer((request, response) => void this.onRequest(request, response));
    private timer: ReturnType<typeof setTimeout> | null = null;
    private redirect = '';
    private consent = '';
    /** Waiting, swapping the code, or ended. */
    private phase: 'waiting' | 'exchanging' | 'ended' = 'waiting';
    private ended: SignInEnd | null = null;

    private constructor(options: OAuthSignInOptions) {
        this.options = options;
        this.expiresAt = new Date(Date.now() + (options.timeoutMs ?? SIGN_IN_TIMEOUT_MS));
    }

    /** Starts a sign-in: its listener is up when this resolves, and `url` is Google's page to open. */
    public static async start(options: OAuthSignInOptions): Promise<OAuthSignIn> {
        const signIn = new OAuthSignIn(options);
        await signIn.listen();
        return signIn;
    }

    /** Google's consent page for this sign-in. */
    public get url(): string {
        return this.consent;
    }

    /** Where Google sends the browser: this sign-in's listener. */
    public get redirectUri(): string {
        return this.redirect;
    }

    /** Whether it still waits for Google's answer. */
    public get waiting(): boolean {
        return this.phase === 'waiting';
    }

    /** How it ended, or null while it hasn't. */
    public get end(): SignInEnd | null {
        return this.ended;
    }

    /**
     * Finishes with the address Google's page went to, pasted from another device (`http://127.0.0.1:<port>/?state=…&code=…`).
     * Throws `api.vault.googleBadAddress` (no code in it), `.googleStateMismatch` (another sign-in's), `.googleRefused` (Cancel was
     * pressed), `.googleSignInExpired` (this one ended), or the exchange's error.
     */
    public async finish(address: string): Promise<void> {
        const answer = readAddress(address);
        if (!answer || (!answer.code && !answer.error)) throw new AppError(StatusCode.BadRequest, 'api.vault.googleBadAddress');
        if (answer.state !== this.state) throw new AppError(StatusCode.BadRequest, 'api.vault.googleStateMismatch');
        await this.complete(answer);
    }

    /** Stops waiting: Cancel, a new sign-in, or Jarvis stopping. */
    public cancel(): void {
        this.close('cancelled');
    }

    private async listen(): Promise<void> {
        await new Promise<void>((resolve, reject) => {
            this.server.once('error', reject);
            this.server.listen(0, '127.0.0.1', () => {
                this.server.off('error', reject);
                resolve();
            });
        });
        const { port } = this.server.address() as { port: number };
        this.redirect = `http://127.0.0.1:${port}/`;
        this.consent = this.options.consentUrl({ redirectUri: this.redirect, state: this.state, challenge: challengeOf(this.verifier) });
        this.timer = setTimeout(() => this.close('expired'), this.options.timeoutMs ?? SIGN_IN_TIMEOUT_MS);
        this.timer.unref();
    }

    /** The redirect, from the browser Google's page was in. Only `/` with this sign-in's state is taken. */
    private async onRequest(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
        const url = new URL(request.url ?? '/', this.redirect);
        if (request.method !== 'GET' || url.pathname !== '/') return page(response, 404, 'Not found.');
        const answer = fromParams(url.searchParams);
        if (answer.state !== this.state) return page(response, 400, 'This isn’t the sign-in Jarvis is waiting for. Start it again on System → Vault.');
        try {
            await this.complete(answer);
            page(response, 200, 'Connected. You can close this window.');
        } catch (error) {
            const key = error instanceof AppError ? error.key : '';
            page(response, 400, key === 'api.vault.googleRefused' ? 'Not connected: you pressed Cancel.' : 'Not connected: Jarvis couldn’t finish the sign-in. Try again on System → Vault.');
        }
    }

    /** Takes the answer once: a code is swapped, an error ends it. */
    private async complete(answer: Answer): Promise<void> {
        if (this.phase !== 'waiting') throw new AppError(StatusCode.Conflict, 'api.vault.googleSignInExpired');
        if (answer.error || !answer.code) {
            this.close(answer.error === 'access_denied' ? 'refused' : 'failed');
            throw new AppError(StatusCode.BadRequest, answer.error === 'access_denied' ? 'api.vault.googleRefused' : 'api.vault.googleExchangeFailed');
        }
        this.phase = 'exchanging';
        try {
            await this.options.exchange(answer.code, this.verifier, this.redirect);
        } catch (error) {
            this.close('failed');
            throw error;
        }
        this.close('connected');
    }

    /** Ends it: the listener closes (after the answer page is sent), and `onEnd` is told once. */
    private close(end: SignInEnd): void {
        if (this.phase === 'ended') return;
        this.phase = 'ended';
        this.ended = end;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        // Lets the answer page go out, then drops whatever else is connected.
        this.server.close();
        setTimeout(() => this.server.closeAllConnections(), 1000).unref();
        this.options.onEnd?.(end);
    }
}

/** The PKCE challenge (S256) of a verifier. */
export function challengeOf(verifier: string): string {
    return crypto.createHash('sha256').update(verifier).digest('base64url');
}

/** The code, state and error in a pasted address: a whole address, or only what follows its `?`. Null when it isn't one. */
function readAddress(address: string): Answer | null {
    const text = address.trim();
    try {
        if (/^https?:\/\//i.test(text)) return fromParams(new URL(text).searchParams);
        return fromParams(new URLSearchParams(text.replace(/^[^?]*\?/, '')));
    } catch {
        return null;
    }
}

function fromParams(params: URLSearchParams): Answer {
    return { state: params.get('state'), code: params.get('code'), error: params.get('error') };
}

/** The small page the browser shows after Google's redirect. */
function page(response: http.ServerResponse, status: number, text: string): void {
    const html = `<!doctype html><meta charset="utf-8"><title>Jarvis</title><body style="font-family: sans-serif; margin: 3rem"><p>${text}</p></body>`;
    response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    response.end(html);
}
