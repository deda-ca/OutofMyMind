import { VaultFailure, type ModuleAccountHooks, type ModuleVaultAccess, type SignInWindow, type VaultAccount } from '@jarvis/module';

import { GoogleError, OAuthSignIn } from '../accounts/index.ts';
import { AccountsSchema, VaultSettingsSchema, readConfigFile } from '../config.ts';
import type {
    VaultAccountInput,
    VaultAccountPage,
    VaultCheck,
    VaultChoices,
    VaultDiscover,
    VaultDiscovery,
    VaultGoogleStart,
    VaultImport,
    VaultImported,
    VaultModuleView,
    VaultSaved,
    VaultSignInStarted,
    VaultTry,
    VaultTryResult,
    VaultUse,
    VaultView
} from '../types/index.ts';
import { PASSPHRASE_MIN } from '../types/index.ts';
import { AppError, StatusCode, type Logger } from '../utility/index.ts';
import { DISCOVER_DEPS, Vault, VaultError, discover, toModuleAccount, withKnownCarddav, type AccountFields, type DiscoverDeps } from '../vault/index.ts';
import { configAccounts, importPlans, supersedingAccount } from '../vault/config-accounts.ts';

/** How long trying an account may take, all its servers together. */
const TRY_MS = 60_000;

/** A running module with hooks for the Vault's accounts. */
export interface VaultModuleHooks {
    module: VaultModuleView;
    /** What it declares of the Vault: its hooks are called only for accounts of its uses. */
    access: ModuleVaultAccess;
    hooks: ModuleAccountHooks;
}

/** What the Vault model receives. */
export interface VaultModelContext {
    logger: Logger;
    vault: Vault;
    /** The modules running: their hooks for the accounts, what opens a sign-in page (the Browser), and their sections now. */
    modules: () => {
        accountHooks(): VaultModuleHooks[];
        signInPage(): ((url: string) => Promise<SignInWindow | null>) | null;
        section(id: string): unknown;
    };
    /** The config file `reload()` reads `vault` and `accounts` from; null when the configuration was built in code. */
    file?: string | null;
    env?: NodeJS.ProcessEnv;
    /** A sign-in started or ended: the screens load the Vault again. */
    onChange(): void;
    /** How long a Google sign-in waits (tests). Default: 10 minutes. */
    signInTimeoutMs?: number;
    /** Discovery's network (tests: fakes). */
    discoverDeps?: DiscoverDeps;
}

/** The Google sign-in waiting, with the account it is for and the window opened for it. */
interface Waiting {
    signIn: OAuthSignIn;
    account: string | null;
    window: SignInWindow | null;
}

/**
 * System → Vault (docs/vault.md): the lock and the passphrase, the accounts (finding their servers, trying them, adding,
 * changing, deleting, restoring, importing the config file's), the modules' choices for each, and Sign in with Google.
 * Routes never see a secret going out: no answer holds one.
 */
export class VaultModel {
    private readonly ctx: VaultModelContext;
    private readonly logger: Logger;
    readonly vault: Vault;
    private waiting: Waiting | null = null;

    constructor(ctx: VaultModelContext) {
        this.ctx = ctx;
        this.logger = ctx.logger;
        this.vault = ctx.vault;
    }

    public async start(): Promise<void> {
        await this.vault.start();
        this.logger.debug('Vault model started.');
    }

    public stop(): void {
        this.waiting?.signIn.cancel();
        this.vault.stop();
    }

    /** The config file was saved: `vault.lockAfter` and `accounts.google` as it says now. Invalid settings leave the previous ones. */
    public reload(): void {
        if (!this.ctx.file) return;
        try {
            const file = readConfigFile(this.ctx.file, this.ctx.env);
            const vault = VaultSettingsSchema.safeParse(file.vault ?? {});
            const accounts = AccountsSchema.safeParse(file.accounts ?? {});
            if (vault.success && accounts.success) this.vault.setSettings({ lockAfterMs: vault.data.lockAfter ?? null, google: accounts.data.google ?? null });
            else this.logger.warn('The vault or accounts settings are not valid; the previous ones stay.');
        } catch (error) {
            this.logger.warn({ error: (error as Error).message }, 'The vault settings could not be read; the previous ones stay.');
        }
        this.ctx.onChange();
    }

