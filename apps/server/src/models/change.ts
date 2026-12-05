import { LedgerError, type ChangeInfo, type ChangeEvent } from '@jarvis/ledger-db';
import type { Mask } from '@jarvis/ledger-viewer';
import { TODO_DEFAULT_STAGES } from '@jarvis/shared';

import { CHILD_COLLECTIONS, DELETED_FIELD, KEPT_COLLECTIONS, QUIET_FIELDS, SYSTEM_COLLECTION, isKept, isUserCollection, namingOf, togglesOf, undoableByLatest, type Database } from '../db/index.ts';
import { Todos } from '../db/collections.ts';
import { AppError, StatusCode, type Logger } from '../utility/index.ts';
import {
    CHANGE_NOUNS,
    type ChangeByName,
    type ChangeDetail,
    type ChangeLine,
    type ChangeListQuery,
    type ChangeListView,
    type ChangeApp,
    type ChangeNoun,
    type ChangeRecordView,
    type ChangeSummary,
    type ChangeVerb,
    type Id
} from '../types/index.ts';

/** What the change model receives. */
export interface ChangeContext {
    logger: Logger;
    db: Database;
    /** The secret fields, left out of a change's detail (the ledger viewer's mask). None: nothing masked. */
    mask?: Mask;
    /**
     * A change was written: its records' collections, and whether it is one no model made (an undo, a redo, a version
     * put back), after which the screens showing those records read them again.
     */
    onChange?: (change: { id: Id; collections: string[]; followed: boolean }) => void;
}

/** The most changes looked at for one page, one "undo" or one "redo": past it, the page ends with its cursor. */
const SCAN_MAX = 2000;
/** How many changes are read from the ledger at a time while scanning. */
const SCAN_PAGE = 100;
/** The most records a change's detail shows. */
const DETAIL_MAX = 100;
/** A title longer than this is cut, with an ellipsis. */
const TITLE_MAX = 80;
/** How deep an undo of an undo of… is followed. */
const DEPTH_MAX = 50;
/** How many later versions of a record are looked at for the undo of a change. */
const UNDONE_SCAN = 50;
/** What a masked value shows. */
const MASKED = '•••';

/** The undo actions' meta, so a change can be told to be one no model made. */
const FOLLOWED_ACTIONS: ReadonlySet<string> = new Set(['system.change.undo', 'system.change.revert']);

/** English for the tools' answers (the screens say the same through `t()`, from the same `ChangeLine`). */
const VERB_TEXT: Record<ChangeVerb, string> = {
    added: 'added',
    deleted: 'deleted',
    changed: 'changed',
    restored: 'restored',
    ticked: 'ticked',
    unticked: 'unticked',
    turnedOn: 'turned on',
    turnedOff: 'turned off',
    pinned: 'pinned',
    unpinned: 'unpinned',
    purged: 'purged',
    renamed: 'renamed',
    moved: 'moved',
    reordered: 'reordered'
};
const NOUN_TEXT: Record<ChangeNoun, [string, string]> = {
    todo: ['to-do', 'to-dos'],
    todoList: ['to-do list', 'to-do lists'],
    schedule: ['schedule', 'schedules'],
    memory: ['memory', 'memories'],
    agent: ['agent', 'agents'],
    skill: ['skill', 'skills'],
    person: ['person', 'people'],
    voiceClip: ['voice clip', 'voice clips'],
    preset: ['model preset', 'model presets'],
    tool: ['tool', 'tools'],
    script: ['script', 'scripts'],
    rule: ['rule', 'rules'],
    folder: ['folder', 'folders'],
    conversation: ['conversation', 'conversations'],
    message: ['message', 'messages'],
    transcript: ['transcript', 'transcripts'],
    reading: ['text', 'texts'],
    setting: ['setting', 'settings'],
    engine: ['engine', 'engines'],
    plugin: ['plugin', 'plugins'],
    record: ['record', 'records'],
    collection: ['collection', 'collections'],
    view: ['view', 'views'],
    file: ['file', 'files']
};

