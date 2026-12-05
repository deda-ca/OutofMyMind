import { reactive } from 'vue';
import { messageImagePath, WORKSPACE_IMAGE_TYPES } from '@jarvis/shared';
import { ApiError, type ApiClient, type WorkspaceContent, type WorkspaceEntry, type ScreenContext } from '@jarvis/api';
import { errorMessage } from '../../../api/errors.ts';
import { t } from '../../../i18n/index.ts';

// Assistant → Workspace (docs/workspace.md): the files Jarvis keeps, as a tree in the right-hand panel, the one open, read aloud
// and edited (saved as you go). No Vue components here, so it can be tested with a fake API.

/** The calls this screen makes: `api.workspace`. */
export type WorkspaceApi = ApiClient['workspace'];

/** The largest file, in bytes (as the server's Workspace tool). */
export const FILE_MAX_BYTES = 256 * 1024;
/** How long after the last keystroke the file is saved. */
export const FILE_SAVE_MS = 800;

/** Where this browser keeps the folders open, the last file, and the text size. */
export const EXPANDED_KEY = 'jarvis.workspace.expanded';
export const LAST_KEY = 'jarvis.workspace.last';
export const ZOOM_KEY = 'jarvis.workspace.zoom';

/** A file or folder in the tree. */
export interface FileNode {
    /** The last part of its path: `soup.md`. */
    name: string;
    /** Its path in the workspace: `recipes/soup.md`. */
    path: string;
    folder: boolean;
    bytes: number;
    updatedAt: string;
    /** A folder's: folders first, then files, by name. */
    children: FileNode[];
}

/** A row of the tree as shown: a node and how deep it is (0 at the top). */
export interface FileRow {
    node: FileNode;
    depth: number;
}

/** A file, to the app's reader: its path. */
export function fileKey(path: string): string {
    return `workspace:${path}`;
}

/** The last part of a path: `recipes/soup.md` → `soup.md`. */
export function baseName(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1);
}

/**
 * The path offered when a file restored from the Trash finds its own taken (docs/workspace.md, Trash): " (restored)"
 * before its extension, in its folder: `pics/cat.png` → `pics/cat (restored).png`. A name starting with a dot has no
 * extension here.
 */
export function restoreName(path: string): string {
    const name = baseName(path);
    const folder = path.slice(0, path.length - name.length);
    const dot = name.lastIndexOf('.');
    const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    return `${folder}${stem} (restored)${extension}`;
}

