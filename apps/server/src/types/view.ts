import z from 'zod';
import type { A2uiComponent, AgentMessage, SurfaceMessage } from '@jarvis/a2ui';

import { IdSchema, IsoDate } from './common.ts';
import { RecordQuerySchema, UserCollectionNameSchema } from './record.ts';

// Saved views (docs/a2ui.md, Saved views): a screen built once over the owner's records and kept, its components
// (A2UI, the `view` profile), the queries that fill its data, and the collections its buttons may change. Plain
// interfaces of the same shapes are in `apps/api`.

/** The limits (docs/a2ui.md, The record; Its data: sources): each one constant. The components' and data's are the package's. */
export const VIEW_LIMITS = {
    name: 60,
    icon: 16,
    description: 300,
    /** The `user.*` collections its buttons may change. */
    collections: 5,
    /** Its queries. */
    sources: 8,
    components: 300
} as const;

/** A source's name: the top key of the data model its answer goes under (`/meals`), so a plain identifier. */
export const SourceNameSchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,39}$/, 'a source is named like a key: letters, digits and _, starting with a letter: "meals"');

/** One component of the flat list, as stored: JSON, checked whole with `@jarvis/a2ui`'s `validateSurface` (profile `view`). */
const ViewComponentSchema = z.record(z.string(), z.json());

const ViewSourcesSchema = z.record(SourceNameSchema, RecordQuerySchema).refine((sources) => Object.keys(sources).length <= VIEW_LIMITS.sources, `at most ${VIEW_LIMITS.sources} sources`);

export const ViewSchema = z.object({
    _id: IdSchema,
    /** Unique without case, as a skill's. */
    name: z.string().trim().min(1).max(VIEW_LIMITS.name),
    /** An emoji; '' for none. */
    icon: z.string().trim().max(VIEW_LIMITS.icon),
    /** For the model: what it shows. */
    description: z.string().trim().max(VIEW_LIMITS.description),
    /** The `user.*` collections its buttons may change: stored with the view, never taken from a call. */
    collections: z.array(UserCollectionNameSchema).max(VIEW_LIMITS.collections),
    /** Each fills `/<name>` of its data model when it opens: a Records query. */
    sources: ViewSourcesSchema,
    /** The rest of its starting data (a draft's empty fields). */
    dataModel: z.record(z.string(), z.json()),
    /** The flat list, `root` among them. */
    components: z.array(ViewComponentSchema).min(1).max(VIEW_LIMITS.components),
    createdAt: IsoDate,
    updatedAt: IsoDate
});
export type View = Omit<z.infer<typeof ViewSchema>, 'components' | 'dataModel'> & { components: A2uiComponent[]; dataModel: Record<string, unknown> };

/** A view made (the `view__create` tool's, step 9; the one-off conversion's): checked whole before it is saved. */
export const ViewCreateSchema = z
    .object({
        name: ViewSchema.shape.name,
        icon: ViewSchema.shape.icon.optional(),
        description: ViewSchema.shape.description.optional(),
        collections: ViewSchema.shape.collections,
        sources: ViewSourcesSchema.optional(),
        dataModel: ViewSchema.shape.dataModel.optional(),
        components: ViewSchema.shape.components
    })
    .strict();
export type ViewCreate = Omit<z.infer<typeof ViewCreateSchema>, 'components' | 'dataModel'> & { components: A2uiComponent[]; dataModel?: Record<string, unknown> };

/** `PUT /assistant/view/:id`: what the screen changes (Rename, Icon); the rest is changed by talking. */
export const ViewUpdateSchema = z
    .object({
        name: ViewSchema.shape.name.optional(),
        icon: ViewSchema.shape.icon.optional(),
        description: ViewSchema.shape.description.optional()
    })
    .strict();
export type ViewUpdate = z.infer<typeof ViewUpdateSchema>;

/** What no longer fits in a view (docs/a2ui.md, When a collection's fields change). */
export type ViewProblemKind = 'collectionMissing' | 'fieldMissing' | 'sourceInvalid' | 'surfaceInvalid';

/**
 * A problem of a view: what, the collection and field it is about, where in the view (`sources/meals`,
 * `components/7`), and in words for the model ("components/7 (Table 'meal_table'): uses km, which user.car no longer
 * has"). The screen says it through `t()` from `kind`, `collection` and `field`.
 */
export interface ViewProblem {
    kind: ViewProblemKind;
    collection: string | null;
    field: string | null;
    at: string;
    message: string;
}

/** A view as the list gives it: no components or sources, and its problems. */
export interface ViewSummary {
    _id: number;
    name: string;
    icon: string;
    description: string;
    collections: string[];
    updatedAt: Date;
    problems: ViewProblem[];
}

/** `GET /assistant/view`: every view, by name. */
export interface ViewListView {
    views: ViewSummary[];
}

/** `GET /assistant/view/:id`: the view as stored, and its problems. */
export interface ViewDetail extends View {
    problems: ViewProblem[];
}

/**
 * `GET /assistant/view/:id/open`: one `createSurface` (`view_<id>`), its data filled from the sources; what no longer
 * fits (drawn anyway, a missing field empty); and how many records each rows source matched, to say when there are more.
 */
export interface ViewOpen {
    messages: [SurfaceMessage];
    problems: ViewProblem[];
    totals: Record<string, number>;
}

/** `POST /assistant/view/:id/call`: `agentFunctionResponse`, then an `updateDataModel` per source that changed. */
export interface ViewCallAnswer {
    messages: AgentMessage[];
}