/** A change to the workspace's files seen outside Jarvis (docs/ledger-db.md, When a version is made): its action. */
const OUTSIDE_ACTION = 'workspace.outside';
/** A delete that moved a workspace file to the trash (docs/workspace.md, Trash): its action. */
const TRASH_ACTION = 'workspace.trash';

/** Who made a change, from its meta: the server when it says nothing. */
function byOf(change: ChangeInfo): ChangeByName {
    const by = change.meta?.by;
    return by === 'owner' || by === 'jarvis' ? by : 'system';
}

/** A record's title as the screens show it: one line, cut. */
function titleText(text: unknown): string {
    const line = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
    return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line;
}

/** Whether two values are the same, as JSON. */
function same(a: unknown, b: unknown): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}

function isObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
}

/** The fields of a record that changed, quiet ones (`updatedAt`, and the collection's own) left out. */
function changedFields(collection: string, before: unknown, after: unknown): string[] {
    if (!isObject(before) || !isObject(after)) return [];
    const quiet = namingOf(collection)?.quiet ?? [];
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    return [...keys].filter((key) => !QUIET_FIELDS.has(key) && !quiet.includes(key) && !same(before[key], after[key])).sort();
}

/** What happened to one record, from the version before and the one written. */
export function verbOf(collection: string, version: number, before: unknown, after: unknown): { verb: ChangeVerb; fields: string[] } {
    if (after === null || after === undefined) return { verb: 'deleted', fields: [] };
    if (before === null || before === undefined) return { verb: version > 1 ? 'restored' : 'added', fields: [] };
    // A collection's own record (docs/records.md, Naming for Undo): its name, its fields, or its words changed.
    if (collection === SYSTEM_COLLECTION && isObject(before) && isObject(after)) {
        const fields = [...(before.name !== after.name ? ['name'] : []), ...(!same(before.schema, after.schema) ? ['fields'] : []), ...(!same(before.info, after.info) ? ['words'] : [])];
        return { verb: 'changed', fields };
    }
    const fields = changedFields(collection, before, after);
    // A field whose change alone is a rename (a file's path, its content the same).
    const renamed = namingOf(collection)?.renamed;
    if (renamed && fields.length === 1 && fields[0] === renamed && isObject(before) && isObject(after) && same({ ...before, [renamed]: null }, { ...after, [renamed]: null }))
        return { verb: 'renamed', fields };
    if (isObject(before) && isObject(after) && fields.includes(DELETED_FIELD)) {
        if (before[DELETED_FIELD] === null && after[DELETED_FIELD] !== null) return { verb: 'deleted', fields };
        if (before[DELETED_FIELD] !== null && after[DELETED_FIELD] === null) return { verb: 'restored', fields };
    }
    if (!isObject(after)) return { verb: 'changed', fields };
    // A collection's own toggle reads as its verb whatever came with it (a to-do ticked unpins it); a common one (on or
    // off, pinned) only when nothing but times changed with it.
    const own = namingOf(collection)?.toggles ?? {};
    const alone = fields.filter((field) => !field.endsWith('At'));
    const field = fields.find((name) => own[name] && typeof after[name] === 'boolean') ?? (alone.length === 1 && typeof after[alone[0]!] === 'boolean' ? alone[0] : undefined);
    const toggle = field === undefined ? undefined : togglesOf(collection)[field];
    if (field !== undefined && toggle) return { verb: after[field] ? toggle[0] : toggle[1], fields };
    return { verb: namingOf(collection)?.verbs?.(fields) ?? 'changed', fields };
}

/** A collection's noun, and its own words for it (a `user.*` collection's); `record` for one with none. */
function nounOf(collection: string): { noun: ChangeNoun; nounText?: [string, string] } {
    const naming = namingOf(collection);
    return { noun: naming?.noun ?? 'record', ...(naming?.nounText ? { nounText: naming.nounText } : {}) };
}