    /** The lock, the accounts, what the config file has to import, and the Google sign-in waiting. */
    public async view(): Promise<VaultView> {
        const all = await this.vault.all();
        const live = all.filter((account) => !account.deletedAt).map(toModuleAccount);
        const entries = this.configEntries();
        const waiting = this.waiting;
        return {
            state: { locked: this.vault.locked, passphrase: this.vault.hasPassphrase, lockAfter: this.vault.lockAfter, lockedOutUntil: this.vault.lockedOutUntil() },
            accounts: all.filter((account) => !account.deletedAt).map((account) => this.vault.view(account)),
            deleted: all.filter((account) => account.deletedAt).map((account) => this.vault.view(account)),
            importable: importPlans(entries, live).map((plan) => plan.candidate),
            ignored: entries.flatMap((entry) => {
                const by = supersedingAccount(entry, live);
                return by ? [`modules.${entry.use}.accounts: ${entry.id}${entry.email ? ` (${entry.email})` : ''} → ${by.name}`] : [];
            }),
            google: this.vault.google() !== null,
            signIn: waiting ? { id: waiting.signIn.id, url: waiting.signIn.url, account: waiting.account, expiresAt: waiting.signIn.expiresAt } : null
        };
    }

    /** An account for its page: never its secret; the modules' choices for it. */
    public async page(id: string): Promise<VaultAccountPage> {
        const account = await this.vault.find(id);
        if (!account) throw new AppError(StatusCode.NotFound, 'api.vault.notFound');
        const moduleAccount = toModuleAccount(account);
        const choices = [];
        for (const { module, access, hooks } of this.ctx.modules().accountHooks()) {
            if (!hooks.choices || !servesAccount(access, account.uses)) continue;
            try {
                choices.push({ module, choices: await hooks.choices(moduleAccount) });
            } catch (error) {
                this.logger.warn({ module: module.id, error: (error as Error).message }, 'A module’s choices for an account couldn’t be read.');
            }
        }
        return { account: this.vault.view(account), choices };
    }

    /** Finds the servers for an address. */
    public discover(input: VaultDiscover): Promise<VaultDiscovery> {
        this.logger.info({ domain: input.email.slice(input.email.lastIndexOf('@') + 1), ispdb: input.ispdb }, 'Finding the servers for an address.');
        return discover(input.email, { ispdb: input.ispdb }, this.ctx.discoverDeps ?? DISCOVER_DEPS);
    }

    /** Signs in to each server of the account as typed (the modules do, for their use), changing nothing. */
    public async try(given: VaultTry): Promise<VaultTryResult> {
        this.unlocked();
        const input = withKnownCarddav(given);
        this.checkServers(input);
        let password = input.password ?? null;
        let signIn: VaultAccount['signIn'] = 'password';
        if (input.id) {
            const saved = await this.vault.fields(input.id).catch((error: unknown) => this.rethrow(error));
            if (!saved) throw new AppError(StatusCode.NotFound, 'api.vault.notFound');
            signIn = saved.signIn.type;
            if (password === null && saved.signIn.type === 'password') password = saved.signIn.password;
        }
        if (signIn === 'password' && password === null) throw new AppError(StatusCode.BadRequest, 'api.vault.passwordMissing');
        const account: VaultAccount = {
            id: input.id ?? 'trying',
            name: input.name,
            email: input.email.toLowerCase(),
            fromName: input.fromName,
            user: input.user,
            provider: input.provider,
            servers: input.servers,
            uses: input.uses,
            signIn,
            needsReconnect: false
        };
        return this.tryAccount(account, signIn === 'password' ? password : null);
    }

    /** Adds an account: tried first, unless `force`. `id` null: the try failed, and nothing was saved. */
    public async add(given: VaultAccountInput): Promise<VaultSaved> {
        this.unlocked();
        const input = withKnownCarddav(given);
        if (!input.password) throw new AppError(StatusCode.BadRequest, 'api.vault.passwordMissing');
        const tried = input.force ? null : await this.try(input);
        if (tried && !tried.ok) return { id: null, tried };
        const id = await this.vault.add(fieldsOf(input, { type: 'password', password: input.password })).catch((error: unknown) => this.rethrow(error));
        return { id, tried };
    }

