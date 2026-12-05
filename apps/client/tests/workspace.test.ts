import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type WorkspaceContent, type WorkspaceEntry } from '@jarvis/api';
import {
    EXPANDED_KEY,
    FILE_SAVE_MS,
    buildTree,
    createWorkspaceStore,
    workspaceScreen,
    fileType,
    folderPaths,
    isImage,
    mediaKind,
    isMarkdown,
    normalizePath,
    resolveFilePath,
    restoreName,
    loadExpanded,
    parentFolders,
    saveExpanded,
    toggleTask,
    viewText,
    visibleRows,
    type WorkspaceApi
} from '../src/pages/assistant/common/workspace.ts';

const at = '2026-12-02T10:00:00.000Z';
const file = (path: string, bytes = 5): WorkspaceEntry => ({ path, folder: false, bytes, updatedAt: at });
const folder = (path: string): WorkspaceEntry => ({ path, folder: true, bytes: 0, updatedAt: at });

describe('the tree', () => {
    const entries = [file('zeta.md'), folder('recipes'), file('recipes/soup.md'), file('recipes/bread.md'), file('notes/deep/idea.md'), file('Alpha.md'), folder('empty')];

    it('puts folders first, then files, by name; a parent missing from the list is made', () => {
        const tree = buildTree(entries);
        expect(tree.map((node) => node.path)).toEqual(['empty', 'notes', 'recipes', 'Alpha.md', 'zeta.md']);
        expect(tree[2]!.children.map((node) => node.name)).toEqual(['bread.md', 'soup.md']);
        expect(tree[1]!.children[0]!.children[0]!.path).toBe('notes/deep/idea.md');
    });

    it('shows the children of the folders open, with their depth', () => {
        const tree = buildTree(entries);
        expect(visibleRows(tree, new Set()).map((row) => row.node.path)).toEqual(['empty', 'notes', 'recipes', 'Alpha.md', 'zeta.md']);
        // A folder open inside a closed one stays hidden.
        const rows = visibleRows(tree, new Set(['notes/deep', 'recipes']));
        expect(rows.map((row) => [row.node.path, row.depth])).toEqual([
            ['empty', 0],
            ['notes', 0],
            ['recipes', 0],
            ['recipes/bread.md', 1],
            ['recipes/soup.md', 1],
            ['Alpha.md', 0],
            ['zeta.md', 0]
        ]);
        expect(folderPaths(tree)).toEqual(['empty', 'notes', 'notes/deep', 'recipes']);
        expect(parentFolders('notes/deep/idea.md')).toEqual(['notes', 'notes/deep']);
        expect(parentFolders('top.md')).toEqual([]);
    });

    it('remembers the folders open, and survives a bad value', () => {
        const store = new Map<string, string>();
        const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) };
        saveExpanded(new Set(['recipes', 'notes']), storage);
        expect(store.get(EXPANDED_KEY)).toBe('["notes","recipes"]');
        expect(loadExpanded(storage)).toEqual(new Set(['notes', 'recipes']));
        store.set(EXPANDED_KEY, '{oops');
        expect(loadExpanded(storage)).toEqual(new Set());
        store.set(EXPANDED_KEY, '[1, "a"]');
        expect(loadExpanded(storage)).toEqual(new Set(['a']));
    });
});

