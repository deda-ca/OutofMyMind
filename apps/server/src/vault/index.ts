import { VaultFailure, type HostEventName, type ModuleSecretDefinition, type ModuleSecrets, type ModuleVault, type ModuleVaultAccess, type VaultAccount, type VaultSecrets } from '@jarvis/module';

import type { JsonDB } from '../db/index.ts';
import { AuthLockout } from '../models/auth-lockout.ts';
import { SecretFilter } from '../secrets/filter.ts';
import { SecretBox } from '../secrets/secrets.ts';
import type { LegacyAccount, VaultAccountRecord, VaultAccountView, VaultHistory, VaultKeyRecord, VaultProvider, VaultServers, VaultSignIn, VaultUse } from '../types/index.ts';
import type { Logger } from '../utility/index.ts';
import { Google, GoogleError, GOOGLE_ENDPOINTS, type GoogleClient, type GoogleEndpoints, type GoogleGrant } from '../accounts/google.ts';
import { GMAIL, domainOf, googleCarddav, googleOauthCaldav } from './discover.ts';
import { FieldBox, SCRYPT_PARAMS, WrongPassphrase, newVaultKey, unwrapVaultKey, wrapVaultKey, type ScryptParams } from './keys.ts';

export * from './discover.ts';
export * from './keys.ts';

// The Vault (docs/vault.md): the accounts (mail and calendar) and their secrets, encrypted with the vault key; the lock
// (an optional passphrase, asked after each start); the secrets lent to the modules only for their accounts' own servers;
// Sign in with Google's tokens (refreshed in memory); the filter that keeps every secret out of tool results and the log.
// Nothing is deleted for real: a delete marks, every change keeps the version before in the account's history.

/** An access token is fetched again this long before it expires. */
const EARLY_MS = 60_000;
/** `usedAt` is written at most this often, so the file isn't rewritten on every use. */
const USED_AT_EVERY_MS = 60 * 60_000;
/** What the model and the modules are told while the Vault is locked. */
export const LOCKED_MESSAGE = 'The Vault is locked: ask the user to unlock it on System → Vault (Jarvis can’t use its accounts until then).';

/** What the Vault is made of. */
export interface VaultContext {
    logger: Logger;
    db: JsonDB;
    /** The key encryption secret: the vault key is wrapped with a key derived from it for `vault`. */
    secret: string;
    /** The filter on tool results and the log: told the secrets while unlocked. */
    filter?: SecretFilter;
    /** The Google OAuth client (`accounts.google`); null when it isn't set up. */
    google: GoogleClient | null;
    /** Google's addresses (tests give a fake). */
    endpoints?: GoogleEndpoints;
    /** `vault.lockAfter` (ms): locked by itself after that long unused, with a passphrase. Null: never. */
    lockAfterMs: number | null;
    /** Wrong passphrases before unlocking waits, and how long (`auth.password.maxTries`, `.lockTimeout`). */
    maxTries: number;
    lockTimeoutMs: number;
    /** A notification to the owner (Google refused a sign-in; something needed the Vault while it was locked). */
    notify(text: string, title: string): Promise<void>;
    /** The Vault changed (locked, unlocked, an account): the screens load it again. */
    onChange(): void;
    /** scrypt's cost (tests use less). */
    scrypt?: ScryptParams;
}

/** An account's fields, as kept in its history and as an account is written: its secret in the clear. */
export interface AccountFields {
    name: string;
    email: string;
    fromName: string | null;
    user: string | null;
    provider: VaultProvider;
    servers: VaultServers;
    uses: VaultUse[];
    signIn: { type: 'password'; password: string } | { type: 'google'; refreshToken: string; scopes: VaultUse[]; error: 'invalidGrant' | null };
}

interface AccessToken {
    token: string;
    expiresAt: number;
}

/** The Vault: its lock, its accounts, and what it lends. */
export class Vault {
    private readonly ctx: VaultContext;
    private readonly logger: Logger;
    private readonly outer: SecretBox;
    private readonly filter: SecretFilter;
    private readonly lockout: AuthLockout;
    private readonly listeners = new Map<HostEventName, Set<() => void>>();
    private client: GoogleClient | null;
    private lockAfterMs: number | null;
    /** The vault key's box, while unlocked. */
    private box: FieldBox | null = null;
    private key: VaultKeyRecord | null = null;
    private idleTimer: NodeJS.Timeout | null = null;
    /** The owner was told once that something needed the Vault while it was locked. */
    private toldLocked = false;
    private readonly tokens = new Map<string, AccessToken>();
    private readonly refreshing = new Map<string, Promise<AccessToken>>();
    /** One change at a time: a change reads, then writes. */
    private queue: Promise<unknown> = Promise.resolve();

    constructor(ctx: VaultContext) {
        this.ctx = ctx;
        this.logger = ctx.logger;
        this.outer = new SecretBox(ctx.secret, 'vault');
        this.filter = ctx.filter ?? new SecretFilter();
        this.lockout = new AuthLockout(ctx.maxTries, ctx.lockTimeoutMs);
        this.client = ctx.google;
        this.lockAfterMs = ctx.lockAfterMs;
    }

    // The lock (docs/vault.md, Passphrase).

