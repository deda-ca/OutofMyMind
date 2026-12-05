import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError, StatusCode, type Logger } from '../utility/index.ts';
import { FILE_IMAGE_TYPES, FILE_MAX_BYTES, FILE_MEDIA_TYPES, FolderPathError, isText, relativeInFolder, resolveInFolder, walkFolder } from '../utility/workspace-folder.ts';
import type { Database } from '../db/index.ts';
import type { Id, WorkspaceContent, WorkspaceEntry, WorkspaceFileInfo, WorkspaceSave, WorkspaceTrashItem, WorkspaceVersion } from '../types/index.ts';
import { WORKSPACE_ACTIONS, WorkspaceHistory, type WorkspaceHistorySettings } from './workspace-history.ts';

/** The largest image, in bytes: a photo straight from a phone. */
export const FILE_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
/** How often the trash is checked for files older than its days. */
const TRASH_CHECK_MS = 24 * 60 * 60_000;

/** The trash's settings (`workspace.trash`, docs/workspace.md, Trash). */
export interface WorkspaceTrashSettings {
    days: number;
    /** Whether Empty trash also purges the deleted text files' history. */
    emptyText: boolean;
}

/** What the file model receives. */
export interface WorkspaceContext {
    logger: Logger;
    db: Database;
    /** The workspace: `<data>/workspace/`, the Workspace tool's (docs/tools.md, Built-in tools). */
    dir: string;
    /** The trash: `<data>/system/trash/` (docs/workspace.md, Trash). By default beside the workspace's `system/`. */
    trashDir?: string;
    /** How long a moved file stays in the trash (the settings' `workspace.trash`). */
    trash?: WorkspaceTrashSettings;
    /** What the files' history keeps (the settings' `workspace.history`); applied again on each change. */
    settings?: WorkspaceHistorySettings;
    /** A file changed other than by the screen that saved it (an undo, a change outside Jarvis): the screens read it again. */
    onFileChange?: (path: string) => void;
    /** Watch the folder for changes outside Jarvis (true). */
    watch?: boolean;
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
    /**
     * The files' history in the ledger (docs/ledger-db.md, The workspace's history): the Workspace tools write through
     * it, and so does a save from the screen.
     */
    readonly history: WorkspaceHistory;
    private trashDays: number;
    private trashEmptyText: boolean;
    private trashTimer: ReturnType<typeof setInterval> | null = null;

    constructor(ctx: WorkspaceContext) {
        this.logger = ctx.logger;
        this.dir = path.resolve(ctx.dir);
        this.trashDays = ctx.trash?.days ?? 30;
        this.trashEmptyText = ctx.trash?.emptyText ?? false;
        this.history = new WorkspaceHistory({
            logger: ctx.logger,
            db: ctx.db,
            dir: this.dir,
            ...(ctx.trashDir ? { trashDir: ctx.trashDir } : {}),
            ...(ctx.settings ? { settings: ctx.settings } : {}),
            ...(ctx.onFileChange ? { onChange: ctx.onFileChange } : {}),
            ...(ctx.watch !== undefined ? { watch: ctx.watch } : {})
        });
    }

    /**
     * Compares the files with their records (the first start records them), and watches the folder. The trash is checked
     * for files older than its days now, then once a day.
     */
    public async start(): Promise<void> {
        await this.history.start();
        await this.emptyOldTrash();
        this.trashTimer = setInterval(() => void this.emptyOldTrash(), TRASH_CHECK_MS);
        this.trashTimer.unref?.();
        this.logger.debug('File model started.');
    }

    /** Stops watching; what waits to be made a version is made one. */
    public async stop(): Promise<void> {
        if (this.trashTimer) clearInterval(this.trashTimer);
        this.trashTimer = null;
        await this.history.stop();
    }

    /** What the history keeps, and how long the trash keeps a file, from the settings. */
    public applySettings(settings: WorkspaceHistorySettings, trash?: WorkspaceTrashSettings): void {
        this.history.applySettings(settings);
        if (trash) {
            this.trashDays = trash.days;
            this.trashEmptyText = trash.emptyText;
        }
    }

    // ── The trash (docs/workspace.md, Trash)

