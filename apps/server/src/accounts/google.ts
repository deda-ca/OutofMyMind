import type { VaultUse } from '../types/index.ts';

// Google's side of Sign in with Google (docs/accounts.md, docs/vault.md): the consent page's address, and the code, refresh and revoke
// exchanges with its token endpoint. Nothing here logs, keeps or returns a token to anyone but its caller.

/** Google's OAuth addresses. Tests give their own (a fake token endpoint). */
export interface GoogleEndpoints {
    auth: string;
    token: string;
    revoke: string;
}

export const GOOGLE_ENDPOINTS: GoogleEndpoints = {
    auth: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    revoke: 'https://oauth2.googleapis.com/revoke'
};

/** Google's scope for each of Jarvis's: full Gmail (IMAP and SMTP need it), Google Calendar (CalDAV) and Google Contacts (CardDAV). */
export const GOOGLE_SCOPES: Record<VaultUse, string> = {
    mail: 'https://mail.google.com/',
    calendar: 'https://www.googleapis.com/auth/calendar',
    contacts: 'https://www.googleapis.com/auth/carddav'
};

/** Asked with every sign-in: the address, from the ID token. */
const IDENTITY_SCOPES = ['openid', 'email'];

/** How long a call to Google may take. */
const TIMEOUT_MS = 30_000;

/**
 * Google said no (`code`: its `error`, `invalid_grant` for a refresh token it refused), or couldn't be reached (`code`
 * null). The message never holds a token.
 */
export class GoogleError extends Error {
    readonly code: string | null;

    constructor(code: string | null, message: string) {
        super(message);
        this.name = 'GoogleError';
        this.code = code;
    }
}

export interface GoogleClient {
    clientId: string;
    clientSecret: string;
}

/** What a code exchange gives: both tokens, how long the access token lasts, the address, and the scopes granted. */
export interface GoogleGrant {
    refreshToken: string;
    accessToken: string;
    /** Seconds. */
    expiresIn: number;
    email: string;
    scopes: VaultUse[];
}

/** What a refresh gives: a new access token, and a new refresh token when Google sends one (it seldom does). */
export interface GoogleRefresh {
    accessToken: string;
    expiresIn: number;
    refreshToken: string | null;
}

/** Google, for one OAuth client (the owner's own: docs/accounts.md, Setting up Google). */
export class Google {
    private readonly client: GoogleClient;
    private readonly endpoints: GoogleEndpoints;

    constructor(client: GoogleClient, endpoints: GoogleEndpoints = GOOGLE_ENDPOINTS) {
        this.client = client;
        this.endpoints = endpoints;
    }

    /**
     * The consent page's address: offline (a refresh token), consent every time (so one always comes back), PKCE, the
     * state, and the address hinted when an account is connected again.
     */
    public consentUrl(params: { redirectUri: string; state: string; challenge: string; scopes: readonly VaultUse[]; loginHint?: string | null }): string {
        const url = new URL(this.endpoints.auth);
        url.search = new URLSearchParams({
            client_id: this.client.clientId,
            redirect_uri: params.redirectUri,
            response_type: 'code',
            scope: [...IDENTITY_SCOPES, ...params.scopes.map((scope) => GOOGLE_SCOPES[scope])].join(' '),
            access_type: 'offline',
            prompt: 'consent',
            code_challenge: params.challenge,
            code_challenge_method: 'S256',
            state: params.state,
            ...(params.loginHint ? { login_hint: params.loginHint } : {})
        }).toString();
        return url.toString();
    }

    /** Swaps the code from the redirect for the tokens. Throws a `GoogleError`. */
    public async exchange(code: string, verifier: string, redirectUri: string): Promise<GoogleGrant> {
        const body = await this.post(this.endpoints.token, {
            grant_type: 'authorization_code',
            code,
            code_verifier: verifier,
            redirect_uri: redirectUri,
            client_id: this.client.clientId,
            client_secret: this.client.clientSecret
        });
        const refreshToken = text(body.refresh_token);
        const accessToken = text(body.access_token);
        if (!refreshToken || !accessToken) throw new GoogleError('no_refresh_token', 'Google sent no refresh token.');
        const email = emailFromIdToken(text(body.id_token));
        if (!email) throw new GoogleError('no_email', 'Google sent no address (the ID token has no verified email).');
        return { refreshToken, accessToken, expiresIn: seconds(body.expires_in), email, scopes: grantedScopes(text(body.scope)) };
    }

    /** A new access token from the refresh token. Throws a `GoogleError` (`invalid_grant`: the token was refused). */
    public async refresh(refreshToken: string): Promise<GoogleRefresh> {
        const body = await this.post(this.endpoints.token, {
            grant_type: 'refresh_token',
            refresh_token: refreshToken,
            client_id: this.client.clientId,
            client_secret: this.client.clientSecret
        });
        const accessToken = text(body.access_token);
        if (!accessToken) throw new GoogleError('no_access_token', 'Google sent no access token.');
        return { accessToken, expiresIn: seconds(body.expires_in), refreshToken: text(body.refresh_token) || null };
    }

    /** Revokes the token at Google (and every token of that grant). One already revoked counts as done. */
    public async revoke(token: string): Promise<void> {
        try {
            await this.post(this.endpoints.revoke, { token });
        } catch (error) {
            if (error instanceof GoogleError && error.code === 'invalid_token') return;
            throw error;
        }
    }

    /** POSTs a form and returns the JSON answer; a refusal or a failure to reach Google is a `GoogleError`. */
    private async post(url: string, form: Record<string, string>): Promise<Record<string, unknown>> {
        let response: Response;
        try {
            response = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
                body: new URLSearchParams(form).toString(),
                signal: AbortSignal.timeout(TIMEOUT_MS)
            });
        } catch (error) {
            throw new GoogleError(null, `Google couldn’t be reached: ${(error as Error).message}`);
        }
        const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
        if (!response.ok) {
            const code = text(body.error) || `http_${response.status}`;
            // Google's own words (`error_description`) hold no token.
            throw new GoogleError(code, `Google said ${code}${text(body.error_description) ? `: ${text(body.error_description)}` : ''} (HTTP ${response.status}).`);
        }
        return body;
    }
}

/**
 * The address in an ID token. The token came straight from Google's token endpoint over TLS, so its signature needn't be
 * checked (OpenID Connect Core, 3.1.3.7); only a verified address is taken.
 */
export function emailFromIdToken(idToken: string): string | null {
    const payload = idToken.split('.')[1];
    if (!payload) return null;
    try {
        const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { email?: unknown; email_verified?: unknown };
        if (typeof claims.email !== 'string' || claims.email_verified === false) return null;
        return claims.email.toLowerCase();
    } catch {
        return null;
    }
}

/** Jarvis's scopes among those Google granted (the owner may untick some on the consent page). */
export function grantedScopes(scope: string): VaultUse[] {
    const granted = new Set(scope.split(/\s+/));
    return (Object.keys(GOOGLE_SCOPES) as VaultUse[]).filter((name) => granted.has(GOOGLE_SCOPES[name]));
}

function text(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

/** `expires_in`, in seconds; an hour when it is missing. */
function seconds(value: unknown): number {
    return typeof value === 'number' && value > 0 ? value : 3600;
}
