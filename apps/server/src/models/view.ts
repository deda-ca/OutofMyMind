import z from 'zod';
import {
    A2UI_VERSION,
    CATALOG_ID,
    RECORD_FUNCTION_NAMES,
    copy,
    isBinding,
    isCall,
    parseFormatString,
    referencesOf,
    validateSurface,
    type A2uiComponent,
    type AgentMessage,
    type CallAgentFunctionMessage,
    type SurfaceMessage
} from '@jarvis/a2ui';

import { changesBy, isUserCollection, noteChange, type Database } from '../db/index.ts';
import { AppError, StatusCode, generateId, type AppErrorIssue, type Logger } from '../utility/index.ts';
import {
    IdSchema,
    RecordInputSchema,
    ViewCreateSchema,
    type Id,
    type RecordField,
    type RecordQuery,
    type RecordQueryResult,
    type View,
    type ViewCallAnswer,
    type ViewCreate,
    type ViewDetail,
    type ViewListView,
    type ViewOpen,
    type ViewProblem,
    type ViewUpdate
} from '../types/index.ts';
import type { RecordModel } from './record.ts';

/** What the view model receives. */
export interface ViewContext {
    logger: Logger;
    db: Database;
    /** The one way into the records: the sources run through it, the buttons write through it. */
    record: RecordModel;
}

/** A view's record function, its arguments resolved by the renderer: the shapes the server takes (docs/a2ui.md, Its buttons). */
const RecordIdSchema = z.coerce.number().pipe(IdSchema);
const CallSchema = z.discriminatedUnion('fn', [
    z.object({ fn: z.literal('addRecord'), args: z.strictObject({ collection: z.string().max(80), record: RecordInputSchema, clear: z.string().max(400).optional() }) }),
    z.object({ fn: z.literal('changeRecord'), args: z.strictObject({ collection: z.string().max(80), id: RecordIdSchema, fields: RecordInputSchema }) }),
    z.object({ fn: z.literal('deleteRecord'), args: z.strictObject({ collection: z.string().max(80), id: RecordIdSchema }) })
]);

/** A refusal of Records', as a view's button says it: its own key (no params: the renderer shows it through `t()`). */
const CALL_REFUSALS: Record<string, string> = {
    'api.record.invalid': 'api.view.recordInvalid',
    'api.record.notFound': 'api.view.recordNotFound',
    'api.record.collectionNotFound': 'api.view.collectionMissing'
};

/** The most problems a view is given. */
const PROBLEMS_MAX = 20;

/** A problem in words, as a validation issue (as Records' are): the words the model reads. */
function issue(message: string): AppErrorIssue {
    return { code: 'custom', path: [], message, input: undefined } as AppErrorIssue;
}

/** Two names alike without case. */
const alike = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The surface a view is opened as: made fresh each time, never stored. */
export function viewSurfaceId(id: Id): string {
    return `view_${id}`;
}

/** Whether a query asks for one figure rather than rows. */
function isFigure(query: RecordQuery): boolean {
    return query.sum !== undefined || query.avg !== undefined || query.min !== undefined || query.max !== undefined || query.count !== undefined;
}

/** A binding's path as a source's name, when it is the whole source (`/meals`). */
function sourceOfPath(path: unknown): string | null {
    if (typeof path !== 'string') return null;
    const match = /^\/([^/]+)$/.exec(path);
    return match ? match[1]! : null;
}

/** A relative path's field: its first token (`food`, `./food`, `meta/kcal` → `meta`); `null` for an absolute one. */
function fieldOfRelative(path: string): string | null {
    if (path.startsWith('/')) return null;
    const token = (path.startsWith('./') ? path.slice(2) : path).split('/')[0] ?? '';
    return token === '' ? null : token.replace(/~1/g, '/').replace(/~0/g, '~');
}

/** A place in a view a problem is about: `components/7 (Table 'meal_table')`. */
function componentAt(component: A2uiComponent, index: number): string {
    return `components/${index} (${String(component.component)} '${String(component.id)}')`;
}

/** A use of a collection's field by a view: which field, where, and how it is used. */
interface FieldUse {
    collection: string;
    field: string;
    at: string;
}

/** A use of a collection by a view's button: its function's `collection`. */
interface CollectionUse {
    collection: string;
    at: string;
}

/**
 * Saved views (docs/a2ui.md, Saved views): a screen built once over the owner's records, its data queried when it opens
 * and its buttons calling the records with no model in the loop. Every write is checked whole (the `view` profile, the
 * sources and fields against the collections), and again when it opens, where what no longer fits is drawn anyway and
 * said. It holds no state: each call reads the views from the ledger (in memory), so an undo needs no follower.
 */
