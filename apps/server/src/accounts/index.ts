import { AccountFailure, type ModuleAccount, type ModuleAccounts } from '@jarvis/module';

import type { JsonDB } from '../db/index.ts';
import type { Account, AccountModuleView, AccountScope, AccountView } from '../types/index.ts';
import type { Logger } from '../utility/index.ts';
import { SecretBox } from '../secrets/secrets.ts';
import { Google, GoogleError, GOOGLE_ENDPOINTS, type GoogleClient, type GoogleEndpoints, type GoogleGrant } from './google.ts';

export * from './google.ts';
export * from './oauth.ts';

// The connected accounts (docs/accounts.md): the refresh tokens, encrypted in db.json; the access tokens, in memory
// only, fetched again a minute before they expire, one fetch at a time per account; and what the host lends a module.
// No token is ever logged, shown, or given to the model.

/** An access token is fetched again this long before it expires. */
const EARLY_MS = 60_000;
/** `usedAt` is written at most this often, so the file isn't rewritten on every use. */
const USED_AT_EVERY_MS = 60 * 60_000;

export interface AccountsContext {
    logger: Logger;
    db: JsonDB;
    /** The key encryption secret: the refresh tokens are encrypted with a key derived from it for `accounts` (secrets/secrets.ts). */
    secret: string;
    /** The Google OAuth client (`accounts.google`); null when it isn't set up. */
    google: GoogleClient | null;
    /** Google's addresses (tests give a fake). */
    endpoints?: GoogleEndpoints;
    /** A notification to the owner: an account needs connecting again. */
    notify(text: string, title: string): Promise<void>;
    /** The accounts changed: the screens load them again (an `account` event). */
    onChange(): void;
}

interface AccessToken {
    token: string;
    /** Epoch milliseconds. */
    expiresAt: number;
}

/** The accounts, their tokens, and what is lent to the modules. */
export class Accounts {
    private readonly ctx: AccountsContext;
    private readonly logger: Logger;
    private readonly box: SecretBox;
    private client: GoogleClient | null;
    private readonly tokens = new Map<string, AccessToken>();
    private readonly refreshing = new Map<string, Promise<AccessToken>>();
    /** Which modules asked for each account since Jarvis started (the Accounts screen says which use it). */
    private readonly users = new Map<string, Map<string, AccountModuleView>>();

    constructor(ctx: AccountsContext) {
        this.ctx = ctx;
        this.logger = ctx.logger;
        this.box = new SecretBox(ctx.secret, 'accounts');
        this.client = ctx.google;
    }

    /** The config file was saved: the Google client as it says now. */
    public setGoogle(client: GoogleClient | null): void {
        this.client = client;
    }

    /** Google, for the client set up; null when `accounts.google` is missing. */
    public google(): Google | null {
        return this.client ? new Google(this.client, this.ctx.endpoints ?? GOOGLE_ENDPOINTS) : null;
    }

    /** Forgets the access tokens (Jarvis stopping). */
    public stop(): void {
        this.tokens.clear();
    }

    /** The accounts as the screen shows them, oldest first. */
    public async list(): Promise<AccountView[]> {
        return (await this.ctx.db.accounts.account.findAll()).map((account) => ({
            id: account.id,
            provider: account.provider,
            email: account.email,
            scopes: account.scopes,
            connectedAt: account.connectedAt,
            usedAt: account.usedAt,
            error: account.error,
            modules: [...(this.users.get(account.id)?.values() ?? [])]
        }));
    }

    /** One account, as stored; null when there is none. */
    public find(id: string): Promise<Account | null> {
        return this.ctx.db.accounts.account.findOne(id);
    }

    /**
     * Keeps what a sign-in gave: a new account, or one connected again (the same address), whose token and scopes are
     * replaced and whose error is cleared. Returns its id.
     */
    public async save(grant: GoogleGrant): Promise<string> {
        const id = accountId(grant.email);
        const existing = await this.find(id);
        await this.ctx.db.accounts.account.upsertOne({
            id,
            provider: 'google',
            email: grant.email,
            scopes: grant.scopes,
            refreshToken: this.encrypt(id, grant.refreshToken),
            connectedAt: new Date(),
            usedAt: existing?.usedAt ?? null,
            error: null
        });
        this.tokens.set(id, { token: grant.accessToken, expiresAt: Date.now() + grant.expiresIn * 1000 });
        this.logger.info({ account: id, scopes: grant.scopes, again: existing !== null }, `Connected the Google account ${grant.email}.`);
        this.ctx.onChange();
        return id;
    }

    /**
     * Disconnects: revokes the token at Google, then deletes the account. Deleted even when Google can't be reached
     * (`revoked: false`: the screen says to remove Jarvis in the Google account). `false` when there is no such account.
     */
    public async remove(id: string): Promise<{ removed: boolean; revoked: boolean }> {
        const account = await this.find(id);
        if (!account) return { removed: false, revoked: false };
        let revoked = false;
        const google = this.google();
        if (google) {
            try {
                await google.revoke(this.decrypt(account));
                revoked = true;
            } catch (error) {
                this.logger.warn({ account: id, error: (error as Error).message }, 'The token couldn’t be revoked at Google; the account is deleted all the same.');
            }
        }
        this.tokens.delete(id);
        await this.ctx.db.accounts.account.deleteOne(id);
        this.logger.info({ account: id, revoked }, `Disconnected the Google account ${account.email}.`);
        this.ctx.onChange();
        return { removed: true, revoked };
    }

