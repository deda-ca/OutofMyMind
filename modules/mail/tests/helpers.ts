import { VaultFailure, type ModuleLogger, type ModuleStore, type ModuleVault, type VaultAccount } from '@jarvis/module';

/** A logger that writes nothing. */
export function quietLogger(): ModuleLogger {
    const logger: ModuleLogger = { trace: () => {}, debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, child: () => logger };
    return logger;
}

/** A module store in memory, as the host's: copies in and out. */
export function memoryStore(): ModuleStore & { values: Map<string, unknown> } {
    const values = new Map<string, unknown>();
    return {
        values,
        get: async (key: string) => structuredClone(values.get(key)),
        set: async (key: string, value: unknown) => void values.set(key, structuredClone(value))
    };
}

/**
 * The host's Vault: its accounts (`accounts`), their passwords given only for their own servers' hosts (`passwords`, by
 * id), and Google tokens for `me-google`, stale until fetched again (`fresh`), as after Google expired one. `reconnect`:
 * Google refused its refresh token. `locked`: every secret fails, as the real one does.
 */
export function fakeVault(
    options: { stale?: boolean; reconnect?: boolean; accounts?: VaultAccount[]; passwords?: Record<string, string>; locked?: boolean } = {}
): ModuleVault & { asked: { scope: string; fresh: boolean }[]; hosts: string[]; state: { locked: boolean; accounts: VaultAccount[]; passwords: Record<string, string> } } {
    const asked: { scope: string; fresh: boolean }[] = [];
    const hosts: string[] = [];
    const state = { locked: options.locked ?? false, accounts: options.accounts ?? [], passwords: { ...options.passwords } };
    return {
        asked,
        hosts,
        state,
        accounts: async (use) => state.accounts.filter((account) => account.uses.includes(use)),
        locked: () => state.locked,
        password: async (id, host) => {
            hosts.push(host);
            if (state.locked) throw new VaultFailure('locked', 'The Vault is locked.');
            const account = state.accounts.find((item) => item.id === id);
            if (!account) throw new VaultFailure('notFound', `There is no account "${id}" in the Vault.`);
            if (![account.servers.imap?.host, account.servers.smtp?.host].includes(host)) throw new VaultFailure('badHost', `Not for ${host}.`);
            return state.passwords[id] ?? '';
        },
        token: async (id, scope, extra) => {
            asked.push({ scope, fresh: extra?.fresh ?? false });
            if (state.locked) throw new VaultFailure('locked', 'The Vault is locked.');
            if (id !== 'me-google') throw new VaultFailure('notFound', `There is no account "${id}" in the Vault.`);
            if (options.reconnect) throw new VaultFailure('reconnect', 'Google no longer accepts Jarvis’s access to me@example.com: sign in with Google again on System → Vault.');
            return options.stale && !extra?.fresh ? 'stale-token' : 'good-token';
        }
    };
}

/** One of the Vault's accounts, for mail on fake servers on 127.0.0.1. */
export function vaultAccount(id: string, email: string, imapPort: number, smtpPort: number, extra: Partial<VaultAccount> = {}): VaultAccount {
    return {
        id,
        name: id,
        email,
        fromName: null,
        user: null,
        provider: 'other',
        servers: { imap: { host: '127.0.0.1', port: imapPort, security: 'none' }, smtp: { host: '127.0.0.1', port: smtpPort, security: 'none' }, caldav: null, carddav: null },
        uses: ['mail'],
        signIn: 'password',
        needsReconnect: false,
        ...extra
    };
}