export class ViewModel {
    private readonly logger: Logger;
    private readonly db: Database;
    private readonly record: RecordModel;

    constructor(ctx: ViewContext) {
        this.logger = ctx.logger;
        this.db = ctx.db;
        this.record = ctx.record;
    }

    public start(): void {
        this.logger.debug('View model started.');
    }

    public stop(): void {}

    // ------------------------------------------------------------------ the views

    /** Every view, by name, with its problems. */
    public async list(): Promise<ViewListView> {
        const views = (await this.db.assistant.view.findAll()).sort((a, b) => a.name.localeCompare(b.name));
        return {
            views: await Promise.all(
                views.map(async (view) => ({
                    _id: view._id,
                    name: view.name,
                    icon: view.icon,
                    description: view.description,
                    collections: view.collections,
                    updatedAt: view.updatedAt,
                    problems: await this.problems(view)
                }))
            )
        };
    }

    /** One view as stored; `404 api.view.notFound`. */
    public async get(id: Id): Promise<View> {
        const view = await this.db.assistant.view.findOne(id);
        if (!view) throw new AppError(StatusCode.NotFound, 'api.view.notFound');
        return view;
    }

    /** One view and its problems. */
    public async detail(id: Id): Promise<ViewDetail> {
        const view = await this.get(id);
        return { ...view, problems: await this.problems(view) };
    }

    /** The views that use a collection (`RecordModel.usedBy`): those that may change it, or read it in a source. By name. */
    public async usedBy(collection: string): Promise<{ id: number; name: string }[]> {
        return (await this.db.assistant.view.findAll())
            .filter((view) => view.collections.includes(collection) || Object.values(view.sources).some((source) => source.collection === collection))
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((view) => ({ id: view._id, name: view.name }));
    }

    /**
     * Makes a view, checked whole: the name free without case, the components against the `view` profile (its record
     * functions only on its own collections), each source against its collection's fields, each field the components
     * name. `400 api.view.invalid` with the problems as `issues`, in words the model can fix.
     */
    public async create(input: ViewCreate): Promise<Id> {
        const parsed = ViewCreateSchema.parse(input) as ViewCreate;
        await this.checkNameFree(parsed.name);
        const now = new Date();
        const view: View = {
            _id: generateId(),
            name: parsed.name,
            icon: parsed.icon ?? '',
            description: parsed.description ?? '',
            collections: [...new Set(parsed.collections)],
            sources: parsed.sources ?? {},
            dataModel: parsed.dataModel ?? {},
            components: parsed.components,
            createdAt: now,
            updatedAt: now
        };
        await this.checkWhole(view);
        await this.db.assistant.view.insertOne(view);
        this.logger.info({ viewId: view._id, name: view.name }, 'View made.');
        return view._id;
    }

    /**
     * Changes its words: the name (free without case), the icon, the description. What it shows is changed by talking
     * (the `view__change` tool). Not refused for problems a collection's change made since: those are shown, and fixed
     * by talking.
     */
    public async update(id: Id, input: ViewUpdate): Promise<void> {
        await this.get(id);
        if (input.name !== undefined) await this.checkNameFree(input.name, id);
        const change = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as ViewUpdate;
        if (!Object.keys(change).length) return;
        await this.db.assistant.view.update(id, { ...change, updatedAt: new Date() });
        this.logger.info({ viewId: id, fields: Object.keys(change) }, 'View changed.');
    }

    /** Deletes a view: a version, undone like any change. */
    public async delete(id: Id): Promise<void> {
        const view = await this.get(id);
        await this.db.assistant.view.deleteOne(id);
        this.logger.info({ viewId: id, name: view.name }, 'View deleted.');
    }

    // ------------------------------------------------------------------ opening

    /**
     * Opens a view (docs/a2ui.md, Opening): one `createSurface`, `view_<id>`, its data model the view's starting data and
     * each source's answer under its name (rows, or one figure), relative dates resolved now in the machine's time zone.
     * A source that no longer runs is empty (`[]`, or `null` for a figure), and said in `problems`.
     */
    public async open(id: Id): Promise<ViewOpen> {
        const view = await this.get(id);
        const problems = await this.problems(view);
        const dataModel = copy(view.dataModel);
        const totals: Record<string, number> = {};
        for (const [name, query] of Object.entries(view.sources)) {
            const result = await this.runSource(query);
            if (result?.kind === 'rows') totals[name] = result.total;
            dataModel[name] = result ? (result.kind === 'rows' ? result.rows : result.value) : isFigure(query) ? null : [];
        }
        const surface: SurfaceMessage = {
            version: A2UI_VERSION,
            createSurface: { surfaceId: viewSurfaceId(id), catalogId: CATALOG_ID, components: view.components, dataModel }
        };
        return { messages: [surface], problems, totals };
    }