/**
 * The record a change reads as: a collection's own record first (the collection deleted, then its records), a parent
 * before its children (the list before its to-dos), then in the order written.
 */
function primaryFirst<R extends { collection: string }>(records: R[]): R[] {
    const rank = (collection: string) => (collection === SYSTEM_COLLECTION ? 0 : CHILD_COLLECTIONS.has(collection) ? 2 : 1);
    return [...records].sort((a, b) => rank(a.collection) - rank(b.collection));
}

/** How many of each noun, the first record left out. */
function moreOf(records: { collection: string }[]): { noun: ChangeNoun; nounText?: [string, string]; count: number }[] {
    const counts = new Map<string, { noun: ChangeNoun; nounText?: [string, string]; count: number }>();
    for (const record of records) {
        const noun = nounOf(record.collection);
        const key = `${noun.noun}:${noun.nounText?.[0] ?? ''}`;
        const known = counts.get(key);
        if (known) known.count++;
        else counts.set(key, { ...noun, count: 1 });
    }
    return [...counts.values()];
}

/** The kind the screen gives a selected record (`todo`, or `user.meal` for a record of one), or a collection's name, as a collection. */
export function collectionOfKind(kind: string): string | null {
    if (isUserCollection(kind)) return /^user\.[a-z][a-zA-Z0-9]{0,39}$/.test(kind) ? kind : null;
    if (KEPT_COLLECTIONS.has(kind)) return kind;
    if (!(CHANGE_NOUNS as readonly string[]).includes(kind)) return null;
    for (const name of KEPT_COLLECTIONS) if (namingOf(name)?.noun === kind) return name;
    return null;
}

/**
 * Undo (docs/undo.md): the changes the database keeps, named for a person ("Jarvis deleted the list 'Groceries' and 12
 * to-dos"), and taken back whole, or redone, or one record put back to a version. The rules: "undo" with nothing named is
 * the latest change by you or Jarvis in this conversation, then anywhere, passing over the server's and those made only
 * of conversation records; refused when a record has changed since, naming the later change; never asks, since it can be
 * redone. The server's changes are listed, never undone.
 */
export class ChangeModel {
    private readonly logger: Logger;
    private readonly db: Database;
    private readonly mask: Mask | null;
    private readonly onChange: NonNullable<ChangeContext['onChange']>;
    /** The records of each change being written, told once it is (`watch` calls once per record). */
    private readonly pending = new Map<Id, Set<string>>();

    constructor(ctx: ChangeContext) {
        this.logger = ctx.logger;
        this.db = ctx.db;
        this.mask = ctx.mask ?? null;
        this.onChange = ctx.onChange ?? (() => undefined);
        // Each change is told to the screens: History reloads, and after an undo, the screens showing its records.
        this.db.change.watch((event) => this.heard(event));
    }

    public start(): void {
        this.logger.debug('Change model started.');
    }

    /** A page of changes, newest first, by who, the app, a collection or one record, and a time. */
    public async list(query: ChangeListQuery): Promise<ChangeListView> {
        const by = query.by && query.by.length ? new Set(query.by) : null;
        const app = query.app ?? null;
        const found: ChangeInfo[] = [];
        let cursor = query.before;
        let scanned = 0;
        let end = false;
        while (found.length < query.limit && scanned < SCAN_MAX) {
            const page = await this.db.change.list({
                ...(query.collection ? { collection: query.collection } : {}),
                ...(query.id !== undefined && query.collection ? { id: query.id } : {}),
                ...(query.since ? { since: new Date(query.since) } : {}),
                ...(query.until ? { until: new Date(query.until) } : {}),
                ...(cursor !== undefined ? { before: cursor } : {}),
                limit: SCAN_PAGE
            });
            let full = false;
            for (const change of page) {
                scanned++;
                cursor = change.id;
                if (by && !by.has(byOf(change))) continue;
                if (app && !(await this.inApp(change, app))) continue;
                found.push(change);
                full = found.length === query.limit;
                if (full) break;
            }
            if (!full && page.length < SCAN_PAGE) {
                end = true;
                break;
            }
        }
        // One record's history: the version each change wrote of it, for Restore.
        const record = query.collection && query.id !== undefined ? { collection: query.collection, id: query.id } : null;
        const changes = await Promise.all(
            found.map(async (change) => {
                const summary = await this.summary(change);
                const wrote = record && change.records.find((item) => item.collection === record.collection && item.id === record.id);
                return wrote ? { ...summary, version: wrote.v } : summary;
            })
        );
        return { changes, next: end ? null : (cursor ?? null) };
    }

