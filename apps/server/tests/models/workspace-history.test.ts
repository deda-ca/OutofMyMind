import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Database, changesBy, type ChangeAuthor } from '../../src/db/index.ts';
import { ChangeModel } from '../../src/models/change.ts';
import { OUTSIDE_GAP_MS, SAFETY_NET_MS, WORKSPACE_ACTIONS, WorkspaceHistory } from '../../src/models/workspace-history.ts';
import { WorkspaceModel } from '../../src/models/workspace.ts';
import { WorkspaceProvider } from '../../src/tools/workspace.ts';
import { AppError, createLogger } from '../../src/utility/index.ts';

// The workspace's history (docs/ledger-db.md, The workspace's history): each file a record, each version you meant,
// each change by Jarvis and each change outside Jarvis a version of it, undone and restored like any change, with the
// file on disk written back.

const logger = createLogger({ console: false });
const owner: ChangeAuthor = { by: 'owner' };
const jarvis: ChangeAuthor = { by: 'jarvis', conversationId: 7 };

let dir: string;
let workspace: string;
let db: Database;
let history: WorkspaceHistory;
let changes: ChangeModel;
let told: string[];

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

function fileAt(name: string): string {
    return path.join(workspace, name);
}
function put(name: string, data: string | Buffer): void {
    fs.mkdirSync(path.dirname(fileAt(name)), { recursive: true });
    fs.writeFileSync(fileAt(name), data);
}
function text(name: string): string | null {
    return fs.existsSync(fileAt(name)) ? fs.readFileSync(fileAt(name), 'utf8') : null;
}

function newHistory(settings = { types: ['text/*', 'application/json'], maxBytes: 1024 * 1024 }): WorkspaceHistory {
    return new WorkspaceHistory({ logger, db, dir: workspace, settings, watch: false, onChange: (at) => told.push(at) });
}

async function as<T>(author: ChangeAuthor, work: () => Promise<T>): Promise<T> {
    return changesBy(author, work, []);
}

const key = async (promise: Promise<unknown>): Promise<string | null> => {
    try {
        await promise;
    } catch (error) {
        return error instanceof AppError ? error.key : String(error);
    }
    return null;
};

/** The file's record's changes, newest first. */
async function fileChanges(name: string) {
    const info = history.info(name)!;
    return (await changes.list({ collection: 'workspace.file', id: info.id, limit: 50 })).changes;
}

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-workspace-history-'));
    workspace = path.join(dir, 'workspace');
    fs.mkdirSync(workspace);
    db = new Database(path.join(dir, 'db.ledger'), logger);
    await db.connect();
    told = [];
    changes = new ChangeModel({ logger, db });
});

