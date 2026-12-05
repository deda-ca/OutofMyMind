import type { Database, StoredRecordCollection } from '../db/index.ts';
import { AppError, StatusCode, type AppErrorIssue, type Logger } from '../utility/index.ts';
import {
    RECORD_LIMITS,
    RECORD_NAME_PATTERN,
    USER_COLLECTION_PREFIX,
    type Id,
    type RecordCollectionChange,
    type RecordCollectionCreate,
    type RecordCollectionView,
    type RecordField,
    type RecordFind,
    type RecordInfo,
    type RecordInput,
    type RecordQuery,
    type RecordQueryResult,
    type RecordRow,
    type RecordValue
} from '../types/index.ts';
import { checkFields, fieldsToStored, normalizeField, nounFromName, prepareRecord, storedToFields, titleFieldOf, valueProblem } from './record-fields.ts';
import { checkQuery, runQuery, type CheckedQuery } from './record-query.ts';

/** What the records model receives. `now` is for tests. */
export interface RecordContext {
    logger: Logger;
    db: Database;
    now?: () => Date;
    /** The views that use a collection (docs/a2ui.md): the view model's, made after this one. None: no view uses any. */
    views?: (collection: string) => Promise<{ id: number; name: string }[]>;
}

/** Who a query is run for: the tool (20 rows unless asked, 200 at most) or a view and the screen (1,000, 5,000). */
export type RecordQueryFor = 'tool' | 'view';

/** What uses a collection: the views showing it and the skills naming it. */
export interface RecordUsers {
    views: { id: number; name: string }[];
    skills: { id: number; name: string }[];
}

/** A step from one version of a collection's fields to the next, as the ledger takes it. */
type Step = { rename: [string, string] } | { add: { field: string; value: unknown } } | { drop: string };

/** A collection's change worked out, before it is written: what it does in words, and what it touches. */
export interface RecordCollectionPlan {
    /** The collection's whole name now. */
    name: string;
    /** Its new name, for a rename. */
    rename?: string;
    /** What it does, each in a few words: "renamed km to odometer", "added cost (number, $)". */
    done: string[];
    /** It changes the fields' checks: a new version of the schema, every record written again, not undone. */
    fieldsChange: boolean;
    /** How many records it touches. */
    records: number;
    /** The views and skills using the collection. */
    usedBy: RecordUsers;
    fields: RecordField[];
    info: RecordInfo;
    steps: Step[];
}

/** How many records a refusal names, at most. */
const NAMED_MAX = 3;

/** A problem in words, as a validation issue: the words the model reads, the English the screen falls back to. */
function issue(message: string): AppErrorIssue {
    return { code: 'custom', path: [], message, input: undefined } as AppErrorIssue;
}

/** Two names alike without case. */
const alike = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** How far apart two short words are (edits), for "did you mean". */
function distance(a: string, b: string): number {
    const row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
        let previous = row[0]!;
        row[0] = i;
        for (let j = 1; j <= b.length; j++) {
            const next = row[j]!;
            row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
            previous = next;
        }
    }
    return row[b.length]!;
}

/**
 * Records (docs/records.md): the one way into the `user.*` collections, for the tools, a view's buttons and the routes,
 * so the rules are in one place. It holds no state: each call reads the collections from the ledger (in memory), so an
 * undo of a collection's change needs no follower. A collection's name is taken with or without `user.`; nothing that
 * isn't `user.*` is ever opened.
 */
export class RecordModel {
    private readonly logger: Logger;
    private readonly db: Database;
    private readonly clock: () => Date;
    private readonly views: NonNullable<RecordContext['views']>;

    constructor(ctx: RecordContext) {
        this.logger = ctx.logger;
        this.db = ctx.db;
        this.clock = ctx.now ?? (() => new Date());
        this.views = ctx.views ?? (async () => []);
    }

    public start(): void {
        this.logger.debug('Record model started.');
    }

    public stop(): void {}

    /** The clock dates are worked out and said back by. */
    public now(): Date {
        return this.clock();
    }