    /** One change, with each record before and after. `404 api.change.notFound`. */
    public async get(id: Id): Promise<ChangeDetail> {
        const change = await this.require(id);
        const summary = await this.summary(change);
        const records = primaryFirst(change.records.filter((record) => namingOf(record.collection)));
        const items: ChangeRecordView[] = [];
        for (const record of records.slice(0, DETAIL_MAX)) {
            const naming = namingOf(record.collection)!;
            const { before, after } = await this.versionsOf(record);
            const { verb, fields } = verbOf(record.collection, record.v, before, after);
            items.push({
                collection: record.collection,
                id: record.id,
                noun: naming.noun,
                app: naming.app,
                title: this.titleOf(record.collection, after ?? before),
                verb,
                version: record.v,
                fields,
                before: this.masked(record.collection, before ?? null),
                after: this.masked(record.collection, after ?? null)
            });
        }
        return { ...summary, items, truncated: records.length > DETAIL_MAX };
    }

    /**
     * Takes a change back, whole (an undo's: a redo). Refused: `404 api.change.notFound`; `409 api.change.notUndoable`
     * for the server's, or nothing that keeps its history; `410 api.change.purged`; `409 api.change.undone` when it is
     * undone already; `409 api.change.changedSince` with the later change (`data.later`) when a record has changed since.
     */
    public async undo(id: Id): Promise<ChangeSummary> {
        const change = await this.require(id);
        if (change.purged?.length) throw new AppError(StatusCode.Gone, 'api.change.purged');
        if (byOf(change) === 'system') throw new AppError(StatusCode.Conflict, 'api.change.notUndoable');
        if (!change.records.some((record) => isKept(record.collection))) throw new AppError(StatusCode.Conflict, 'api.change.notUndoable');
        if (await this.undoneBy(change)) throw new AppError(StatusCode.Conflict, 'api.change.undone');
        let undo: ChangeInfo;
        try {
            undo = await this.db.change.undo(id);
        } catch (error) {
            throw await this.refusal(change, error);
        }
        const summary = await this.summary(undo);
        this.logger.info({ change: id, undo: undo.id, by: summary.by }, summary.line.undo === 'redid' ? 'A change was redone.' : 'A change was undone.');
        return summary;
    }

    /**
     * "Undo" with no change named (docs/undo.md, The rules): the latest by you or Jarvis, passing over the server's and
     * those made only of conversation records; in a conversation, its latest first. With a record (the screen's
     * selection), the latest change to it. `404 api.change.nothingToUndo` when there is none.
     */
    public async undoLatest(options: { conversationId?: Id; record?: { collection: string; id: Id } } = {}): Promise<ChangeSummary> {
        const { conversationId, record } = options;
        const test = (meta: Record<string, unknown> | undefined, records: { collection: string; id: number }[], conversation?: Id): boolean => {
            if (meta?.by !== 'owner' && meta?.by !== 'jarvis') return false;
            if (conversation !== undefined && meta.conversationId !== conversation) return false;
            if (record) return records.some((item) => item.collection === record.collection && item.id === record.id);
            return undoableByLatest(records.map((item) => item.collection));
        };
        const latest =
            (conversationId !== undefined ? await this.db.change.latestUndoable((meta, records) => test(meta, records, conversationId)) : null) ??
            (await this.db.change.latestUndoable((meta, records) => test(meta, records)));
        if (!latest) throw new AppError(StatusCode.NotFound, 'api.change.nothingToUndo');
        return this.undo(latest.id);
    }