/** The tree of a flat list of files and folders. A folder missing from the list (a file's parent) is made. */
export function buildTree(entries: WorkspaceEntry[]): FileNode[] {
    const root: FileNode = { name: '', path: '', folder: true, bytes: 0, updatedAt: '', children: [] };
    const folders = new Map<string, FileNode>([['', root]]);

    const folderAt = (path: string): FileNode => {
        const found = folders.get(path);
        if (found) return found;
        const parent = folderAt(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
        const node: FileNode = { name: baseName(path), path, folder: true, bytes: 0, updatedAt: '', children: [] };
        parent.children.push(node);
        folders.set(path, node);
        return node;
    };

    for (const entry of entries) {
        if (entry.folder) {
            folderAt(entry.path).updatedAt = entry.updatedAt;
            continue;
        }
        const parent = folderAt(entry.path.includes('/') ? entry.path.slice(0, entry.path.lastIndexOf('/')) : '');
        parent.children.push({ name: baseName(entry.path), path: entry.path, folder: false, bytes: entry.bytes, updatedAt: entry.updatedAt, children: [] });
    }

    const sort = (nodes: FileNode[]): FileNode[] => {
        nodes.sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
        for (const node of nodes) if (node.folder) sort(node.children);
        return nodes;
    };
    return sort(root.children);
}

/** The rows shown: every node at the top, and the children of the folders open. */
export function visibleRows(tree: FileNode[], expanded: ReadonlySet<string>): FileRow[] {
    const rows: FileRow[] = [];
    const visit = (nodes: FileNode[], depth: number): void => {
        for (const node of nodes) {
            rows.push({ node, depth });
            if (node.folder && expanded.has(node.path)) visit(node.children, depth + 1);
        }
    };
    visit(tree, 0);
    return rows;
}

/** Every folder's path in the tree (for Expand all). */
export function folderPaths(tree: FileNode[]): string[] {
    return tree.flatMap((node) => (node.folder ? [node.path, ...folderPaths(node.children)] : []));
}

/** The folders a path is in: `a/b/c.md` → `a`, `a/b`. Opened so the file shows in the tree. */
export function parentFolders(path: string): string[] {
    const parts = path.split('/').slice(0, -1);
    return parts.map((_, index) => parts.slice(0, index + 1).join('/'));
}

/** The folders open, as this browser remembers them. */
export function loadExpanded(storage: Pick<Storage, 'getItem'> | undefined = safeStorage()): Set<string> {
    try {
        const value: unknown = JSON.parse(storage?.getItem(EXPANDED_KEY) ?? '[]');
        return new Set(Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
    } catch {
        return new Set();
    }
}

export function saveExpanded(expanded: ReadonlySet<string>, storage: Pick<Storage, 'setItem'> | undefined = safeStorage()): void {
    try {
        storage?.setItem(EXPANDED_KEY, JSON.stringify([...expanded].sort()));
    } catch {
        // Not remembered: the folders open stay open on this visit.
    }
}

function safeStorage(): Storage | undefined {
    try {
        return globalThis.localStorage;
    } catch {
        return undefined;
    }
}

/** The images the server shows (`GET /assistant/workspace/image`), by extension (`@jarvis/shared`, as the server's). Not SVG: it can carry a script. */
export const IMAGE_TYPES: Record<string, string> = WORKSPACE_IMAGE_TYPES;

function extension(path: string): string {
    const name = baseName(path);
    const dot = name.lastIndexOf('.');
    return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
}

/** An image the viewer shows (on its own, or in a file). */
export function isImage(path: string): boolean {
    return extension(path) in IMAGE_TYPES;
}

/**
 * The audio and video the page plays (`GET /assistant/workspace/media`), by extension, and in which player: what browsers
 * play themselves. Kept in step with `FILE_MEDIA_TYPES` on the server.
 */
export const MEDIA_TYPES: Record<string, MediaKind> = {
    mp4: 'video',
    m4v: 'video',
    webm: 'video',
    ogv: 'video',
    mov: 'video',
    mkv: 'video',
    mp3: 'audio',
    m4a: 'audio',
    aac: 'audio',
    ogg: 'audio',
    oga: 'audio',
    opus: 'audio',
    wav: 'audio',
    flac: 'audio',
    weba: 'audio'
};

export type MediaKind = 'video' | 'audio';

/** Whether the page plays a file, and in which player; null for anything else. */
export function mediaKind(path: string): MediaKind | null {
    return MEDIA_TYPES[extension(path)] ?? null;
}

/** A path with `.` and `..` worked out: `a/./b/../c.md` → `a/c.md`. Null when it goes above the workspace. */
export function normalizePath(path: string): string | null {
    const parts: string[] = [];
    for (const part of path.split('/')) {
        if (part === '' || part === '.') continue;
        if (part === '..') {
            if (!parts.length) return null;
            parts.pop();
        } else parts.push(part);
    }
    return parts.length ? parts.join('/') : null;
}

/**
 * The file a link or image in file `from` points to, if it is in the folder (`has`): first from `from`'s own folder, as
 * Markdown means it (`images/soup.jpg` beside `recipes/soup.md`), then from the top of the workspace, as Jarvis often
 * writes it (`recipes/images/soup.jpg`). `/recipes/soup.md` is from the top only. The `#part` and `?query` are dropped,
 * `%20` read as a space. Null for an address (`https:`) or a path that isn't there.
 */
export function resolveFilePath(from: string, href: string, has: (path: string) => boolean): string | null {
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) return null;
    let target = href.replace(/[?#].*$/, '');
    try {
        target = decodeURIComponent(target);
    } catch {
        // Not encoded: as it is.
    }
    target = target.replace(/\\/g, '/');
    if (!target) return null;
    const folder = from.includes('/') ? from.slice(0, from.lastIndexOf('/')) : '';
    const candidates = target.startsWith('/') ? [target] : [folder ? `${folder}/${target}` : target, target];
    for (const candidate of candidates) {
        const path = normalizePath(candidate);
        if (path && has(path)) return path;
    }
    return null;
}

/**
 * The images shown on the page, fetched once each and shown from an object URL (the route needs the access token, which
 * an <img> can't send). The page makes one and clears it when it closes, which frees them all.
 */
export function createFileImages(load: (path: string) => Promise<ArrayBuffer>) {
    const urls = new Map<string, Promise<string>>();
    const made: string[] = [];

    /** The image's object URL: fetched the first time it is asked for. A failed fetch is tried again next time. */
    function url(path: string): Promise<string> {
        let found = urls.get(path);
        if (!found) {
            found = load(path).then((bytes) => {
                const url = URL.createObjectURL(new Blob([bytes], { type: IMAGE_TYPES[extension(path)] ?? 'application/octet-stream' }));
                made.push(url);
                return url;
            });
            found.catch(() => urls.delete(path));
            urls.set(path, found);
        }
        return found;
    }

    /** Forgets an image (it may have changed), so it is fetched again. */
    function forget(path: string): void {
        urls.delete(path);
    }

    function clear(): void {
        for (const url of made) URL.revokeObjectURL(url);
        made.length = 0;
        urls.clear();
    }

    return { url, forget, clear };
}

/** An image placeholder (`.md-image`, markdown.ts) whose image isn't there: a small mark, its path in the title. */
export function markMissing(holder: HTMLElement): void {
    holder.classList.add('is-missing');
    holder.title = t('assistant.workspace.imageMissing', { path: holder.dataset.src ?? '' });
}

/**
 * Fills an image placeholder with its image once `url` (an object URL) comes, or marks it missing if it doesn't (null:
 * not in the workspace). `open`: a click opens it full size in a new tab.
 */
export function fillImage(holder: HTMLElement, url: Promise<string> | null, open = false): void {
    if (!url) return markMissing(holder);
    url.then(
        (url) => {
            const image = document.createElement('img');
            image.src = url;
            image.alt = holder.getAttribute('aria-label') ?? '';
            if (open) image.addEventListener('click', () => window.open(url, '_blank', 'noopener'));
            holder.replaceChildren(image);
        },
        () => markMissing(holder)
    );
}

/**
 * The workspace images in a conversation's messages (docs/workspace.md, In a conversation), for `MESSAGE_IMAGES`: an
 * image at a path is a file in the workspace, from its top (`![Soup](recipes/images/soup.jpg)`, as Jarvis links what it
 * saved; `/recipes/…` and `./recipes/…` too; `messageImagePath`, the server's rule too). Only an image file is fetched; anything else, or one that isn't there,
 * shows as missing. Each is fetched once (`createFileImages`); the page clears them when it closes.
 */
export function createMessageImages(load: (path: string) => Promise<ArrayBuffer>) {
    const images = createFileImages(load);
    function fill(holder: HTMLElement): void {
        const path = messageImagePath(holder.dataset.src ?? '');
        fillImage(holder, path ? images.url(path) : null, true);
    }
    return { fill, forget: images.forget, clear: images.clear };
}

/** Markdown (shown formatted, read aloud): `.md`, `.markdown`, `.txt`, or no extension. Anything else is shown as it is. */
export function isMarkdown(path: string): boolean {
    return ['', 'md', 'markdown', 'txt'].includes(extension(path));
}

/**
 * A file's text as the viewer shows it (Markdown): a Markdown or plain text file as it is; any other (`.csv`, `.json`)
 * in a code block, so it shows exactly as written, with a fence longer than any run of backticks in it.
 */
export function viewText(path: string, text: string): string {
    if (isMarkdown(path)) return text;
    const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
    const fence = '`'.repeat(Math.max(3, longest + 1));
    return `${fence}\n${text}${text.endsWith('\n') ? '' : '\n'}${fence}`;
}

/** A task's line (`- [ ] eggs`, `1. [x] milk`, also in a quote or nested): up to its box's mark, the mark, and the rest. */
const TASK_LINE = /^((?:[ \t]*>)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[)([ xX])(\][ \t]+\S)/;
const FENCE = /^[ \t]{0,3}(`{3,}|~{3,})/;

/**
 * The text with its `index`th task ticked or unticked (`[ ]` ↔ `[x]`), counting as the viewer shows the boxes, top to
 * bottom (lines in a fenced code block aren't tasks). Null when its tasks aren't the `count` boxes shown (Markdown this
 * doesn't read the same way), so a click never changes the wrong line.
 */
export function toggleTask(text: string, index: number, count: number): string | null {
    const lines = text.split('\n');
    const tasks: number[] = [];
    let fence = '';
    lines.forEach((line, at) => {
        const marker = FENCE.exec(line)?.[1];
        if (fence) {
            if (marker && marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) fence = '';
        } else if (marker) {
            fence = marker;
        } else if (TASK_LINE.test(line)) {
            tasks.push(at);
        }
    });
    const at = tasks[index];
    if (tasks.length !== count || at === undefined) return null;
    lines[at] = lines[at]!.replace(TASK_LINE, (_, before: string, mark: string, after: string) => `${before}${mark === ' ' ? 'x' : ' '}${after}`);
    return lines.join('\n');
}

/** "MP4", "PDF": a file's type as its extension says; '' without one. */
export function fileType(path: string): string {
    return extension(path).toUpperCase();
}

/** The open file, for the bubble (docs/bubble.md): which file, by its path, and its text; a file that isn't text, by its type and size. */
export function workspaceScreen(file: WorkspaceContent | null, text: string, editing: boolean, other = false, media: MediaKind | null = null): ScreenContext {
    if (!file) return { app: 'workspace', title: t('menu.item.workspace'), view: 'No file is open.' };
    if (media) {
        const lines = [
            `Open file: ${file.path} (its path in the workspace, as the Workspace tools and scripts take it).`,
            `It is ${media === 'video' ? 'a video' : 'audio'} (${fileType(file.path)}, ${file.bytes} bytes), shown in a player on the page. The Workspace tools can’t read it; a script or a command can work on it.`
        ];
        return { app: 'workspace', title: `${t('menu.item.workspace')} › ${file.path}`, view: lines.join('\n') };
    }
    if (other) {
        const type = fileType(file.path);
        const lines = [
            `Open file: ${file.path} (its path in the workspace, as the Workspace tools and scripts take it).`,
            `It isn’t text (${type ? `${type}, ` : ''}${file.bytes} bytes). The Workspace tools can’t read it; a script or a command can work on it.`
        ];
        return { app: 'workspace', title: `${t('menu.item.workspace')} › ${file.path}`, view: lines.join('\n') };
    }
    const lines = [`Open file: ${file.path} (its path in the workspace, as the Workspace tools take it).`, editing ? 'It is open in the editor.' : 'It is shown, ready to read aloud.', '', text];
    return { app: 'workspace', title: `${t('menu.item.workspace')} › ${file.path}`, view: lines.join('\n') };
}

export type WorkspaceStore = ReturnType<typeof createWorkspaceStore>;

/** One screen's state. Made by the page when it opens. */
export function createWorkspaceStore(api: WorkspaceApi) {
    const state = reactive({
        /** The files and folders, as the server lists them. */
        entries: [] as WorkspaceEntry[],
        listError: '',
        listLoaded: false,
        /** The open file, as last read or saved. An image has no text: the page shows it. */
        file: null as WorkspaceContent | null,
        /** The open file is an image. */
        image: false,
        /** The open file is audio or video, played in the page; null for anything else. */
        media: null as MediaKind | null,
        /** The open file isn't text, or is too large to show (a video, an archive): the page shows its name, type and size. */
        other: false,
        /** Its text as shown or edited. */
        text: '',
        loading: false,
        /** Opening or saving failed. */
        error: '',
        /** It changed on the server since it was opened (Jarvis wrote it): nothing more is saved until Reload or Keep mine. */
        conflict: false,
        /** Changes wait to be saved, or are being saved. */
        dirty: false,
        /** When a save you meant (Ctrl+S, Save) last made a version: the page says Saved for a moment. */
        versionedAt: 0
    });

    let openToken = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    /** The text waiting to be saved, for which file. */
    let pending: { path: string; text: string } | null = null;
    /** The saves in line: one at a time, in order. */
    let saving: Promise<void> = Promise.resolve();
    /**
     * The files autosaved since their last version (docs/ledger-db.md, When a version is made): autosave makes no version,
     * so leaving one (another file, another screen, the page closed) makes it.
     */
    const unversioned = new Set<string>();

    async function loadList(): Promise<void> {
        try {
            state.entries = await api.list();
            state.listError = '';
        } catch (error) {
            state.listError = errorMessage(error);
        } finally {
            state.listLoaded = true;
        }
    }

    /** Opens file `path` (null: none). What waits to be saved for the one before is saved first. */
    async function open(path: string | null): Promise<void> {
        if (path !== null && state.file?.path === path && !state.error) return;
        await leave();
        const token = ++openToken;
        state.error = '';
        state.conflict = false;
        state.dirty = false;
        state.image = false;
        state.media = null;
        state.other = false;
        if (path === null) {
            state.file = null;
            state.text = '';
            return;
        }
        const media = mediaKind(path);
        if (isImage(path) || media) {
            const entry = state.entries.find((item) => item.path === path);
            state.file = { path, text: '', bytes: entry?.bytes ?? 0, updatedAt: entry?.updatedAt ?? '' };
            state.text = '';
            state.image = !media;
            state.media = media;
            state.loading = false;
            return;
        }
        state.loading = true;
        try {
            const file = await api.read(path);
            if (token !== openToken) return;
            state.file = file;
            state.text = file.text;
        } catch (error) {
            if (token !== openToken) return;
            state.text = '';
            if (error instanceof ApiError && (error.key === 'api.workspace.notText' || error.key === 'api.workspace.tooLarge')) {
                // Not text, or too large to show: shown by its name, type and size; a script can work on it.
                const entry = state.entries.find((item) => item.path === path);
                state.file = { path, text: '', bytes: entry?.bytes ?? 0, updatedAt: entry?.updatedAt ?? '' };
                state.other = true;
                return;
            }
            state.file = null;
            state.error = errorMessage(error);
        } finally {
            if (token === openToken) state.loading = false;
        }
    }

    /** The text was edited: saved shortly after the last change. */
    function edit(text: string): void {
        if (!state.file || state.image || state.media || state.other) return;
        state.text = text;
        pending = { path: state.file.path, text };
        state.dirty = true;
        if (state.conflict) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => void flush(), FILE_SAVE_MS);
    }

    /** Saves what waits, now. Resolves when it (and any save before it) is done. */
    function flush(): Promise<void> {
        if (timer) clearTimeout(timer);
        timer = null;
        if (state.conflict) return saving;
        const change = pending;
        pending = null;
        if (change) saving = saving.then(() => save(change, false));
        return saving;
    }

    /**
     * A save you mean (Ctrl+S, Save): what waits is saved as a version of the file in its history; with nothing waiting,
     * what autosave wrote since the last version is made one. Nothing new: no version.
     */
    function saveVersion(): Promise<void> {
        const path = state.file?.path;
        if (!path || state.image || state.media || state.other || state.conflict) return saving;
        if (timer) clearTimeout(timer);
        timer = null;
        const change = pending;
        pending = null;
        saving = saving.then(() => (change ? save(change, false, true) : version(path, true)));
        return saving;
    }

    /** The open file is left: what waits is saved, and what autosave wrote since its last version is made one. */
    async function leave(): Promise<void> {
        const path = state.file?.path;
        await flush();
        if (path && unversioned.has(path) && !state.conflict) await version(path, false);
    }

    /** A version of what autosave wrote to `path`. `say`: the page says Saved. A failure is said only when asked for. */
    async function version(path: string, say: boolean): Promise<void> {
        try {
            await api.version(path);
            unversioned.delete(path);
            if (say) state.versionedAt = Date.now();
        } catch (error) {
            if (say && state.file?.path === path) state.error = errorMessage(error);
        }
    }

    async function save(change: { path: string; text: string }, overwrite: boolean, makeVersion = false): Promise<void> {
        const file = state.file?.path === change.path ? state.file : null;
        try {
            const saved = await api.save({ path: change.path, text: change.text, ...(overwrite || !file ? {} : { updatedAt: file.updatedAt }), ...(makeVersion ? { version: true } : {}) });
            if (makeVersion) {
                unversioned.delete(change.path);
                state.versionedAt = Date.now();
            } else unversioned.add(change.path);
            if (state.file?.path === change.path) state.file = { ...state.file, text: change.text, bytes: saved.bytes, updatedAt: saved.updatedAt };
            state.entries = state.entries.map((entry) => (entry.path === change.path ? { ...entry, bytes: saved.bytes, updatedAt: saved.updatedAt } : entry));
            if (!pending) state.dirty = false;
            state.error = '';
        } catch (error) {
            if (error instanceof ApiError && error.key === 'api.workspace.changed' && state.file?.path === change.path) {
                // Kept to save once the user says which text to keep.
                pending ??= change;
                state.conflict = true;
            } else {
                state.error = errorMessage(error);
            }
        }
    }

    /** After a change on the server: the file as it is there now, dropping what was typed here. */
    async function reload(): Promise<void> {
        const path = state.file?.path;
        if (!path) return;
        pending = null;
        if (timer) clearTimeout(timer);
        timer = null;
        state.conflict = false;
        state.file = null;
        await open(path);
        await loadList();
    }

    /** After a change on the server: what was typed here, saved over it. */
    async function keepMine(): Promise<void> {
        if (!state.file) return;
        state.conflict = false;
        const change = pending ?? { path: state.file.path, text: state.text };
        pending = null;
        saving = saving.then(() => save(change, true));
        await saving;
    }

    /**
     * Jarvis changed file `path` (docs/workspace.md, A change made meanwhile): the list is read again, and so is the open
     * file if it is the one. Shown, with nothing waiting to be saved: its new text is shown. Being edited, or with a change
     * waiting: nothing more is saved and the page asks Reload or Keep mine at once, before more is typed over it; unless
     * its text is what is here already.
     */
    async function changed(path: string, editing: boolean): Promise<void> {
        await loadList();
        if (state.file?.path !== path || state.image || state.media || state.conflict) return;
        const token = openToken;
        const still = () => token === openToken && state.file?.path === path && !state.conflict;
        let fresh: WorkspaceContent;
        try {
            fresh = await api.read(path);
        } catch (error) {
            // Deleted: said when it is only shown; being edited, saving says so.
            if (still() && !editing && !state.dirty) state.error = errorMessage(error);
            return;
        }
        if (!still()) return;
        if (fresh.text === state.text) {
            // The same text: only when it changed, so the next save isn't refused.
            state.file = { ...state.file!, bytes: fresh.bytes, updatedAt: fresh.updatedAt };
            return;
        }
        if (!editing && !state.dirty) {
            state.file = fresh;
            state.text = fresh.text;
            state.error = '';
            return;
        }
        if (timer) clearTimeout(timer);
        timer = null;
        state.conflict = true;
    }

    return { state, loadList, open, edit, flush, saveVersion, leave, reload, keepMine, changed };
}
