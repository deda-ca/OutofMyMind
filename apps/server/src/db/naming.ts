import type { CollectionDeclaration } from '@jarvis/ledger-db';

import { USER_COLLECTION_PREFIX, type ChangeApp, type ChangeNoun, type ChangeVerb } from '../types/index.ts';
import {
    Agents,
    AudioPresets,
    COLLECTIONS,
    Conversations,
    EngineSettings,
    Memories,
    Messages,
    PluginSettings,
    People,
    Presets,
    Readings,
    Schedules,
    ScriptFolders,
    ScriptRules,
    Scripts,
    SettingSections,
    Settings,
    Skills,
    TodoLists,
    Todos,
    ToolStates,
    Transcripts,
    Views,
    VoiceClips,
    WorkspaceFiles
} from './collections.ts';

/**
 * How the History screen and Jarvis's answers name a change (docs/undo.md, What a change is called): each collection's
 * records by a noun and a title, the app it belongs to, the fields whose change has a verb of its own, and whether "undo"
 * with nothing named may mean one of its changes. Jarvis's rules, so they are here, beside the collections, and not in
 * the package: Ledger DB keeps no word of them in the file.
 */

/** How one collection's records are named. */
export interface CollectionNaming<T = unknown> {
    noun: ChangeNoun;
    /** The noun as words of the collection's own (`["meal", "meals"]`): a `user.*` collection's, from its info. */
    nounText?: [string, string];
    app: ChangeApp;
    /** The record's title, as a person knows it: a to-do's title, a setting's key. */
    title: (record: T) => string;
    /** A boolean field whose change reads as a verb: `[when true, when false]` (a to-do's `done`: ticked, unticked). */
    toggles?: Record<string, readonly [ChangeVerb, ChangeVerb]>;
    /** A verb of the collection's own, from the fields that changed (a to-do's `stage`: moved); null: the usual ones. */
    verbs?: (fields: readonly string[]) => ChangeVerb | null;
    /**
     * `false`: "undo" with nothing named passes over a change made only of these (docs/undo.md, The rules, 3): the
     * messages of a conversation, its title or pin, a transcript. Still undone by name, on the History screen.
     */
    undoLatest?: false;
    /** Fields that change with others and say nothing of their own: left out of what changed (a file's size and hash with its text). */
    quiet?: readonly string[];
    /** A field whose change, alone, reads "renamed" (a file's path). */
    renamed?: string;
}

/** The fields every collection's toggles have, when the record has them. */
const COMMON_TOGGLES: Record<string, readonly [ChangeVerb, ChangeVerb]> = { enabled: ['turnedOn', 'turnedOff'], pinned: ['pinned', 'unpinned'] };

/** Fields that change with any other and say nothing of their own: left out of what changed. */
export const QUIET_FIELDS: ReadonlySet<string> = new Set(['_id', 'createdAt', 'updatedAt', 'history']);

/** A field holding when a record was deleted (kept, and hidden): set reads "deleted", cleared "restored". */
export const DELETED_FIELD = 'deletedAt';

const naming = new Map<string, CollectionNaming>();

/** Declares how a collection's records are named. */
function named<T>(declaration: CollectionDeclaration<T>, entry: CollectionNaming<T>): void {
    naming.set(declaration.name, entry as CollectionNaming);
}

/** A to-do's fields that place it (moved), and those that only order it (reordered: docs/todos.md, Dragging). */
const TODO_PLACE = new Set(['stage', 'listId', 'headingId']);
const TODO_ORDER = new Set(['order', 'stageOrder']);

