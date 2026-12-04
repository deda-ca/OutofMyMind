import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Who made a change to the database, and why (docs/database.md, Who made a change): kept with every change, so its
 * history reads "you marked 'Buy milk' done" and "undo" can pass over the server's own changes.
 *
 * - `owner`: you, through the API (a screen, or your voice through one).
 * - `jarvis`: a tool Jarvis called, with the conversation it was in.
 * - `system`: the server itself (a timer firing, an engine starting, a session expiring).
 */
export type ChangeBy = 'owner' | 'jarvis' | 'system';

export interface ChangeMeta {
    by: ChangeBy;
    /** The query that made it: `assistant.todo.replaceMany`. */
    action: string;
    conversationId?: number;
}

export type ChangeAuthor = Omit<ChangeMeta, 'action'>;

const context = new AsyncLocalStorage<ChangeAuthor>();

/**
 * Runs `work` with every change it makes, and every change made by what it starts, carrying `author`: the authed router
 * sets the owner, the tool loop Jarvis. A query doesn't take who made it; it reads it from here.
 */
export function changesBy<T>(author: ChangeAuthor, work: () => T): T {
    return context.run(author, work);
}

/** Who is making changes now: the server, when nothing set it. */
export function changeAuthor(): ChangeAuthor {
    return context.getStore() ?? { by: 'system' };
}
