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
    /** A view's button made it (docs/a2ui.md, Its buttons): the view, so History says "(Meals)". */
    viewId?: number;
}

/**
 * Who is making changes, and why: the query names the action unless the author does (a view's button: `view.addRecord`,
 * whatever query writes it).
 */
export type ChangeAuthor = Omit<ChangeMeta, 'action'> & { action?: string };

/** Who is making changes, and the changes made so far in this context that can be undone (a request's, for its `Jarvis-Change` header). */
interface ChangeContext {
    author: ChangeAuthor;
    made: number[];
}

const context = new AsyncLocalStorage<ChangeContext>();

/**
 * Runs `work` with every change it makes, and every change made by what it starts, carrying `author`: the authed router
 * sets the owner, the tool loop Jarvis. A query doesn't take who made it; it reads it from here. `made`, when given, is
 * filled with the ids of the changes made in it that can be undone (docs/undo.md, After a change on a screen); by
 * default the list of the context it runs in, so a model that sets who makes its changes still adds to the request's.
 */
export function changesBy<T>(author: ChangeAuthor, work: () => T, made: number[] = context.getStore()?.made ?? []): T {
    return context.run({ author, made }, work);
}

/** Who is making changes now: the server, when nothing set it. */
export function changeAuthor(): ChangeAuthor {
    return context.getStore()?.author ?? { by: 'system' };
}

/** A change that can be undone was made: noted in the context it was made in. */
export function noteChange(id: number): void {
    context.getStore()?.made.push(id);
}
