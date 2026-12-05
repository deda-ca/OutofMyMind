import z from 'zod';
import { IdSchema, IsoDate } from './common.ts';
import { FILE_MAX_BYTES } from '../utility/workspace-folder.ts';

// Assistant → Workspace (docs/workspace.md): the text files in the data folder's `workspace/`, the ones Jarvis keeps with its Files
// tool, browsed as a tree, read aloud and edited. A file is named by its path in that folder: `recipes/soup.md`.

/** A path in the workspace, as the tree gives it: `recipes/soup.md`. */
export const WorkspacePathSchema = z.string().trim().min(1).max(500);

/** `?path=`: the file to open. */
export const WorkspaceReadQuerySchema = z.object({ path: WorkspacePathSchema });

/** `?path=&token=`: an audio or video file to play, with its link token (docs/auth.md, Link tokens). */
export const WorkspaceMediaQuerySchema = z.object({ path: WorkspacePathSchema, token: z.string().max(4096).optional() });

/** A URL's token to play one audio or video file, and when it stops working. */
export interface WorkspaceMediaLink {
    token: string;
    expireAt: Date;
}

/**
 * Saving a file's text. `updatedAt`: when it was last changed as the editor knows it; absent: saved over whatever is there.
 * `version`: a save you mean (Ctrl+S, the Save button), made a version in the ledger; without it, an autosave, which
 * makes none (docs/ledger-db.md, When a version is made).
 */
export const WorkspaceSaveSchema = z.object({
    path: WorkspacePathSchema,
    text: z.string().max(FILE_MAX_BYTES),
    updatedAt: IsoDate.optional(),
    version: z.boolean().optional()
});

export type WorkspaceSave = z.infer<typeof WorkspaceSaveSchema>;

/** A file or folder in the tree. */
export interface WorkspaceEntry {
    path: string;
    folder: boolean;
    /** A file's size in bytes; 0 for a folder. */
    bytes: number;
    updatedAt: Date;
}

/** An open file: its text, and when it last changed (sent back when saving, to notice a change made meanwhile). */
export interface WorkspaceContent {
    path: string;
    text: string;
    bytes: number;
    updatedAt: Date;
}

/** `POST /assistant/workspace/version`: the file left (another opened, the page closed): what autosave wrote since its last version, made one. */
export const WorkspaceVersionSchema = z.object({ path: WorkspacePathSchema }).strict();

/**
 * A file's record in the ledger (docs/ledger-db.md, The workspace's history), `workspace.file`: one per file, by path,
 * each save you mean, each change by Jarvis and each change outside Jarvis a version of it. `content` is its bytes'
 * record in `workspace.content`, the same bytes stored once; `null` when they aren't kept (a type the history doesn't
 * keep, or larger than its size).
 */
export const WorkspaceFileSchema = z.object({
    _id: IdSchema,
    /** Its path in the workspace: `recipes/soup.md`. A rename is a new version with the new path. */
    path: z.string().min(1).max(1000),
    bytes: z.int().nonnegative(),
    /** Its MIME type, from its name (or its bytes, for a name without a known extension). */
    type: z.string().min(1).max(200),
    /** SHA-256 of its bytes, in hex. */
    hash: z.string().regex(/^[0-9a-f]{64}$/),
    content: IdSchema.nullable()
});
export type WorkspaceFile = z.output<typeof WorkspaceFileSchema>;

/** A file's record, as the screen asks for it: its id for its History, and whether its versions keep its content. */
export interface WorkspaceFileInfo {
    id: number;
    path: string;
    bytes: number;
    type: string;
    /** Its content is kept: it can be restored, and a delete undone. */
    kept: boolean;
}

/** One version of a file, opened from its History: its text when it is text and kept. */
export interface WorkspaceVersion {
    id: number;
    version: number;
    path: string;
    bytes: number;
    type: string;
    /** The version is a delete. */
    deleted: boolean;
    /** Its text: `null` when its content isn't kept, or isn't text. */
    text: string | null;
}

/** `GET /assistant/workspace/file?path=`, and `GET /assistant/workspace/file/:id/version/:version`. */
export const WorkspaceFileQuerySchema = z.object({ path: WorkspacePathSchema });
export const WorkspaceVersionParamsSchema = z.object({ id: z.coerce.number().pipe(IdSchema), version: z.coerce.number().pipe(z.int().positive()) });

// The trash (docs/workspace.md, Trash): a deleted text file comes back from its history; any other file is moved to
// `system/trash/` with a record here, and moved back on Restore.

/**
 * A file moved to the trash (`workspace.trash`): where it was, what it was, who deleted it and when. `file` is its record
 * in `workspace.file` (deleted, in the same change); `stored`, its folder in `system/trash/` (the file keeps its name in it).
 */
export const WorkspaceTrashSchema = z.object({
    _id: IdSchema,
    /** Its path in the workspace when it was deleted. */
    path: z.string().min(1).max(1000),
    file: IdSchema,
    stored: z.string().regex(/^[a-z0-9-]{1,64}$/),
    bytes: z.int().nonnegative(),
    type: z.string().min(1).max(200),
    hash: z.string().regex(/^[0-9a-f]{64}$/),
    deletedAt: IsoDate,
    by: z.enum(['owner', 'jarvis', 'system']),
    conversationId: IdSchema.optional()
});
export type WorkspaceTrash = z.output<typeof WorkspaceTrashSchema>;

/**
 * A file in the trash, as the Trash list shows it: a deleted text file (from its history) or a moved one (from the trash
 * folder), the same to the screen. `id` is its file's record, which Restore takes.
 */
export interface WorkspaceTrashItem {
    id: number;
    path: string;
    bytes: number;
    type: string;
    deletedAt: Date;
    by: 'owner' | 'jarvis' | 'system';
    conversationId?: number;
}

/** `POST /assistant/workspace/trash/:id/restore`: `as`, another path when its own is taken. */
export const WorkspaceTrashParamsSchema = z.object({ id: z.coerce.number().pipe(IdSchema) });
export const WorkspaceRestoreSchema = z.object({ as: WorkspacePathSchema.optional() }).strict();