    /** Changes an account: tried first (with its new password, else its own), unless `force`. */
    public async change(id: string, given: VaultAccountInput): Promise<VaultSaved> {
        this.unlocked();
        const input = withKnownCarddav(given);
        const saved = await this.vault.fields(id).catch((error: unknown) => this.rethrow(error));
        if (!saved) throw new AppError(StatusCode.NotFound, 'api.vault.notFound');
        const tried = input.force ? null : await this.try({ ...input, id });
        if (tried && !tried.ok) return { id: null, tried };
        const signIn: AccountFields['signIn'] | undefined = input.password ? { type: 'password', password: input.password } : undefined;
        await this.vault.change(id, { ...fieldsOf(input, saved.signIn), ...(signIn ? { signIn } : {}) }).catch((error: unknown) => this.rethrow(error));
        return { id, tried };
    }

    /** Brings in the config file's accounts (those named, else all): each tried, saved when it works (or `force`). */
    public async import(input: VaultImport): Promise<VaultImported[]> {
        this.unlocked();
        const live = (await this.vault.all()).filter((account) => !account.deletedAt).map(toModuleAccount);
        const plans = importPlans(this.configEntries(), live).filter((plan) => !input.emails || input.emails.includes(plan.candidate.email));
        if (plans.length === 0) throw new AppError(StatusCode.NotFound, 'api.vault.nothingToImport');
        const out: VaultImported[] = [];
        for (const plan of plans) {
            if (!plan.fields) {
                out.push({ email: plan.candidate.email, id: null, tried: null, error: plan.error });
                continue;
            }
            const fields = plan.fields;
            const password = fields.signIn.type === 'password' ? fields.signIn.password : null;
            const tried = await this.tryAccount({ ...toModuleFields(fields), id: plan.id }, password);
            if (!tried.ok && !input.force) {
                out.push({ email: plan.candidate.email, id: null, tried, error: 'api.vault.tryFailed' });
                continue;
            }
            try {
                const id = await this.vault.add(fields, { id: plan.id });
                out.push({ email: plan.candidate.email, id, tried, error: null });
            } catch (error) {
                out.push({ email: plan.candidate.email, id: null, tried, error: error instanceof VaultError ? error.message : 'api.vault.importFailed' });
            }
        }
        this.logger.info({ imported: out.filter((item) => item.id).length, of: out.length }, 'The config file’s accounts were imported into the Vault.');
        return out;
    }

    /** Sets a module's choices for an account (Mail's watch, Calendar's calendars). */
    public async choose(id: string, input: VaultChoices): Promise<void> {
        const account = await this.vault.find(id);
        if (!account || account.deletedAt) throw new AppError(StatusCode.NotFound, 'api.vault.notFound');
        const found = this.ctx
            .modules()
            .accountHooks()
            .find((item) => item.module.id === input.module);
        if (!found?.hooks.choose) throw new AppError(StatusCode.NotFound, 'api.vault.moduleOff');
        if (!servesAccount(found.access, account.uses)) throw new AppError(StatusCode.BadRequest, 'api.vault.notForModule');
        await found.hooks.choose(toModuleAccount(account), input.values);
        this.logger.info({ account: id, module: input.module }, 'A module’s choices for an account were changed.');
        this.ctx.onChange();
    }

    public async delete(id: string): Promise<void> {
        await this.vault.delete(id).catch((error: unknown) => this.rethrow(error));
    }

    public async restore(id: string, version?: number): Promise<void> {
        await this.vault.restore(id, version).catch((error: unknown) => this.rethrow(error));
    }

    // The lock.

    public async unlock(passphrase: string): Promise<void> {
        await this.vault.unlock(passphrase).catch((error: unknown) => this.rethrow(error));
    }

    public lock(): void {
        try {
            this.vault.lock();
        } catch (error) {
            this.rethrow(error);
        }
    }

