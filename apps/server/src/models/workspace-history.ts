import fs from 'node:fs/promises';
import path from 'node:path';
import type { ChangeInfo } from '@jarvis/ledger-db';

import { changesBy, type ChangeAuthor, type Database, type UndoTarget, type WorkspaceWrite } from '../db/index.ts';
import { WorkspaceFiles } from '../db/collections.ts';
import { FolderWatcher } from '../utility/folder-watcher.ts';
import { AppError, StatusCode, type Logger } from '../utility/index.ts';
import { fileType, hashFile, isIgnoredInWorkspace, relativeInFolder, sha256, typeMatches, walkFolder } from '../utility/workspace-folder.ts';
import type { Id, WorkspaceFile, WorkspaceFileInfo } from '../types/index.ts';

/** Saves outside Jarvis closer together than this are one version (docs/ledger-db.md, When a version is made). */
export const OUTSIDE_GAP_MS = 30_000;
/** Text autosaved and not made a version for this long is made one: the safety net. */
export const SAFETY_NET_MS = 10 * 60_000;
/** A file whose time is within this of its version's is taken as unchanged at start without reading it (a version's time is in whole seconds). */
const SAME_TIME_MS = 2000;

/** The actions a file's change is written with (the meta's `action`): History reads `workspace.outside` as "outside Jarvis". */
export const WORKSPACE_ACTIONS = {
    /** The first start: every file as it was, by the server. */
    initial: 'workspace.initial',
    /** A change seen by the folder watcher, or at start: your editor, a script, a copy. */
    outside: 'workspace.outside',
    /** A save you meant on the Workspace screen: Ctrl+S, leaving the file, the safety net. */
    save: 'workspace.save',
    /** A Workspace tool's write, append, attachment saved. */
    write: 'workspace.write',
    /** A Workspace tool's delete. */
    delete: 'workspace.delete'
} as const;

/** What the history keeps (the settings' `workspace.history`, docs/ledger-db.md, What isn't kept). */
export interface WorkspaceHistorySettings {
    types: readonly string[];
    maxBytes: number;
}

/** What the workspace's history receives. */
export interface WorkspaceHistoryContext {
    logger: Logger;
    db: Database;
    /** The workspace: `<data>/workspace/`. */
    dir: string;
    settings?: WorkspaceHistorySettings;
    /**
     * A file changed other than by the screen that saved it: an undo or a restore wrote it back, or a change outside
     * Jarvis was recorded. The screens showing it read it again.
     */
    onChange?: (path: string) => void;
    /** Watch the folder for changes outside Jarvis (true). Off in tests, which tell `changed` themselves. */
    watch?: boolean;
}

/** A file as it is on disk: its details, and its bytes when the history keeps them. */
interface DiskState {
    path: string;
    bytes: number;
    type: string;
    hash: string;
    data: Buffer | null;
    mtime: Date;
}

/** A file's new state, for one change: `null` for gone; `from`, the path it had (a rename). */
interface Item {
    path: string;
    state: DiskState | null;
    from?: string;
}

/** The screen's autosaves of a file since its last version: the text it saved last, and the safety net's timer. */
interface Autosaved {
    hash: string;
    timer: ReturnType<typeof setTimeout>;
}

/** The owner: the changes outside Jarvis, and the screen's saves it didn't mean yet, are theirs. */
const OWNER: ChangeAuthor = { by: 'owner' };

/**
 * The workspace's files' history (docs/ledger-db.md, The workspace's history). The files stay plain files in
 * `workspace/`; each version is a record in the ledger (`workspace.file`, its bytes in `workspace.content`), with who made
 * it, undone and restored like any change.
 *
 * - **A version is made** by Jarvis's tools at once (`write`, `remove`), by a save you meant on the screen (`write`, and
 *   `version` on leaving a file), by the safety net after 10 minutes of autosaves without one, and for a change outside
 *   Jarvis seen by the folder watcher (`changed`): a version at once, then the saves within 30 seconds of it gathered
 *   into one. An autosave (`autosave`) makes none, and the watcher knows its text for the screen's.
 * - **A version is written** with the file: the bytes to a temporary file, the change, then the rename. A crash between
 *   is found at start, the temporary file put in place (the save was answered as done).
 * - **At start** every file is compared with its record (size and time, then the hash): what changed while Jarvis was
 *   stopped is one change "outside Jarvis". The first start records every file as it is, one change by the server.
 * - **An undo or a restore** of a file's record writes its content back to disk (`follow`), once what is on disk and
 *   not yet a version is made one (`prepare`), so the undo rule (refused when changed since) holds for the disk too. One
 *   that can't be written (its content isn't kept) is refused before it is made.
 *
 * One operation at a time (`serial`), so a write, the watcher and an undo never cross.
 */