    // ------------------------------------------------------------------ collections

    /** A name as given (`meal`, `user.meal`) made whole, or `api.record.nameInvalid`. */
    public wholeName(name: string): string {
        const short = name.trim().startsWith(USER_COLLECTION_PREFIX) ? name.trim().slice(USER_COLLECTION_PREFIX.length) : name.trim();
        if (!RECORD_NAME_PATTERN.test(short)) throw new AppError(StatusCode.BadRequest, 'api.record.nameInvalid', { params: { name } });
        return USER_COLLECTION_PREFIX + short;
    }

    /**
     * The views and skills that use a collection: the views that may change it or read it in a source (docs/a2ui.md); no
     * skills until skills have `collections` (A2UI's step 9).
     */
    public async usedBy(name: string): Promise<RecordUsers> {
        return { views: await this.views(name), skills: [] };
    }

    /** Every collection, in the order made. */
    public async collections(): Promise<RecordCollectionView[]> {
        return Promise.all(this.db.records.collections().map((stored) => this.view(stored)));
    }

    /** One collection; `api.record.collectionNotFound` (with the closest name as `data.closest`) when there is none. */
    public async collection(name: string): Promise<RecordCollectionView> {
        return this.view(this.stored(name));
    }

    /** A collection's fields, as Records reads them. */
    public fields(name: string): RecordField[] {
        const stored = this.stored(name);
        return storedToFields(stored.schema, stored.info);
    }

    /** Makes a collection (docs/records.md, Made and changed by talking): empty, undone with undo. */
    public async createCollection(input: RecordCollectionCreate): Promise<RecordCollectionView> {
        const name = this.wholeName(input.name);
        const all = this.db.records.collections();
        const taken = all.find((item) => alike(item.name, name));
        if (taken) throw new AppError(StatusCode.Conflict, 'api.record.nameTaken', { params: { name: taken.name } });
        if (all.length >= RECORD_LIMITS.collections) throw this.tooMany('collections', RECORD_LIMITS.collections);
        const problems = checkFields(input.fields);
        const fields = input.fields.map(normalizeField);
        if (input.title && !fields.some((field) => field.name === input.title)) problems.push(`The title "${input.title}" is not one of the fields.`);
        if (problems.length) throw new AppError(StatusCode.BadRequest, 'api.record.fieldsInvalid', { issues: problems.map(issue) });
        const stored = fieldsToStored(fields, { description: input.description, noun: input.noun, title: input.title, icon: input.icon });
        await this.db.records.create(name, stored);
        this.logger.info({ collection: name, fields: fields.length }, 'Collection made.');
        return this.collection(name);
    }

