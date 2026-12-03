import { ACCOUNT_SCOPES, type SignInWindow } from '@jarvis/module';

import { GoogleError, OAuthSignIn, type Accounts } from '../accounts/index.ts';
import { AccountsSchema, readConfigFile } from '../config.ts';
import type { AccountConnect, AccountListView, AccountScope, SignInStarted } from '../types/index.ts';
import { AppError, StatusCode, type Logger } from '../utility/index.ts';

/** What the account model receives. */
export interface AccountContext {
    logger: Logger;
    accounts: Accounts;
    /** The modules running: the scopes they ask for, and what opens a sign-in page (the Browser). */
    modules: () => {
        accountScopes(): AccountScope[];
        signInPage(): ((url: string) => Promise<SignInWindow | null>) | null;
    };
    /** The config file `reload()` reads `accounts` from; null when the configuration was built in code. */
    file?: string | null;
    env?: NodeJS.ProcessEnv;
    /** The accounts or the sign-in changed: the screens load them again. */
    onChange(): void;
    /** How long a sign-in waits (tests). Default: 10 minutes. */
    signInTimeoutMs?: number;
}

/** The waiting sign-in, with the account it connects again and the window opened for it. */
interface Waiting {
    signIn: OAuthSignIn;
    provider: 'google';
    account: string | null;
    window: SignInWindow | null;
}

/**
 * System → Accounts (docs/accounts.md): the connected accounts, a sign-in to connect one (one at a time), and
 * disconnecting. The tokens are kept by `Accounts`; this model never sees an access token.
 */
export class AccountModel {
    private readonly ctx: AccountContext;
    private readonly logger: Logger;
    private waiting: Waiting | null = null;

    constructor(ctx: AccountContext) {
        this.ctx = ctx;
        this.logger = ctx.logger;
    }

    public start(): void {
        this.logger.debug('Account model started.');
    }

    /** Ends a sign-in waiting, and forgets the access tokens. */
    public stop(): void {
        this.waiting?.signIn.cancel();
        this.ctx.accounts.stop();
    }

    /** The config file was saved: `accounts.google` as it says now. Invalid settings leave the previous ones. */
    public reload(): void {
        if (!this.ctx.file) return;
        try {
            const parsed = AccountsSchema.safeParse(readConfigFile(this.ctx.file, this.ctx.env).accounts ?? {});
            if (parsed.success) this.ctx.accounts.setGoogle(parsed.data.google ?? null);
            else this.logger.warn({ issues: parsed.error.issues.map((issue) => issue.message) }, 'The accounts settings are not valid; the previous ones stay.');
        } catch (error) {
            this.logger.warn({ error: (error as Error).message }, 'The accounts settings could not be read; the previous ones stay.');
        }
    }

    /** The accounts, whether Google is set up, what Connect asks for, and the sign-in waiting. */
    public async list(): Promise<AccountListView> {
        const waiting = this.waiting;
        return {
            accounts: await this.ctx.accounts.list(),
            providers: { google: this.ctx.accounts.google() !== null },
            scopes: this.ctx.modules().accountScopes(),
            signIn: waiting ? { id: waiting.signIn.id, provider: waiting.provider, url: waiting.signIn.url, account: waiting.account, expiresAt: waiting.signIn.expiresAt } : null
        };
    }

    /**
     * Starts a sign-in (a waiting one is cancelled): asks Google for the scopes of the modules that are on (and, connecting
     * an account again, those it has), and opens Google's page in Jarvis's browser when a module offers it.
     * `opened` false: the screen opens `url`.
     */
    public async connect(input: AccountConnect): Promise<SignInStarted> {
        const google = this.ctx.accounts.google();
        if (!google) throw new AppError(StatusCode.Conflict, 'api.account.notSetUp');
        const again = input.account ? await this.ctx.accounts.find(input.account) : null;
        if (input.account && !again) throw new AppError(StatusCode.NotFound, 'api.account.notFound');
        const wanted = new Set<AccountScope>([...this.ctx.modules().accountScopes(), ...(again?.scopes ?? [])]);
        const scopes = ACCOUNT_SCOPES.filter((scope) => wanted.has(scope));
        this.cancelWaiting();

        const signIn: OAuthSignIn = await OAuthSignIn.start({
            consentUrl: (params) => google.consentUrl({ ...params, scopes, loginHint: again?.email ?? null }),
            exchange: async (code, verifier, redirectUri) => {
                try {
                    await this.ctx.accounts.save(await google.exchange(code, verifier, redirectUri));
                } catch (error) {
                    if (!(error instanceof GoogleError)) throw error;
                    this.logger.warn({ code: error.code, error: error.message }, 'Google’s code couldn’t be swapped for the tokens.');
                    throw new AppError(StatusCode.BadGateway, 'api.account.exchangeFailed', { cause: error });
                }
            },
            onEnd: (end) => {
                const ended = this.waiting?.signIn === signIn ? this.waiting : null;
                if (!ended) return;
                this.waiting = null;
                this.logger.info({ end }, `The sign-in ended: ${end}.`);
                void ended.window?.close().catch(() => undefined);
                this.ctx.onChange();
            },
            ...(this.ctx.signInTimeoutMs ? { timeoutMs: this.ctx.signInTimeoutMs } : {})
        });
        const waiting: Waiting = { signIn, provider: input.provider, account: again?.id ?? null, window: null };
        this.waiting = waiting;
        this.logger.info({ scopes, again: again?.id ?? null }, 'A Google sign-in started.');

        // Jarvis's browser, when a module offers it (the Browser, with a screen); else the screen opens it.
        const open = this.ctx.modules().signInPage();
        if (open) {
            try {
                waiting.window = await open(signIn.url);
            } catch (error) {
                this.logger.warn({ error: (error as Error).message }, 'The sign-in page couldn’t be opened in Jarvis’s browser; the screen opens it.');
            }
        }
        // Ended while the page opened (cancelled by another Connect): close what was opened for it.
        if (this.waiting !== waiting) void waiting.window?.close().catch(() => undefined);
        this.ctx.onChange();
        return { signIn: signIn.id, url: signIn.url, opened: waiting.window !== null };
    }

    /** Finishes the sign-in with the address Google's page went to, pasted from another device. */
    public async finish(id: string, address: string): Promise<void> {
        await this.require(id).signIn.finish(address);
    }

    /** Cancels the sign-in. */
    public cancel(id: string): void {
        this.require(id);
        this.cancelWaiting();
    }

    /** Disconnects: revokes at Google and deletes. `revoked` false: Google couldn't be reached, deleted all the same. */
    public async disconnect(id: string): Promise<{ revoked: boolean }> {
        const { removed, revoked } = await this.ctx.accounts.remove(id);
        if (!removed) throw new AppError(StatusCode.NotFound, 'api.account.notFound');
        return { revoked };
    }

    private require(id: string): Waiting {
        const waiting = this.waiting;
        if (!waiting || waiting.signIn.id !== id || !waiting.signIn.waiting) throw new AppError(StatusCode.NotFound, 'api.account.signInExpired');
        return waiting;
    }

    private cancelWaiting(): void {
        this.waiting?.signIn.cancel();
    }
}