export class WorkspaceHistory {
    private readonly logger: Logger;
    private readonly db: Database;
    private readonly dir: string;
    private readonly onChange: (path: string) => void;
    private readonly watching: boolean;
    private settings: WorkspaceHistorySettings;
    /** Each file's record now, by its path. */
    private readonly byPath = new Map<string, WorkspaceFile>();
    /** The records deleted, by the path they had last: a file that comes back there is the same record again. */
    private readonly deletedByPath = new Map<string, WorkspaceFile>();
    private readonly autosaved = new Map<string, Autosaved>();
    /** When a change outside Jarvis was last made a version, by path. */
    private readonly outsideAt = new Map<string, number>();
    /** Paths changed outside Jarvis within 30 seconds of their last version: made one when the time is up. */
    private readonly deferred = new Set<string>();
    private deferTimer: ReturnType<typeof setTimeout> | null = null;
    private watcher: FolderWatcher | null = null;
    private queue: Promise<unknown> = Promise.resolve();
    private started = false;

    constructor(ctx: WorkspaceHistoryContext) {
        this.logger = ctx.logger;
        this.db = ctx.db;
        this.dir = path.resolve(ctx.dir);
        this.onChange = ctx.onChange ?? (() => undefined);
        this.watching = ctx.watch ?? true;
        this.settings = ctx.settings ?? { types: ['text/*'], maxBytes: 1024 * 1024 };
        // An undo, a redo or a restore of a file: what is on disk first made a version, then the content written back.
        this.db.change.prepare([WorkspaceFiles.name], (targets) => this.serial(() => this.prepare(targets)));
        this.db.change.follow([WorkspaceFiles.name], (change) => this.serial(() => this.follow(change)));
    }

    /** What is versioned from now on: a type added is versioned from its next save. */
    public applySettings(settings: WorkspaceHistorySettings): void {
        this.settings = { types: [...settings.types], maxBytes: settings.maxBytes };
    }

    /**
     * Reads the records, compares every file with its record (the first start: records them all), and starts watching
     * the folder. Called once the database is open.
     */
    public async start(): Promise<void> {
        await this.serial(async () => {
            await fs.mkdir(this.dir, { recursive: true });
            await this.loadIndex();
            await this.compare();
        });
        this.started = true;
        if (this.watching) {
            this.watcher = new FolderWatcher(this.dir, { logger: this.logger, ignore: isIgnoredInWorkspace, onChange: (paths) => this.changed(paths) });
            this.watcher.start();
        }
    }

    /** Stops watching; the screen's autosaves not yet made a version, and the changes outside waiting their 30 seconds, are made versions. */
    public async stop(): Promise<void> {
        if (!this.started) return;
        this.started = false;
        await this.watcher?.stop();
        this.watcher = null;
        if (this.deferTimer) clearTimeout(this.deferTimer);
        this.deferTimer = null;
        const deferred = [...this.deferred];
        this.deferred.clear();
        await this.serial(async () => {
            if (deferred.length) await this.recordOutside(deferred);
            for (const name of [...this.autosaved.keys()]) await this.flushPath(name);
        });
    }

    // ── Writes

    /**
     * Writes a file as a version, at once (a Workspace tool's write; Ctrl+S on the screen): what was on disk and not yet a
     * version is made one first, then the bytes go to a temporary file, the change is written, and it is renamed over the
     * file. Who made it is the context's (Jarvis in the tool loop, you on a screen). Its change, or `null` when it is the same.
     */
    public write(name: string, data: string | Buffer, action: string = WORKSPACE_ACTIONS.write): Promise<ChangeInfo | null> {
        return this.serial(async () => {
            const file = this.fileOf(name);
            await this.flushPath(name);
            const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
            await fs.mkdir(path.dirname(file), { recursive: true });
            const temporary = temporaryOf(file);
            await fs.writeFile(temporary, bytes);
            let change: ChangeInfo | null;
            try {
                change = await this.commit([{ path: name, state: this.stateOf(name, bytes, new Date()) }], action);
            } catch (error) {
                await fs.rm(temporary, { force: true });
                throw error;
            }
            await fs.rename(temporary, file);
            this.clearAutosave(name);
            return change;
        });
    }