    /** Sets or changes the passphrase: 12 characters or more. */
    public async setPassphrase(passphrase: string, current?: string): Promise<void> {
        if ([...passphrase].length < PASSPHRASE_MIN) throw new AppError(StatusCode.BadRequest, 'api.vault.weakPassphrase', { params: { min: PASSPHRASE_MIN } });
        if (this.vault.hasPassphrase && !current) throw new AppError(StatusCode.BadRequest, 'api.vault.currentNeeded');
        await this.vault.setPassphrase(passphrase, current).catch((error: unknown) => this.rethrow(error));
    }

    public async removePassphrase(current: string): Promise<void> {
        await this.vault.removePassphrase(current).catch((error: unknown) => this.rethrow(error));
    }

    /** Empties the Vault for good. */
    public async reset(): Promise<number> {
        this.cancelWaiting();
        return this.vault.reset();
    }

    // Sign in with Google (docs/vault.md, Signing in with Google).

    /**
     * Starts Sign in with Google (a waiting one is cancelled), asking for `uses`, for the account named or a new one; opens
     * Google's page in Jarvis's browser when a module offers it. `opened` false: the screen opens `url`.
     */
    public async startGoogle(input: VaultGoogleStart): Promise<VaultSignInStarted> {
        this.unlocked();
        const google = this.vault.google();
        if (!google) throw new AppError(StatusCode.Conflict, 'api.vault.googleNotSetUp');
        const again = input.account ? await this.vault.find(input.account) : null;
        if (input.account && (!again || again.deletedAt)) throw new AppError(StatusCode.NotFound, 'api.vault.notFound');
        const scopes = [...new Set<VaultUse>([...input.uses, ...(again?.signIn.type === 'google' ? again.signIn.scopes : [])])].sort();
        this.cancelWaiting();

        const signIn: OAuthSignIn = await OAuthSignIn.start({
            consentUrl: (params) => google.consentUrl({ ...params, scopes, loginHint: again?.email ?? null }),
            exchange: async (code, verifier, redirectUri) => {
                let grant;
                try {
                    grant = await google.exchange(code, verifier, redirectUri);
                } catch (error) {
                    if (!(error instanceof GoogleError)) throw error;
                    this.logger.warn({ code: error.code, error: error.message }, 'Google’s code couldn’t be swapped for the tokens.');
                    throw new AppError(StatusCode.BadGateway, 'api.vault.googleExchangeFailed', { cause: error });
                }
                await this.vault.signedIn(grant, again?.id ?? null, input.uses).catch((error: unknown) => this.rethrow(error));
            },
            onEnd: (end) => {
                const ended = this.waiting?.signIn === signIn ? this.waiting : null;
                if (!ended) return;
                this.waiting = null;
                this.logger.info({ end }, `The Google sign-in ended: ${end}.`);
                void ended.window?.close().catch(() => undefined);
                this.ctx.onChange();
            },
            ...(this.ctx.signInTimeoutMs ? { timeoutMs: this.ctx.signInTimeoutMs } : {})
        });
        const waiting: Waiting = { signIn, account: again?.id ?? null, window: null };
        this.waiting = waiting;
        this.logger.info({ scopes, again: again?.id ?? null }, 'Sign in with Google started.');
        const open = this.ctx.modules().signInPage();
        if (open) {
            try {
                waiting.window = await open(signIn.url);
            } catch (error) {
                this.logger.warn({ error: (error as Error).message }, 'The sign-in page couldn’t be opened in Jarvis’s browser; the screen opens it.');
            }
        }
        if (this.waiting !== waiting) void waiting.window?.close().catch(() => undefined);
        this.ctx.onChange();
        return { signIn: signIn.id, url: signIn.url, opened: waiting.window !== null };
    }

    /** Finishes it with the address Google's page went to, pasted from another device. */
    public async finishGoogle(id: string, address: string): Promise<void> {
        await this.requireWaiting(id).signIn.finish(address);
    }

    public cancelGoogle(id: string): void {
        this.requireWaiting(id);
        this.cancelWaiting();
    }

    // Inside.