    /** Reads the vault key (made on the first start) and opens it when there is no passphrase; moves the connected accounts in. */
    public async start(): Promise<void> {
        this.key = await this.ctx.db.vault.key.get();
        if (!this.key) {
            this.key = await wrapVaultKey(newVaultKey(), this.outer, null, this.params());
            await this.ctx.db.vault.key.set(this.key);
            this.logger.info('The vault key was made.');
        }
        if (!this.key.passphrase) await this.open(await unwrapVaultKey(this.key, this.outer, null));
        else this.logger.info('The Vault is locked until its passphrase is given (System → Vault).');
    }

    /** Forgets the key and the tokens (Jarvis stopping). */
    public stop(): void {
        this.close();
    }

    public get locked(): boolean {
        return this.box === null;
    }

    public get hasPassphrase(): boolean {
        return this.key?.passphrase != null;
    }

    public get lockAfter(): number | null {
        return this.lockAfterMs;
    }

    /** When unlocking may be tried again, after too many wrong passphrases; null when it may now. */
    public lockedOutUntil(now = Date.now()): Date | null {
        const until = this.lockout.lockedUntil('vault', now);
        return until === null ? null : new Date(until);
    }

    /** The config file was saved: `vault.lockAfter` and `accounts.google` as it says now. */
    public setSettings(settings: { lockAfterMs: number | null; google: GoogleClient | null }): void {
        this.lockAfterMs = settings.lockAfterMs;
        this.client = settings.google;
        this.touch();
    }

    /** Opens it with the passphrase. Throws `wrongPassphrase`, or `tooManyTries` after 5 wrong in a row (for 15 minutes). */
    public async unlock(passphrase: string): Promise<void> {
        if (!this.locked) return;
        if (this.lockout.isLocked('vault')) throw new VaultError('tooManyTries');
        try {
            await this.open(await unwrapVaultKey(this.key!, this.outer, passphrase));
            this.lockout.clear('vault');
            this.logger.info('The Vault was unlocked.');
        } catch (error) {
            if (!(error instanceof WrongPassphrase)) throw error;
            const locks = this.lockout.fail('vault');
            this.logger.warn({ lockedOut: locks }, 'A wrong passphrase was given for the Vault.');
            throw new VaultError(locks ? 'tooManyTries' : 'wrongPassphrase');
        }
    }

    /** Lock now: the key and the tokens forgotten at once. Only with a passphrase (without, it opens by itself). */
    public lock(): void {
        if (!this.hasPassphrase) throw new VaultError('noPassphrase');
        if (this.locked) return;
        this.close();
        this.logger.info('The Vault was locked.');
        this.emit('vault.locked');
        this.ctx.onChange();
    }

    /** Sets a passphrase, or changes it (`current` the one now). The same key is wrapped again: no entry changes. */
    public async setPassphrase(passphrase: string, current?: string): Promise<void> {
        const key = await this.verified(current);
        this.key = await wrapVaultKey(key, this.outer, passphrase, this.params());
        key.fill(0);
        await this.ctx.db.vault.key.set(this.key);
        this.logger.info(current ? 'The Vault’s passphrase was changed.' : 'The Vault’s passphrase was set.');
        this.ctx.onChange();
    }

    /** Removes the passphrase: the Vault opens by itself again. */
    public async removePassphrase(current: string): Promise<void> {
        if (!this.hasPassphrase) throw new VaultError('noPassphrase');
        const key = await this.verified(current);
        this.key = await wrapVaultKey(key, this.outer, null, this.params());
        key.fill(0);
        await this.ctx.db.vault.key.set(this.key);
        this.lockout.clear('vault');
        this.logger.info('The Vault’s passphrase was removed.');
        this.ctx.onChange();
    }

    /** Empties the Vault for good (a forgotten passphrase): every account and its history, a new key, no passphrase. */
    public async reset(): Promise<number> {
        this.close();
        const key = newVaultKey();
        this.key = await wrapVaultKey(key, this.outer, null, this.params());
        const count = await this.ctx.db.vault.reset(this.key);
        this.lockout.clear('vault');
        await this.open(key);
        this.logger.warn({ accounts: count }, 'The Vault was reset: its accounts were deleted for good.');
        this.emit('vault.changed');
        return count;
    }

    // The host's events (docs/modules.md, Events).

    /** Listens to one of the Vault's events; returns what stops it. */
    public on(name: HostEventName, listener: () => void): () => void {
        const set = this.listeners.get(name) ?? new Set();
        set.add(listener);
        this.listeners.set(name, set);
        return () => void set.delete(listener);
    }

    // The accounts.

    /** Every account, deleted ones too, oldest first. Known while locked (no secret in it). */
    public all(): Promise<VaultAccountRecord[]> {
        return this.ctx.db.vault.account.findAll();
    }

    public find(id: string): Promise<VaultAccountRecord | null> {
        return this.ctx.db.vault.account.findOne(id);
    }

    /** An account with its secret in the clear, for a try or the history. Throws when locked. */
    public async fields(id: string): Promise<AccountFields | null> {
        const account = await this.find(id);
        return account ? this.fieldsOf(account) : null;
    }