    /** "Redo" with nothing named: the latest undo still in effect in this conversation, then anywhere. `404 api.change.nothingToRedo`. */
    public async redoLatest(conversationId?: Id): Promise<ChangeSummary> {
        let anywhere: ChangeInfo | null = null;
        let cursor: Id | undefined;
        for (let scanned = 0; scanned < SCAN_MAX;) {
            const page = await this.db.change.list({ ...(cursor !== undefined ? { before: cursor } : {}), limit: SCAN_PAGE });
            for (const change of page) {
                scanned++;
                cursor = change.id;
                if (change.undoes === undefined || byOf(change) === 'system') continue;
                if ((await this.depth(change)) % 2 === 0 || (await this.undoneBy(change))) continue;
                if (conversationId === undefined || change.meta?.conversationId === conversationId) return this.undo(change.id);
                anywhere ??= change;
            }
            if (page.length < SCAN_PAGE) break;
        }
        if (!anywhere) throw new AppError(StatusCode.NotFound, 'api.change.nothingToRedo');
        return this.undo(anywhere.id);
    }

    /**
     * Puts one record back as it was at a version (the ledger's `revert`): written as its newest, so it is undone like any
     * change. `404 api.change.notFound` for no such record or version; `409 api.change.alreadyThat` when it is so now.
     */
    public async revert(collection: string, id: Id, version: number): Promise<ChangeSummary> {
        if (!isKept(collection) || collection === SYSTEM_COLLECTION || !namingOf(collection)) throw new AppError(StatusCode.NotFound, 'api.change.notFound');
        const versions = await this.db.change.versions(collection, id);
        if (!versions.some((entry) => entry.v === version)) throw new AppError(StatusCode.NotFound, 'api.change.notFound');
        const now = versions.at(-1)!;
        if (now.v === version || same(await this.db.change.version(collection, id, now.v), await this.db.change.version(collection, id, version)))
            throw new AppError(StatusCode.Conflict, 'api.change.alreadyThat');
        const change = await this.db.change.revert(collection, id, version);
        if (!change) throw new AppError(StatusCode.Conflict, 'api.change.alreadyThat');
        this.logger.info({ collection, id, version, change: change.id }, 'A record was put back to a version.');
        return this.summary(change);
    }

    /** A record's versions, oldest first, with when each was written (the History tools' `revert` at a time). */
    public async versions(collection: string, id: Id): Promise<{ v: number; at: Date | null }[]> {
        return (await this.db.change.versions(collection, id)).map((entry) => ({ v: entry.v, at: entry.at }));
    }

    /** A record's collection from the kind the screen gives it (`todo`), or its own name; null when none keeps its history. */
    public collectionOf(kind: string): string | null {
        return collectionOfKind(kind);
    }

    /** A change as the History screen lists it. */
    public async summary(change: ChangeInfo): Promise<ChangeSummary> {
        const by = byOf(change);
        const purge = !!change.purged?.length;
        const undoneBy = purge ? null : await this.undoneBy(change);
        const kept = change.records.some((record) => isKept(record.collection));
        const line = await this.describe(change);
        const conversationId = change.meta?.conversationId;
        const viewId = change.meta?.viewId;
        const via = typeof viewId === 'number' ? { view: viewId, name: await this.viewName(viewId) } : null;
        const primary = primaryFirst(purge ? change.purged! : change.records.filter((record) => namingOf(record.collection)))[0];
        return {
            id: change.id,
            at: change.at,
            by,
            ...(typeof conversationId === 'number' ? { conversationId } : {}),
            ...(via ? { via } : {}),
            line,
            records: purge ? change.purged!.length : change.records.length,
            app: primary ? (namingOf(primary.collection)?.app ?? null) : null,
            ...(change.undoes !== undefined ? { undoes: change.undoes } : {}),
            ...(undoneBy ? { undoneBy: { id: undoneBy.id, at: undoneBy.at, by: byOf(undoneBy) } } : {}),
            undoable: by !== 'system' && !purge && kept && !undoneBy,
            purge,
            ...(change.meta?.action === OUTSIDE_ACTION ? { outside: true as const } : {}),
            ...(change.meta?.action === TRASH_ACTION ? { trashed: true as const } : {})
        };
    }

