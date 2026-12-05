/**
 * The one-off conversion of Ledger DB step 6 (docs/ledger-db.md, Order of work): each memory's `history` array becomes
 * versions of the memory, each in a change of its own with who made it, when and what it did, and the field goes. Run by
 * hand, once, on the owner's file (`convert-memories.ts`), then deleted with that script: nothing at start knows the old
 * shape ("No migration code, unreleased").
 *
 * It works on a dump with history (`dump(file, { history: true })`) and gives one back, for `load` to write as a new file:
 *
 * - A version written by a change of the entry's own (the entry's time is the change's, within a few seconds) stays in
 *   that change, without the array; a memory query's change is renamed for what it did (`assistant.memory.setDeleted`...).
 * - A version that brought several entries at once (the move to the ledger at step 2 wrote each memory whole) is taken out
 *   of its change, and each of its entries becomes a change of its own right after it, at the entry's time, by the entry's
 *   who and conversation.
 * - A version that brought none (a memory said again, which only moved it to the top) stays, without the array.
 * - The memory collection's record says the new schema and version, so every memory is read at it.
 *
 * Every memory's versions are numbered again, in the file's order.
 */
import type { DumpBlock, HistoryDump } from '@jarvis/ledger-db';

const MEMORY = 'assistant.memory';
/** How far an entry's time may be from its change's and still be that change's (seconds). */
const SAME_TIME = 5;

/** A history entry as the memory record held it, before step 6 (dates as ISO strings). */
interface OldEntry {
    text: string;
    kind: string;
    topic: string;
    mode: string;
    agents: number[];
    until: string | null;
    enabled: boolean;
    at: string;
    action: 'created' | 'changed' | 'deleted' | 'restored';
    by: 'user' | 'jarvis';
    conversationId?: number;
    deleted: boolean;
}

type StoredMemory = Record<string, unknown> & { history?: OldEntry[] };
type DumpChange = HistoryDump['changes'][number];
type ChangeBody = { meta?: Record<string, unknown>; records: { c: number; i: number; v: number }[]; undoes?: number };

/** The memory query that does what an entry says was done. */
const ACTION_QUERY: Record<OldEntry['action'], string> = {
    created: 'assistant.memory.insertOne',
    changed: 'assistant.memory.replaceOne',
    deleted: 'assistant.memory.setDeleted',
    restored: 'assistant.memory.restoreOne'
};

export interface MemoryConversion {
    dump: HistoryDump;
    /** Memories converted. */
    memories: number;
    /** History entries now versions. */
    versions: number;
}

/**
 * The dump with every memory's history as versions. `schema`: the memory collection's record as the code now declares it
 * (its version and JSON Schema). Throws, changing nothing, for a file it can't convert whole: no memory collection, one
 * already converted, a memory deleted from the database, or a history that shrank.
 */