afterEach(async () => {
    vi.useRealTimers();
    await history?.stop();
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('the first start', () => {
    it('records each file as it is, in one change by the server, without moving or changing a file', async () => {
        put('notes.md', '# Notes\n');
        put('recipes/soup.md', 'Soup.\n');
        put('pics/cat.png', PNG);
        const before = fs.statSync(fileAt('notes.md')).mtimeMs;
        history = newHistory();
        await history.start();

        const all = await db.workspace.file.findAll();
        expect(all.map((file) => file.path).sort()).toEqual(['notes.md', 'pics/cat.png', 'recipes/soup.md']);
        expect(history.info('notes.md')).toMatchObject({ type: 'text/markdown', bytes: 8, kept: true });
        // An image: a record without content.
        expect(history.info('pics/cat.png')).toMatchObject({ type: 'image/png', kept: false });
        const list = (await changes.list({ collection: 'workspace.file', limit: 10, by: ['system'] })).changes;
        expect(list).toHaveLength(1);
        expect(list[0]!.line.more).toEqual([{ noun: 'file', count: 2 }]);
        expect(list[0]!.undoable).toBe(false);
        expect(fs.statSync(fileAt('notes.md')).mtimeMs).toBe(before);
        expect(text('notes.md')).toBe('# Notes\n');

        // The next start: nothing new.
        await history.stop();
        history = newHistory();
        await history.start();
        expect((await changes.list({ collection: 'workspace.file', limit: 10 })).changes).toHaveLength(1);
    });

    it('stores the same bytes once', async () => {
        put('a.md', 'Same.\n');
        put('b.md', 'Same.\n');
        history = newHistory();
        await history.start();
        const [a, b] = (await db.workspace.file.findAll()).sort((x, y) => x.path.localeCompare(y.path));
        expect(a!.content).not.toBeNull();
        expect(a!.content).toBe(b!.content);
    });
});

describe('versions', () => {
    beforeEach(async () => {
        history = newHistory();
        await history.start();
    });

    it('makes each tool write a version at once, by Jarvis, undone whole with the file on disk', async () => {
        await as(jarvis, () => history.write('shopping.md', '- milk\n'));
        const second = await as(jarvis, () => history.write('shopping.md', '- milk\n- eggs\n'));
        expect(text('shopping.md')).toBe('- milk\n- eggs\n');
        const list = await fileChanges('shopping.md');
        expect(list).toHaveLength(2);
        expect(list[0]).toMatchObject({ by: 'jarvis', conversationId: 7, app: 'workspace', line: { verb: 'changed', noun: 'file', title: 'shopping.md' } });
        expect(changes.sentence(list[0]!)).toContain('the file "shopping.md"');

        // Undone: the file as it was.
        await as(owner, () => changes.undo(second!.id));
        expect(text('shopping.md')).toBe('- milk\n');
        expect(told).toContain('shopping.md');
        // The first undone too: the file goes.
        await as(owner, () => changes.undo(list[1]!.id));
        expect(text('shopping.md')).toBeNull();
        expect(history.info('shopping.md')).toBeNull();
    });

    it('stores nothing for a write of the same bytes', async () => {
        await as(jarvis, () => history.write('a.md', 'One.'));
        expect(await as(jarvis, () => history.write('a.md', 'One.'))).toBeNull();
        expect(await fileChanges('a.md')).toHaveLength(1);
    });

    it('keeps no content for a type the history doesn’t keep, or a file over the size', async () => {
        await as(jarvis, () => history.write('cat.png', PNG));
        expect(history.info('cat.png')).toMatchObject({ kept: false, type: 'image/png' });
        history.applySettings({ types: ['text/*'], maxBytes: 10 });
        await as(jarvis, () => history.write('long.md', 'More than ten bytes.'));
        expect(history.info('long.md')).toMatchObject({ kept: false });
    });

    it('makes no version for an autosave; Ctrl+S, leaving the file and the safety net do', async () => {
        await as(owner, () => history.write('a.md', 'One.', WORKSPACE_ACTIONS.save));
        await history.autosave('a.md', 'One. Two.');
        await history.autosave('a.md', 'One. Two. Three.');
        expect(text('a.md')).toBe('One. Two. Three.');
        expect(await fileChanges('a.md')).toHaveLength(1);
        // The watcher hears the autosave: the screen's own, no version.
        await history.changed(['a.md']);
        expect(await fileChanges('a.md')).toHaveLength(1);

        // Leaving the file: a version, by you, "saved".
        const left = await history.version('a.md');
        expect(left).not.toBeNull();
        const list = await fileChanges('a.md');
        expect(list).toHaveLength(2);
        expect(list[0]).toMatchObject({ by: 'owner' });
        expect(list[0]!.outside).toBeUndefined();
        expect(await history.version('a.md')).toBeNull();

        // The safety net: after 10 minutes of autosaves.
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        await history.autosave('a.md', 'Four.');
        await vi.advanceTimersByTimeAsync(SAFETY_NET_MS);
        vi.useRealTimers();
        await vi.waitFor(async () => expect(await fileChanges('a.md')).toHaveLength(3));
    });

    it('records a change outside Jarvis by you, its saves within 30 seconds made one', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        await as(jarvis, () => history.write('a.md', 'One.'));
        put('a.md', 'One. Outside.');
        await history.changed(['a.md']);
        let list = await fileChanges('a.md');
        expect(list).toHaveLength(2);
        expect(list[0]).toMatchObject({ by: 'owner', outside: true, undoable: true });
        expect(changes.sentence(list[0]!)).toContain('outside Jarvis');
        expect(told).toContain('a.md');

        // Two more saves within 30 seconds: one version when they are up.
        put('a.md', 'One. Outside. Again.');
        await history.changed(['a.md']);
        put('a.md', 'One. Outside. Again, more.');
        await history.changed(['a.md']);
        expect(await fileChanges('a.md')).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(OUTSIDE_GAP_MS);
        vi.useRealTimers();
        await vi.waitFor(async () => expect(await fileChanges('a.md')).toHaveLength(3));
        list = await fileChanges('a.md');
        const latest = await db.workspace.file.findOne(history.info('a.md')!.id);
        expect(latest!.bytes).toBe('One. Outside. Again, more.'.length);
        expect(list[0]!.outside).toBe(true);
    });

    it('takes a file gone and one come with its bytes as a rename, the same record; a delete is a version', async () => {
        await as(jarvis, () => history.write('old.md', 'Text.'));
        const id = history.info('old.md')!.id;
        fs.renameSync(fileAt('old.md'), fileAt('new.md'));
        await history.changed(['old.md', 'new.md']);
        expect(history.info('old.md')).toBeNull();
        expect(history.info('new.md')!.id).toBe(id);
        const list = await fileChanges('new.md');
        expect(list[0]!.line).toMatchObject({ verb: 'renamed', title: 'new.md' });

        // Undone: back to its old name.
        await as(owner, () => changes.undo(list[0]!.id));
        expect(text('old.md')).toBe('Text.');
        expect(text('new.md')).toBeNull();

        // Deleted outside: a version with no content, undone to bring it back.
        fs.rmSync(fileAt('old.md'));
        await history.changed(['old.md']);
        expect(history.info('old.md')).toBeNull();
        const deleted = (await changes.list({ collection: 'workspace.file', id, limit: 5 })).changes[0]!;
        expect(deleted.line.verb).toBe('deleted');
        await as(owner, () => changes.undo(deleted.id));
        expect(text('old.md')).toBe('Text.');
        // Made again at its path: the same record.
        fs.rmSync(fileAt('old.md'));
        await history.changed(['old.md']);
        put('old.md', 'Back.');
        await history.changed(['old.md']);
        expect(history.info('old.md')!.id).toBe(id);
    });

    it('brings back a file a tool deleted, and restores a version', async () => {
        await as(jarvis, () => history.write('a.md', 'One.'));
        await as(jarvis, () => history.write('a.md', 'Two.'));
        await as(jarvis, () => history.write('a.md', 'Three.'));
        const id = history.info('a.md')!.id;
        await as(owner, () => changes.revert('workspace.file', id, 1));
        expect(text('a.md')).toBe('One.');
        const removed = await as(jarvis, () => history.remove('a.md'));
        expect(text('a.md')).toBeNull();
        await as(owner, () => changes.undo(removed!.id));
        expect(text('a.md')).toBe('One.');
        // One version of it, for its History.
        const second = await history.versionOf(id, 2);
        expect(second!.data!.toString()).toBe('Two.');
    });

    it('refuses an undo over what changed on disk since, and one that can’t be written back', async () => {
        const wrote = await as(jarvis, () => history.write('a.md', 'One.'));
        // Changed in an editor, not yet heard: made a version first, so the undo is refused.
        put('a.md', 'Mine.');
        expect(await key(as(owner, () => changes.undo(wrote!.id)))).toBe('api.change.changedSince');
        expect(text('a.md')).toBe('Mine.');

        // An image's earlier version: no content to put back.
        await as(jarvis, () => history.write('cat.png', PNG));
        await as(jarvis, () => history.write('cat.png', Buffer.concat([PNG, Buffer.from([1])])));
        const id = history.info('cat.png')!.id;
        expect(await key(as(owner, () => changes.revert('workspace.file', id, 1)))).toBe('api.workspace.notKept');
        // Nor its delete undone once the trash was emptied.
        const gone = await as(jarvis, () => history.remove('cat.png'));
        await history.emptyTrash();
        expect(await key(as(owner, () => changes.undo(gone!.id)))).toBe('api.workspace.notKept');

        // A path another file holds now.
        await as(jarvis, () => history.write('x.md', 'X.'));
        const xId = history.info('x.md')!.id;
        fs.renameSync(fileAt('x.md'), fileAt('y.md'));
        await history.changed(['x.md', 'y.md']);
        await as(jarvis, () => history.write('x.md', 'Another.'));
        expect(await key(as(owner, () => changes.revert('workspace.file', xId, 1)))).toBe('api.workspace.pathTaken');
    });

    it('no longer asks before a tool deletes a file whose content isn’t kept: it goes to the trash', async () => {
        const provider = new WorkspaceProvider(workspace, undefined, undefined, () => history);
        const del = provider.tools().find((tool) => tool.name === 'delete')!;
        expect(del.ask).toBeUndefined();
        expect(del.asksByRule).toBeFalsy();
        expect(del.description).toContain('trash');
        put('cat.png', PNG);
        expect((await as(jarvis, () => del.run({ path: 'cat.png' }, { signal: new AbortController().signal }))).text).toContain('in the trash');
        expect(text('cat.png')).toBeNull();
        expect((await history.trash()).map((item) => item.path)).toEqual(['cat.png']);
    });
});

describe('at start', () => {
    it('records what changed while Jarvis was stopped as one change outside Jarvis', async () => {
        history = newHistory();
        await history.start();
        await as(jarvis, () => history.write('a.md', 'One.'));
        await as(jarvis, () => history.write('b.md', 'Bee.'));
        await history.stop();
        put('a.md', 'One, changed.');
        fs.rmSync(fileAt('b.md'));
        put('c.md', 'New.');
        history = newHistory();
        await history.start();
        const latest = (await changes.list({ limit: 1 })).changes[0]!;
        expect(latest).toMatchObject({ by: 'owner', outside: true });
        expect(latest.line.more).toEqual([{ noun: 'file', count: 2 }]);
    });

    it('puts right a write that crashed between its change and its rename', async () => {
        history = newHistory();
        await history.start();
        await as(jarvis, () => history.write('a.md', 'One.'));
        await as(jarvis, () => history.write('a.md', 'Two.'));
        await history.stop();
        // As if the rename never happened: the old bytes on disk, the new in the temporary file.
        put('a.md', 'One.');
        put('a.md.4242.tmp', 'Two.');
        const count = (await changes.list({ limit: 50 })).changes.length;
        history = newHistory();
        await history.start();
        expect(text('a.md')).toBe('Two.');
        expect(fs.existsSync(fileAt('a.md.4242.tmp'))).toBe(false);
        expect((await changes.list({ limit: 50 })).changes).toHaveLength(count);
    });
});

describe('the settings', () => {
    it('set the days the versions are kept, on the collection', async () => {
        history = newHistory();
        await history.start();
        await db.workspace.setDays(30);
        const info = db
            .reader()
            .listCollections()
            .find((item) => item.name === 'workspace.file');
        expect(info!.history).toEqual({ days: 30 });
        // Again with the same: nothing new.
        await db.workspace.setDays(30);
    });

    it('empty the trash by its days, from the settings', async () => {
        const model = new WorkspaceModel({ logger, db, dir: workspace, trash: { days: 30, emptyText: false }, settings: { types: ['text/*'], maxBytes: 1024 * 1024 }, watch: false });
        await model.start();
        try {
            await as(jarvis, () => model.history.write('cat.png', PNG));
            await as(jarvis, () => model.history.remove('cat.png'));
            const later = new Date(Date.now() + 10 * 24 * 60 * 60_000);
            expect(await model.emptyOldTrash(later)).toBe(0);
            model.applySettings({ types: ['text/*'], maxBytes: 1024 * 1024 }, { days: 7, emptyText: false });
            expect(await model.emptyOldTrash(later)).toBe(1);
            expect(await model.trash()).toEqual([]);
        } finally {
            await model.stop();
        }
    });
});

// The trash (docs/workspace.md, Trash): a deleted text file comes back from its history; any other file is moved to
// `system/trash/` with a record, and moved back.
describe('the trash', () => {
    const trashDir = () => path.join(dir, 'system', 'trash');
    const inTrash = () => (fs.existsSync(trashDir()) ? fs.readdirSync(trashDir()) : []);
    const fileChangesOf = async (id: number) => (await changes.list({ collection: 'workspace.file', id, limit: 50 })).changes;
    /** Runs a Workspace tool, as Jarvis in conversation 7 would. */
    const tool = (name: string, args: Record<string, unknown>) =>
        as(jarvis, () =>
            new WorkspaceProvider(workspace, undefined, undefined, () => history)
                .tools()
                .find((item) => item.name === name)!
                .run(args, { signal: new AbortController().signal })
        );

    beforeEach(async () => {
        history = newHistory();
        await history.start();
    });

    it('moves a file whose content isn’t kept to the trash, and back', async () => {
        await as(jarvis, () => history.write('pics/cat.png', PNG));
        const id = history.info('pics/cat.png')!.id;
        const removed = await as(jarvis, () => history.remove('pics/cat.png'));
        expect(text('pics/cat.png')).toBeNull();
        const [stored] = inTrash();
        expect(fs.readFileSync(path.join(trashDir(), stored!, 'cat.png'))).toEqual(PNG);
        const [record] = await db.workspace.trash.findAll();
        expect(record).toMatchObject({ path: 'pics/cat.png', file: id, by: 'jarvis', conversationId: 7, bytes: PNG.length, stored });

        // One change, named for History.
        const [deleted] = await fileChangesOf(id);
        expect(deleted!.id).toBe(removed!.id);
        expect(deleted).toMatchObject({ by: 'jarvis', trashed: true, line: { verb: 'deleted', noun: 'file', title: 'pics/cat.png', more: [] } });
        expect(changes.sentence(deleted!)).toContain('deleted the file "pics/cat.png" (in the trash)');

        // Restored: at its path, the trash empty, a change "restored".
        expect(await as(owner, () => history.restore(id))).toBe('pics/cat.png');
        expect(fs.readFileSync(fileAt('pics/cat.png'))).toEqual(PNG);
        expect(inTrash()).toEqual([]);
        expect(await db.workspace.trash.findAll()).toEqual([]);
        expect(history.info('pics/cat.png')!.id).toBe(id);
        const [restored] = await fileChangesOf(id);
        expect(restored).toMatchObject({ by: 'owner', line: { verb: 'restored' } });
        expect(told).toContain('pics/cat.png');

        // The restore undone: back to the trash.
        await as(owner, () => changes.undo(restored!.id));
        expect(text('pics/cat.png')).toBeNull();
        expect(inTrash()).toHaveLength(1);
        expect((await history.trash()).map((item) => item.id)).toEqual([id]);
    });

    it('asks for another name when the path is taken, and a tool answers with the clash', async () => {
        await as(jarvis, () => history.write('cat.png', PNG));
        const id = history.info('cat.png')!.id;
        await as(jarvis, () => history.remove('cat.png'));
        const other = Buffer.concat([PNG, Buffer.from([9])]);
        put('cat.png', other);
        await history.changed(['cat.png']);

        expect(await key(as(owner, () => history.restore(id)))).toBe('api.workspace.pathTaken');
        expect(fs.readFileSync(fileAt('cat.png'))).toEqual(other);
        expect(inTrash()).toHaveLength(1);

        // By voice: nothing restored, the clash said; then with another name.
        expect(await tool('restore', { path: 'cat.png' })).toMatchObject({ isError: true, text: expect.stringMatching(/taken by another file/) });
        expect((await tool('restore', { path: 'cat.png', as: 'cat 2' })).text).toContain('Restored cat 2.png');
        expect(fs.readFileSync(fileAt('cat 2.png'))).toEqual(PNG);
        expect(fs.readFileSync(fileAt('cat.png'))).toEqual(other);
        expect(await history.trash()).toEqual([]);
    });

    it('lists both kinds as one, newest first: deleted text files from their history and moved files', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
        await as(jarvis, () => history.write('notes.md', 'Notes.\n'));
        await as(jarvis, () => history.write('cat.png', PNG));
        const notes = history.info('notes.md')!.id;
        const cat = history.info('cat.png')!.id;
        await as(jarvis, () => history.remove('notes.md'));
        vi.setSystemTime(new Date('2026-12-02T10:00:00Z'));
        await as(owner, () => history.remove('cat.png'));
        // Deleted in a file manager: a text file is in the trash all the same, by you.
        vi.setSystemTime(new Date('2026-12-03T10:00:00Z'));
        await as(jarvis, () => history.write('old.md', 'Old.\n'));
        fs.rmSync(fileAt('old.md'));
        await history.changed(['old.md']);
        vi.useRealTimers();

        const items = await history.trash();
        expect(items.map((item) => item.path)).toEqual(['old.md', 'cat.png', 'notes.md']);
        expect(items[0]).toMatchObject({ by: 'owner', bytes: 5, type: 'text/markdown' });
        expect(items[1]).toMatchObject({ id: cat, by: 'owner', bytes: PNG.length, type: 'image/png' });
        expect(items[2]).toMatchObject({ id: notes, by: 'jarvis', conversationId: 7, bytes: 7 });
        expect(items[2]!.deletedAt.toISOString().slice(0, 10)).toBe('2026-12-01');

        // A text file comes back from its history, nothing stored for it in the folder.
        expect(await as(owner, () => history.restore(notes))).toBe('notes.md');
        expect(text('notes.md')).toBe('Notes.\n');
        expect((await history.trash()).map((item) => item.path)).toEqual(['old.md', 'cat.png']);
        // And by voice: "what's in the trash?"
        expect((await tool('trash', {})).text).toMatch(/2 files in the trash:\n- old\.md .*by the user\)\n- cat\.png/);
    });

    it('deletes the moved files older than its days for good (a fixed clock)', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-11-01T10:00:00Z'));
        await as(jarvis, () => history.write('old.png', PNG));
        const oldId = history.info('old.png')!.id;
        const first = await as(jarvis, () => history.remove('old.png'));
        vi.setSystemTime(new Date('2026-11-25T10:00:00Z'));
        await as(jarvis, () => history.write('new.png', Buffer.concat([PNG, Buffer.from([1])])));
        const id = history.info('new.png')!.id;
        const removed = await as(jarvis, () => history.remove('new.png'));
        vi.useRealTimers();
        // A folder no record names (a crash between a move and its change), old.
        fs.mkdirSync(path.join(trashDir(), 'left'), { recursive: true });
        const old = new Date('2026-10-01T10:00:00Z');
        fs.utimesSync(path.join(trashDir(), 'left'), old, old);
        expect(inTrash()).toHaveLength(3);

        // 30 days on 2026-12-05: the first went 34 days ago, the second 10.
        expect(await history.emptyOld(30, new Date('2026-12-05T10:00:00Z'))).toBe(1);
        expect(inTrash()).toHaveLength(1);
        expect((await history.trash()).map((item) => item.path)).toEqual(['new.png']);
        expect(await history.emptyOld(30, new Date('2026-12-05T10:00:00Z'))).toBe(0);
        // An undo of the first delete is refused now; of the second it still works.
        expect(await key(as(owner, () => changes.undo(first!.id)))).toBe('api.workspace.notKept');
        expect(history.info('old.png')).toBeNull();
        expect(oldId).not.toBe(id);
        await as(owner, () => changes.undo(removed!.id));
        expect(history.info('new.png')!.id).toBe(id);
        expect(fs.existsSync(fileAt('new.png'))).toBe(true);
    });

    it('empties the trash by hand: moved files deleted, deleted text files purged', async () => {
        await as(jarvis, () => history.write('cat.png', PNG));
        await as(jarvis, () => history.write('notes.md', 'Notes.\n'));
        const notes = history.info('notes.md')!.id;
        await as(jarvis, () => history.remove('cat.png'));
        await as(jarvis, () => history.remove('notes.md'));
        await as(jarvis, () => history.write('kept.md', 'Kept.\n'));
        expect(await history.trash()).toHaveLength(2);

        expect(await as(owner, () => history.emptyTrash())).toBe(2);
        expect(await history.trash()).toEqual([]);
        expect(inTrash()).toEqual([]);
        expect(await db.workspace.trash.findAll()).toEqual([]);
        expect(await db.workspace.file.versions(notes)).toEqual([]);
        expect(text('kept.md')).toBe('Kept.\n');
        expect(await key(as(owner, () => history.restore(notes)))).toBe('api.workspace.notInTrash');
    });

    it('empties only the moved files when the setting keeps the deleted text files', async () => {
        await as(jarvis, () => history.write('cat.png', PNG));
        await as(jarvis, () => history.write('notes.md', 'Notes.\n'));
        const notes = history.info('notes.md')!.id;
        await as(jarvis, () => history.remove('cat.png'));
        await as(jarvis, () => history.remove('notes.md'));

        expect(await as(owner, () => history.emptyTrash(false))).toBe(1);
        expect(inTrash()).toEqual([]);
        expect(await db.workspace.trash.findAll()).toEqual([]);
        expect((await history.trash()).map((item) => item.path)).toEqual(['notes.md']);
        expect(await db.workspace.file.versions(notes)).not.toEqual([]);
        await as(owner, () => history.restore(notes));
        expect(text('notes.md')).toBe('Notes.\n');
    });

    it('undoes a delete that moved a file like any change, and redoes it', async () => {
        await as(jarvis, () => history.write('clip.mp4', Buffer.from('not really a film')));
        const id = history.info('clip.mp4')!.id;
        const removed = await as(jarvis, () => history.remove('clip.mp4'));
        expect(text('clip.mp4')).toBeNull();

        const undo = await as(owner, () => changes.undo(removed!.id));
        expect(text('clip.mp4')).toBe('not really a film');
        expect(history.info('clip.mp4')!.id).toBe(id);
        expect(inTrash()).toEqual([]);
        expect(await db.workspace.trash.findAll()).toEqual([]);
        expect(told).toContain('clip.mp4');

        // Redone: to the trash again, by whoever redid it.
        await as(owner, () => changes.undo(undo.id));
        expect(text('clip.mp4')).toBeNull();
        expect(inTrash()).toHaveLength(1);
        expect(await db.workspace.trash.findAll()).toMatchObject([{ path: 'clip.mp4', file: id, by: 'owner' }]);

        // An undo that deletes a file without content (Jarvis's save undone) moves it to the trash too.
        const saved = await as(jarvis, () => history.write('dog.png', PNG));
        await as(owner, () => changes.undo(saved!.id));
        expect(text('dog.png')).toBeNull();
        expect((await history.trash()).map((item) => item.path).sort()).toEqual(['clip.mp4', 'dog.png']);
    });

    it('finishes at start a move to the trash that a crash stopped', async () => {
        await as(jarvis, () => history.write('cat.png', PNG));
        await as(jarvis, () => history.remove('cat.png'));
        await history.stop();
        // As if the move never happened: the file still in the workspace, its change and record written.
        const [stored] = inTrash();
        fs.renameSync(path.join(trashDir(), stored!, 'cat.png'), fileAt('cat.png'));
        const count = (await changes.list({ limit: 50 })).changes.length;
        history = newHistory();
        await history.start();
        expect(text('cat.png')).toBeNull();
        expect(fs.existsSync(path.join(trashDir(), stored!, 'cat.png'))).toBe(true);
        expect((await changes.list({ limit: 50 })).changes).toHaveLength(count);
    });
});