    // ------------------------------------------------------------------ its buttons

    /**
     * A view's button (docs/a2ui.md, Its buttons: host functions): `addRecord`, `changeRecord` or `deleteRecord`, checked
     * against the view as stored, never the call's word: the surface is the view's; the function one of the three
     * (`api.view.unknownFunction`); the collection one of the view's own, and `user.*` (`api.view.collectionNotAllowed`);
     * the record passes its collection's fields, through Records (`api.view.recordInvalid`, in the schema's words). Written
     * as the owner, `view.<function>` with the view's id in the change's meta. Each refusal is an `agentFunctionResponse`
     * error whose code is an i18n key; the answer, the response, then an `updateDataModel` per source of that collection.
     * `404 api.view.notFound` when there is no such view.
     */
    public async call(id: Id, message: CallAgentFunctionMessage): Promise<ViewCallAnswer> {
        const view = await this.get(id);
        const { surfaceId, functionCallId, callFunction } = message.callAgentFunction;
        const name = callFunction['@call'];
        const refuse = (code: string, words: string): ViewCallAnswer => {
            this.logger.info({ viewId: id, function: name, code }, 'A view’s call was refused.');
            return { messages: [{ version: A2UI_VERSION, agentFunctionResponse: { functionCallId, error: { code, message: words } } }] };
        };
        if (surfaceId !== viewSurfaceId(id)) return refuse('api.view.wrongSurface', `The call came from ${surfaceId}, not this view (${viewSurfaceId(id)}).`);
        if (!(RECORD_FUNCTION_NAMES as readonly string[]).includes(name))
            return refuse('api.view.unknownFunction', `There is no function "${name}" on the server: a view's buttons call ${RECORD_FUNCTION_NAMES.join(', ')}.`);
        const parsed = CallSchema.safeParse({ fn: name, args: callFunction.args ?? {} });
        if (!parsed.success) {
            const first = parsed.error.issues[0]!;
            const where = first.path.slice(1).join('.');
            return refuse('api.view.argsInvalid', `${name}: ${where ? `${where}: ` : ''}${first.message}.`);
        }
        const call = parsed.data;
        const { fn, args } = call;
        if (!isUserCollection(args.collection) || !view.collections.includes(args.collection))
            return refuse('api.view.collectionNotAllowed', `${fn} can only change this view's own collections (${view.collections.join(', ') || 'none'}), not ${args.collection}.`);

        // The change is the owner's (they clicked), named for the view's button and the view, whatever query writes it.
        const made: number[] = [];
        let value: Record<string, unknown>;
        try {
            value = await changesBy(
                { by: 'owner', action: `view.${fn}`, viewId: id },
                async () => {
                    if (call.fn === 'addRecord') return { _id: (await this.record.add(call.args.collection, [call.args.record]))[0]!._id };
                    if (call.fn === 'changeRecord') await this.record.change(call.args.collection, [{ id: call.args.id, fields: call.args.fields }]);
                    else await this.record.delete(call.args.collection, [call.args.id]);
                    return {};
                },
                made
            );
        } catch (error) {
            if (!(error instanceof AppError)) throw error;
            return refuse(CALL_REFUSALS[error.key] ?? 'api.view.callFailed', this.refusalWords(error));
        }
        // The request's changes, for its Jarvis-Change header (the Undo toast).
        for (const change of made) noteChange(change);
        this.logger.info({ viewId: id, function: fn, collection: args.collection, change: made.at(-1) }, 'A view’s button changed a record.');
        const messages: AgentMessage[] = [{ version: A2UI_VERSION, agentFunctionResponse: { functionCallId, value: { ...value, change: made.at(-1) ?? null } } }];
        for (const [source, query] of Object.entries(view.sources)) {
            if (query.collection !== args.collection) continue;
            const result = await this.runSource(query);
            if (result) messages.push({ version: A2UI_VERSION, updateDataModel: { surfaceId: viewSurfaceId(id), path: `/${source}`, value: result.kind === 'rows' ? result.rows : result.value } });
        }
        return { messages };
    }

    // ------------------------------------------------------------------ problems