export function convertMemoryHistory(source: HistoryDump, options: { newId: () => number; schema: { version: number; schema: unknown } }): MemoryConversion {
    const dump = structuredClone(source);
    const numbers = new Set<number>();
    for (const change of dump.changes)
        for (const block of change.blocks)
            if (block.c === 0 && block.doc !== null && (block.doc as { name?: unknown }).name === MEMORY) {
                numbers.add(block.i);
                Object.assign(block.doc as object, { version: options.schema.version, schema: options.schema.schema });
            }
    if (numbers.size !== 1) throw new Error(`Expected one ${MEMORY} collection in the file, found ${numbers.size}.`);
    const n = [...numbers][0]!;

    // Each memory's versions, in the file's order.
    const places = new Map<number, { change: DumpChange; block: DumpBlock }[]>();
    for (const change of dump.changes)
        for (const block of change.blocks) {
            if (block.c !== n) continue;
            if (block.doc === null) throw new Error(`${MEMORY} ${block.i} version ${block.v} is deleted from the database: not something this conversion knows.`);
            places.set(block.i, [...(places.get(block.i) ?? []), { change, block }]);
        }

    // A version with no array was written by this code already (a start before the conversion): it is kept as it is.
    const old = (block: DumpBlock) => Array.isArray((block.doc as StoredMemory).history);
    if (places.size > 0 && ![...places.values()].some((list) => list.some(({ block }) => old(block)))) throw new Error(`No memory has a history array: is the file converted already?`);

    const replaced = new Map<DumpBlock, DumpBlock | null>();
    const renamed = new Map<DumpChange, string>();
    const after = new Map<DumpChange, DumpChange[]>();
    let versions = 0;
    for (const [id, list] of places) {
        let seen = 0;
        /** When the memory was deleted, as the entries go: a deleted memory changed again stays deleted since then. */
        let deletedAt: string | null = null;
        for (const { change, block } of list) {
            if (!old(block)) continue;
            const { history = [], ...record } = block.doc as StoredMemory;
            if (history.length < seen) throw new Error(`${MEMORY} ${id} version ${block.v} has a shorter history than the version before it.`);
            const fresh = history.slice(seen);
            seen = history.length;
            versions += fresh.length;
            const changeTime = source.base + change.a;
            const body = change.body as ChangeBody;
            if (fresh.length === 0 || (fresh.length === 1 && Math.abs(Date.parse(fresh[0]!.at) / 1000 - changeTime) <= SAME_TIME)) {
                deletedAt = (record.deletedAt as string | null | undefined) ?? null;
                // The version is the change's own: it stays, without the array.
                replaced.set(block, { ...block, doc: record });
                const action = body.meta?.action;
                if (fresh.length === 1 && typeof action === 'string' && action.startsWith(`${MEMORY}.`)) renamed.set(change, ACTION_QUERY[fresh[0]!.action]);
                continue;
            }
            // Several entries written at once: each a change of its own, right after this one, at its own time.
            replaced.set(block, null);
            const added = after.get(change) ?? [];
            fresh.forEach((entry, k) => {
                deletedAt = entry.deleted ? (deletedAt ?? entry.at) : null;
                const fields = { text: entry.text, kind: entry.kind, topic: entry.topic, mode: entry.mode, agents: entry.agents, until: entry.until, enabled: entry.enabled };
                const doc = k === fresh.length - 1 ? { ...record, ...fields } : { ...record, ...fields, deletedAt, updatedAt: entry.at };
                const meta = {
                    by: entry.by === 'jarvis' ? 'jarvis' : 'owner',
                    action: ACTION_QUERY[entry.action],
                    ...(entry.conversationId !== undefined ? { conversationId: entry.conversationId } : {})
                };
                added.push({ id: options.newId(), a: Math.round(Date.parse(entry.at) / 1000) - source.base, body: { meta, records: [] }, blocks: [{ c: n, i: id, v: 0, doc }] });
            });
            after.set(change, added);
            deletedAt = (record.deletedAt as string | null | undefined) ?? null;
        }
    }

    // The changes again, in order, each memory's versions numbered from 1.
    const undone = new Set(dump.changes.map((change) => (change.body as ChangeBody | null)?.undoes).filter((id) => id !== undefined));
    const changes: DumpChange[] = [];
    const counters = new Map<number, number>();
    const renumber = (change: DumpChange) => {
        for (const block of change.blocks) {
            if (block.c !== n) continue;
            block.v = (counters.get(block.i) ?? 0) + 1;
            counters.set(block.i, block.v);
        }
        (change.body as ChangeBody).records = change.blocks.map(({ c, i, v }) => ({ c, i, v }));
    };
    for (const change of dump.changes) {
        const touched = change.blocks.some((block) => block.c === n);
        if (touched) {
            change.blocks = change.blocks.map((block) => (replaced.has(block) ? replaced.get(block)! : block)).filter((block): block is DumpBlock => block !== null);
            const action = renamed.get(change);
            const body = change.body as ChangeBody;
            if (action && body.meta) body.meta = { ...body.meta, action };
            if (change.blocks.length === 0) {
                // It wrote memories only, and they are all changes of their own now.
                if (undone.has(change.id) || body.undoes !== undefined) throw new Error(`Change ${change.id} would be left empty, and an undo names it.`);
            } else {
                renumber(change);
                changes.push(change);
            }
        } else changes.push(change);
        for (const added of after.get(change) ?? []) {
            renumber(added);
            changes.push(added);
        }
    }
    dump.changes = changes;
    return { dump, memories: places.size, versions };
}
