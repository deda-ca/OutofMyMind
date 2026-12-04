import z from 'zod';

import type { ModuleStore } from '@jarvis/module';

// What Contacts keeps in Jarvis's database (`modules.value`, module `contacts`, docs/contacts.md, Data and undo): each change
// Jarvis made to an address book, with the card as it was before, so a wrong change or delete can be put back (by hand
// today; by an undo tool, or Ledger DB's general undo, later). The contacts themselves stay on their servers.

/** The changes kept. */
export const HISTORY_MAX = 200;

/** A change Jarvis made. */
export const HistoryEntrySchema = z.object({
    /** When (ISO). */
    at: z.string(),
    action: z.enum(['add', 'update', 'delete']),
    /** The address book, `<account>/<name>`. */
    book: z.string(),
    /** The contact's id as the tool had it. */
    id: z.string(),
    /** Its address on the server. */
    url: z.string(),
    conversationId: z.number().optional(),
    /** The card before the change (none for an add): putting it back undoes an update or a delete. */
    before: z.string().nullable(),
    /** The card's ETag after the change, when the server said: an undo checks nothing else changed it since. */
    etagAfter: z.string().nullable()
});

export type HistoryEntry = z.infer<typeof HistoryEntrySchema>;

export class ContactsStore {
    private readonly store: ModuleStore;

    constructor(store: ModuleStore) {
        this.store = store;
    }

    /** Keeps a change: the last 200. */
    public async keep(entry: HistoryEntry): Promise<void> {
        const list = [...(await this.history()), entry].slice(-HISTORY_MAX);
        await this.store.set('history', list);
    }

    /** The changes kept, oldest first. */
    public async history(): Promise<HistoryEntry[]> {
        const parsed = z.array(HistoryEntrySchema).safeParse((await this.store.get('history')) ?? []);
        return parsed.success ? parsed.data : [];
    }
}