    /** Adds an account. Returns its id: a slug of its name, made unique. */
    public add(fields: AccountFields, options: { id?: string; createdAt?: Date; usedAt?: Date | null } = {}): Promise<string> {
        return this.serial(async () => {
            const box = this.requireOpen();
            const all = await this.all();
            this.checkUnique(all, fields, null);
            const id = uniqueId(options.id ?? fields.name, all);
            const now = new Date();
            const record: VaultAccountRecord = {
                id,
                ...publicFields(fields),
                signIn: this.sealSignIn(box, id, fields.signIn),
                createdAt: options.createdAt ?? now,
                updatedAt: now,
                usedAt: options.usedAt ?? null,
                deletedAt: null,
                history: []
            };
            await this.ctx.db.vault.account.insertOne(record);
            this.filterAccount(record, fields);
            this.logger.info({ account: id, uses: fields.uses, signIn: fields.signIn.type }, `The account ${fields.email} was added to the Vault.`);
            this.changed();
            return id;
        });
    }

    /** Changes an account: the version before goes to its history. `signIn` left out: its own is kept. */
    public change(id: string, change: Omit<AccountFields, 'signIn'> & { signIn?: AccountFields['signIn'] }, why: VaultHistory['why'] = 'changed'): Promise<void> {
        return this.serial(async () => {
            const box = this.requireOpen();
            const account = await this.require(id);
            const before = this.fieldsOf(account);
            const fields: AccountFields = { ...change, signIn: change.signIn ?? before.signIn };
            this.checkUnique(await this.all(), fields, id);
            const next: VaultAccountRecord = {
                ...account,
                ...publicFields(fields),
                signIn: change.signIn ? this.sealSignIn(box, id, fields.signIn) : account.signIn,
                updatedAt: new Date(),
                history: [...account.history, this.historyOf(box, id, before, why)]
            };
            await this.ctx.db.vault.account.replaceOne(next);
            if (change.signIn) this.tokens.delete(id);
            this.filterAccount(next, fields);
            this.logger.info({ account: id, why }, `The account ${fields.email} was changed.`);
            this.changed();
        });
    }

    /** Marks an account deleted (Restore brings it back). */
    public delete(id: string): Promise<void> {
        return this.serial(async () => {
            const box = this.requireOpen();
            const account = await this.require(id);
            if (account.deletedAt) return;
            const now = new Date();
            await this.ctx.db.vault.account.replaceOne({ ...account, deletedAt: now, updatedAt: now, history: [...account.history, this.historyOf(box, id, this.fieldsOf(account), 'deleted')] });
            this.tokens.delete(id);
            this.filter.remove(id);
            this.logger.info({ account: id }, `The account ${account.email} was deleted (it can be restored).`);
            this.changed();
        });
    }

    /** Back from deleted; or, with `version`, that earlier version (the one now goes to the history). */
    public restore(id: string, version?: number): Promise<void> {
        return this.serial(async () => {
            const box = this.requireOpen();
            const account = await this.require(id, true);
            let next: VaultAccountRecord = { ...account, deletedAt: null, updatedAt: new Date() };
            if (version !== undefined) {
                const entry = account.history[version];
                if (!entry) throw new VaultError('notFound');
                const earlier = JSON.parse(box.open(id, 'history', entry.sealed)) as AccountFields;
                this.checkUnique(await this.all(), earlier, id);
                next = {
                    ...next,
                    ...publicFields(earlier),
                    signIn: this.sealSignIn(box, id, earlier.signIn),
                    history: [...account.history, this.historyOf(box, id, this.fieldsOf(account), 'restored')]
                };
                this.tokens.delete(id);
            } else if (!account.deletedAt) return;
            else this.checkUnique(await this.all(), this.fieldsOf(account), id);
            await this.ctx.db.vault.account.replaceOne(next);
            this.filterAccount(next, this.fieldsOf(next));
            this.logger.info({ account: id, version: version ?? null }, `The account ${next.email} was restored.`);
            this.changed();
        });
    }

    /** An account as the screen shows it. */
    public view(account: VaultAccountRecord): VaultAccountView {
        return {
            id: account.id,
            name: account.name,
            email: account.email,
            fromName: account.fromName,
            user: account.user,
            provider: account.provider,
            servers: structuredClone(account.servers),
            uses: [...account.uses],
            signIn: account.signIn.type,
            needsReconnect: account.signIn.type === 'google' && account.signIn.error !== null,
            createdAt: account.createdAt,
            updatedAt: account.updatedAt,
            usedAt: account.usedAt,
            deletedAt: account.deletedAt,
            history: account.history.map((entry, version) => ({ version, at: entry.at, why: entry.why }))
        };
    }

    // What the modules get (docs/vault.md, What the Browser and the modules get).

    /**
     * `host.vault` for one module: the accounts of the uses it declares, and their secrets only for their own servers, a
     * token only for a scope it declares. Anything else is refused (`notAllowed`); without `vault`, everything is.
     */
    public forModule(module: VaultModule): ModuleVault {
        return {
            accounts: async (use) => {
                this.allowUse(module, use);
                return (await this.all()).filter((account) => !account.deletedAt && account.uses.includes(use)).map(toModuleAccount);
            },
            locked: () => this.locked,
            password: async (account, host) => {
                await this.allowAccount(module, account);
                return this.password(account, host);
            },
            token: async (account, scope, options) => {
                this.allowScope(module, scope);
                await this.allowAccount(module, account);
                return this.token(account, scope, options);
            }
        };
    }

