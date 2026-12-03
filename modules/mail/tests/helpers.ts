import { AccountFailure, type ModuleAccounts, type ModuleLogger, type ModuleStore } from '@jarvis/module';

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
 * The host's connected accounts, with one: `me-google`, whose token is stale until fetched again (`fresh`), as after
 * Google expired it. `reconnect`: Google refused its refresh token.
 */
export function fakeAccounts(options: { stale?: boolean; reconnect?: boolean } = {}): ModuleAccounts & { asked: { scope: string; fresh: boolean }[] } {
    const asked: { scope: string; fresh: boolean }[] = [];
    return {
        asked,
        get: async (id) => (id === 'me-google' ? { id, provider: 'google', email: 'me@example.com', scopes: ['mail'], needsReconnect: options.reconnect ?? false } : null),
        token: async (id, scope, extra) => {
            asked.push({ scope, fresh: extra?.fresh ?? false });
            if (id !== 'me-google') throw new AccountFailure('notFound', `There is no connected account "${id}".`);
            if (options.reconnect) throw new AccountFailure('reconnect', 'The Google account me@example.com needs connecting again (System → Accounts).');
            return options.stale && !extra?.fresh ? 'stale-token' : 'good-token';
        }
    };
}