    /**
     * A collection's change worked out and checked, not written: the tool asks with it, then `changeCollection` writes it.
     * A rename is a call of its own; a kind changed is refused; every record is run through the new fields first, and the
     * change refused with how many wouldn't pass and the first few.
     */
    public async planChange(name: string, change: RecordCollectionChange): Promise<RecordCollectionPlan> {
        const stored = this.stored(name);
        const usedBy = await this.usedBy(stored.name);
        const current = storedToFields(stored.schema, stored.info);
        const { rename, ...rest } = change;
        if (rename !== undefined) {
            if (Object.values(rest).some((value) => value !== undefined)) throw this.refused(['Rename the collection in a call of its own: it is undone with undo, a change of its fields isn’t.']);
            const to = this.wholeName(rename);
            const taken = this.db.records.collections().find((item) => alike(item.name, to) && item.name !== stored.name);
            if (taken) throw new AppError(StatusCode.Conflict, 'api.record.nameTaken', { params: { name: taken.name } });
            return { name: stored.name, rename: to, done: [`renamed ${stored.name} to ${to}`], fieldsChange: false, records: 0, usedBy, fields: current, info: stored.info, steps: [] };
        }

        const problems: string[] = [];
        const done: string[] = [];
        const steps: Step[] = [];
        let fields = current.map((field) => ({ ...field }));
        let title = stored.info.title ?? null;
        const find = (wanted: string) => fields.find((field) => field.name === wanted) ?? fields.find((field) => alike(field.name, wanted));
        const fieldList = () => fields.map((field) => field.name).join(', ');

        for (const [from, to] of change.renameFields ?? []) {
            const field = find(from);
            if (!field) {
                problems.push(`${stored.name} has no field '${from}' (fields: ${fieldList()}).`);
                continue;
            }
            if (fields.some((other) => other !== field && alike(other.name, to))) {
                problems.push(`${stored.name} has a field '${to}' already.`);
                continue;
            }
            if (field.name === to) continue;
            steps.push({ rename: [field.name, to] });
            done.push(`renamed ${field.name} to ${to}`);
            if (title === field.name) title = to;
            field.name = to;
        }
        for (const wanted of change.drop ?? []) {
            const field = find(wanted);
            if (!field) {
                problems.push(`${stored.name} has no field '${wanted}' (fields: ${fieldList()}).`);
                continue;
            }
            steps.push({ drop: field.name });
            done.push(`dropped ${field.name}`);
            if (title === field.name) title = null;
            fields = fields.filter((other) => other !== field);
        }
        for (const edit of change.change ?? []) {
            const field = find(edit.name);
            if (!field) {
                problems.push(`${stored.name} has no field '${edit.name}' (fields: ${fieldList()}).`);
                continue;
            }
            if (edit.kind !== undefined && edit.kind !== field.kind) {
                problems.push(`${field.name}: a field's kind isn't changed. Add a new field, copy the values with records__change, and drop the old one.`);
                continue;
            }
            const before = JSON.stringify(field);
            const words: string[] = [];
            const set = <K extends keyof RecordField>(key: K, value: RecordField[K] | null | undefined, word: string) => {
                if (value === undefined) return;
                if (value === null) delete field[key];
                else field[key] = value;
                words.push(word);
            };
            set('required', edit.required, edit.required ? 'required' : 'not required');
            set('description', edit.description, 'its description');
            set('default', edit.default, edit.default === null ? 'no default' : `default ${String(edit.default)}`);
            set('unit', edit.unit, edit.unit === null ? 'no unit' : `unit ${edit.unit}`);
            set('options', edit.options, `options ${(edit.options ?? []).join(', ')}`);
            set('min', edit.min, edit.min === null ? 'no min' : `min ${edit.min}`);
            set('max', edit.max, edit.max === null ? 'no max' : `max ${edit.max}`);
            set('integer', edit.integer === false ? null : edit.integer, edit.integer ? 'whole numbers' : 'any number');
            if (edit.fill !== undefined) steps.push({ add: { field: field.name, value: edit.fill } });
            if (JSON.stringify(field) !== before) done.push(`changed ${field.name}: ${words.join(', ')}`);
        }
        for (const added of change.add ?? []) {
            const { fill, ...input } = added;
            if (find(input.name)) {
                problems.push(`${stored.name} has a field '${input.name}' already.`);
                continue;
            }
            const field = normalizeField(input);
            fields.push(field);
            if (fill !== undefined) steps.push({ add: { field: field.name, value: fill } });
            done.push(`added ${field.name}${fill !== undefined ? ` (${String(fill)} in the records already there)` : ''}`);
        }
        if (change.title !== undefined) {
            if (change.title !== null && !find(change.title)) problems.push(`The title "${change.title}" is not one of the fields.`);
            else {
                title = change.title === null ? null : find(change.title)!.name;
                done.push(title ? `records named by ${title}` : 'records named by the first text field');
            }
        }
        if (change.description !== undefined && change.description !== stored.info.description) done.push('its description');
        if (change.noun !== undefined) done.push(`a record is "${change.noun[0]}"`);
        if (change.icon !== undefined) done.push(`its icon ${change.icon}`);

        problems.push(...checkFields(fields));
        if (problems.length) throw new AppError(StatusCode.BadRequest, 'api.record.fieldsInvalid', { issues: problems.map(issue) });

        const next = fieldsToStored(fields, {
            description: change.description ?? stored.info.description,
            noun: change.noun ?? stored.info.noun,
            title,
            icon: change.icon ?? stored.info.icon
        });
        const fieldsChange = steps.length > 0 || JSON.stringify(next.schema) !== JSON.stringify(stored.schema);
        let records = 0;
        if (fieldsChange) {
            const rows = await this.db.records.all(stored.name);
            records = rows.length;
            const refusals = this.wouldFail(rows, steps, fields);
            if (refusals.length) throw this.refused(refusals, { records: refusals.length });
        }
        if (!done.length && !fieldsChange) done.push('nothing changed');
        return { name: stored.name, done, fieldsChange, records, usedBy, fields, info: next.info, steps };
    }