describe('links and images in a file', () => {
    const has = (path: string) => ['recipes/soup.md', 'recipes/images/soup.jpg', 'notes/hello.md', 'top.md', 'with space.md'].includes(path);

    it('finds the file from the file’s own folder first, then from the top', () => {
        expect(resolveFilePath('recipes/soup.md', 'images/soup.jpg', has)).toBe('recipes/images/soup.jpg');
        // As Jarvis writes it: from the top of the workspace.
        expect(resolveFilePath('recipes/soup.md', 'recipes/images/soup.jpg', has)).toBe('recipes/images/soup.jpg');
        expect(resolveFilePath('recipes/soup.md', '../notes/hello.md', has)).toBe('notes/hello.md');
        expect(resolveFilePath('recipes/soup.md', './images/soup.jpg', has)).toBe('recipes/images/soup.jpg');
        expect(resolveFilePath('recipes/soup.md', '/top.md', has)).toBe('top.md');
        expect(resolveFilePath('top.md', 'notes/hello.md#greeting', has)).toBe('notes/hello.md');
        expect(resolveFilePath('top.md', 'with%20space.md', has)).toBe('with space.md');
    });

    it('leaves addresses alone and finds nothing outside the folder or missing', () => {
        expect(resolveFilePath('top.md', 'https://example.com/top.md', has)).toBeNull();
        expect(resolveFilePath('top.md', '//example.com/top.md', has)).toBeNull();
        expect(resolveFilePath('top.md', '../top.md', has)).toBeNull();
        expect(resolveFilePath('top.md', 'nope.md', has)).toBeNull();
        expect(resolveFilePath('top.md', '#part', has)).toBeNull();
        expect(normalizePath('a/./b/../c.md')).toBe('a/c.md');
        expect(normalizePath('../x')).toBeNull();
        expect(isImage('a/b.JPG')).toBe(true);
        expect(isImage('a/b.svg')).toBe(false);
        expect(mediaKind('clips/Talk.MP4')).toBe('video');
        expect(mediaKind('song.flac')).toBe('audio');
        expect(mediaKind('notes.md')).toBeNull();
        expect(mediaKind('clip.avi')).toBeNull();
    });
});

describe('the viewer', () => {
    it('shows Markdown and plain text as they are, anything else as written in a code block', () => {
        expect(isMarkdown('a/notes.md')).toBe(true);
        expect(isMarkdown('README')).toBe(true);
        expect(isMarkdown('list.TXT')).toBe(true);
        expect(isMarkdown('budget.csv')).toBe(false);
        expect(viewText('a.md', '# Hi')).toBe('# Hi');
        expect(viewText('b.csv', 'a,b\n1,2\n')).toBe('```\na,b\n1,2\n```');
        // A fence longer than any run of backticks in it.
        expect(viewText('c.json', 'x ```` y')).toBe('`````\nx ```` y\n`````');
    });

    it('tells the bubble which file is open, by its path', () => {
        const open: WorkspaceContent = { path: 'recipes/soup.md', text: 'Leek.', bytes: 5, updatedAt: at };
        const screen = workspaceScreen(open, 'Leek.', false);
        expect(screen.app).toBe('workspace');
        expect(screen.title).toContain('recipes/soup.md');
        expect(screen.view).toContain('Open file: recipes/soup.md');
        expect(screen.view).toContain('Leek.');
        expect(workspaceScreen(null, '', false).view).toBe('No file is open.');
        const video = workspaceScreen({ path: 'sandbox/talk.mp4', text: '', bytes: 2048, updatedAt: at }, '', false, true);
        expect(video.view).toContain('Open file: sandbox/talk.mp4');
        expect(video.view).toContain('It isn’t text (MP4, 2048 bytes).');
        expect(fileType('notes')).toBe('');
    });
});

describe('ticking a task', () => {
    it('ticks and unticks the box shown at that place, top to bottom', () => {
        const text = '# Shopping\n\n- [ ] eggs\n- [x] milk\n  * [ ] skim\n1. [X] bread\n> - [ ] quoted\n- plain';
        expect(toggleTask(text, 0, 5)).toBe(text.replace('- [ ] eggs', '- [x] eggs'));
        expect(toggleTask(text, 1, 5)).toBe(text.replace('- [x] milk', '- [ ] milk'));
        expect(toggleTask(text, 2, 5)).toBe(text.replace('* [ ] skim', '* [x] skim'));
        expect(toggleTask(text, 3, 5)).toBe(text.replace('1. [X] bread', '1. [ ] bread'));
        expect(toggleTask(text, 4, 5)).toBe(text.replace('> - [ ] quoted', '> - [x] quoted'));
    });

    it('skips fenced code, and a box without text is no task', () => {
        const text = '```md\n- [ ] not a task\n```\n- [ ]\n- [ ] eggs\n~~~\n- [ ] nor this\n~~~';
        expect(toggleTask(text, 0, 1)).toBe(text.replace('- [ ] eggs', '- [x] eggs'));
    });

    it("changes nothing when the lines aren't the boxes shown", () => {
        expect(toggleTask('- [ ] eggs\n- [ ] milk', 0, 3)).toBeNull();
        expect(toggleTask('- [ ] eggs', 1, 1)).toBeNull();
        expect(toggleTask('- [ ] eggs', -1, 1)).toBeNull();
    });
});

