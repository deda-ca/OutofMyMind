import z from 'zod';
import { IsoDate } from './common.ts';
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

/** Saving a file's text. `updatedAt`: when it was last changed as the editor knows it; absent: saved over whatever is there. */
export const WorkspaceSaveSchema = z.object({
    path: WorkspacePathSchema,
    text: z.string().max(FILE_MAX_BYTES),
    updatedAt: IsoDate.optional()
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