    /**
     * What a change did, as words are made from it (docs/undo.md, What a change is called): its first record (a parent
     * before its children) with its verb, from its versions, and how many more. An undo reads as the change it took
     * back ("undid"), a redo as the change it brought back ("redid").
     */
    public async describe(change: ChangeInfo): Promise<ChangeLine> {
        if (change.undoes !== undefined) {
            let root = change;
            let depth = 0;
            while (root.undoes !== undefined && depth < DEPTH_MAX) {
                const before = await this.db.change.findOne(root.undoes);
                if (!before) break;
                root = before;
                depth++;
            }
            if (root !== change) return { ...(await this.describe(root)), undo: depth % 2 === 1 ? 'undid' : 'redid' };
        }
        if (change.purged?.length) {
            const [first, ...rest] = primaryFirst(change.purged);
            return { verb: 'purged', ...nounOf(first!.collection), title: '', fields: [], more: moreOf(rest) };
        }
        const named = primaryFirst(change.records.filter((record) => namingOf(record.collection)));
        const [first, ...rest] = named;
        if (!first)
            return {
                verb: 'changed',
                noun: 'record',
                title: change.records[0]?.collection ?? '',
                fields: [],
                more: change.records.length > 1 ? [{ noun: 'record', count: change.records.length - 1 }] : []
            };
        const { before, after } = await this.versionsOf(first);
        const { verb, fields } = verbOf(first.collection, first.v, before, after);
        const to = verb === 'moved' ? await this.placeOf(first.collection, after, fields) : null;
        return { verb, ...nounOf(first.collection), title: this.titleOf(first.collection, after ?? before), fields, more: moreOf(rest), ...(to ? { to } : {}) };
    }

    /** A change in English, for the model: "Jarvis ticked the to-do 'Buy milk' (change 123)". The screens say it through `t()`. */
    public sentence(summary: ChangeSummary): string {
        const line = summary.line;
        const who = summary.by === 'owner' ? 'The user' : summary.by === 'jarvis' ? 'Jarvis' : 'The server';
        const nouns = (item: { noun: ChangeNoun; nounText?: [string, string] }): [string, string] => item.nounText ?? NOUN_TEXT[item.noun];
        const noun = nouns(line)[0];
        const what =
            line.verb === 'purged'
                ? `purged ${summary.records} ${nouns(line)[summary.records === 1 ? 0 : 1]}`
                : `${VERB_TEXT[line.verb]} the ${noun}${line.title ? ` "${line.title}"` : ''}${line.to ? ` to ${line.to}` : ''}`;
        const fields = line.verb === 'changed' && line.fields.length ? ` (${line.fields.join(', ')})` : '';
        const more = line.verb === 'purged' || !line.more.length ? '' : ` and ${line.more.map((item) => `${item.count} ${nouns(item)[item.count === 1 ? 0 : 1]}`).join(', ')}`;
        const undo = line.undo === 'undid' ? 'undid: ' : line.undo === 'redid' ? 'redid: ' : '';
        const undone = summary.undoneBy ? ` [undone by change ${summary.undoneBy.id}]` : '';
        const via = summary.via ? ` (${summary.via.name || `view ${summary.via.view}`})` : '';
        const outside = summary.outside ? ', outside Jarvis' : '';
        const trashed = summary.trashed ? ' (in the trash)' : '';
        return `${who} ${undo}${what}${fields}${more}${via}${outside}${trashed}, ${summary.at.toISOString()} (change ${summary.id})${undone}`;
    }

    // Internals.