    /**
     * `host.secrets` for one module: its own secrets, kept as API keys (`module-<id>-<name>`), only the names it declares.
     * Another name is refused (`notAllowed`); a locked Vault throws `locked`.
     */
    public forModuleSecrets(module: VaultSecretsModule): ModuleSecrets {
        const allow = (name: string): string => {
            if (module.secrets?.some((secret) => secret.name === name)) return moduleSecretId(module.id, name);
            this.logger.warn({ module: module.name, secret: name }, 'A module asked for a secret it didn’t declare: refused.');
            throw new VaultFailure('notAllowed', `${module.name} has no secret "${name}" in the Vault: a module gets only the secrets it declares.`);
        };
        return {
            get: async (name) => {
                const id = allow(name);
                this.requireBox();
                return this.apiKey(id);
            },
            set: async (name, value) => {
                const id = allow(name);
                this.requireBox();
                await this.setApiKey(id, value);
            }
        };
    }

    /**
     * Secrets for an account not saved yet, as typed (a try by `module`): its password only for its own servers, or, for
     * one saved that signs in with Google, its token. Scoped as `forModule`, the typed account by its uses as typed.
     */
    public secretsFor(account: VaultAccount, password: string | null, module: VaultModule): VaultSecrets {
        return {
            password: async (id, host) => {
                await this.allowAccount(module, id, account);
                if (id !== account.id || password === null) return this.password(id, host);
                if (!serverHosts(account.servers).includes(host.toLowerCase())) throw badHost(account.name, host);
                return password;
            },
            token: async (id, scope, options) => {
                this.allowScope(module, scope);
                await this.allowAccount(module, id, account);
                return this.token(id, scope, options);
            }
        };
    }

    /** An account's password, only for one of its servers' hosts. Throws a `VaultFailure`. */
    public async password(id: string, host: string): Promise<string> {
        const account = await this.usable(id);
        if (!serverHosts(account.servers).includes(host.toLowerCase())) {
            this.logger.warn({ account: id, host }, 'A password was asked for a host that isn’t one of the account’s servers: refused.');
            throw badHost(account.name, host);
        }
        if (account.signIn.type !== 'password') throw new VaultFailure('notFound', `${account.name} signs in with Google, not a password.`);
        const box = this.requireBox();
        const password = this.opened(account, () => box.open(id, 'password', (account.signIn as { password: string }).password));
        await this.used(account);
        return password;
    }

    /** An access token for an account that signs in with Google: the one in memory, unless it expires within a minute (or `fresh`). */
    public async token(id: string, scope: VaultUse, options: { fresh?: boolean } = {}): Promise<string> {
        const account = await this.usable(id);
        const signIn = account.signIn;
        if (signIn.type !== 'google') throw new VaultFailure('notFound', `${account.name} signs in with a password, not with Google.`);
        if (signIn.error) throw new VaultFailure('reconnect', `Google no longer accepts Jarvis's access to ${account.email}: sign in with Google again on System → Vault.`);
        if (!signIn.scopes.includes(scope)) throw new VaultFailure('scope', `${account.email} isn't allowed ${scope}: sign in with Google again on System → Vault, with ${USE_NAMES[scope]} ticked.`);
        const held = this.tokens.get(id);
        const token = !options.fresh && held && held.expiresAt - EARLY_MS > Date.now() ? held : await this.refresh(account);
        await this.used(account);
        return token.token;
    }

    // Sign in with Google (docs/vault.md, Signing in with Google).

    /** Google, for the client set up; null when `accounts.google` is missing. */
    public google(): Google | null {
        return this.client ? new Google(this.client, this.ctx.endpoints ?? GOOGLE_ENDPOINTS) : null;
    }

    /**
     * Keeps what a Google sign-in gave: on `account` (signed in again), or the account with its address, else a new one
     * with Google's servers. Returns its id.
     */
    public async signedIn(grant: GoogleGrant, account: string | null, uses: VaultUse[]): Promise<string> {
        const email = grant.email.toLowerCase();
        const all = (await this.all()).filter((item) => !item.deletedAt);
        const existing = account ? all.find((item) => item.id === account) : all.find((item) => item.email === email);
        const signIn: AccountFields['signIn'] = { type: 'google', refreshToken: grant.refreshToken, scopes: grant.scopes, error: null };
        let id: string;
        if (existing) {
            const fields = this.fieldsOf(existing);
            const wanted = new Set([...fields.uses, ...uses.filter((use) => grant.scopes.includes(use))]);
            await this.change(existing.id, { ...fields, uses: [...wanted], signIn }, 'signedIn');
            id = existing.id;
        } else {
            const granted = uses.filter((use) => grant.scopes.includes(use));
            id = await this.add({
                name: email,
                email,
                fromName: null,
                user: null,
                provider: ['gmail.com', 'googlemail.com'].includes(domainOf(email)) ? 'gmail' : 'other',
                servers: googleServers(email),
                uses: granted.length ? granted : uses,
                signIn
            });
        }
        this.tokens.set(id, { token: grant.accessToken, expiresAt: Date.now() + grant.expiresIn * 1000 });
        this.filter.set(`${id}:token`, id, [grant.refreshToken, grant.accessToken]);
        return id;
    }