    /** Deletes a file as a version (a Workspace tool's delete): what was on disk first made a version, so the undo brings it back. */
    public remove(name: string, action: string = WORKSPACE_ACTIONS.delete): Promise<ChangeInfo | null> {
        return this.serial(async () => {
            await this.flushPath(name);
            const change = await this.commit([{ path: name, state: null }], action);
            await fs.rm(this.fileOf(name), { force: true });
            this.clearAutosave(name);
            return change;
        });
    }

    /**
     * The screen's autosave: the text written to the file (a temporary file renamed over it), no version. The watcher
     * knows it for the screen's; it is made a version on Ctrl+S, on leaving the file, or after 10 minutes.
     */
    public autosave(name: string, text: string): Promise<void> {
        return this.serial(async () => {
            const file = this.fileOf(name);
            const bytes = Buffer.from(text, 'utf8');
            const hash = sha256(bytes);
            const record = this.byPath.get(name);
            const known = this.autosaved.get(name);
            if (known) known.hash = hash;
            else if (record?.hash !== hash) {
                // The safety net, armed by the first save since the last version: as the owner, apart from the request.
                const timer = setTimeout(() => void this.version(name).catch((error: unknown) => this.logger.warn({ err: error, path: name }, 'A file could not be made a version.')), SAFETY_NET_MS);
                timer.unref?.();
                this.autosaved.set(name, { hash, timer });
            }
            const temporary = temporaryOf(file);
            await fs.writeFile(temporary, bytes);
            await fs.rename(temporary, file);
            // Back to its version's text: nothing left to make one of.
            if (record?.hash === hash) this.clearAutosave(name);
        });
    }

    /**
     * Makes what is on disk a version, if it isn't one (the screen's autosaves, when the file is left; the safety net):
     * by the owner. Its change, or `null` when there was nothing to make one of.
     */
    public version(name: string): Promise<ChangeInfo | null> {
        return this.serial(() => this.flushPath(name));
    }

    /**
     * The folder watcher heard these paths (relative): each file under them compared with its record, and a change made
     * a version by the owner, "outside Jarvis"; a delete and an add of the same bytes are a rename. A file made a version
     * less than 30 seconds ago waits until they are up, its saves meanwhile one version.
     */
    public changed(paths: string[]): Promise<void> {
        return this.serial(async () => {
            const now = Date.now();
            const ready: string[] = [];
            for (const name of await this.expand(paths)) {
                const last = this.outsideAt.get(name);
                if (last !== undefined && now - last < OUTSIDE_GAP_MS) this.defer(name, last + OUTSIDE_GAP_MS - now);
                else ready.push(name);
            }
            if (ready.length) await this.recordOutside(ready);
        });
    }

    // ── Reading

    /** A file's record, by its path, for the screen: `null` when it has none. */
    public info(name: string): WorkspaceFileInfo | null {
        const record = this.byPath.get(name);
        return record ? { id: record._id, path: record.path, bytes: record.bytes, type: record.type, kept: record.content !== null } : null;
    }

    /**
     * Whether a file's delete can be undone: its content is kept, by its record, or (one not recorded yet) by the
     * settings. A Workspace tool asks first when it can't.
     */
    public async undoable(name: string): Promise<boolean> {
        const record = this.byPath.get(name);
        if (record) return record.content !== null;
        const stat = await fs.stat(this.fileOf(name)).catch(() => null);
        if (!stat?.isFile()) return true;
        const head = stat.size > 0 ? await readHead(this.fileOf(name)) : Buffer.alloc(0);
        return this.keeps(fileType(name, head), stat.size);
    }

    /** One version of a file, with its bytes when they are kept: for its History. `null` when there is no such version. */
    public async versionOf(id: Id, v: number): Promise<{ record: WorkspaceFile | null; path: string; data: Buffer | null } | null> {
        const record = await this.db.workspace.file.version(id, v);
        if (record === undefined) return null;
        if (record === null) {
            // A delete: named by the path it had before.
            const before = v > 1 ? await this.db.workspace.file.version(id, v - 1) : null;
            return { record: null, path: before?.path ?? '', data: null };
        }
        return { record, path: record.path, data: record.content ? await this.db.workspace.content.get(record.content) : null };
    }

