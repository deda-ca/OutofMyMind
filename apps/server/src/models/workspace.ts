import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError, StatusCode, type Logger } from '../utility/index.ts';
import { FILE_IMAGE_TYPES, FILE_MAX_BYTES, FILE_MEDIA_TYPES, FolderPathError, isText, resolveInFolder, walkFolder, writeAtomic } from '../utility/workspace-folder.ts';
import type { WorkspaceContent, WorkspaceEntry, WorkspaceSave } from '../types/index.ts';

/** The largest image, in bytes: a photo straight from a phone. */
export const FILE_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

/** What the file model receives. */
export interface WorkspaceContext {
    logger: Logger;
    /** The workspace: `<data>/workspace/`, the Workspace tool's (docs/tools.md, Built-in tools). */
    dir: string;
}

/**
 * Assistant → Workspace (docs/workspace.md): the files Jarvis keeps with its Workspace tool, as a tree, opened and saved from the
 * screen. The same folder and the same rules as the tool (`utility/workspace-folder.ts`): nothing outside it, no dot names,
 * text only, 256 KB a file. A save names when the file last changed as the editor knew it, so a change made meanwhile
 * (Jarvis writing it) isn't lost without asking.
 */
export class WorkspaceModel {
    private readonly logger: Logger;
    private readonly dir: string;

    constructor(ctx: WorkspaceContext) {
        this.logger = ctx.logger;
        this.dir = path.resolve(ctx.dir);
    }

    public start(): void {
        this.logger.debug('File model started.');
    }

    public stop(): void {}

    /** Every file and folder, by path (a folder before what is in it). */
    public async list(): Promise<WorkspaceEntry[]> {
        const entries = await walkFolder(this.dir, this.dir, { folders: true });
        return entries.map((entry) => ({ path: entry.name, folder: entry.folder, bytes: entry.bytes, updatedAt: entry.changed })).sort((a, b) => a.path.localeCompare(b.path));
    }

    /** A file's text. `404 api.workspace.notFound`, `422 api.workspace.tooLarge`, `422 api.workspace.notText`. */
    public async read(name: string): Promise<WorkspaceContent> {
        const file = await this.resolve(name);
        const stat = await this.statFile(file, name);
        if (stat.size > FILE_MAX_BYTES) throw new AppError(StatusCode.UnprocessableEntity, 'api.workspace.tooLarge', { params: { size: FILE_MAX_BYTES / 1024 } });
        const text = await fs.readFile(file, 'utf8');
        if (!isText(text)) throw new AppError(StatusCode.UnprocessableEntity, 'api.workspace.notText');
        return { path: name, text, bytes: stat.size, updatedAt: stat.mtime };
    }

    /**
     * An image in the folder, to show in a file or on its own: its bytes and type. `422 api.workspace.notImage` for anything
     * but an image type, `422 api.workspace.tooLarge` past `FILE_IMAGE_MAX_BYTES`.
     */
    public async image(name: string): Promise<{ type: string; bytes: Buffer }> {
        const { file, type, bytes } = await this.imageFile(name);
        if (bytes > FILE_IMAGE_MAX_BYTES) throw new AppError(StatusCode.UnprocessableEntity, 'api.workspace.tooLarge', { params: { size: FILE_IMAGE_MAX_BYTES / 1024 } });
        return { type, bytes: await fs.readFile(file) };
    }

    /**
     * An image in the folder as it is now, without reading it: its type, size and when it last changed (the phone is sent
     * one again only once it changed, docs/android.md, Images). `422 api.workspace.notImage`, `404 api.workspace.notFound`.
     */
    public async imageInfo(name: string): Promise<{ type: string; bytes: number; updatedAt: Date }> {
        const { type, bytes, updatedAt } = await this.imageFile(name);
        return { type, bytes, updatedAt };
    }

    private async imageFile(name: string): Promise<{ file: string; type: string; bytes: number; updatedAt: Date }> {
        const file = await this.resolve(name);
        const type = FILE_IMAGE_TYPES[path.extname(file).toLowerCase()];
        if (!type) throw new AppError(StatusCode.UnprocessableEntity, 'api.workspace.notImage');
        const stat = await this.statFile(file, name);
        return { file, type, bytes: stat.size, updatedAt: stat.mtime };
    }

    /**
     * An audio or video file in the folder, to play: where it is on disk, its type and size. The route sends it in
     * pieces (HTTP ranges), so any size plays and seeks. `422 api.workspace.notMedia` for anything but an audio or video type.
     */
    public async media(name: string): Promise<{ file: string; type: string; bytes: number }> {
        const file = await this.resolve(name);
        const type = FILE_MEDIA_TYPES[path.extname(file).toLowerCase()];
        if (!type) throw new AppError(StatusCode.UnprocessableEntity, 'api.workspace.notMedia');
        const stat = await this.statFile(file, name);
        return { file, type, bytes: stat.size };
    }

    /**
     * Saves a file's text, over a file that is there. With `updatedAt`, only if the file hasn't changed since then
     * (`409 api.workspace.changed`); without it, over whatever is there. Answers when it changed now.
     */
    public async save(input: WorkspaceSave): Promise<{ bytes: number; updatedAt: Date }> {
        const file = await this.resolve(input.path);
        const stat = await this.statFile(file, input.path);
        if (input.updatedAt && stat.mtime.getTime() !== input.updatedAt.getTime()) throw new AppError(StatusCode.Conflict, 'api.workspace.changed', { params: { name: input.path } });
        const bytes = Buffer.byteLength(input.text);
        if (bytes > FILE_MAX_BYTES) throw new AppError(StatusCode.UnprocessableEntity, 'api.workspace.tooLarge', { params: { size: FILE_MAX_BYTES / 1024 } });
        await writeAtomic(file, input.text);
        this.logger.info({ path: input.path, bytes }, 'A file was saved from the Workspace screen.');
        return { bytes, updatedAt: (await fs.stat(file)).mtime };
    }

    /** A path in the workspace; `400 api.workspace.badPath` for one outside it. */
    private async resolve(name: string): Promise<string> {
        try {
            return await resolveInFolder(this.dir, name);
        } catch (error) {
            if (error instanceof FolderPathError) throw new AppError(StatusCode.BadRequest, 'api.workspace.badPath', { params: { name } });
            throw error;
        }
    }

    /** A file that is there (not a folder); `404 api.workspace.notFound` otherwise. */
    private async statFile(file: string, name: string) {
        const stat = await fs.stat(file).catch(() => null);
        if (!stat?.isFile() || file === this.dir) throw new AppError(StatusCode.NotFound, 'api.workspace.notFound', { params: { name } });
        return stat;
    }
}
