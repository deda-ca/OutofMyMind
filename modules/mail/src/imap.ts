import { ImapFlow, type FetchMessageObject, type ImapFlowOptions, type ListResponse, type SearchObject } from 'imapflow';

import type { ModuleAccounts, ModuleLogger } from '@jarvis/module';

import { MailFailure, credentials, signInRefused, unreachable, usesToken } from './auth.ts';
import type { MailAccount } from './types.ts';

// A connection to an account's IMAP server (imapflow): signing in, folders by their SPECIAL-USE flags, searching,
// fetching (always BODY.PEEK: what Jarvis reads stays unread), flags, and APPEND. A tool opens one for its call and
// closes it; the watcher keeps its own (watch.ts).

/** How long connecting, and the server's silence, may last. */
export const TIMEOUT_MS = 30_000;
/** What of an email is fetched for a list: its headers and the start of its text. */
export const HEAD_BYTES = 16 * 1024;
/** What of an email is fetched to read it: past this, its later attachments aren't listed. */
export const SOURCE_BYTES = 5 * 1024 * 1024;

/** The folders the tools name by what they are for, never by their name (`[Gmail]/Sent Mail` and `Sent Items` are `sent`). */
export const ROLES = ['inbox', 'sent', 'drafts', 'archive', 'trash', 'junk', 'all'] as const;

export type Role = (typeof ROLES)[number];

/** The SPECIAL-USE flags of each role, the first found taken: Gmail has no \Archive, its All Mail is where archived mail is. */
const ROLE_FLAGS: Record<Role, string[]> = {
    inbox: ['\\Inbox'],
    sent: ['\\Sent'],
    drafts: ['\\Drafts'],
    archive: ['\\Archive', '\\All'],
    trash: ['\\Trash'],
    junk: ['\\Junk'],
    all: ['\\All']
};

/** Network failures: the server couldn't be reached, or stopped answering. */
const NETWORK_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'ETIMEOUT', 'NoConnection']);

export interface ImapDeps {
    accounts: ModuleAccounts;
    logger: ModuleLogger;
}

/** imapflow's options for the account: its server, how it is made safe, and its sign-in. */
function optionsFor(account: MailAccount, auth: Awaited<ReturnType<typeof credentials>>, extra: Partial<ImapFlowOptions>): ImapFlowOptions {
    const { host, port, security } = account.imap;
    return {
        host,
        port,
        secure: security === 'tls',
        // STARTTLS required when it is said (a server dropping it is refused), never on a server on this machine without TLS.
        doSTARTTLS: security === 'starttls' ? true : security === 'none' ? false : undefined,
        auth: 'pass' in auth ? { user: auth.user, pass: auth.pass } : { user: auth.user, accessToken: auth.accessToken },
        logger: false,
        clientInfo: { name: 'Jarvis' },
        connectionTimeout: TIMEOUT_MS,
        greetingTimeout: TIMEOUT_MS,
        socketTimeout: TIMEOUT_MS,
        ...extra
    };
}

/**
 * Connects and signs in. A connected account's token that is refused is fetched again once (docs/accounts.md, What a
 * module sees). Throws a `MailFailure` (or the host's `AccountFailure`), or the abort when `signal` was aborted.
 */
export async function connectImap(account: MailAccount, deps: ImapDeps, extra: Partial<ImapFlowOptions> = {}, signal?: AbortSignal): Promise<ImapFlow> {
    for (let attempt = 0; ; attempt++) {
        const auth = await credentials(account, deps.accounts, attempt > 0);
        signal?.throwIfAborted();
        const client = new ImapFlow(optionsFor(account, auth, extra));
        // An 'error' event without a listener would end the process.
        client.on('error', (error: Error) => deps.logger.debug({ account: account.id, reason: error.message }, 'IMAP connection error.'));
        const abort = () => client.close();
        signal?.addEventListener('abort', abort, { once: true });
        try {
            await client.connect();
            return client;
        } catch (error) {
            client.close();
            signal?.throwIfAborted();
            if ((error as { authenticationFailed?: boolean }).authenticationFailed && usesToken(account) && attempt === 0) continue;
            throw imapFailure(account, error);
        } finally {
            signal?.removeEventListener('abort', abort);
        }
    }
}

/** An IMAP error in words for the model. A failure already in words is kept. */
export function imapFailure(account: MailAccount, error: unknown): Error {
    if (error instanceof MailFailure || (error as Error)?.name === 'AccountFailure') return error as Error;
    const failure = error as { authenticationFailed?: boolean; responseText?: string; code?: string; message?: string };
    if (failure.authenticationFailed) return signInRefused(account, 'IMAP', failure.responseText);
    if ((failure.code && NETWORK_CODES.has(failure.code)) || /timeout|timed out|closed/i.test(failure.message ?? ''))
        return unreachable(account, 'IMAP', account.imap.host, failure.message || failure.code || 'no answer');
    // The server answered NO or BAD, or the connection broke: in words. Anything else is a bug, kept as it is.
    if (failure.responseText || failure.code || (error as { responseStatus?: string })?.responseStatus)
        return new MailFailure(`${account.id}’s IMAP server failed: ${failure.responseText || failure.message || failure.code}.`);
    return error as Error;
}

/**
 * Runs `fn` with a session on the account, then signs out. The reply's stop closes the connection. Errors become
 * `MailFailure`s (but the abort, which is thrown as it is).
 */
