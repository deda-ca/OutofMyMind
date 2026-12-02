import z from 'zod';
import { IsoDate } from './common.ts';
import { FILE_MAX_BYTES } from '../utility/files-folder.ts';

// Assistant → Files (docs/files.md): the text files in the data folder's `files/`, the ones Jarvis keeps with its Files
// tool, browsed as a tree, read aloud and edited. A file is named by its path in that folder: `recipes/soup.md`.

/** A path in the files folder, as the tree gives it: `recipes/soup.md`. */
export const FilePathSchema = z.string().trim().min(1).max(500);

/** `?path=`: the file to open. */
export const FileReadQuerySchema = z.object({ path: FilePathSchema });

/** Saving a file's text. `updatedAt`: when it was last changed as the editor knows it; absent: saved over whatever is there. */
export const FileSaveSchema = z.object({
    path: FilePathSchema,
    text: z.string().max(FILE_MAX_BYTES),
    updatedAt: IsoDate.optional()
});

export type FileSave = z.infer<typeof FileSaveSchema>;

/** A file or folder in the tree. */
export interface FileEntry {
    path: string;
    folder: boolean;
    /** A file's size in bytes; 0 for a folder. */
    bytes: number;
    updatedAt: Date;
}

/** An open file: its text, and when it last changed (sent back when saving, to notice a change made meanwhile). */
export interface FileContent {
    path: string;
    text: string;
    bytes: number;
    updatedAt: Date;
}