    private async require(id: Id): Promise<ChangeInfo> {
        const change = await this.db.change.findOne(id);
        if (!change) throw new AppError(StatusCode.NotFound, 'api.change.notFound');
        return change;
    }

    /**
     * Whether a change wrote, or forgot, a record of the app's. A collection's own record is Records' only when it is a
     * `user.*` collection's: the ledger's records of Jarvis's own collections (set at open, by the server) are no app's.
     */
    private async inApp(change: ChangeInfo, app: ChangeApp): Promise<boolean> {
        for (const record of [...change.records, ...(change.purged ?? [])]) {
            if (namingOf(record.collection)?.app !== app) continue;
            if (record.collection !== SYSTEM_COLLECTION) return true;
            const { before, after } = 'v' in record ? await this.versionsOf(record as { collection: string; id: number; v: number }) : { before: null, after: null };
            const names = [before, after].map((version) => (isObject(version) ? version.name : undefined));
            if (names.some((name) => typeof name === 'string' && isUserCollection(name)) || !('v' in record)) return true;
        }
        return false;
    }

    /** A record's version before a change and the one it wrote: `null` for none, or a delete. */
    private async versionsOf(record: { collection: string; id: Id; v: number }): Promise<{ before: unknown; after: unknown }> {
        const after = (await this.db.change.version(record.collection, record.id, record.v)) ?? null;
        const before = record.v > 1 ? ((await this.db.change.version(record.collection, record.id, record.v - 1)) ?? null) : null;
        return { before, after };
    }

    /**
     * Where a record moved, by name (docs/todos.md, Stages): a to-do into a stage, the stage's name as it is now; out of
     * its stage, or to another list or heading, "List › Heading". null when it can't be named (the list is gone).
     */
    private async placeOf(collection: string, after: unknown, fields: readonly string[]): Promise<string | null> {
        if (collection !== Todos.name || !isObject(after)) return null;
        try {
            if (fields.includes('stage') && typeof after.stage === 'string') {
                const stored = (await this.db.settings.findAll()).sections.todo?.stages;
                const stages = Array.isArray(stored) ? (stored as { id?: unknown; name?: unknown }[]) : TODO_DEFAULT_STAGES;
                const stage = stages.find((item) => item.id === after.stage);
                return typeof stage?.name === 'string' ? stage.name : after.stage;
            }
            const list = typeof after.listId === 'number' ? await this.db.assistant.todoList.findOne(after.listId) : null;
            if (!list) return null;
            const heading = list.headings.find((item) => item._id === after.headingId);
            return heading ? `${list.name} › ${heading.name}` : list.name;
        } catch {
            return null;
        }
    }

    /** A view's name now, or its last when it was deleted since: what History says a view's button change came from. */
    private async viewName(id: Id): Promise<string> {
        const view = await this.db.assistant.view.findOne(id);
        if (view) return view.name;
        for (const entry of (await this.db.change.versions('assistant.view', id)).reverse()) {
            const version = await this.db.change.version('assistant.view', id, entry.v);
            if (isObject(version) && typeof version.name === 'string') return version.name;
        }
        return '';
    }

    private titleOf(collection: string, record: unknown): string {
        const naming = namingOf(collection);
        if (!naming || record === null || record === undefined) return '';
        try {
            return titleText(naming.title(record));
        } catch {
            return '';
        }
    }

    /**
     * The undo that took this change back and is still in effect, if any: among the later versions of its first record
     * that keeps its history (at most `UNDONE_SCAN`), one written by a change that `undoes` it, and isn't undone itself.
     * Not always the very next version: "undo both" undoes a later change first.
     */
    private async undoneBy(change: ChangeInfo, depth = 0): Promise<ChangeInfo | null> {
        if (depth > DEPTH_MAX) return null;
        const record = change.records.find((item) => isKept(item.collection));
        if (!record) return null;
        const later = (await this.db.change.versions(record.collection, record.id)).filter((entry) => entry.v > record.v && entry.change).slice(0, UNDONE_SCAN);
        for (const id of new Set(later.map((entry) => entry.change))) {
            const undo = await this.db.change.findOne(id);
            if (undo?.undoes === change.id && !(await this.undoneBy(undo, depth + 1))) return undo;
        }
        return null;
    }