    /**
     * What no longer fits in a view (docs/a2ui.md, When a collection's fields change), against the collections as they
     * are now: a collection gone or renamed (in `collections`, a source, a button's function), a field gone (a source's
     * query, a table's column or grouping, a chart's axes, a template's or a row action's relative paths, a button's
     * record keys), a source whose query no longer fits its fields, and the surface against the catalog as it is now.
     * In the words the Records tools use, so the model can fix it.
     */
    public async problems(view: View): Promise<ViewProblem[]> {
        const problems: ViewProblem[] = [];
        const add = (problem: ViewProblem) => {
            if (problems.length < PROBLEMS_MAX && !problems.some((item) => item.message === problem.message)) problems.push(problem);
        };
        const fieldsOf = this.fieldsReader();
        const missing = (collection: string, at: string) =>
            add({ kind: 'collectionMissing', collection, field: null, at, message: `${at}: there is no collection ${collection} (renamed or deleted since?).` });

        view.collections.forEach((collection, index) => {
            if (!fieldsOf(collection)) missing(collection, `collections/${index}`);
        });
        for (const [name, query] of Object.entries(view.sources)) {
            const at = `sources/${name}`;
            if (!fieldsOf(query.collection)) {
                missing(query.collection, at);
                continue;
            }
            try {
                this.record.check(query, 'view');
            } catch (error) {
                if (!(error instanceof AppError)) throw error;
                for (const item of error.issues ?? [issue(error.key)]) add({ kind: 'sourceInvalid', collection: query.collection, field: null, at, message: `${at}: ${item.message}` });
            }
        }
        for (const error of validateSurface(
            { surfaceId: viewSurfaceId(view._id), components: view.components, dataModel: view.dataModel },
            { profile: 'view', collections: view.collections, maxErrors: PROBLEMS_MAX }
        ))
            add({ kind: 'surfaceInvalid', collection: null, field: null, at: error.path.replace(/^\//, ''), message: `${error.path.replace(/^\//, '')}: ${error.message}` });

        const { fields, collections } = this.uses(view);
        for (const use of collections) if (!fieldsOf(use.collection)) missing(use.collection, use.at);
        for (const use of fields) {
            const known = fieldsOf(use.collection);
            if (!known || use.field === '_id' || known.some((field) => field.name === use.field)) continue;
            add({
                kind: 'fieldMissing',
                collection: use.collection,
                field: use.field,
                at: use.at,
                message: `${use.at}: ${use.field} isn't a field of ${use.collection} (fields: ${known.map((field) => field.name).join(', ')}).`
            });
        }
        return problems;
    }

    // ------------------------------------------------------------------ helpers

    /** Every write is checked whole: what `problems` finds refuses it, and a source can't share a name with the starting data. */
    private async checkWhole(view: View): Promise<void> {
        const problems = (await this.problems(view)).map((problem) => problem.message);
        for (const name of Object.keys(view.sources))
            if (name in view.dataModel) problems.push(`sources/${name}: the data model has a key "${name}" already: a source fills /${name} when the view opens.`);
        if (problems.length) throw new AppError(StatusCode.BadRequest, 'api.view.invalid', { issues: problems.map(issue) });
    }

    private async checkNameFree(name: string, exceptId?: Id): Promise<void> {
        const taken = (await this.db.assistant.view.findAll()).find((view) => view._id !== exceptId && alike(view.name, name));
        if (taken) throw new AppError(StatusCode.Conflict, 'api.view.nameTaken', { params: { name: taken.name } });
    }

    /** A collection's fields, read once per call; `null` for one that isn't there. */
    private fieldsReader(): (collection: string) => RecordField[] | null {
        const known = new Map<string, RecordField[] | null>();
        return (collection) => {
            if (!known.has(collection)) {
                let fields: RecordField[] | null = null;
                if (isUserCollection(collection) && this.db.records.collection(collection)) fields = this.record.fields(collection);
                known.set(collection, fields);
            }
            return known.get(collection)!;
        };
    }

    /** A source run as a view runs it (5,000 rows at most); `null` when it no longer can (its problem is said apart). */
    private async runSource(query: RecordQuery): Promise<RecordQueryResult | null> {
        try {
            return (await this.record.find(query, 'view')).result;
        } catch (error) {
            if (error instanceof AppError) return null;
            throw error;
        }
    }

    /** A refusal's words: the problems Records gave, or its key's meaning in English. */
    private refusalWords(error: AppError): string {
        if (error.issues?.length) return error.issues.map((item) => item.message).join('; ');
        const params = error.params ?? {};
        if (error.key === 'api.record.notFound') return `Record ${params.id} is not in ${params.collection}.`;
        if (error.key === 'api.record.collectionNotFound') return `There is no collection ${params.name}.`;
        if (error.key === 'api.record.tooMany') return `That is over a limit (${params.what}: at most ${params.limit}).`;
        return `Not done (${error.key}).`;
    }

    /**
     * The fields and collections a view's components use: a `Table`'s or `Chart`'s rows bound to a source (its columns,
     * grouping, axes, and its row actions' relative paths), a template over a source (its components' relative paths,
     * a `formatString`'s too), and a record function's collection and keys.
     */
    private uses(view: View): { fields: FieldUse[]; collections: CollectionUse[] } {
        const fields: FieldUse[] = [];
        const collections: CollectionUse[] = [];
        const byId = new Map(view.components.map((component, index) => [component.id, { component, index }]));
        const collectionOf = (path: unknown): string | null => {
            const source = sourceOfPath(path);
            return source !== null ? (view.sources[source]?.collection ?? null) : null;
        };

        /** Relative paths in a value (bindings, and `formatString`'s `${…}`), each as a field of `collection`. */
        const relative = (value: unknown, collection: string, at: string): void => {
            if (Array.isArray(value)) return value.forEach((item) => relative(item, collection, at));
            if (value === null || typeof value !== 'object') return;
            if (isBinding(value)) {
                const field = fieldOfRelative(value['@path']);
                if (field) fields.push({ collection, field, at });
                return;
            }
            if (isCall(value) && value['@call'] === 'formatString' && typeof value.args?.value === 'string') {
                try {
                    for (const part of parseFormatString(value.args.value)) {
                        const field = typeof part !== 'string' && 'path' in part ? fieldOfRelative(part.path) : null;
                        if (field) fields.push({ collection, field, at });
                    }
                } catch {
                    // Unreadable: validateSurface says so.
                }
            }
            for (const item of Object.values(value)) relative(item, collection, at);
        };

        /** A template's components, from its own down (not into a template within it, whose items are another list's). */
        const template = (id: string, collection: string, seen: Set<string>): void => {
            const found = byId.get(id);
            if (!found || seen.has(id)) return;
            seen.add(id);
            const { component, index } = found;
            const at = componentAt(component, index);
            for (const [key, value] of Object.entries(component)) if (key !== 'id' && key !== 'component' && key !== 'children' && key !== 'child') relative(value, collection, at);
            for (const ref of referencesOf(component).ids) template(ref.id, collection, seen);
        };

        /** Record functions anywhere in a component: their collection, and the keys they write. */
        const functions = (value: unknown, at: string): void => {
            if (Array.isArray(value)) return value.forEach((item) => functions(item, at));
            if (value === null || typeof value !== 'object') return;
            if (isCall(value) && (RECORD_FUNCTION_NAMES as readonly string[]).includes(value['@call'])) {
                const args = value.args ?? {};
                if (typeof args.collection === 'string') {
                    collections.push({ collection: args.collection, at });
                    const keys = value['@call'] === 'addRecord' ? args.record : value['@call'] === 'changeRecord' ? args.fields : null;
                    if (keys && typeof keys === 'object' && !Array.isArray(keys)) for (const field of Object.keys(keys)) fields.push({ collection: args.collection, field, at });
                }
            }
            for (const item of Object.values(value)) functions(item, at);
        };

        view.components.forEach((component, index) => {
            const at = componentAt(component, index);
            functions(component, at);
            const rows = collectionOf(isBinding(component.rows) ? component.rows['@path'] : null);
            if (rows && component.component === 'Table') {
                for (const column of Array.isArray(component.columns) ? (component.columns as { field?: unknown }[]) : [])
                    if (typeof column?.field === 'string') fields.push({ collection: rows, field: column.field, at });
                const group = component.groupBy as { field?: unknown } | undefined;
                if (typeof group?.field === 'string') fields.push({ collection: rows, field: group.field, at });
                for (const rowAction of Array.isArray(component.rowActions) ? (component.rowActions as { action?: unknown }[]) : []) relative(rowAction?.action, rows, at);
            }
            if (rows && component.component === 'Chart') {
                for (const axis of [component.x, ...(Array.isArray(component.y) ? component.y : [component.y])]) if (typeof axis === 'string') fields.push({ collection: rows, field: axis, at });
            }
            const children = component.children as { componentId?: unknown; path?: unknown } | undefined;
            if (children && !Array.isArray(children) && typeof children.componentId === 'string') {
                const collection = collectionOf(children.path);
                if (collection) template(children.componentId, collection, new Set());
            }
        });
        return { fields, collections };
    }
}
