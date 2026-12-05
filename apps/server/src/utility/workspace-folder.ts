import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { WORKSPACE_IMAGE_TYPES } from '@jarvis/shared';

// The workspace's rules (docs/workspace.md, docs/tools.md Built-in tools), shared by the Workspace tool and the Workspace screen
// so both keep to the same folder: a path is relative to it and can't leave it (no `..`, no absolute path, no symbolic
// link out), and no name starts with a dot. Only text (UTF-8) is read and written.

/** The largest file, in bytes. */
export const FILE_MAX_BYTES = 256 * 1024;

/** Types by extension, the extension with its dot (`.png`), as `path.extname` gives it. */
function withDots(types: Record<string, string>): Record<string, string> {
    return Object.fromEntries(Object.entries(types).map(([extension, type]) => [`.${extension}`, type]));
}

/** The images a file can show, by extension with its dot (docs/workspace.md, Images and links): `@jarvis/shared`'s, as the client's. Not SVG: it can carry a script. */
export const FILE_IMAGE_TYPES: Record<string, string> = withDots(WORKSPACE_IMAGE_TYPES);

/**
 * The audio and video the Workspace screen plays, by extension (docs/workspace.md, Audio and video): what browsers play
 * themselves. Kept in step with `MEDIA_TYPES` in the client's `common/workspace.ts`.
 */
export const FILE_MEDIA_TYPES: Record<string, string> = {
    '.mp4': 'video/mp4',
    '.m4v': 'video/mp4',
    '.webm': 'video/webm',
    '.ogv': 'video/ogg',
    '.mov': 'video/quicktime',
    '.mkv': 'video/x-matroska',
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.aac': 'audio/aac',
    '.ogg': 'audio/ogg',
    '.oga': 'audio/ogg',
    '.opus': 'audio/ogg',
    '.wav': 'audio/wav',
    '.flac': 'audio/flac',
    '.weba': 'audio/webm'
};

/** Why a path was refused: `outside` (absolute, or `..`), `dot` (a name starts with a dot), `link` (a symbolic link leads out). */
export type FolderPathProblem = 'outside' | 'dot' | 'link';

/** A path that isn't in the folder. */
export class FolderPathError extends Error {
    readonly problem: FolderPathProblem;

    constructor(problem: FolderPathProblem, name: string) {
        super(`"${name}" is not in the workspace (${problem}).`);
        this.problem = problem;
    }
}

/** A file or folder found by `walkFolder`. */
export interface FolderEntry {
    /** Its full path. */
    file: string;
    /** Its path in the folder, with `/`: `recipes/soup.md`. */
    name: string;
    folder: boolean;
    /** A file's size (0 for a folder). */
    bytes: number;
    changed: Date;
}

/**
 * A path in folder `dir` (absolute, resolved) for `name`, as it is given: no extension is added. Throws
 * `FolderPathError` for one outside it. Makes the folder if it isn't there yet.
 */
export async function resolveInFolder(dir: string, name: string): Promise<string> {
    const clean = name.replace(/\\/g, '/').replace(/^\.\/+/, '');
    if (path.isAbsolute(clean) || clean.split('/').some((part) => part === '..')) throw new FolderPathError('outside', name);
    if (clean.split('/').some((part) => part.startsWith('.') && part !== '')) throw new FolderPathError('dot', name);
    const file = path.resolve(dir, clean);
    if (file !== dir && !file.startsWith(dir + path.sep)) throw new FolderPathError('outside', name);
    await fs.mkdir(dir, { recursive: true });
    // A symbolic link must not lead out: check the nearest part that exists.
    const real = await fs.realpath(await nearestExisting(file));
    const root = await fs.realpath(dir);
    if (real !== root && !real.startsWith(root + path.sep)) throw new FolderPathError('link', name);
    return file;
}

/** `file`'s path in folder `dir`, with `/`. */
export function relativeInFolder(dir: string, file: string): string {
    return path.relative(dir, file).split(path.sep).join('/');
}

/**
 * What is under `base` (a folder in `dir`): its files, and with `folders` its folders too. Symbolic links aren't followed
 * (Node's recursive `readdir` does), dot names are left out, and so are the `.tmp` files of a write under way.
 */
export async function walkFolder(dir: string, base: string, options: { folders?: boolean } = {}): Promise<FolderEntry[]> {
    const found: FolderEntry[] = [];
    const visit = async (folder: string, depth: number): Promise<void> => {
        if (depth > 20) return;
        const entries = await fs.readdir(folder, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return [];
            throw error;
        });
        for (const entry of entries) {
            if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
            const file = path.join(folder, entry.name);
            if (entry.isDirectory()) {
                if (options.folders) found.push({ file, name: relativeInFolder(dir, file), folder: true, bytes: 0, changed: (await fs.stat(file)).mtime });
                await visit(file, depth + 1);
            } else if (entry.isFile() && !entry.name.endsWith('.tmp')) {
                const stat = await fs.stat(file);
                found.push({ file, name: relativeInFolder(dir, file), folder: false, bytes: stat.size, changed: stat.mtime });
            }
        }
    };
    await visit(base, 0);
    return found;
}