    // API keys (docs/vault.md, API keys): a name (the engine's id) and its secret, read only by Jarvis's own code.

    /** Whether there is an API key by this name (not removed). Known while locked: no secret in it. */
    public async hasApiKey(id: string): Promise<boolean> {
        const record = await this.ctx.db.vault.apiKey.findOne(id);
        return record !== null && record.deletedAt === null;
    }

    /** The API key by this name, in the clear; null when there is none. Throws `locked` while locked. */
    public async apiKey(id: string): Promise<string | null> {
        const record = await this.ctx.db.vault.apiKey.findOne(id);
        if (!record || record.deletedAt) return null;
        const box = this.requireOpen();
        this.touch();
        return box.open(record.id, 'apiKey', record.value);
    }

    /** Keeps an API key by this name (a new one, or in place of the one before, which goes to its history). */
    public setApiKey(id: string, value: string): Promise<void> {
        return this.serial(async () => {
            const box = this.requireOpen();
            const before = await this.ctx.db.vault.apiKey.findOne(id);
            const now = new Date();
            const history = before ? [...before.history, { at: now, sealed: before.value }] : [];
            await this.ctx.db.vault.apiKey.upsertOne({ id, value: box.seal(id, 'apiKey', value), createdAt: before?.createdAt ?? now, updatedAt: now, deletedAt: null, history });
            this.filter.set(apiKeyFilterId(id), id, [value]);
            this.logger.info({ key: id, replaced: before !== null && before.deletedAt === null }, 'An API key was kept in the Vault.');
            this.changed();
        });
    }

    /** Removes an API key: marked removed, its value kept in its history. Nothing to remove: nothing happens. */
    public removeApiKey(id: string): Promise<void> {
        return this.serial(async () => {
            this.requireOpen();
            const record = await this.ctx.db.vault.apiKey.findOne(id);
            if (!record || record.deletedAt) return;
            const now = new Date();
            await this.ctx.db.vault.apiKey.upsertOne({ ...record, deletedAt: now, updatedAt: now, history: [...record.history, { at: now, sealed: record.value }] });
            this.filter.remove(apiKeyFilterId(id));
            this.logger.info({ key: id }, 'An API key was removed from the Vault.');
            this.changed();
        });
    }

    // Inside.

    private params(): ScryptParams {
        return this.ctx.scrypt ?? SCRYPT_PARAMS;
    }

    /** Unlocked with this key: the filter told the secrets, the connected accounts moved in, the modules told. */
    private async open(key: Buffer): Promise<void> {
        this.box = new FieldBox(key);
        key.fill(0);
        this.toldLocked = false;
        await this.migrate();
        for (const account of await this.all()) if (!account.deletedAt) this.filterAccount(account, this.fieldsOfQuiet(account));
        for (const record of await this.ctx.db.vault.apiKey.findAll()) {
            if (record.deletedAt) continue;
            try {
                this.filter.set(apiKeyFilterId(record.id), record.id, [this.box.open(record.id, 'apiKey', record.value)]);
            } catch (error) {
                this.logger.warn({ key: record.id, err: error }, 'An API key in the Vault couldn’t be read.');
            }
        }
        this.touch();
        this.emit('vault.unlocked');
        this.ctx.onChange();
    }

    private close(): void {
        this.box?.wipe();
        this.box = null;
        this.tokens.clear();
        this.filter.clear();
        if (this.idleTimer) clearTimeout(this.idleTimer);
        this.idleTimer = null;
    }

    /** With a passphrase and `vault.lockAfter`, locks after that long without use. */
    private touch(): void {
        if (this.idleTimer) clearTimeout(this.idleTimer);
        this.idleTimer = null;
        if (this.locked || !this.hasPassphrase || !this.lockAfterMs) return;
        this.idleTimer = setTimeout(() => {
            this.logger.info({ afterMs: this.lockAfterMs }, 'The Vault locked itself after a while unused.');
            this.lock();
        }, this.lockAfterMs);
        this.idleTimer.unref();
    }

    /** The vault key, given the passphrase now (when there is one). Needs the Vault unlocked. */
    private async verified(current?: string): Promise<Buffer> {
        this.requireOpen();
        if (this.hasPassphrase) {
            if (!current) throw new VaultError('wrongPassphrase');
            if (this.lockout.isLocked('vault')) throw new VaultError('tooManyTries');
            try {
                return await unwrapVaultKey(this.key!, this.outer, current);
            } catch (error) {
                if (!(error instanceof WrongPassphrase)) throw error;
                const locks = this.lockout.fail('vault');
                this.logger.warn({ lockedOut: locks }, 'A wrong passphrase was given for the Vault.');
                throw new VaultError(locks ? 'tooManyTries' : 'wrongPassphrase');
            }
        }
        return unwrapVaultKey(this.key!, this.outer, null);
    }

    private requireOpen(): FieldBox {
        if (!this.box) throw new VaultError('locked');
        return this.box;
    }