    /** What is in the trash, newest first: deleted text files from their history, and the files moved to the trash. */
    public trash(): Promise<WorkspaceTrashItem[]> {
        return this.history.trash();
    }

    /**
     * Brings a file back from the trash, by its record, at its path or at `as` (a path in the workspace,
     * `400 api.workspace.badPath`). `409 api.workspace.pathTaken` when another file holds it; `404 api.workspace.notInTrash`.
     */
    public async restore(id: Id, as?: string): Promise<string> {
        const name = as === undefined ? undefined : this.nameOf(await this.resolve(as));
        if (name === '') throw new AppError(StatusCode.BadRequest, 'api.workspace.badPath', { params: { name: as ?? '' } });
        const restored = await this.history.restore(id, name);
        this.logger.info({ id, path: restored }, 'A file was restored from the trash.');
        return restored;
    }

    /** Empty trash: the moved files deleted for good, and the deleted text files' history too when the setting says so. How many files went. */
    public emptyTrash(): Promise<number> {
        return this.history.emptyTrash(this.trashEmptyText);
    }

    /** The files moved to the trash longer ago than its days, deleted for good (a fixed `now` in tests). */
    public async emptyOldTrash(now?: Date): Promise<number> {
        try {
            return await this.history.emptyOld(this.trashDays, now);
        } catch (error) {
            this.logger.warn({ err: error }, 'The trash could not be checked for old files.');
            return 0;
        }
    }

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
     * (`409 api.workspace.changed`); without it, over whatever is there. With `version` (Ctrl+S, the Save button), a
     * version in the ledger; without it, an autosave, which makes none. Answers when it changed now.
     */
    public async save(input: WorkspaceSave): Promise<{ bytes: number; updatedAt: Date }> {
        const file = await this.resolve(input.path);
        const stat = await this.statFile(file, input.path);
        if (input.updatedAt && stat.mtime.getTime() !== input.updatedAt.getTime()) throw new AppError(StatusCode.Conflict, 'api.workspace.changed', { params: { name: input.path } });
        const bytes = Buffer.byteLength(input.text);
        if (bytes > FILE_MAX_BYTES) throw new AppError(StatusCode.UnprocessableEntity, 'api.workspace.tooLarge', { params: { size: FILE_MAX_BYTES / 1024 } });
        const name = this.nameOf(file);
        if (input.version) await this.history.write(name, input.text, WORKSPACE_ACTIONS.save);
        else await this.history.autosave(name, input.text);
        this.logger.info({ path: name, bytes, version: !!input.version }, 'A file was saved from the Workspace screen.');
        return { bytes, updatedAt: (await fs.stat(file)).mtime };
    }

    /**
     * The file left on the screen (another opened, the page closed): what autosave wrote since its last version, made
     * one. `true` when one was made.
     */
    public async version(name: string): Promise<boolean> {
        const file = await this.resolve(name);
        return (await this.history.version(this.nameOf(file))) !== null;
    }

    /** A file's record, for its History. `404 api.workspace.noHistory` when it has none (yet). */
    public async fileInfo(name: string): Promise<WorkspaceFileInfo> {
        const file = await this.resolve(name);
        const info = this.history.info(this.nameOf(file));
        if (!info) throw new AppError(StatusCode.NotFound, 'api.workspace.noHistory', { params: { name } });
        return info;
    }

    /**
     * One version of a file, opened from its History: its text when it is kept and is text. `404 api.workspace.versionGone`
     * when there is no such version.
     */
    public async fileVersion(id: Id, version: number): Promise<WorkspaceVersion> {
        const found = await this.history.versionOf(id, version);
        if (!found) throw new AppError(StatusCode.NotFound, 'api.workspace.versionGone');
        const { record, data } = found;
        const decoded = data && data.length <= FILE_MAX_BYTES * 4 ? data.toString('utf8') : null;
        const text = decoded !== null && isText(decoded) ? decoded : null;
        return {
            id,
            version,
            path: found.path,
            bytes: record?.bytes ?? 0,
            type: record?.type ?? '',
            deleted: record === null,
            text: text !== null && isText(text) ? text : null
        };
    }

    /** A file's path in the workspace, as its record names it. */
    private nameOf(file: string): string {
        return relativeInFolder(this.dir, file);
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
