import fs from 'node:fs/promises';
import path from 'node:path';

// The undo snapshot of a run (docs/scripts.md, Undo and history): before a run that can write, every file of the
// allowed folders is hard-linked into the run's snapshot folder. A hard link copies nothing (the same file under a
// second name, on the same disk), so it is fast and costs no space until the run deletes or replaces the file. After
// the run, the folders are compared with what was recorded (inode, size, time): what was created, replaced, deleted, or
// changed in place. Undo deletes what the run created, and links back what it deleted or replaced, when the file is
// still as the run left it. What was changed in place can't be restored: the link is the same file.

/** What one file was: its inode, size and time. */
interface FileState {
    ino: number;
    size: number;
    mtimeMs: number;
}

/** A snapshot's record, beside its links: `<dir>/manifest.json`. */
interface Manifest {
    /** The files before the run, by their path in the workspace. */
    before: Record<string, FileState>;
    /** After the run: the files it created or replaced, as it left them (to tell whether they changed since). */
    after: Record<string, FileState>;
}

/** What a run changed in the allowed folders, by path in the workspace. */
export interface RunChanges {
    created: string[];
    changed: string[];
    deleted: string[];
    inPlace: string[];
}

/** What Undo did. */
export interface UndoResult {
    /** Linked back: deleted or replaced by the run. */
    restored: string[];
    /** Deleted: created by the run. */
    deleted: string[];
    /** Left alone: changed again since the run (by you or a later run). */
    skipped: string[];
    /** Changed in place by the run: can't be restored. */
    cannot: string[];
}

/** A snapshot taken, or why not. */
export interface SnapshotTaken {
    taken: boolean;
    files: number;
    ms: number;
    /** Why not, in words ("too many files"). */
    note: string;
}

/** The name of the record in a snapshot folder; the links are under `files/`. */
const MANIFEST = 'manifest.json';
const LINKS = 'files';

/** Every file under the folders (symbolic links aren't followed), by its path in `workspaceDir`. */
async function walk(workspaceDir: string, folders: string[], max: number): Promise<Map<string, FileState> | null> {
    const found = new Map<string, FileState>();
    const visit = async (dir: string, depth: number): Promise<boolean> => {
        if (depth > 40) return true;
        const entries = await fs.readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return [];
            throw error;
        });
        for (const entry of entries) {
            const file = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (!(await visit(file, depth + 1))) return false;
            } else if (entry.isFile()) {
                const stat = await fs.lstat(file).catch(() => null);
                if (!stat) continue;
                found.set(path.relative(workspaceDir, file).split(path.sep).join('/'), { ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs });
                if (found.size > max) return false;
            }
        }
        return true;
    };
    for (const folder of folders) if (!(await visit(folder, 0))) return null;
    return found;
}

/**
 * Takes the snapshot into `dir` (made here): every file of the folders linked under `dir/files/`, and the record.
 * Not taken past `max` files, or when a link fails (another disk): the run then has no undo, and says why.
 */
export async function takeSnapshot(workspaceDir: string, folders: string[], dir: string, max = 20_000): Promise<SnapshotTaken> {
    const started = performance.now();
    const ms = () => Math.round(performance.now() - started);
    const files = await walk(workspaceDir, folders, max);
    if (!files) return { taken: false, files: 0, ms: ms(), note: 'no undo (too many files)' };
    await fs.mkdir(path.join(dir, LINKS), { recursive: true });
    try {
        for (const name of files.keys()) {
            const link = path.join(dir, LINKS, name);
            await fs.mkdir(path.dirname(link), { recursive: true });
            await fs.link(path.join(workspaceDir, name), link).catch((error: NodeJS.ErrnoException) => {
                // Gone since it was listed: nothing to keep.
                if (error.code !== 'ENOENT') throw error;
                files.delete(name);
            });
        }
    } catch (error) {
        await fs.rm(dir, { recursive: true, force: true });
        return { taken: false, files: 0, ms: ms(), note: `no undo (${(error as NodeJS.ErrnoException).code ?? (error as Error).message})` };
    }
    const manifest: Manifest = { before: Object.fromEntries(files), after: {} };
    await fs.writeFile(path.join(dir, MANIFEST), JSON.stringify(manifest), { mode: 0o600 });
    return { taken: true, files: files.size, ms: ms(), note: '' };
}