    /** What a module is lent: the accounts by id and their access tokens, its asking remembered for the screen. */
    public forModule(module: AccountModuleView): ModuleAccounts {
        return {
            get: async (id) => {
                this.used(id, module);
                const account = await this.find(id);
                return account ? toModuleAccount(account) : null;
            },
            token: async (id, scope, options) => {
                this.used(id, module);
                return this.token(id, scope, options);
            }
        };
    }

    /** An access token for that scope: the one in memory, unless it expires within a minute (or `fresh`). Throws an `AccountFailure`. */
    public async token(id: string, scope: AccountScope, options: { fresh?: boolean } = {}): Promise<string> {
        const account = await this.find(id);
        if (!account) throw new AccountFailure('notFound', `There is no connected account "${id}". Connect it on System → Accounts, and check the module's settings name it.`);
        if (account.error) throw new AccountFailure('reconnect', `Google no longer accepts Jarvis's access to ${account.email}: connect it again on System → Accounts.`);
        if (!account.scopes.includes(scope))
            throw new AccountFailure('scope', `${account.email} isn't allowed ${scope}: connect it again on System → Accounts, with the ${scope === 'mail' ? 'Mail' : 'Calendar'} module on.`);
        const held = this.tokens.get(id);
        const token = !options.fresh && held && held.expiresAt - EARLY_MS > Date.now() ? held : await this.refresh(account);
        await this.touch(account);
        return token.token;
    }

    /** Fetches a new access token; one fetch at a time per account (a second caller waits for the first). */
    private refresh(account: Account): Promise<AccessToken> {
        let running = this.refreshing.get(account.id);
        if (!running) {
            running = this.fetchToken(account).finally(() => this.refreshing.delete(account.id));
            this.refreshing.set(account.id, running);
        }
        return running;
    }

    private async fetchToken(account: Account): Promise<AccessToken> {
        const google = this.google();
        if (!google) throw new AccountFailure('notSetUp', 'Google isn’t set up in Jarvis’s config file (accounts.google), so its accounts can’t be used.');
        const refreshToken = this.decrypt(account);
        try {
            const answer = await google.refresh(refreshToken);
            const token = { token: answer.accessToken, expiresAt: Date.now() + answer.expiresIn * 1000 };
            // Unless it was connected again meanwhile.
            if ((await this.find(account.id))?.refreshToken === account.refreshToken) {
                this.tokens.set(account.id, token);
                if (answer.refreshToken) await this.ctx.db.accounts.account.updateRefreshToken(account.id, this.encrypt(account.id, answer.refreshToken));
            }
            this.logger.debug({ account: account.id }, 'Fetched an access token.');
            return token;
        } catch (error) {
            if (error instanceof GoogleError && error.code === 'invalid_grant') {
                await this.refused(account);
                throw new AccountFailure('reconnect', `Google no longer accepts Jarvis's access to ${account.email}: connect it again on System → Accounts.`);
            }
            this.logger.warn({ account: account.id, error: (error as Error).message }, 'An access token couldn’t be fetched.');
            throw new AccountFailure('unreachable', `Google couldn't be reached to sign in to ${account.email}; try again in a moment.`);
        }
    }

    /** Google refused the refresh token: the account is marked, and the owner told once. Unless it was connected again meanwhile. */
    private async refused(account: Account): Promise<void> {
        const now = await this.find(account.id);
        if (!now || now.refreshToken !== account.refreshToken || now.error) return;
        this.tokens.delete(account.id);
        await this.ctx.db.accounts.account.updateError(account.id, 'invalidGrant');
        this.logger.warn({ account: account.id }, `Google refused the refresh token of ${account.email}: it needs connecting again.`);
        this.ctx.onChange();
        await this.ctx
            .notify(`Google no longer accepts Jarvis's access to ${account.email}. Connect it again on System → Accounts.`, 'Connect your Google account again')
            .catch((error: unknown) => this.logger.warn({ error }, 'The notification couldn’t be sent.'));
    }

    /** Writes `usedAt`, at most once an hour. */
    private async touch(account: Account): Promise<void> {
        const now = new Date();
        if (account.usedAt && now.getTime() - account.usedAt.getTime() < USED_AT_EVERY_MS) return;
        await this.ctx.db.accounts.account.updateUsedAt(account.id, now);
    }

    private used(id: string, module: AccountModuleView): void {
        const modules = this.users.get(id) ?? new Map<string, AccountModuleView>();
        modules.set(module.id, { ...module });
        this.users.set(id, modules);
    }

    /** Encrypted for `accounts`, bound to the account's id. */
    private encrypt(id: string, token: string): string {
        return this.box.encrypt(token, id);
    }

    private decrypt(account: Account): string {
        try {
            return this.box.decrypt(account.refreshToken, account.id);
        } catch (error) {
            // The wrong key encryption secret, or a damaged record: it needs connecting again.
            this.logger.error({ account: account.id, error: (error as Error).message }, 'A refresh token couldn’t be decrypted.');
            throw new AccountFailure('reconnect', `Jarvis can't read its access to ${account.email}: connect it again on System → Accounts.`);
        }
    }
}

/** The id an address gets: `charbel@gmail.com` → `charbel-gmail-com`. */
export function accountId(email: string): string {
    return (
        email
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 128) || 'account'
    );
}

function toModuleAccount(account: Account): ModuleAccount {
    return { id: account.id, provider: account.provider, email: account.email, scopes: [...account.scopes], needsReconnect: account.error !== null };
}