    /** For what the modules ask: a `VaultFailure` while locked, the owner told once. */
    private requireBox(): FieldBox {
        if (this.box) {
            this.touch();
            return this.box;
        }
        if (!this.toldLocked) {
            this.toldLocked = true;
            this.logger.info('Something needed the Vault while it was locked: the owner is told once.');
            void this.ctx
                .notify('Jarvis needs the Vault (your accounts, and the modules’ secrets), which is locked: unlock it on System → Vault.', 'The Vault is locked')
                .catch((error: unknown) => this.logger.warn({ error }, 'The notification couldn’t be sent.'));
        }
        throw new VaultFailure('locked', LOCKED_MESSAGE);
    }

    private async require(id: string, deletedToo = false): Promise<VaultAccountRecord> {
        const account = await this.find(id);
        if (!account || (account.deletedAt && !deletedToo)) throw new VaultError('notFound');
        return account;
    }

    /** An account a module may use now. */
    /** A use the module declared, else `notAllowed`. */
    private allowUse(module: VaultModule, use: VaultUse): void {
        if (module.vault?.uses.includes(use)) return;
        this.logger.warn({ module: module.name, use }, 'A module asked for the accounts of a use it didn’t declare: refused.');
        throw notAllowed(module.name, `${USE_NAMES[use]} accounts`);
    }

    /** A Google scope the module declared, else `notAllowed`. */
    private allowScope(module: VaultModule, scope: VaultUse): void {
        if (module.vault?.scopes?.includes(scope)) return;
        this.logger.warn({ module: module.name, scope }, 'A module asked for a Google token of a scope it didn’t declare: refused.');
        throw notAllowed(module.name, `a Google token for ${USE_NAMES[scope]}`);
    }

    /**
     * An account of one of the module's uses (`typed`: the account being tried, by its uses as typed), else `notAllowed`.
     * One not in the Vault is left to fail as `notFound`.
     */
    private async allowAccount(module: VaultModule, id: string, typed?: VaultAccount): Promise<void> {
        const declared = module.vault?.uses ?? [];
        const uses = typed && typed.id === id ? typed.uses : ((await this.find(id))?.uses ?? null);
        if (declared.length > 0 && (uses === null || uses.some((use) => declared.includes(use)))) return;
        this.logger.warn({ module: module.name, account: id }, 'A module asked for the secret of an account of a use it didn’t declare: refused.');
        throw notAllowed(module.name, `the account "${id}"`);
    }

    private async usable(id: string): Promise<VaultAccountRecord> {
        const account = await this.find(id);
        if (!account || account.deletedAt) throw new VaultFailure('notFound', `There is no account "${id}" in the Vault (System → Vault).`);
        this.requireBox();
        return account;
    }

    /** A secret opened; one that won't open (the wrong key, a damaged record) is a failure in words. */
    private opened(account: VaultAccountRecord, read: () => string): string {
        try {
            return read();
        } catch (error) {
            this.logger.error({ account: account.id, error: (error as Error).message }, 'A secret of the Vault couldn’t be decrypted.');
            throw new VaultFailure('reconnect', `Jarvis can't read the sign-in of ${account.name}: set it again on System → Vault.`);
        }
    }

    private checkUnique(all: VaultAccountRecord[], fields: Pick<AccountFields, 'name' | 'email'>, self: string | null): void {
        const others = all.filter((account) => !account.deletedAt && account.id !== self);
        if (others.some((account) => account.name.toLowerCase() === fields.name.trim().toLowerCase())) throw new VaultError('duplicateName');
        if (others.some((account) => account.email === fields.email.trim().toLowerCase())) throw new VaultError('duplicateEmail');
    }

    private sealSignIn(box: FieldBox, id: string, signIn: AccountFields['signIn']): VaultSignIn {
        if (signIn.type === 'password') return { type: 'password', password: box.seal(id, 'password', signIn.password) };
        return { type: 'google', refreshToken: box.seal(id, 'refreshToken', signIn.refreshToken), scopes: [...signIn.scopes], error: signIn.error };
    }

    private historyOf(box: FieldBox, id: string, fields: AccountFields, why: VaultHistory['why']): VaultHistory {
        return { at: new Date(), why, sealed: box.seal(id, 'history', JSON.stringify(fields)) };
    }

    /** The account's fields with its secret opened. Throws when locked. */
    private fieldsOf(account: VaultAccountRecord): AccountFields {
        const box = this.requireOpen();
        const signIn = account.signIn;
        const open: AccountFields['signIn'] =
            signIn.type === 'password'
                ? { type: 'password', password: this.opened(account, () => box.open(account.id, 'password', signIn.password)) }
                : { type: 'google', refreshToken: this.opened(account, () => box.open(account.id, 'refreshToken', signIn.refreshToken)), scopes: [...signIn.scopes], error: signIn.error };
        return { ...publicFields(account), signIn: open };
    }

    /** As `fieldsOf`, or null when its secret won't open (the filter goes without it). */
    private fieldsOfQuiet(account: VaultAccountRecord): AccountFields | null {
        try {
            return this.fieldsOf(account);
        } catch {
            return null;
        }
    }