/**
 * Compares the folders with the snapshot, after the run: what it created, replaced (a new file renamed over: another
 * inode), deleted, and changed in place (the same inode, another size or time). Records how it left them, for Undo.
 */
export async function compareSnapshot(workspaceDir: string, folders: string[], dir: string): Promise<RunChanges> {
    const manifest = await readManifest(dir);
    const now = (await walk(workspaceDir, folders, Number.MAX_SAFE_INTEGER)) ?? new Map<string, FileState>();
    const changes: RunChanges = { created: [], changed: [], deleted: [], inPlace: [] };
    for (const [name, state] of now) {
        const before = manifest.before[name];
        if (!before) changes.created.push(name);
        else if (before.ino !== state.ino) changes.changed.push(name);
        else if (before.size !== state.size || before.mtimeMs !== state.mtimeMs) changes.inPlace.push(name);
        if (!before || before.ino !== state.ino) manifest.after[name] = state;
    }
    for (const name of Object.keys(manifest.before)) if (!now.has(name)) changes.deleted.push(name);
    // The files nothing happened to needn't be held any longer than the run: only what can be put back is kept.
    for (const name of Object.keys(manifest.before)) {
        if (changes.deleted.includes(name) || changes.changed.includes(name)) continue;
        await fs.rm(path.join(dir, LINKS, name), { force: true });
    }
    await fs.writeFile(path.join(dir, MANIFEST), JSON.stringify(manifest), { mode: 0o600 });
    for (const list of Object.values(changes)) list.sort();
    return changes;
}

/** Undoes a run's changes (see `UndoResult`). A file changed again since the run is left alone and named. */
export async function undoSnapshot(workspaceDir: string, dir: string, changes: RunChanges): Promise<UndoResult> {
    const manifest = await readManifest(dir);
    const result: UndoResult = { restored: [], deleted: [], skipped: [], cannot: [...changes.inPlace] };
    const current = async (name: string): Promise<FileState | null> => {
        const stat = await fs.lstat(path.join(workspaceDir, name)).catch(() => null);
        return stat?.isFile() ? { ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs } : stat ? { ino: -1, size: -1, mtimeMs: -1 } : null;
    };
    const asLeft = (name: string, state: FileState | null) => {
        const after = manifest.after[name];
        return state !== null && after !== undefined && state.ino === after.ino && state.size === after.size && state.mtimeMs === after.mtimeMs;
    };
    for (const name of changes.created) {
        const state = await current(name);
        if (state === null) continue;
        if (!asLeft(name, state)) result.skipped.push(name);
        else {
            await fs.rm(path.join(workspaceDir, name));
            result.deleted.push(name);
        }
    }
    for (const name of [...changes.deleted, ...changes.changed]) {
        const state = await current(name);
        const replaced = changes.changed.includes(name);
        if (replaced ? !asLeft(name, state) : state !== null) {
            result.skipped.push(name);
            continue;
        }
        const target = path.join(workspaceDir, name);
        const link = path.join(dir, LINKS, name);
        await fs.mkdir(path.dirname(target), { recursive: true });
        const temporary = `${target}.undo-${process.pid}`;
        await fs.link(link, temporary);
        await fs.rename(temporary, target);
        result.restored.push(name);
    }
    return result;
}

/** The space a snapshot holds alone, in bytes: its files no longer in the folders (deleted or replaced). */
export async function snapshotBytes(dir: string): Promise<number> {
    let bytes = 0;
    const visit = async (folder: string): Promise<void> => {
        const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
        for (const entry of entries) {
            const file = path.join(folder, entry.name);
            if (entry.isDirectory()) await visit(file);
            else if (entry.isFile()) {
                const stat = await fs.stat(file).catch(() => null);
                if (stat && stat.nlink === 1) bytes += stat.size;
            }
        }
    };
    await visit(path.join(dir, LINKS));
    return bytes;
}

/** Deletes a snapshot. */
export async function dropSnapshot(dir: string): Promise<void> {
    await fs.rm(dir, { recursive: true, force: true });
}

async function readManifest(dir: string): Promise<Manifest> {
    const text = await fs.readFile(path.join(dir, MANIFEST), 'utf8');
    return JSON.parse(text) as Manifest;
}
