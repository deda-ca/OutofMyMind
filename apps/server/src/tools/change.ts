import z from 'zod';

import { AppError } from '../utility/index.ts';
import type { ChangeByName, ChangeListQuery, ChangeListView, ChangeSummary, Id } from '../types/index.ts';
import { BuiltInProvider, ToolFailure, defineTool, type Tool } from './tool.ts';

/** What the History tools need: the change model's methods. */
export interface ChangeBackend {
    list(query: ChangeListQuery): Promise<ChangeListView>;
    undo(id: Id): Promise<ChangeSummary>;
    undoLatest(options: { conversationId?: Id; record?: { collection: string; id: Id } }): Promise<ChangeSummary>;
    redoLatest(conversationId?: Id): Promise<ChangeSummary>;
    revert(collection: string, id: Id, version: number): Promise<ChangeSummary>;
    /** A record's versions, oldest first, with when each was written. */
    versions(collection: string, id: Id): Promise<{ v: number; at: Date | null }[]>;
    /** A change in English. */
    sentence(summary: ChangeSummary): string;
    /** A record's collection from the kind the screen gives it (`todo`), or the collection's own name; null when none. */
    collectionOf(kind: string): string | null;
}

const kind = z
    .string()
    .max(80)
    .describe('What the record is, as the screen names it ("todo", "schedule", "memory", "skill") or its collection ("assistant.todo", or "user.oilChange" for a record kept in Records).');

/**
 * 🕘 History (docs/undo.md, The tools): what was changed, by whom, and taking it back. Every agent has these tools. An
 * undo never asks: it can be redone. Each says what it did, or why not, naming the later change.
 */
export class ChangeProvider extends BuiltInProvider {
    readonly id = 'change';
    readonly name = 'History';
    readonly icon = '🕘';
    readonly description = 'Every change made by {{user}} or Jarvis: listed, undone and redone, or a record put back as it was.';
    readonly instructions =
        'change__ tools take changes back. "Undo that", "no, wait, undo", "put it back": change__undo with no id (the latest change in this conversation, else the latest anywhere); when something is selected on the screen, pass its kind and id to undo the latest change to it. "Redo": change__redo. Say in a few words what was undone, from the answer ("Undid: ticked the to-do Buy milk. Say redo to put it back"). An undo never asks first: it can be redone. When it is refused because something changed since, say what changed it and offer to undo both (that change first, by its id, then this one). change__list answers "what did you change today?" and "who deleted the milk?".';
    private readonly backend: () => ChangeBackend;

    /** `backend` is a getter: the change model is made after the tools. */
    constructor(backend: () => ChangeBackend) {
        super();
        this.backend = backend;
    }