    /** Changes a collection, in one change: a rename, or its words and fields (docs/records.md, Made and changed by talking). */
    public async changeCollection(name: string, change: RecordCollectionChange): Promise<RecordCollectionPlan> {
        const plan = await this.planChange(name, change);
        if (plan.rename) {
            await this.db.records.rename(plan.name, plan.rename);
            this.logger.info({ from: plan.name, to: plan.rename }, 'Collection renamed.');
            return plan;
        }
        const stored = fieldsToStored(plan.fields, { description: plan.info.description, noun: plan.info.noun, title: plan.info.title, icon: plan.info.icon });
        await this.db.records.update(plan.name, { info: stored.info, ...(plan.fieldsChange ? { schema: { schema: stored.schema, steps: plan.steps } } : {}) });
        this.logger.info({ collection: plan.name, done: plan.done, fieldsChange: plan.fieldsChange }, 'Collection changed.');
        return plan;
    }

    /** Deletes a collection with every record, in one change, undone with undo; how many records went with it. */
    public async deleteCollection(name: string): Promise<number> {
        const stored = this.stored(name);
        await this.db.records.drop(stored.name);
        this.logger.info({ collection: stored.name, records: stored.count }, 'Collection deleted.');
        return stored.count;
    }

    /** Purges a collection: gone from the file, every version, never undone. Only with its whole name typed. */
    public async purgeCollection(name: string, confirm: string): Promise<void> {
        const stored = this.stored(name);
        if (confirm.trim() !== stored.name) throw new AppError(StatusCode.BadRequest, 'api.record.purgeConfirm', { params: { name: stored.name } });
        await this.db.records.purge(stored.name);
        this.logger.info({ collection: stored.name }, 'Collection purged.');
    }

    // ------------------------------------------------------------------ records

    /** A query checked against the collection's fields, or `api.record.queryInvalid` with the problems as `issues`. */
    public check(query: RecordQuery, purpose: RecordQueryFor): CheckedQuery {
        const fields = this.fields(query.collection);
        const tool = purpose === 'tool';
        const checked = checkQuery(query, fields, {
            now: this.now(),
            defaultLimit: tool ? RECORD_LIMITS.toolRowsDefault : RECORD_LIMITS.viewRowsDefault,
            maxLimit: tool ? RECORD_LIMITS.toolRows : RECORD_LIMITS.viewRows
        });
        if ('issues' in checked) throw new AppError(StatusCode.BadRequest, 'api.record.queryInvalid', { issues: checked.issues.map(issue) });
        return checked.query;
    }

    /** Runs a query (docs/records.md, The query): rows, a page of them, or one figure. Collection with or without `user.`. */
    public async find(query: RecordFind & { collection: string }, purpose: RecordQueryFor): Promise<{ result: RecordQueryResult; query: CheckedQuery }> {
        const collection = this.stored(query.collection).name;
        const checked = this.check({ ...query, collection }, purpose);
        return { result: runQuery(await this.db.records.all(collection), checked), query: checked };
    }