    /** How many undos deep a change is: 0 a change, 1 an undo, 2 a redo… */
    private async depth(change: ChangeInfo): Promise<number> {
        let depth = 0;
        for (let undoes = change.undoes; undoes !== undefined && depth < DEPTH_MAX; depth++) undoes = (await this.db.change.findOne(undoes))?.undoes;
        return depth;
    }

    /** The ledger's refusal of an undo, as an AppError: a later change named, with its summary. */
    private async refusal(change: ChangeInfo, error: unknown): Promise<unknown> {
        if (!(error instanceof LedgerError)) return error;
        if (error.code === 'not-found') return new AppError(StatusCode.NotFound, 'api.change.notFound', { cause: error });
        if (error.code === 'conflict') {
            for (const record of change.records) {
                if (!isKept(record.collection)) continue;
                const latest = (await this.db.change.versions(record.collection, record.id)).at(-1);
                if (!latest || latest.v === record.v || !latest.change) continue;
                const later = await this.db.change.findOne(latest.change);
                if (!later) continue;
                const summary = await this.summary(later);
                return new AppError(StatusCode.Conflict, 'api.change.changedSince', { cause: error, params: { title: summary.line.title }, data: { later: summary } });
            }
            return new AppError(StatusCode.Conflict, 'api.change.changedSince', { cause: error, params: { title: '' } });
        }
        if (/purged/.test(error.message)) return new AppError(StatusCode.Gone, 'api.change.purged', { cause: error });
        // A collection's (docs/records.md, Undoing a change of fields): its fields changed, made and holding records since,
        // or its old name taken again.
        if (/schema, which isn't undone/.test(error.message)) return new AppError(StatusCode.Conflict, 'api.change.schemaChange', { cause: error });
        if (/holds records now/.test(error.message)) return new AppError(StatusCode.Conflict, 'api.change.collectionNotEmpty', { cause: error });
        if (error.code === 'exists') return new AppError(StatusCode.Conflict, 'api.change.nameTaken', { cause: error });
        return new AppError(StatusCode.Conflict, 'api.change.notUndoable', { cause: error });
    }

    /** A record with its secret fields masked, or masked whole when its collection is. */
    private masked(collection: string, value: unknown): unknown {
        const mask = this.mask;
        if (!mask || value === null) return value;
        if (mask.collection(collection)) return MASKED;
        const walk = (item: unknown): unknown => {
            if (Array.isArray(item)) return item.map(walk);
            if (!isObject(item)) return item;
            return Object.fromEntries(Object.entries(item).map(([key, field]) => [key, mask.field(key) ? MASKED : walk(field)]));
        };
        return walk(value);
    }

    /** A record written: its change is told once every record of it has been heard. */
    private heard(event: ChangeEvent): void {
        if (!isKept(event.collection)) return; // the server's own records: nothing History shows or undoes
        // A collection's own record names the collection too, by its names before and after (a view of it reopens).
        const names = [event.collection, ...(event.collection === SYSTEM_COLLECTION ? (event.names ?? []).filter(isUserCollection) : [])];
        const known = this.pending.get(event.change);
        if (known) {
            for (const name of names) known.add(name);
            return;
        }
        this.pending.set(event.change, new Set(names));
        queueMicrotask(() => void this.tell(event.change));
    }

    private async tell(id: Id): Promise<void> {
        const collections = [...(this.pending.get(id) ?? [])];
        this.pending.delete(id);
        try {
            const change = await this.db.change.findOne(id);
            const action = change?.meta?.action;
            this.onChange({ id, collections, followed: typeof action === 'string' && FOLLOWED_ACTIONS.has(action) });
        } catch (error) {
            this.logger.debug({ err: error, change: id }, 'A change could not be told to the screens.');
        }
    }
}