    // ── Internals

    private serial<T>(work: () => Promise<T>): Promise<T> {
        const run = this.queue.then(work, work);
        this.queue = run.catch(() => undefined);
        return run;
    }

    private fileOf(name: string): string {
        return path.join(this.dir, name);
    }

    private keeps(type: string, bytes: number): boolean {
        return bytes <= this.settings.maxBytes && typeMatches(type, this.settings.types);
    }

    private stateOf(name: string, bytes: Buffer, mtime: Date): DiskState {
        const type = fileType(name, bytes);
        return { path: name, bytes: bytes.length, type, hash: sha256(bytes), data: this.keeps(type, bytes.length) ? bytes : null, mtime };
    }

    /** A file as it is on disk, or `null` when it isn't there (or isn't a file). One over the size kept is hashed as a stream. */
    private async diskState(name: string): Promise<DiskState | null> {
        const file = this.fileOf(name);
        const stat = await fs.lstat(file).catch(() => null);
        if (!stat?.isFile()) return null;
        try {
            if (stat.size <= this.settings.maxBytes) return this.stateOf(name, await fs.readFile(file), stat.mtime);
            const { hash, head } = await hashFile(file);
            return { path: name, bytes: stat.size, type: fileType(name, head), hash, data: null, mtime: stat.mtime };
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; // gone meanwhile
            throw error;
        }
    }

    private async loadIndex(): Promise<void> {
        this.byPath.clear();
        this.deletedByPath.clear();
        for (const record of (await this.db.workspace.file.findAll()).sort((a, b) => a._id - b._id)) {
            if (this.byPath.has(record.path)) this.logger.warn({ path: record.path, ids: [this.byPath.get(record.path)!._id, record._id] }, 'Two records have the same path: the newer is used.');
            this.byPath.set(record.path, record);
        }
        for (const record of await this.db.workspace.file.deleted()) if (!this.byPath.has(record.path)) this.deletedByPath.set(record.path, record);
    }

    /**
     * Writes these files' new versions as one change, the index kept in step. Who made it: `author`, or the context's.
     * A file whose state is its record's writes nothing.
     */
    private async commit(items: Item[], action: string, author?: ChangeAuthor): Promise<ChangeInfo | null> {
        const writes: WorkspaceWrite[] = [];
        for (const item of items) {
            const now = this.byPath.get(item.from ?? item.path);
            if (!item.state) {
                if (now) writes.push({ id: now._id, deleted: true });
                continue;
            }
            if (now && now.hash === item.state.hash && now.path === item.state.path && now.type === item.state.type) continue;
            const id = now?._id ?? this.deletedByPath.get(item.path)?._id;
            const { path: name, bytes, type, hash, data } = item.state;
            writes.push({ ...(id !== undefined ? { id } : {}), file: { path: name, bytes, type, hash }, data });
        }
        if (!writes.length) return null;
        const write = () => this.db.workspace.file.write(action, writes);
        const { change, files } = author ? await changesBy(author, write, []) : await write();
        for (const file of files) this.indexed(file);
        return change;
    }

    /** The index after a file's record changed (or was deleted). */
    private indexed(file: WorkspaceFile | { _id: Id; deleted: true }): void {
        for (const [name, record] of this.byPath) {
            if (record._id !== file._id) continue;
            this.byPath.delete(name);
            if ('deleted' in file) this.deletedByPath.set(name, record);
        }
        if ('deleted' in file) return;
        for (const [name, record] of this.deletedByPath) if (record._id === file._id || name === file.path) this.deletedByPath.delete(name);
        this.byPath.set(file.path, file);
    }

    /**
     * What is on disk at `name` and not a version, made one, by the owner: the screen's autosaves ("saved"), or a change
     * outside Jarvis. Nothing when the disk is its record.
     */
    private async flushPath(name: string): Promise<ChangeInfo | null> {
        const state = await this.diskState(name);
        const record = this.byPath.get(name);
        const autosaved = this.autosaved.get(name);
        this.clearAutosave(name);
        if (!state && !record) return null;
        if (state && record && state.hash === record.hash) return null;
        const ours = !!autosaved && !!state && autosaved.hash === state.hash;
        if (!ours) this.outsideAt.set(name, Date.now());
        const change = await this.commit([{ path: name, state }], ours ? WORKSPACE_ACTIONS.save : WORKSPACE_ACTIONS.outside, OWNER);
        if (change && !ours) this.onChange(name);
        return change;
    }