/** Text, as far as can be told: no NUL characters, and no replacement characters from bytes that aren't UTF-8. */
export function isText(text: string): boolean {
    return !text.includes('\u0000') && !text.includes('�');
}

export async function exists(file: string): Promise<boolean> {
    return fs.access(file).then(
        () => true,
        () => false
    );
}

/** The file, or the nearest folder above it that exists. */
async function nearestExisting(file: string): Promise<string> {
    let at = file;
    while (!(await exists(at))) {
        const up = path.dirname(at);
        if (up === at) return at;
        at = up;
    }
    return at;
}

/**
 * The MIME types of the workspace's files by extension, with its dot (docs/ledger-db.md, What isn't kept): the history
 * keeps a file's content by its type. The images and the audio and video are the screen's own lists.
 */
const FILE_TYPES: Record<string, string> = {
    ...FILE_IMAGE_TYPES,
    ...FILE_MEDIA_TYPES,
    '.svg': 'image/svg+xml',
    '.md': 'text/markdown',
    '.markdown': 'text/markdown',
    '.txt': 'text/plain',
    '.text': 'text/plain',
    '.log': 'text/plain',
    '.csv': 'text/csv',
    '.tsv': 'text/tab-separated-values',
    '.html': 'text/html',
    '.htm': 'text/html',
    '.css': 'text/css',
    '.js': 'text/javascript',
    '.mjs': 'text/javascript',
    '.ts': 'text/x-typescript',
    '.py': 'text/x-python',
    '.sh': 'text/x-shellscript',
    '.ics': 'text/calendar',
    '.vcf': 'text/vcard',
    '.json': 'application/json',
    '.jsonl': 'application/jsonl',
    '.yaml': 'application/yaml',
    '.yml': 'application/yaml',
    '.toml': 'application/toml',
    '.xml': 'application/xml',
    '.pdf': 'application/pdf',
    '.zip': 'application/zip',
    '.gz': 'application/gzip',
    '.tar': 'application/x-tar',
    '.doc': 'application/msword',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.avi': 'video/x-msvideo',
    '.wmv': 'video/x-ms-wmv'
};

/**
 * A file's MIME type: by its extension, or for a name without a known one, by its first bytes: `text/plain` when they
 * read as text, `application/octet-stream` when not.
 */
export function fileType(name: string, head: Buffer): string {
    const known = FILE_TYPES[path.extname(name).toLowerCase()];
    if (known) return known;
    // A character cut at the end of the first bytes isn't a sign of anything.
    return isText(head.subarray(0, 8192).toString('utf8').replace(/�+$/, '')) ? 'text/plain' : 'application/octet-stream';
}

/** Whether a type is one of these: each a MIME type, or one ending in `/*` (`text/*`). */
export function typeMatches(type: string, patterns: readonly string[]): boolean {
    const lower = type.toLowerCase();
    return patterns.some((pattern) => (pattern.endsWith('/*') ? lower.startsWith(pattern.slice(0, -1)) : lower === pattern));
}

/** SHA-256 of bytes, in hex. */
export function sha256(bytes: Buffer): string {
    return crypto.createHash('sha256').update(bytes).digest('hex');
}

/** SHA-256 of a file, read as a stream (a film is never held whole), and its first bytes. */
export async function hashFile(file: string): Promise<{ hash: string; head: Buffer }> {
    const hash = crypto.createHash('sha256');
    let head: Buffer | null = null;
    for await (const chunk of createReadStream(file)) {
        const bytes = chunk as Buffer;
        head ??= Buffer.from(bytes.subarray(0, 8192));
        hash.update(bytes);
    }
    return { hash: hash.digest('hex'), head: head ?? Buffer.alloc(0) };
}

/**
 * Whether a path in the workspace is left out of its history (and of a search): a dot name, a write's temporary file, or
 * a folder of what can be made again (`node_modules`, `__pycache__`).
 */
export function isIgnoredInWorkspace(name: string): boolean {
    return name.split('/').some((part) => part.startsWith('.') || part === 'node_modules' || part === '__pycache__') || name.endsWith('.tmp');
}

/** Writes to a temporary file renamed over the file, so a crash can't leave half of it. Text is written as UTF-8. */
export async function writeAtomic(file: string, data: string | Buffer): Promise<void> {
    const temporary = `${file}.${process.pid}.tmp`;
    await fs.writeFile(temporary, data);
    await fs.rename(temporary, file);
}