named(Todos, {
    noun: 'todo',
    app: 'todo',
    title: (todo) => todo.title,
    toggles: { done: ['ticked', 'unticked'] },
    verbs: (fields) => (fields.some((field) => TODO_PLACE.has(field)) ? 'moved' : fields.length && fields.every((field) => TODO_ORDER.has(field)) ? 'reordered' : null)
});
named(TodoLists, { noun: 'todoList', app: 'todo', title: (list) => list.name, verbs: (fields) => (fields.length && fields.every((field) => field === 'order') ? 'reordered' : null) });
named(Schedules, { noun: 'schedule', app: 'schedule', title: (schedule) => schedule.title || schedule.script });
named(Memories, { noun: 'memory', app: 'memory', title: (memory) => memory.text });
named(Agents, { noun: 'agent', app: 'agent', title: (agent) => agent.name });
named(Skills, { noun: 'skill', app: 'skill', title: (skill) => skill.name });
named(People, { noun: 'person', app: 'person', title: (person) => person.name });
named(VoiceClips, { noun: 'voiceClip', app: 'person', title: (clip) => clip.text });
named(Presets, { noun: 'preset', app: 'engine', title: (preset) => preset.engine });
named(AudioPresets, { noun: 'preset', app: 'engine', title: (preset) => preset.engine });
named(ToolStates, { noun: 'tool', app: 'tool', title: (state) => state.name });
named(Scripts, { noun: 'script', app: 'script', title: (script) => script.name });
named(ScriptRules, { noun: 'rule', app: 'script', title: (rule) => rule.name });
named(ScriptFolders, { noun: 'folder', app: 'script', title: (folder) => folder.path });
named(Conversations, { noun: 'conversation', app: 'conversation', title: (conversation) => conversation.title, undoLatest: false });
named(Messages, { noun: 'message', app: 'conversation', title: (message) => message.text, undoLatest: false });
named(Transcripts, { noun: 'transcript', app: 'transcript', title: (transcript) => transcript.title ?? transcript.date, undoLatest: false });
named(Views, { noun: 'view', app: 'view', title: (view) => view.name });
named(Readings, { noun: 'reading', app: 'reading', title: (reading) => reading.title });
named(Settings, { noun: 'setting', app: 'settings', title: (setting) => setting.key });
named(SettingSections, { noun: 'setting', app: 'settings', title: (section) => section.key });
named(EngineSettings, { noun: 'engine', app: 'settings', title: (engine) => engine.id });
named(PluginSettings, { noun: 'plugin', app: 'settings', title: (setting) => setting.plugin });
// The workspace's files (docs/ledger-db.md, The workspace's history): "Jarvis changed the file 'shopping.md'".
named(WorkspaceFiles, { noun: 'file', app: 'workspace', title: (file) => file.path, quiet: ['bytes', 'hash', 'content', 'type'], renamed: 'path' });

/**
 * Collection 0's records: each collection's own (the ledger's name for them). A `user.*` collection made, changed or
 * deleted is a change of one (docs/records.md, Naming for Undo): "Jarvis made the collection 'meal'".
 */
export const SYSTEM_COLLECTION = 'system.collection';

naming.set(SYSTEM_COLLECTION, { noun: 'collection', app: 'record', title: (record) => String((record as { name?: unknown }).name ?? '').replace(/^user\./, '') });

/** Whether a collection is one Records keeps (docs/records.md): `user.<name>`, made while running. */
export function isUserCollection(collection: string): boolean {
    return collection.startsWith(USER_COLLECTION_PREFIX);
}

/** The collections the code declares that keep their history. */
export const KEPT_COLLECTIONS: ReadonlySet<string> = new Set(COLLECTIONS.filter((declaration) => (declaration.history ?? 'forever') !== 'none').map((declaration) => declaration.name));

/**
 * Whether a collection keeps its history, so its changes are listed and can be undone: the code's that do, every
 * `user.*` collection (kept for ever), and collection 0's records, so making and deleting a collection are too.
 */
export function isKept(collection: string): boolean {
    return KEPT_COLLECTIONS.has(collection) || isUserCollection(collection) || collection === SYSTEM_COLLECTION;
}

/** The collections whose records have a parent (a to-do's list): a change reads as its parent first. */
export const CHILD_COLLECTIONS: ReadonlySet<string> = new Set(COLLECTIONS.filter((declaration) => declaration.parent).map((declaration) => declaration.name));

/** How a `user.*` collection's records are named: from its info, read from the ledger each time (set by the database). */
let userNaming: (collection: string) => CollectionNaming | undefined = () => undefined;

/** Sets how `user.*` collections are named: the database holding them does, when it opens. */
export function nameUserCollections(resolve: (collection: string) => CollectionNaming | undefined): void {
    userNaming = resolve;
}

/** How a collection's records are named; `undefined` for one with none (the server's own, history `none`). */
export function namingOf(collection: string): CollectionNaming | undefined {
    return naming.get(collection) ?? (isUserCollection(collection) ? userNaming(collection) : undefined);
}

/** The toggles of a collection: its own, then the common ones. */
export function togglesOf(collection: string): Record<string, readonly [ChangeVerb, ChangeVerb]> {
    return { ...COMMON_TOGGLES, ...(naming.get(collection)?.toggles ?? {}) };
}

/** Whether "undo" with nothing named may mean a change of these records: not when every one is a conversation record. */
export function undoableByLatest(collections: readonly string[]): boolean {
    return collections.some((name) => isKept(name) && namingOf(name)?.undoLatest !== false);
}