    private clearAutosave(name: string): void {
        const autosaved = this.autosaved.get(name);
        if (!autosaved) return;
        clearTimeout(autosaved.timer);
        this.autosaved.delete(name);
    }

    /** The files under these paths: on disk (a folder walked), and recorded (a folder deleted takes its files' records). */
    private async expand(paths: string[]): Promise<string[]> {
        const out = new Set<string>();
        for (const raw of paths) {
            const name = raw.replace(/\/+$/, '');
            if (!name || isIgnoredInWorkspace(name)) continue;
            const stat = await fs.lstat(this.fileOf(name)).catch(() => null);
            if (stat?.isDirectory()) {
                for (const entry of await walkFolder(this.dir, this.fileOf(name))) if (!isIgnoredInWorkspace(entry.name)) out.add(entry.name);
            } else if (!stat || stat.isFile()) out.add(name);
            for (const recorded of this.byPath.keys()) if (recorded.startsWith(`${name}/`)) out.add(recorded);
        }
        return [...out];
    }

    private defer(name: string, wait: number): void {
        this.deferred.add(name);
        if (this.deferTimer) return;
        this.deferTimer = setTimeout(() => {
            this.deferTimer = null;
            const paths = [...this.deferred];
            this.deferred.clear();
            void this.changed(paths).catch((error: unknown) => this.logger.warn({ err: error }, 'A change outside Jarvis could not be recorded.'));
        }, wait);
        this.deferTimer.unref?.();
    }

    /**
     * These files compared with their records, and what changed made versions, one change by the owner "outside Jarvis":
     * an autosave of the screen's left alone; a file gone and one come with the same bytes taken as a rename.
     */
    private async recordOutside(paths: string[]): Promise<void> {
        const added: DiskState[] = [];
        const changed: DiskState[] = [];
        const gone: WorkspaceFile[] = [];
        for (const name of paths) {
            const state = await this.diskState(name);
            const record = this.byPath.get(name);
            const autosaved = this.autosaved.get(name);
            if (state && autosaved && autosaved.hash === state.hash) continue; // the screen's own
            if (state && record && state.hash === record.hash) continue;
            if (!state && !record) continue;
            if (state && record) changed.push(state);
            else if (state) added.push(state);
            else gone.push(record!);
        }
        const items = renames(added, gone);
        items.push(...changed.map((state) => ({ path: state.path, state })));
        if (!items.length) return;
        const change = await this.commit(items, WORKSPACE_ACTIONS.outside, OWNER);
        const now = Date.now();
        for (const item of items) {
            this.clearAutosave(item.path);
            this.outsideAt.set(item.path, now);
            this.onChange(item.path);
            if (item.from) this.onChange(item.from);
        }
        if (change) this.logger.info({ files: items.length, change: change.id }, 'Files changed outside Jarvis were made versions.');
    }