    /** Adds records, in one change, the defaults filled in and dates as said worked out; as stored, with their ids. */
    public async add(name: string, inputs: RecordInput[]): Promise<RecordRow[]> {
        const stored = this.stored(name);
        if (inputs.length > RECORD_LIMITS.perCall) throw this.tooMany('perCall', RECORD_LIMITS.perCall);
        if (stored.count + inputs.length > RECORD_LIMITS.records) throw this.tooMany('records', RECORD_LIMITS.records);
        const inAll = this.db.records.collections().reduce((total, item) => total + item.count, 0);
        if (inAll + inputs.length > RECORD_LIMITS.recordsInAll) throw this.tooMany('recordsInAll', RECORD_LIMITS.recordsInAll);
        const fields = storedToFields(stored.schema, stored.info);
        const now = this.now();
        const problems: string[] = [];
        const records = inputs.map((input, index) => {
            const { record, issues } = prepareRecord(fields, input, { now });
            const at = inputs.length > 1 ? `${stored.name} record ${index + 1}` : stored.name;
            problems.push(...issues.map((text) => `${at}: ${text}`), ...this.sizeProblem(record, at));
            return record;
        });
        if (problems.length) throw new AppError(StatusCode.UnprocessableEntity, 'api.record.invalid', { issues: problems.map(issue) });
        const ids = await this.db.records.insertMany(stored.name, records);
        return records.map((record, index) => ({ _id: ids[index]!, ...record }) as RecordRow);
    }

    /** Changes records, in one change: each `{ id, fields }`, `null` or `""` taking a field off; as they are now. */
    public async change(name: string, changes: { id: Id; fields: RecordInput }[]): Promise<RecordRow[]> {
        const stored = this.stored(name);
        if (changes.length > RECORD_LIMITS.perCall) throw this.tooMany('perCall', RECORD_LIMITS.perCall);
        const fields = storedToFields(stored.schema, stored.info);
        const now = this.now();
        const problems: string[] = [];
        const records: RecordRow[] = [];
        for (const { id, fields: input } of changes) {
            const current = await this.db.records.get(stored.name, id);
            if (!current) throw new AppError(StatusCode.NotFound, 'api.record.notFound', { params: { collection: stored.name, id } });
            const { record, issues } = prepareRecord(fields, input, { now, current });
            const at = `${stored.name} ${id}`;
            problems.push(...issues.map((text) => `${at}: ${text}`), ...this.sizeProblem(record, at));
            records.push({ _id: id, ...record } as RecordRow);
        }
        if (problems.length) throw new AppError(StatusCode.UnprocessableEntity, 'api.record.invalid', { issues: problems.map(issue) });
        if (!(await this.db.records.replaceMany(stored.name, records))) throw new AppError(StatusCode.NotFound, 'api.record.notFound', { params: { collection: stored.name, id: changes[0]!.id } });
        return records;
    }

    /** Deletes records, in one change (each a version, undone like any); `api.record.notFound` when one isn't there. */
    public async delete(name: string, ids: Id[]): Promise<RecordRow[]> {
        const stored = this.stored(name);
        if (ids.length > RECORD_LIMITS.perCall) throw this.tooMany('perCall', RECORD_LIMITS.perCall);
        const records: RecordRow[] = [];
        for (const id of new Set(ids)) {
            const record = await this.db.records.get(stored.name, id);
            if (!record) throw new AppError(StatusCode.NotFound, 'api.record.notFound', { params: { collection: stored.name, id } });
            records.push(record);
        }
        await this.db.records.deleteMany(
            stored.name,
            records.map((record) => record._id)
        );
        return records;
    }

    /** Records by id, as stored, for an ask to show; the ones not there left out. */
    public async get(name: string, ids: Id[]): Promise<RecordRow[]> {
        const stored = this.stored(name);
        const records: RecordRow[] = [];
        for (const id of ids) {
            const record = await this.db.records.get(stored.name, id);
            if (record) records.push(record);
        }
        return records;
    }

    // ------------------------------------------------------------------ helpers