    /** The filter told the account's secret (its password, or its Google tokens). */
    private filterAccount(account: VaultAccountRecord, fields: AccountFields | null): void {
        if (!fields || account.deletedAt) return this.filter.remove(account.id);
        const held = this.tokens.get(account.id);
        const values = fields.signIn.type === 'password' ? [fields.signIn.password] : [fields.signIn.refreshToken, ...(held ? [held.token] : [])];
        this.filter.set(account.id, account.name, values);
    }

    /** Fetches a new access token; one fetch at a time per account. */
    private refresh(account: VaultAccountRecord): Promise<AccessToken> {
        let running = this.refreshing.get(account.id);
        if (!running) {
            running = this.fetchToken(account).finally(() => this.refreshing.delete(account.id));
            this.refreshing.set(account.id, running);
        }
        return running;
    }

    private async fetchToken(account: VaultAccountRecord): Promise<AccessToken> {
        const google = this.google();
        if (!google) throw new VaultFailure('notSetUp', 'Sign in with Google isn’t set up in Jarvis’s config file (accounts.google), so this account can’t be used.');
        const box = this.requireBox();
        const fields = this.fieldsOf(account);
        if (fields.signIn.type !== 'google') throw new VaultFailure('notFound', `${account.name} doesn't sign in with Google.`);
        try {
            const answer = await google.refresh(fields.signIn.refreshToken);
            const token = { token: answer.accessToken, expiresAt: Date.now() + answer.expiresIn * 1000 };
            const now = await this.find(account.id);
            // Unless it was signed in again meanwhile.
            if (now && JSON.stringify(now.signIn) === JSON.stringify(account.signIn)) {
                this.tokens.set(account.id, token);
                if (answer.refreshToken && now.signIn.type === 'google')
                    await this.ctx.db.vault.account.replaceOne({ ...now, signIn: { ...now.signIn, refreshToken: box.seal(account.id, 'refreshToken', answer.refreshToken) } });
                this.filter.set(account.id, account.name, [answer.refreshToken ?? fields.signIn.refreshToken, token.token]);
            }
            this.logger.debug({ account: account.id }, 'Fetched an access token.');
            return token;
        } catch (error) {
            if (error instanceof GoogleError && error.code === 'invalid_grant') {
                await this.refused(account);
                throw new VaultFailure('reconnect', `Google no longer accepts Jarvis's access to ${account.email}: sign in with Google again on System → Vault.`);
            }
            this.logger.warn({ account: account.id, error: (error as Error).message }, 'An access token couldn’t be fetched.');
            throw new VaultFailure('unreachable', `Google couldn't be reached to sign in to ${account.email}; try again in a moment.`);
        }
    }

    /** Google refused the refresh token: the account is marked, the owner told once. Unless it was signed in again meanwhile. */
    private async refused(account: VaultAccountRecord): Promise<void> {
        const now = await this.find(account.id);
        if (!now || now.signIn.type !== 'google' || JSON.stringify(now.signIn) !== JSON.stringify(account.signIn) || now.signIn.error) return;
        this.tokens.delete(account.id);
        await this.ctx.db.vault.account.replaceOne({ ...now, signIn: { ...now.signIn, error: 'invalidGrant' } });
        this.logger.warn({ account: account.id }, `Google refused the refresh token of ${account.email}: it needs signing in again.`);
        this.changed();
        await this.ctx
            .notify(`Google no longer accepts Jarvis's access to ${account.email}. Sign in with Google again on System → Vault.`, 'Sign in to your Google account again')
            .catch((error: unknown) => this.logger.warn({ error }, 'The notification couldn’t be sent.'));
    }

    /** Writes `usedAt`, at most once an hour. */
    private async used(account: VaultAccountRecord): Promise<void> {
        const now = new Date();
        if (account.usedAt && now.getTime() - account.usedAt.getTime() < USED_AT_EVERY_MS) return;
        await this.ctx.db.vault.account.updateUsedAt(account.id, now);
    }

    /**
     * The connected accounts from before the Vault (`accounts.accounts`), moved in once: each a Google account, signing
     * in with its refresh token (decrypted with its old key, encrypted with the vault key), with Google's servers.
     */
    private async migrate(): Promise<void> {
        const legacy = await this.ctx.db.vault.legacy.findAll();
        if (legacy.length === 0) return this.ctx.db.vault.legacy.deleteAll();
        const old = new SecretBox(this.ctx.secret, 'accounts');
        const all = await this.all();
        let moved = 0;
        for (const account of legacy) {
            if (all.some((item) => item.email === account.email.toLowerCase())) continue;
            const refreshToken = decryptLegacy(old, account);
            await this.add(
                {
                    name: account.email.toLowerCase(),
                    email: account.email.toLowerCase(),
                    fromName: null,
                    user: null,
                    provider: ['gmail.com', 'googlemail.com'].includes(domainOf(account.email)) ? 'gmail' : 'other',
                    servers: googleServers(account.email.toLowerCase()),
                    uses: [...account.scopes],
                    // One that can't be read (another key encryption secret) needs signing in again.
                    signIn: { type: 'google', refreshToken: refreshToken ?? 'unreadable', scopes: [...account.scopes], error: refreshToken === null ? 'invalidGrant' : account.error }
                },
                { id: account.id.slice(0, 40).replace(/-+$/, ''), createdAt: account.connectedAt, usedAt: account.usedAt }
            );
            moved++;
        }
        await this.ctx.db.vault.legacy.deleteAll();
        this.logger.info({ moved }, 'The connected accounts were moved into the Vault.');
    }