    /**
     * At start: every file compared with its record. The first start records each as it is (one change by the server). A
     * crash between a change and its rename is put right (the temporary file put in place); anything else that changed
     * while Jarvis was stopped is one change "outside Jarvis".
     */
    private async compare(): Promise<void> {
        let disk = (await walkFolder(this.dir, this.dir)).filter((entry) => !isIgnoredInWorkspace(entry.name));
        if (!(await this.db.workspace.file.any())) {
            if (!disk.length) return;
            const items: Item[] = [];
            for (const entry of disk) {
                const state = await this.diskState(entry.name);
                if (state) items.push({ path: entry.name, state });
            }
            const change = await this.commit(items, WORKSPACE_ACTIONS.initial, { by: 'system' });
            this.logger.info({ files: items.length, kept: items.filter((item) => item.state?.data).length, change: change?.id }, "The workspace's files were recorded as they were.");
            return;
        }
        // A crash between a version's change and its rename first (the old bytes on disk look unchanged by their time).
        if (await this.putRight()) disk = (await walkFolder(this.dir, this.dir)).filter((entry) => !isIgnoredInWorkspace(entry.name));
        const onDisk = new Set(disk.map((entry) => entry.name));
        const added: DiskState[] = [];
        const changed: DiskState[] = [];
        const gone: WorkspaceFile[] = [];
        for (const entry of disk) {
            const record = this.byPath.get(entry.name);
            if (record && record.bytes === entry.bytes) {
                const at = (await this.db.workspace.file.versions(record._id)).at(-1)?.at;
                if (at && entry.changed.getTime() <= at.getTime() + SAME_TIME_MS) continue;
            }
            const state = await this.diskState(entry.name);
            if (!state || (record && state.hash === record.hash)) continue;
            if (!record && (await this.finishDelete(state))) continue;
            if (record) changed.push(state);
            else added.push(state);
        }
        for (const [name, record] of this.byPath) {
            if (onDisk.has(name) || isIgnoredInWorkspace(name)) continue;
            gone.push(record);
        }
        const items = renames(added, gone);
        items.push(...changed.map((state) => ({ path: state.path, state })));
        if (!items.length) return;
        const change = await this.commit(items, WORKSPACE_ACTIONS.outside, OWNER);
        this.logger.info({ files: items.length, change: change?.id }, 'Files changed while Jarvis was stopped were made versions.');
    }

    /**
     * A crash between a version's change and its rename: a write's temporary file (`<file>.<pid>.tmp`) with its record's
     * bytes, which the file doesn't have, put in place. True when one was. Never a guess: without that file, what is on
     * disk is taken as a change outside Jarvis. Any other temporary file (an autosave's, which wrote no change) is left.
     */
    private async putRight(): Promise<boolean> {
        let put = false;
        for (const temporary of await temporaryFiles(this.dir)) {
            const name = relativeInFolder(this.dir, temporary).replace(TEMPORARY, '');
            const record = this.byPath.get(name);
            if (!record) continue;
            const { hash } = await hashFile(temporary).catch(() => ({ hash: '' }));
            if (hash !== record.hash) continue;
            const now = await this.diskState(name);
            if (now?.hash === record.hash) continue;
            await fs.rename(temporary, this.fileOf(name));
            this.logger.warn({ path: name }, 'A file written as Jarvis stopped was put in place: its version was written, its rename was not.');
            put = true;
        }
        return put;
    }

    /**
     * A crash between a delete's change and the file's removal: a file at a deleted record's path, with the bytes of its
     * last version, which are kept (so it can be brought back). Removed; true when it was.
     */
    private async finishDelete(state: DiskState): Promise<boolean> {
        const deleted = this.deletedByPath.get(state.path);
        if (!deleted || deleted.hash !== state.hash || deleted.content === null) return false;
        const versions = await this.db.workspace.file.versions(deleted._id);
        const at = versions.at(-1)?.at;
        if (!at || state.mtime.getTime() > at.getTime() + SAME_TIME_MS) return false;
        await fs.rm(this.fileOf(state.path), { force: true });
        this.logger.warn({ path: state.path }, 'A file deleted as Jarvis stopped was removed: its delete was written, its removal was not.');
        return true;
    }

    /**
     * Before an undo or a restore of files' records: each file's disk made a version first (the screen's autosaves, a
     * change outside not yet recorded), so the ledger refuses an undo over it. Then refused here what can't be written
     * back: a version without content (unless only its path changes), a file without content taken away (it couldn't
     * come back), or a path another file holds now.
     */
    private async prepare(targets: UndoTarget[]): Promise<void> {
        for (const target of targets) {
            const current = await this.db.workspace.file.findOne(target.id);
            if (current) await this.flushPath(current.path);
            if (target.wrote !== undefined) {
                const latest = (await this.db.workspace.file.versions(target.id)).at(-1);
                if (latest?.v !== target.wrote) continue; // changed since: the ledger refuses it, naming the change
            }
            const back = target.to > 0 ? await this.db.workspace.file.version(target.id, target.to) : null;
            if (back === undefined) continue; // not kept: the ledger refuses it
            const now = await this.db.workspace.file.findOne(target.id);
            if (back && back.content === null && !(now && now.hash === back.hash)) throw new AppError(StatusCode.Conflict, 'api.workspace.notKept', { params: { name: back.path } });
            if (!back && now && now.content === null) throw new AppError(StatusCode.Conflict, 'api.workspace.notKept', { params: { name: now.path } });
            const holder = back ? this.byPath.get(back.path) : undefined;
            if (back && holder && holder._id !== target.id) throw new AppError(StatusCode.Conflict, 'api.workspace.pathTaken', { params: { name: back.path } });
        }
    }