    protected makeTools(): Tool[] {
        return [
            defineTool({
                name: 'list',
                effect: 'read',
                description: 'Recent changes, newest first, each as a line with its change id: what was changed, by whom (the user, Jarvis or the server) and when.',
                args: z.object({
                    kind: kind.optional().describe('Only the changes to this kind of record (with id: to one record).'),
                    id: z.number().int().positive().optional().describe('The record’s id, with kind.'),
                    by: z.enum(['user', 'jarvis', 'server']).optional(),
                    since: z.string().max(40).optional().describe('Only changes since this time, ISO 8601: "2026-12-05T08:00".'),
                    limit: z.number().int().min(1).max(50).optional()
                }),
                run: async (args) => {
                    const collection = args.kind ? this.collection(args.kind) : undefined;
                    const since = args.since ? dateOf(args.since) : undefined;
                    const by: ChangeByName[] | undefined = args.by ? [args.by === 'user' ? 'owner' : args.by === 'server' ? 'system' : 'jarvis'] : undefined;
                    const view = await this.backend().list({
                        ...(collection ? { collection } : {}),
                        ...(collection && args.id !== undefined ? { id: args.id } : {}),
                        ...(by ? { by } : {}),
                        ...(since ? { since: since.toISOString() } : {}),
                        limit: args.limit ?? 20
                    });
                    if (!view.changes.length) return 'No changes found.';
                    return view.changes.map((summary) => `- ${this.backend().sentence(summary)}`).join('\n');
                }
            }),
            defineTool({
                name: 'undo',
                effect: 'write',
                description:
                    'Undoes a change, whole: by its id, or with none the latest change by the user or Jarvis in this conversation, then anywhere (messages are passed over). With kind and id (what is selected on the screen): the latest change to that record. Answers what it undid, or why it can’t, naming the later change.',
                args: z.object({
                    change: z.number().int().positive().optional().describe('The change’s id, from change__list or a refusal.'),
                    kind: kind.optional(),
                    id: z.number().int().positive().optional().describe('The record’s id, with kind.')
                }),
                run: async (args, context) => {
                    const backend = this.backend();
                    let summary: ChangeSummary;
                    try {
                        if (args.change !== undefined) summary = await backend.undo(args.change);
                        else if (args.kind && args.id !== undefined) summary = await backend.undoLatest({ record: { collection: this.collection(args.kind), id: args.id } });
                        else summary = await backend.undoLatest(context.conversationId !== undefined ? { conversationId: context.conversationId } : {});
                    } catch (error) {
                        return this.failure(error, 'undone');
                    }
                    return `Done. ${backend.sentence(summary)}. Say redo to put it back.`;
                }
            }),
            defineTool({
                name: 'redo',
                effect: 'write',
                description: 'Redoes an undo: by the undo’s change id, or with none the latest undo in this conversation, then anywhere. Answers what it redid.',
                args: z.object({ change: z.number().int().positive().optional().describe('The undo’s change id.') }),
                run: async (args, context) => {
                    const backend = this.backend();
                    let summary: ChangeSummary;
                    try {
                        summary = args.change !== undefined ? await backend.undo(args.change) : await backend.redoLatest(context.conversationId);
                    } catch (error) {
                        return this.failure(error, 'redone');
                    }
                    return `Done. ${backend.sentence(summary)}.`;
                }
            }),
            defineTool({
                name: 'revert',
                effect: 'write',
                description: 'Puts one record back as it was ("the shopping list as it was this morning"): at a version, or as it was at a time. Written as a new change, so it can be undone too.',
                args: z.object({
                    kind,
                    id: z.number().int().positive().describe('The record’s id.'),
                    version: z.number().int().positive().optional().describe('The version to put back, from 1.'),
                    at: z.string().max(40).optional().describe('Or the time it was as wanted, ISO 8601: "2026-12-05T08:00".')
                }),
                run: async (args) => {
                    const backend = this.backend();
                    const collection = this.collection(args.kind);
                    let version = args.version;
                    if (version === undefined) {
                        if (!args.at) throw new ToolFailure('Not done: give the version, or the time it was as wanted (at).');
                        const at = dateOf(args.at).getTime();
                        const versions = (await backend.versions(collection, args.id)).filter((item) => item.at && item.at.getTime() <= at);
                        version = versions.at(-1)?.v;
                        if (version === undefined) throw new ToolFailure(`Not done: there was no such ${args.kind} then.`);
                    }
                    try {
                        return `Done. ${backend.sentence(await backend.revert(collection, args.id, version))}.`;
                    } catch (error) {
                        return this.failure(error, 'put back');
                    }
                }
            })
        ];
    }

    private collection(name: string): string {
        const collection = this.backend().collectionOf(name.trim());
        if (!collection) throw new ToolFailure(`Not done: "${name}" is not a kind of record with a history (try "todo", "schedule", "memory", "skill", "agent", "person").`);
        return collection;
    }

    /** A refusal, in words for the model: the later change named, so it can offer to undo both. */
    private failure(error: unknown, done: string): never {
        if (!(error instanceof AppError)) throw error;
        const later = (error.data as { later?: ChangeSummary } | undefined)?.later;
        const words: Record<string, string> = {
            'api.change.notFound': 'there is no such change.',
            'api.change.notUndoable': 'that change was the server’s own, or changed nothing that keeps its history.',
            'api.change.purged': 'what it changed was forgotten for good (purged).',
            'api.change.undone': 'it is undone already: redo the undo instead.',
            'api.change.nothingToUndo': 'there is nothing to undo.',
            'api.change.nothingToRedo': 'there is nothing to redo.',
            'api.change.alreadyThat': 'it is as it was then already.',
            'api.change.schemaChange': 'a change of a collection’s fields isn’t undone: change them back with records__change_collection.',
            'api.change.collectionNotEmpty': 'that collection holds records now: making it is undone only while it is empty (delete it instead, with records__delete_collection).',
            'api.change.nameTaken': 'its old name is taken by another collection now: rename that one first.',
            'api.change.changedSince': later
                ? `it was changed since: ${this.backend().sentence(later)}. ${later.undoable ? `To undo both, undo change ${later.id} first, then this one.` : 'That change can’t be undone here.'}`
                : 'a record it changed has changed since.'
        };
        if (!words[error.key]) throw error;
        throw new ToolFailure(`Not ${done}: ${words[error.key]}`);
    }
}

/** A time the model gave, as a date; a refusal in words when it isn't one. */
function dateOf(text: string): Date {
    const date = new Date(text);
    if (Number.isNaN(date.getTime())) throw new ToolFailure(`Not done: "${text}" is not a time. Use ISO 8601: "2026-12-05T08:00".`);
    return date;
}