    private changed(): void {
        this.emit('vault.changed');
        this.ctx.onChange();
    }

    private emit(name: HostEventName): void {
        for (const listener of [...(this.listeners.get(name) ?? [])]) {
            try {
                listener();
            } catch (error) {
                this.logger.warn({ error, event: name }, 'A listener of the Vault’s events failed.');
            }
        }
    }

    /** Runs changes one after the other. */
    private serial<T>(work: () => Promise<T>): Promise<T> {
        const next = this.queue.then(work, work);
        this.queue = next.catch(() => undefined);
        return next;
    }
}

/** An API key's entry in the filter, apart from the accounts' (an engine and an account may share an id). */
function apiKeyFilterId(id: string): string {
    return `apiKey:${id}`;
}

/** A module as the Vault scopes it: its name (for the refusals) and what it declares (`vault` on its definition). */
export interface VaultModule {
    name: string;
    vault?: ModuleVaultAccess;
}

/** A module, as the Vault keeps its own secrets: its id names them, its definition says which it has. */
export interface VaultSecretsModule {
    id: string;
    name: string;
    secrets?: readonly ModuleSecretDefinition[];
}

/** Where a module's secret is kept among the API keys: `module-telegram-bot-token`. */
export function moduleSecretId(module: string, name: string): string {
    return `module-${module}-${name}`;
}

/** An expected failure of the Vault, as its i18n key's leaf (`api.vault.<leaf>`): the model turns it into an `AppError`. */
export class VaultError extends Error {
    readonly leaf: 'locked' | 'wrongPassphrase' | 'tooManyTries' | 'noPassphrase' | 'notFound' | 'duplicateName' | 'duplicateEmail';

    constructor(leaf: VaultError['leaf']) {
        super(`api.vault.${leaf}`);
        this.name = 'VaultError';
        this.leaf = leaf;
    }
}

/** A use as the screens name it, for the Vault's messages. */
const USE_NAMES: Record<VaultUse, string> = { mail: 'Mail', calendar: 'Calendar', contacts: 'Contacts' };

/** Google's servers for an account signed in with Google: Gmail's, and the CalDAV and CardDAV addresses that take a token. */
export function googleServers(email: string): VaultServers {
    return { imap: { ...GMAIL.imap }, smtp: { ...GMAIL.smtp }, caldav: googleOauthCaldav(email), carddav: googleCarddav(email) };
}

/** The hosts an account's password may go to: its servers'. */
export function serverHosts(servers: VaultServers): string[] {
    const hosts = [servers.imap?.host, servers.smtp?.host];
    if (servers.caldav) hosts.push(new URL(servers.caldav).hostname);
    if (servers.carddav) hosts.push(new URL(servers.carddav).hostname);
    return hosts.filter((host): host is string => Boolean(host)).map((host) => host.toLowerCase());
}

/** A module asked for what it didn't declare (docs/vault.md, What the Browser and the modules get). */
function notAllowed(module: string, what: string): VaultFailure {
    return new VaultFailure('notAllowed', `${module} isn't allowed ${what} in the Vault: a module gets only the accounts of the uses it declares.`);
}

function badHost(name: string, host: string): VaultFailure {
    return new VaultFailure('badHost', `${name}'s password is only for its own servers, not ${host}.`);
}

/** An account's fields without its sign-in. */
function publicFields(fields: Omit<AccountFields, 'signIn'> | VaultAccountRecord): Omit<AccountFields, 'signIn'> {
    return {
        name: fields.name.trim(),
        email: fields.email.trim().toLowerCase(),
        fromName: fields.fromName,
        user: fields.user,
        provider: fields.provider,
        // An earlier version, kept before Contacts, has no CardDAV address.
        servers: { ...structuredClone(fields.servers), carddav: fields.servers.carddav ?? null },
        uses: [...new Set(fields.uses)]
    };
}

export function toModuleAccount(account: VaultAccountRecord): VaultAccount {
    return {
        id: account.id,
        name: account.name,
        email: account.email,
        fromName: account.fromName,
        user: account.user,
        provider: account.provider,
        servers: structuredClone(account.servers),
        uses: [...account.uses],
        signIn: account.signIn.type,
        needsReconnect: account.signIn.type === 'google' && account.signIn.error !== null
    };
}

/** A slug of the name (`Work mail` → `work-mail`), made unique among every account, deleted ones too. */
export function uniqueId(name: string, all: readonly Pick<VaultAccountRecord, 'id'>[]): string {
    const base =
        name
            .toLowerCase()
            .normalize('NFKD')
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 36)
            .replace(/-+$/, '') || 'account';
    const taken = new Set(all.map((account) => account.id));
    if (!taken.has(base)) return base;
    for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

function decryptLegacy(box: SecretBox, account: LegacyAccount): string | null {
    try {
        return box.decrypt(account.refreshToken, account.id);
    } catch {
        return null;
    }
}