export async function withImap<T>(account: MailAccount, deps: ImapDeps, signal: AbortSignal, fn: (session: ImapSession) => Promise<T>): Promise<T> {
    const client = await connectImap(account, deps, { disableAutoIdle: true }, signal);
    const abort = () => client.close();
    signal.addEventListener('abort', abort, { once: true });
    try {
        return await fn(new ImapSession(account, client));
    } catch (error) {
        signal.throwIfAborted();
        throw imapFailure(account, error);
    } finally {
        signal.removeEventListener('abort', abort);
        await client.logout().catch(() => client.close());
    }
}

/** A folder found: its path, and what the ids call it (its role, else its path). */
export interface FolderRef {
    path: string;
    key: string;
}

/** One connection's work on an account. */
export class ImapSession {
    readonly account: MailAccount;
    readonly client: ImapFlow;
    private list: ListResponse[] | null = null;

    constructor(account: MailAccount, client: ImapFlow) {
        this.account = account;
        this.client = client;
    }

    /** Gmail: its own search (X-GM-RAW), and a copy in Sent kept by the server itself. */
    get gmail(): boolean {
        return this.client.capabilities.has('X-GM-EXT-1');
    }

    async folders(): Promise<ListResponse[]> {
        this.list ??= await this.client.list();
        return this.list;
    }

    /** The folder for a role (`sent`) or a name or path; null when there is none. */
    async resolve(folder: string): Promise<FolderRef | null> {
        const wanted = folder.trim();
        const lower = wanted.toLowerCase();
        if (lower === 'inbox') return { path: 'INBOX', key: 'inbox' };
        const list = await this.folders();
        if ((ROLES as readonly string[]).includes(lower)) {
            // The server's SPECIAL-USE flags first; a server without them, by the names imapflow knows (Sent, Sent Items…).
            for (const flag of ROLE_FLAGS[lower as Role]) {
                const found = list.find((item) => item.flags.has(flag)) ?? list.find((item) => item.specialUse === flag);
                if (found) return { path: found.path, key: lower };
            }
            return null;
        }
        const found = list.find((item) => item.path === wanted) ?? list.find((item) => item.path.toLowerCase() === lower) ?? list.find((item) => item.name.toLowerCase() === lower);
        if (!found) return null;
        // A folder with a role is named by it, however it was asked for, so its ids are the same.
        const role = ROLES.find((item) => found.flags.has(ROLE_FLAGS[item][0]!) || ROLE_FLAGS[item][0] === found.specialUse);
        return { path: found.path, key: found.path === 'INBOX' ? 'inbox' : (role ?? found.path) };
    }

    /** Opens a folder (read-only: nothing in it can change); its UIDVALIDITY. Throws a `MailFailure` when there is none. */
    async open(folder: string, readOnly: boolean): Promise<FolderRef & { uidValidity: string }> {
        const found = await this.resolve(folder);
        if (!found) {
            const names = (await this.folders()).map((item) => item.path).join(', ');
            throw new MailFailure(`${this.account.id} has no ${(ROLES as readonly string[]).includes(folder.toLowerCase()) ? `${folder} folder` : `folder "${folder}"`}. Its folders: ${names}.`);
        }
        const box = await this.client.mailboxOpen(found.path, { readOnly });
        return { ...found, uidValidity: String(box.uidValidity) };
    }

    /** The UIDs matching, in the open folder. */
    async search(query: SearchObject): Promise<number[]> {
        const found = await this.client.search(query, { uid: true });
        return found || [];
    }

    /** Each email's flags, date, size and the start of its source (its headers and first text). */
    async heads(uids: number[]): Promise<FetchMessageObject[]> {
        if (uids.length === 0) return [];
        const out: FetchMessageObject[] = [];
        for await (const message of this.client.fetch(uids.join(','), { uid: true, flags: true, internalDate: true, size: true, source: { maxLength: HEAD_BYTES } }, { uid: true })) out.push(message);
        return out;
    }

    /** An email's source (up to `SOURCE_BYTES`), flags and date; null when there is none of that UID. */
    async message(uid: number): Promise<FetchMessageObject | null> {
        const found = await this.client.fetchOne(String(uid), { uid: true, flags: true, internalDate: true, size: true, source: { maxLength: SOURCE_BYTES } }, { uid: true });
        return found && found.uid === uid && found.source ? found : null;
    }

    /** Marks emails read or unread, in the open folder. */
    async setRead(uids: number[], read: boolean): Promise<void> {
        if (read) await this.client.messageFlagsAdd(uids.join(','), ['\\Seen'], { uid: true });
        else await this.client.messageFlagsRemove(uids.join(','), ['\\Seen'], { uid: true });
    }

    /** Saves an email into a folder; its UID and the folder's UIDVALIDITY when the server says (UIDPLUS). */
    async append(path: string, source: Buffer, flags: string[]): Promise<{ uid?: number; uidValidity?: string }> {
        const result = await this.client.append(path, source, flags);
        if (!result) throw new MailFailure(`${this.account.id}’s server didn’t save it in ${path}.`);
        return { ...(result.uid ? { uid: result.uid } : {}), ...(result.uidValidity !== undefined ? { uidValidity: String(result.uidValidity) } : {}) };
    }

    /** Removes an email from the open folder (a draft that was sent). */
    async remove(uid: number): Promise<void> {
        await this.client.messageDelete(String(uid), { uid: true });
    }
}