    /** A collection as stored, by its name with or without `user.`; `api.record.collectionNotFound` when there is none. */
    private stored(name: string): StoredRecordCollection {
        const short = name.trim().replace(/^user\./, '');
        const whole = USER_COLLECTION_PREFIX + short;
        const all = this.db.records.collections();
        const found = all.find((item) => item.name === whole) ?? all.find((item) => alike(item.name, whole));
        if (found) return found;
        const closest = all
            .map((item) => ({ name: item.name, far: distance(item.name.toLowerCase(), whole.toLowerCase()) }))
            .filter((item) => item.far <= 3)
            .sort((a, b) => a.far - b.far)[0]?.name;
        throw new AppError(StatusCode.NotFound, 'api.record.collectionNotFound', { params: { name: whole }, data: { closest: closest ?? null } });
    }

    /** A collection as the routes and tools give it. */
    private async view(stored: StoredRecordCollection): Promise<RecordCollectionView> {
        const fields = storedToFields(stored.schema, stored.info);
        const last = stored.count ? await this.db.records.lastAdded(stored.name) : null;
        const users = await this.usedBy(stored.name);
        return {
            name: stored.name,
            description: stored.info.description,
            noun: stored.info.noun ?? nounFromName(stored.name),
            title: titleFieldOf(fields, stored.info.title),
            icon: stored.info.icon ?? '',
            fields,
            count: stored.count,
            last: last ? last.toISOString() : null,
            views: users.views,
            skills: users.skills
        };
    }

    /**
     * The records that wouldn't pass the new fields, carried through the steps as the ledger will carry them, in words:
     * "12 records are 'Snack' in meal, which isn't one of its options: change them first, or keep the option".
     */
    private wouldFail(rows: RecordRow[], steps: Step[], fields: RecordField[]): string[] {
        const failing = new Map<string, Id[]>();
        const note = (key: string, id: Id) => failing.set(key, [...(failing.get(key) ?? []), id]);
        for (const row of rows) {
            const record: Record<string, unknown> = { ...row };
            for (const step of steps) {
                if ('rename' in step) {
                    const [from, to] = step.rename;
                    if (from in record) {
                        record[to] = record[from];
                        delete record[from];
                    }
                } else if ('drop' in step) delete record[step.drop];
                else if (!(step.add.field in record)) record[step.add.field] = step.add.value;
            }
            for (const field of fields) {
                const value = record[field.name];
                if (value === undefined) {
                    if (field.required) note(`${field.name}\u0000missing`, row._id);
                    continue;
                }
                if (valueProblem(field, value)) note(`${field.name}\u0000${JSON.stringify(value)}`, row._id);
            }
        }
        const words: string[] = [];
        for (const [key, ids] of failing) {
            const [name, value] = key.split('\u0000') as [string, string];
            const field = fields.find((item) => item.name === name)!;
            const some = `${ids.length} record${ids.length === 1 ? '' : 's'} (${ids.slice(0, NAMED_MAX).join(', ')}${ids.length > NAMED_MAX ? ', …' : ''})`;
            if (value === 'missing') words.push(`${some} have no ${name}: give fill, the value for the records already there, or keep it optional.`);
            else
                words.push(
                    `${some} have ${name} ${value}, which ${valueProblem(field, JSON.parse(value) as RecordValue)!.replace(/ \(got .*\)$/, '')}: change them first, or keep the field as it is.`
                );
        }
        return words;
    }

    private sizeProblem(record: Record<string, RecordValue>, at: string): string[] {
        const bytes = Buffer.byteLength(JSON.stringify(record));
        return bytes > RECORD_LIMITS.recordBytes ? [`${at}: is ${Math.ceil(bytes / 1024)} KB, over ${RECORD_LIMITS.recordBytes / 1024} KB a record`] : [];
    }

    private tooMany(what: string, limit: number): AppError {
        return new AppError(StatusCode.Conflict, 'api.record.tooMany', { params: { what, limit } });
    }

    private refused(problems: string[], params: Record<string, number> = {}): AppError {
        return new AppError(StatusCode.Conflict, 'api.record.changeRefused', { params: { records: 0, ...params }, issues: problems.map(issue) });
    }
}