    /**
     * After an undo, a redo or a restore of files' records: each written back to disk as its record is now (its content,
     * at its path), the file it was before removed or moved, and the screens told.
     */
    private async follow(change: ChangeInfo): Promise<void> {
        for (const written of change.records) {
            if (written.collection !== WorkspaceFiles.name) continue;
            const now = await this.db.workspace.file.findOne(written.id);
            const before = written.v > 1 ? ((await this.db.workspace.file.version(written.id, written.v - 1)) ?? null) : null;
            this.indexed(now ?? { _id: written.id, deleted: true });
            try {
                await this.putBack(before, now);
            } catch (error) {
                this.logger.error({ err: error, id: written.id, path: now?.path ?? before?.path }, 'A file could not be written back after an undo.');
            }
            for (const name of new Set([before?.path, now?.path])) {
                if (!name) continue;
                this.clearAutosave(name);
                this.onChange(name);
            }
        }
    }

    /** The disk brought to a file's record: `before`, what it was; `now`, what it is after the undo. */
    private async putBack(before: WorkspaceFile | null, now: WorkspaceFile | null): Promise<void> {
        const moved = before && (!now || before.path !== now.path);
        if (now) {
            const file = this.fileOf(now.path);
            await fs.mkdir(path.dirname(file), { recursive: true });
            const bytes = now.content !== null ? await this.db.workspace.content.get(now.content) : null;
            if (bytes) {
                const temporary = temporaryOf(file);
                await fs.writeFile(temporary, bytes);
                await fs.rename(temporary, file);
            } else if (moved && before.hash === now.hash) {
                await fs.rename(this.fileOf(before.path), file);
                return;
            } else {
                this.logger.warn({ path: now.path }, "A file's content isn't kept, so it couldn't be written back.");
                return;
            }
        }
        if (!moved) return;
        // The file as it was before goes, only if it still is what its record said (nothing outside is lost).
        const old = await this.diskState(before.path);
        if (old && old.hash === before.hash) await fs.rm(this.fileOf(before.path), { force: true });
        else if (old) this.logger.warn({ path: before.path }, 'A file was left where it was: it changed since its version.');
    }
}

/** The temporary file a write goes through, renamed over the file: a crash leaves it to be found at start. */
function temporaryOf(file: string): string {
    return `${file}.${process.pid}.tmp`;
}
const TEMPORARY = /\.\d+\.tmp$/;

/** The writes' temporary files left in the workspace (dot folders and folders of what can be made again left out). */
async function temporaryFiles(dir: string): Promise<string[]> {
    const found: string[] = [];
    const visit = async (folder: string, depth: number): Promise<void> => {
        if (depth > 20) return;
        const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
        for (const entry of entries) {
            if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === '__pycache__') continue;
            const at = path.join(folder, entry.name);
            if (entry.isDirectory()) await visit(at, depth + 1);
            else if (entry.isFile() && TEMPORARY.test(entry.name)) found.push(at);
        }
    };
    await visit(dir, 0);
    return found;
}

/** A file's first bytes, to tell its type. */
async function readHead(file: string): Promise<Buffer> {
    const handle = await fs.open(file, 'r');
    try {
        const buffer = Buffer.alloc(8192);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        return buffer.subarray(0, bytesRead);
    } finally {
        await handle.close();
    }
}

/** Files added and gone, as items: an added one with a gone one's bytes is that one renamed. */
function renames(added: DiskState[], gone: WorkspaceFile[]): Item[] {
    const items: Item[] = [];
    const left = [...gone];
    for (const state of added) {
        const at = left.findIndex((record) => record.hash === state.hash);
        if (at === -1) {
            items.push({ path: state.path, state });
            continue;
        }
        const [record] = left.splice(at, 1);
        items.push({ path: state.path, state, from: record!.path });
    }
    items.push(...left.map((record) => ({ path: record.path, state: null })));
    return items;
}

/** A path in the workspace, as the history names it, from a file in it. */
export function workspaceName(dir: string, file: string): string {
    return relativeInFolder(path.resolve(dir), file);
}
