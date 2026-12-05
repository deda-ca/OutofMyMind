/**
 * The routes (docs/ledger-viewer.md, The routes), in no server framework: a method, a path relative to the mount and
 * the query string in; a status and a JSON body out. Every parameter is checked with zod; anything but GET is `405`; a
 * refusal is a code, never a sentence. Anything else thrown (the database closed, the disk failing) is the host's.
 */
import { z } from 'zod';

import { ERROR_STATUS, matchRoute, type RecordFilter, type ViewerErrorCode } from '../api/index.ts';
import { ViewerError, type Viewer } from './viewer.ts';

export interface ViewerHttpRequest {
    method: string;
    /** Relative to where the routes are mounted: `/collections/app.todo/records`. */
    path: string;
    /** The query string's values, as the host's framework parsed them. */
    query: Record<string, unknown>;
}

export interface ViewerHttpResponse {
    status: number;
    body: unknown;
}

export type ViewerHandler = (request: ViewerHttpRequest) => Promise<ViewerHttpResponse>;

const Id = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const Count = z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const Limit = z.coerce.number().int().min(1).max(100_000);
const Flag = z.enum(['1', 'true', '0', 'false']).transform((value) => value === '1' || value === 'true');
const Text = z.string().min(1).max(1000);
const Name = z.string().min(1).max(200);
const Time = z.iso.datetime({ offset: true });

const RecordsQuerySchema = z.strictObject({
    after: Id.optional(),
    before: Id.optional(),
    limit: Limit.optional(),
    order: z.enum(['asc', 'desc']).optional(),
    sort: Name.optional(),
    previews: Flag.optional(),
    id: Id.optional(),
    parent: Id.optional(),
    deleted: Flag.optional(),
    field: Name.optional(),
    value: z.string().max(1000).optional(),
    contains: Text.optional()
});

const ChangesQuerySchema = z.object({
    before: Id.optional(),
    limit: Limit.optional(),
    collection: Name.optional(),
    id: Id.optional(),
    since: Time.optional(),
    until: Time.optional(),
    purges: Flag.optional()
});

const ChangeQuerySchema = z.strictObject({ after: Count.optional(), limit: Limit.optional() });
const HealthQuerySchema = z.strictObject({ check: Flag.optional() });
const EmptyQuery = z.strictObject({});

function refuse(code: ViewerErrorCode): ViewerHttpResponse {
    return { status: ERROR_STATUS[code], body: { error: code } };
}

/** A query's values: one each (a value given twice is refused), strings only. */
function single(query: Record<string, unknown>): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(query)) {
        if (value === undefined) continue;
        if (typeof value !== 'string') throw new ViewerError('bad-request', `${key} is given more than once`);
        out[key] = value;
    }
    return out;
}

/** The one filter of a records query; two at once is refused (one filter at a time, in v1). */
function filterOf(query: z.output<typeof RecordsQuerySchema>): RecordFilter {
    const filters: RecordFilter[] = [];
    if (query.id !== undefined) filters.push({ kind: 'id', id: query.id });
    if (query.parent !== undefined) filters.push({ kind: 'parent', parent: query.parent });
    if (query.deleted) filters.push({ kind: 'deleted' });
    if (query.field !== undefined) filters.push({ kind: 'field', field: query.field, value: query.value ?? '' });
    else if (query.value !== undefined) throw new ViewerError('bad-request', 'value needs field');
    if (query.contains !== undefined) filters.push({ kind: 'contains', text: query.contains });
    if (filters.length > 1) throw new ViewerError('bad-request', 'One filter at a time');
    if (query.after !== undefined && query.before !== undefined) throw new ViewerError('bad-request', 'after or before, not both');
    return filters[0] ?? { kind: 'none' };
}

function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new ViewerError('bad-request', parsed.error.message);
    return parsed.data;
}

export function viewerHandler(viewer: Viewer): ViewerHandler {
    return async (request) => {
        if (request.method.toUpperCase() !== 'GET') return { status: 405, body: { error: 'bad-request' } };
        try {
            const matched = matchRoute(request.path.startsWith('/') ? request.path : `/${request.path}`);
            if (!matched) return refuse('not-found');
            const query = single(request.query);
            const { params } = matched;
            switch (matched.route) {
                case 'collections':
                    parse(EmptyQuery, query);
                    return { status: 200, body: await viewer.collections() };
                case 'schema':
                    parse(EmptyQuery, query);
                    return { status: 200, body: await viewer.schema(params.name) };
                case 'records': {
                    const parsed = parse(RecordsQuerySchema, query);
                    const filter = filterOf(parsed);
                    const body = await viewer.records(params.name, {
                        filter,
                        after: parsed.after,
                        before: parsed.before,
                        limit: parsed.limit,
                        order: parsed.order,
                        sort: parsed.sort,
                        previews: parsed.previews
                    });
                    return { status: 200, body };
                }
                case 'record':
                    parse(EmptyQuery, query);
                    return { status: 200, body: await viewer.record(params.name, parse(Id, params.id)) };
                case 'version':
                    parse(EmptyQuery, query);
                    return { status: 200, body: await viewer.version(params.name, parse(Id, params.id), parse(Id, params.v)) };
                case 'changes': {
                    const meta: Record<string, string> = {};
                    const rest: Record<string, string> = {};
                    for (const [key, value] of Object.entries(query)) {
                        if (key.startsWith('meta.')) meta[parse(Name, key.slice(5))] = parse(z.string().max(1000), value);
                        else rest[key] = value;
                    }
                    const parsed = parse(ChangesQuerySchema.strict(), rest);
                    return { status: 200, body: await viewer.changes({ ...parsed, meta }) };
                }
                case 'change': {
                    const parsed = parse(ChangeQuerySchema, query);
                    return { status: 200, body: await viewer.change(parse(Id, params.id), parsed) };
                }
                case 'health': {
                    const parsed = parse(HealthQuerySchema, query);
                    return { status: 200, body: await viewer.health(parsed.check ?? false) };
                }
            }
            return refuse('not-found');
        } catch (error) {
            if (error instanceof ViewerError) return refuse(error.code);
            throw error;
        }
    };
}