describe('the store', () => {
    afterEach(() => vi.useRealTimers());

    function fakeApi() {
        const files = new Map<string, WorkspaceContent>([['a.md', { path: 'a.md', text: 'One.', bytes: 4, updatedAt: at }]]);
        let conflict = false;
        const api = {
            list: vi.fn(async () => [file('a.md', 4), file('pics/cat.jpg', 2048), file('clips/talk.mp4', 9_000_000), file('song.mp3', 4_000_000)]),
            image: vi.fn(async () => new ArrayBuffer(2)),
            mediaUrl: vi.fn(async (path: string) => ({ url: `https://jarvis.test/media?path=${path}`, expireAt: at })),
            read: vi.fn(async (path: string) => {
                const found = files.get(path);
                if (!found) throw new ApiError(404, 'api.workspace.notFound');
                return { ...found };
            }),
            save: vi.fn(async (input: { path: string; text: string; updatedAt?: string; version?: boolean }) => {
                if (conflict && input.updatedAt) throw new ApiError(409, 'api.workspace.changed');
                const updatedAt = '2026-12-02T10:05:00.000Z';
                files.set(input.path, { path: input.path, text: input.text, bytes: input.text.length, updatedAt });
                return { success: true as const, bytes: input.text.length, updatedAt };
            }),
            version: vi.fn(async (_path: string) => ({ success: true as const, versioned: true })),
            file: vi.fn(async (path: string) => ({ id: 1, path, bytes: 4, type: 'text/markdown', kept: true })),
            fileVersion: vi.fn(async (id: number, version: number) => ({ id, version, path: 'a.md', bytes: 4, type: 'text/markdown', deleted: false, text: 'One.' })),
            trash: vi.fn(async () => []),
            restore: vi.fn(async (_id: number, as?: string) => ({ success: true as const, path: as ?? 'a.md' })),
            emptyTrash: vi.fn(async () => ({ success: true as const, removed: 0 }))
        } satisfies WorkspaceApi;
        return { api, files, setConflict: (value: boolean) => (conflict = value) };
    }

    it('opens a file, saves edits shortly after the last keystroke, with when it last changed', async () => {
        vi.useFakeTimers();
        const { api } = fakeApi();
        const store = createWorkspaceStore(api);
        await store.loadList();
        await store.open('a.md');
        expect(store.state.text).toBe('One.');
        store.edit('One. Two');
        store.edit('One. Two.');
        expect(api.save).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(FILE_SAVE_MS);
        expect(api.save).toHaveBeenCalledTimes(1);
        expect(api.save).toHaveBeenCalledWith({ path: 'a.md', text: 'One. Two.', updatedAt: at });
        expect(store.state.dirty).toBe(false);
        expect(store.state.file!.updatedAt).toBe('2026-12-02T10:05:00.000Z');
        expect(store.state.entries[0]!.bytes).toBe(9);
    });

    it('shows the new text when Jarvis changes the open file, shown with nothing waiting', async () => {
        const { api, files } = fakeApi();
        const store = createWorkspaceStore(api);
        await store.open('a.md');
        files.set('a.md', { path: 'a.md', text: 'One. And two.', bytes: 13, updatedAt: '2026-12-02T10:09:00.000Z' });
        await store.changed('a.md', false);
        expect(store.state.text).toBe('One. And two.');
        expect(store.state.file!.updatedAt).toBe('2026-12-02T10:09:00.000Z');
        expect(store.state.conflict).toBe(false);
        expect(api.list).toHaveBeenCalled();
        // Another file: only the list.
        const reads = api.read.mock.calls.length;
        await store.changed('b.md', false);
        expect(api.read).toHaveBeenCalledTimes(reads);
        // Deleted: said.
        files.delete('a.md');
        await store.changed('a.md', false);
        expect(store.state.error).not.toBe('');
    });

    it('asks Reload or Keep mine at once when Jarvis changes the file being edited, unless the text is the same', async () => {
        vi.useFakeTimers();
        const { api, files } = fakeApi();
        const store = createWorkspaceStore(api);
        await store.open('a.md');
        // The same text: only when it changed is taken.
        files.set('a.md', { path: 'a.md', text: 'One.', bytes: 4, updatedAt: '2026-12-02T10:07:00.000Z' });
        await store.changed('a.md', true);
        expect(store.state.conflict).toBe(false);
        expect(store.state.file!.updatedAt).toBe('2026-12-02T10:07:00.000Z');

        store.edit('One. Mine.');
        files.set('a.md', { path: 'a.md', text: 'One. Theirs.', bytes: 12, updatedAt: '2026-12-02T10:08:00.000Z' });
        await store.changed('a.md', true);
        expect(store.state.conflict).toBe(true);
        expect(store.state.text).toBe('One. Mine.');
        await vi.advanceTimersByTimeAsync(FILE_SAVE_MS);
        expect(api.save).not.toHaveBeenCalled();
        await store.reload();
        expect(store.state.text).toBe('One. Theirs.');
        expect(store.state.conflict).toBe(false);
    });

    it('stops saving when the file changed on the server, until Reload or Keep mine', async () => {
        const { api, files, setConflict } = fakeApi();
        const store = createWorkspaceStore(api);
        await store.open('a.md');
        setConflict(true);
        store.edit('Mine.');
        await store.flush();
        expect(store.state.conflict).toBe(true);
        expect(store.state.error).toBe('');
        // More typing waits.
        store.edit('Mine, more.');
        await store.flush();
        expect(api.save).toHaveBeenCalledTimes(1);

        await store.keepMine();
        expect(api.save).toHaveBeenLastCalledWith({ path: 'a.md', text: 'Mine, more.' });
        expect(store.state.conflict).toBe(false);
        expect(files.get('a.md')!.text).toBe('Mine, more.');

        // Reload drops what was typed.
        store.edit('Dropped.');
        await store.flush();
        expect(store.state.conflict).toBe(true);
        files.set('a.md', { path: 'a.md', text: 'Theirs.', bytes: 7, updatedAt: at });
        await store.reload();
        expect(store.state.conflict).toBe(false);
        expect(store.state.text).toBe('Theirs.');
        await store.flush();
        expect(files.get('a.md')!.text).toBe('Theirs.');
    });

    it('opens an image without reading it as text, and never edits it', async () => {
        const { api } = fakeApi();
        const store = createWorkspaceStore(api);
        await store.loadList();
        await store.open('pics/cat.jpg');
        expect(api.read).not.toHaveBeenCalled();
        expect(store.state.image).toBe(true);
        expect(store.state.file).toMatchObject({ path: 'pics/cat.jpg', bytes: 2048 });
        store.edit('x');
        await store.flush();
        expect(api.save).not.toHaveBeenCalled();
        await store.open('a.md');
        expect(store.state.image).toBe(false);
    });

    it('opens audio and video to play, without reading them as text, and never edits them', async () => {
        const { api } = fakeApi();
        const store = createWorkspaceStore(api);
        await store.loadList();
        await store.open('clips/talk.mp4');
        expect(api.read).not.toHaveBeenCalled();
        expect(store.state).toMatchObject({ media: 'video', image: false, other: false });
        expect(store.state.file).toMatchObject({ path: 'clips/talk.mp4', bytes: 9_000_000 });
        store.edit('x');
        await store.flush();
        expect(api.save).not.toHaveBeenCalled();
        await store.open('song.mp3');
        expect(store.state.media).toBe('audio');
        await store.open('a.md');
        expect(store.state.media).toBeNull();
    });

    it('shows a file that isn’t text by its name, type and size, and never edits it', async () => {
        const { api } = fakeApi();
        api.list.mockResolvedValue([file('a.md', 4), file('sandbox/notes.zip', 4096)]);
        api.read.mockImplementation(async (path: string) => {
            if (path === 'sandbox/notes.zip') throw new ApiError(422, 'api.workspace.notText');
            return { path, text: 'One.', bytes: 4, updatedAt: at };
        });
        const store = createWorkspaceStore(api);
        await store.loadList();
        await store.open('sandbox/notes.zip');
        expect(store.state.other).toBe(true);
        expect(store.state.error).toBe('');
        expect(store.state.file).toMatchObject({ path: 'sandbox/notes.zip', bytes: 4096 });
        store.edit('x');
        await store.flush();
        expect(api.save).not.toHaveBeenCalled();
        await store.open('a.md');
        expect(store.state.other).toBe(false);
    });

    it('makes a version on Ctrl+S, and when an autosaved file is left; autosave makes none', async () => {
        vi.useFakeTimers();
        const { api } = fakeApi();
        api.list.mockResolvedValue([file('a.md', 4), file('b.md', 4)]);
        const store = createWorkspaceStore(api);
        await store.loadList();
        await store.open('a.md');
        // Autosave: no version.
        store.edit('One. Two.');
        await vi.advanceTimersByTimeAsync(FILE_SAVE_MS);
        expect(api.save).toHaveBeenLastCalledWith({ path: 'a.md', text: 'One. Two.', updatedAt: at });
        expect(api.version).not.toHaveBeenCalled();
        // Ctrl+S with typing waiting: saved as a version at once.
        store.edit('One. Two. Three.');
        await store.saveVersion();
        expect(api.save).toHaveBeenLastCalledWith({ path: 'a.md', text: 'One. Two. Three.', updatedAt: '2026-12-02T10:05:00.000Z', version: true });
        expect(store.state.versionedAt).toBeGreaterThan(0);
        // Ctrl+S with nothing waiting: what was autosaved, made a version.
        await store.saveVersion();
        expect(api.version).toHaveBeenCalledWith('a.md');
        api.version.mockClear();
        // Left after an autosave: a version; left with none since: nothing.
        store.edit('Four.');
        await vi.advanceTimersByTimeAsync(FILE_SAVE_MS);
        await store.open('b.md');
        expect(api.version).toHaveBeenCalledTimes(1);
        expect(api.version).toHaveBeenCalledWith('a.md');
        await store.open('a.md');
        expect(api.version).toHaveBeenCalledTimes(1);
        // Typing waiting when left: saved, then made a version.
        store.edit('Five.');
        await store.leave();
        expect(api.save).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'Five.' }));
        expect(api.version).toHaveBeenCalledTimes(2);
    });

    it('says when a file is missing', async () => {
        const { api } = fakeApi();
        const store = createWorkspaceStore(api);
        await store.open('gone.md');
        expect(store.state.file).toBeNull();
        expect(store.state.error).not.toBe('');
    });
});

describe('restoreName', () => {
    it('offers the path with " (restored)" before its extension, in its folder', () => {
        expect(restoreName('pics/cat.png')).toBe('pics/cat (restored).png');
        expect(restoreName('notes.md')).toBe('notes (restored).md');
        expect(restoreName('archive.tar.gz')).toBe('archive.tar (restored).gz');
        expect(restoreName('a/b/README')).toBe('a/b/README (restored)');
        expect(restoreName('dir.v2/notes')).toBe('dir.v2/notes (restored)');
    });
});