    /** Each running module whose use the account has tries it; a use whose module is off is said, not failed. */
    private async tryAccount(account: VaultAccount, password: string | null): Promise<VaultTryResult> {
        const hooks = this.ctx.modules().accountHooks();
        const signal = AbortSignal.timeout(TRY_MS);
        const checks: VaultCheck[] = [];
        const tried = new Set<string>();
        for (const use of account.uses) {
            const found = hooks.find((item) => item.hooks.try && item.access.uses.includes(use));
            if (!found?.hooks.try) {
                checks.push({ module: null, server: use, ok: true, key: 'system.vault.tryModuleOff', params: { use } });
                continue;
            }
            // A module of two of the account's uses tries it once.
            if (tried.has(found.module.id)) continue;
            tried.add(found.module.id);
            const secrets = this.vault.secretsFor(account, password, { name: found.module.name, vault: found.access });
            try {
                for (const check of await found.hooks.try(account, secrets, signal)) checks.push({ module: found.module, ...check });
            } catch (error) {
                const message = error instanceof VaultFailure || error instanceof Error ? error.message : String(error);
                checks.push({ module: found.module, server: use, ok: false, key: 'system.vault.tryError', params: { error: message } });
            }
        }
        const ok = checks.every((check) => check.ok);
        this.logger.info({ account: account.id, uses: account.uses, ok, failed: checks.filter((check) => !check.ok).map((check) => check.server) }, 'An account was tried.');
        return { ok, checks };
    }

    /** The accounts in the modules' sections, as the config file says now. */
    private configEntries() {
        const modules = this.ctx.modules();
        return configAccounts({ mail: modules.section('mail'), calendar: modules.section('calendar') });
    }

    /** Mail needs its IMAP and SMTP servers, Calendar its CalDAV address, Contacts its CardDAV address. */
    private checkServers(input: Pick<VaultAccountInput, 'uses' | 'servers'>): void {
        if (input.uses.includes('mail') && (!input.servers.imap || !input.servers.smtp)) throw new AppError(StatusCode.BadRequest, 'api.vault.noMailServers');
        if (input.uses.includes('calendar') && !input.servers.caldav) throw new AppError(StatusCode.BadRequest, 'api.vault.noCalendarServer');
        if (input.uses.includes('contacts') && !input.servers.carddav) throw new AppError(StatusCode.BadRequest, 'api.vault.noContactsServer');
    }

    private unlocked(): void {
        if (this.vault.locked) throw new AppError(StatusCode.Locked, 'api.vault.locked');
    }

    private requireWaiting(id: string): Waiting {
        const waiting = this.waiting;
        if (!waiting || waiting.signIn.id !== id || !waiting.signIn.waiting) throw new AppError(StatusCode.NotFound, 'api.vault.googleSignInExpired');
        return waiting;
    }

    private cancelWaiting(): void {
        this.waiting?.signIn.cancel();
    }

    /** The Vault's own failures as `AppError`s; anything else as it is. */
    private rethrow(error: unknown): never {
        if (error instanceof VaultError) throw new AppError(STATUS[error.leaf], error.message, { cause: error });
        throw error;
    }
}

const STATUS: Record<VaultError['leaf'], StatusCode> = {
    locked: StatusCode.Locked,
    wrongPassphrase: StatusCode.Forbidden,
    tooManyTries: StatusCode.TooManyRequests,
    noPassphrase: StatusCode.Conflict,
    notFound: StatusCode.NotFound,
    duplicateName: StatusCode.Conflict,
    duplicateEmail: StatusCode.Conflict
};

/** An account's fields from what was typed, with its sign-in. */
function fieldsOf(input: VaultAccountInput, signIn: AccountFields['signIn']): AccountFields {
    return {
        name: input.name,
        email: input.email.toLowerCase(),
        fromName: input.fromName || null,
        user: input.user || null,
        provider: input.provider,
        servers: input.servers,
        uses: [...new Set(input.uses)],
        signIn
    };
}

/** An account being imported, as the modules try it. */
function toModuleFields(fields: AccountFields): Omit<VaultAccount, 'id'> {
    return {
        name: fields.name,
        email: fields.email,
        fromName: fields.fromName,
        user: fields.user,
        provider: fields.provider,
        servers: fields.servers,
        uses: fields.uses,
        signIn: fields.signIn.type,
        needsReconnect: false
    };
}

/** Whether a module's hooks are for an account: one of its uses is one the module declares. */
function servesAccount(access: ModuleVaultAccess, uses: readonly VaultUse[]): boolean {
    return uses.some((use) => access.uses.includes(use));
}
