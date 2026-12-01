import fs from 'node:fs/promises';
import path from 'node:path';
import z from 'zod';

import { BuiltInProvider, ToolFailure, defineTool, type Tool } from './tool.ts';

/** The largest file, in bytes. */
export const FILE_MAX_BYTES = 256 * 1024;
/** The most files `list` names. */
const LIST_MAX = 200;
/** The most matching lines `search` gives. */
const SEARCH_MAX = 40;

const FilePath = z.string().trim().min(1).max(200).describe('The file, relative to the files folder: "shopping" or "recipes/soup.md". Without an extension, ".md" is added.');

/** A file found by `walk`. */
interface FileEntry {
    file: string;
    name: string;
    bytes: number;
    changed: Date;
}

/**
 * 📁 Files (docs/tools.md, Built-in tools): text files in the data folder's `files/` (a sub-folder each is fine). A path
 * from the model is relative to that folder and can't leave it: no `..`, no absolute path, no symbolic link out, no
 * name starting with a dot. Only text (UTF-8) is read and written.
 */
export class FilesProvider extends BuiltInProvider {
    readonly id = 'files';
    readonly name = 'Files';
    readonly icon = '📁';
    readonly description = 'Text files Jarvis keeps for you: lists, notes, plans. In the data folder, under files/.';
    readonly instructions =
        'Keep anything {{user}} wants remembered (lists, ideas, plans) in files. Look before you write: list or search, read the file, then write or append. A list item is one line ("- milk").';
    private readonly dir: string;

    constructor(dir: string) {
        super();
        this.dir = path.resolve(dir);
    }

    protected makeTools(): Tool[] {
        return [
            defineTool({
                name: 'list',
                effect: 'read',
                description: 'Lists the files (or those in one folder), with their size and when each was last changed.',
                args: z.object({ folder: z.string().trim().max(200).optional().describe('A folder within the files, e.g. "recipes". Leave it out for all.') }),
                run: async ({ folder }) => {
                    const base = folder ? await this.resolve(folder, { folder: true }) : this.dir;
                    const files = (await this.walk(base)).sort((a, b) => a.name.localeCompare(b.name));
                    if (files.length === 0) return folder ? `There are no files in ${folder}.` : 'There are no files yet.';
                    const shown = files.slice(0, LIST_MAX).map((entry) => `- ${entry.name} (${entry.bytes} bytes, changed ${entry.changed.toISOString().slice(0, 16).replace('T', ' ')})`);
                    return `${files.length} file${files.length === 1 ? '' : 's'}:\n${shown.join('\n')}${files.length > LIST_MAX ? `\n… and ${files.length - LIST_MAX} more.` : ''}`;
                }
            }),
            defineTool({
                name: 'read',
                effect: 'read',
                description: 'Reads a file.',
                args: z.object({ path: FilePath }),
                run: async ({ path: name }) => {
                    const file = await this.resolve(name);
                    const text = await this.readText(file);
                    return text === '' ? `${this.relative(file)} is empty.` : `${this.relative(file)}:\n${text}`;
                }
            }),
            defineTool({
                name: 'search',
                effect: 'read',
                description: 'Finds files whose name or text has the words, and the lines that match. Not case-sensitive.',
                args: z.object({ query: z.string().trim().min(1).max(200).describe('A word or phrase.') }),
                run: async ({ query }) => {
                    const needle = query.toLowerCase();
                    const lines: string[] = [];
                    let more = 0;
                    for (const entry of await this.walk(this.dir)) {
                        const named = entry.name.toLowerCase().includes(needle);
                        const text = entry.bytes <= FILE_MAX_BYTES ? await fs.readFile(entry.file, 'utf8') : '';
                        const found = isText(text)
                            ? text.split('\n').flatMap((line, index) => (line.toLowerCase().includes(needle) ? [`${entry.name}:${index + 1}: ${line.trim().slice(0, 200)}`] : []))
                            : [];
                        if (named && found.length === 0) found.push(`${entry.name}: (the name matches)`);
                        for (const line of found) {
                            if (lines.length < SEARCH_MAX) lines.push(line);
                            else more++;
                        }
                    }
                    if (lines.length === 0) return `No file has "${query}".`;
                    return `${lines.join('\n')}${more ? `\n… and ${more} more lines.` : ''}`;
                }
            }),
            defineTool({
                name: 'write',
                effect: 'write',
                description: 'Writes a file, replacing it if it exists (read it first, to keep what should stay). Creates its folder if needed.',
                args: z.object({ path: FilePath, content: z.string().max(FILE_MAX_BYTES).describe('The whole file.') }),
                run: async ({ path: name, content }) => {
                    const file = await this.resolve(name);
                    this.checkSize(content);
                    const existed = await exists(file);
                    await fs.mkdir(path.dirname(file), { recursive: true });
                    await writeAtomic(file, content.endsWith('\n') || content === '' ? content : `${content}\n`);
                    return `${existed ? 'Replaced' : 'Created'} ${this.relative(file)} (${lineCount(content)} lines).`;
                }
            }),
            defineTool({
                name: 'append',
                effect: 'write',
                description: 'Adds text at the end of a file, on a new line; creates the file if it doesn’t exist.',
                args: z.object({ path: FilePath, content: z.string().min(1).max(FILE_MAX_BYTES).describe('The text to add, e.g. "- eggs".') }),
                run: async ({ path: name, content }) => {
                    const file = await this.resolve(name);
                    const before = (await exists(file)) ? await this.readText(file) : '';
                    // Always on a line of its own: a model often leaves the last line without its newline.
                    const joined = before === '' || before.endsWith('\n') ? before : `${before}\n`;
                    const after = `${joined}${content.replace(/^\n+/, '')}${content.endsWith('\n') ? '' : '\n'}`;
                    this.checkSize(after);
                    await fs.mkdir(path.dirname(file), { recursive: true });
                    await writeAtomic(file, after);
                    return `Added ${lineCount(content)} line${lineCount(content) === 1 ? '' : 's'} to ${this.relative(file)}${before === '' ? ' (a new file)' : ''}.`;
                }
            }),
            defineTool({
                name: 'delete',
                effect: 'destructive',
                description: 'Deletes a file. It can’t be undone: only when asked to.',
                args: z.object({ path: FilePath }),
                run: async ({ path: name }) => {
                    const file = await this.resolve(name);
                    const stat = await fs.lstat(file).catch(() => null);
                    if (!stat) throw new ToolFailure(`There is no file "${this.relative(file)}". List the files to see their names.`);
                    if (!stat.isFile()) throw new ToolFailure(`"${this.relative(file)}" is not a file.`);
                    await fs.rm(file);
                    return `Deleted ${this.relative(file)}.`;
                }
            })
        ];
    }

    /** A file's or folder's path from the model, as a path in the files folder. Throws `ToolFailure` for one outside it. */
    private async resolve(name: string, options: { folder?: boolean } = {}): Promise<string> {
        const clean = name.replace(/\\/g, '/').replace(/^\.\/+/, '');
        if (path.isAbsolute(clean) || clean.split('/').some((part) => part === '..')) throw new ToolFailure(`"${name}" is outside the files folder: use a path like "shopping" or "recipes/soup".`);
        if (clean.split('/').some((part) => part.startsWith('.') && part !== '')) throw new ToolFailure(`"${name}": names can't start with a dot.`);
        const withExt = options.folder || path.extname(clean) !== '' ? clean : `${clean}.md`;
        const file = path.resolve(this.dir, withExt);
        if (file !== this.dir && !file.startsWith(this.dir + path.sep)) throw new ToolFailure(`"${name}" is outside the files folder.`);
        await fs.mkdir(this.dir, { recursive: true });
        // A symbolic link must not lead out: check the nearest part that exists.
        const real = await fs.realpath(await nearestExisting(file));
        const root = await fs.realpath(this.dir);
        if (real !== root && !real.startsWith(root + path.sep)) throw new ToolFailure(`"${name}" leads outside the files folder.`);
        return file;
    }

    /** A file's text; `ToolFailure` when it is missing, too large, or not text. */
    private async readText(file: string): Promise<string> {
        const stat = await fs.stat(file).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') throw new ToolFailure(`There is no file "${this.relative(file)}". List the files to see their names.`);
            throw error;
        });
        if (!stat.isFile()) throw new ToolFailure(`"${this.relative(file)}" is not a file.`);
        if (stat.size > FILE_MAX_BYTES) throw new ToolFailure(`${this.relative(file)} is larger than ${FILE_MAX_BYTES / 1024} KB.`);
        const text = await fs.readFile(file, 'utf8');
        if (!isText(text)) throw new ToolFailure(`${this.relative(file)} is not a text file.`);
        return text;
    }

    private relative(file: string): string {
        return path.relative(this.dir, file).split(path.sep).join('/');
    }

    private checkSize(text: string): void {
        if (Buffer.byteLength(text) > FILE_MAX_BYTES) throw new ToolFailure(`A file can be at most ${FILE_MAX_BYTES / 1024} KB: split it into several files.`);
    }

    /** The files under a folder, not following symbolic links (Node's recursive `readdir` does), nor into dot folders. */
    private async walk(base: string): Promise<FileEntry[]> {
        const files: FileEntry[] = [];
        const visit = async (folder: string, depth: number): Promise<void> => {
            if (depth > 20) return;
            const entries = await fs.readdir(folder, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
                if (error.code === 'ENOENT') return [];
                throw error;
            });
            for (const entry of entries) {
                if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
                const file = path.join(folder, entry.name);
                if (entry.isDirectory()) await visit(file, depth + 1);
                else if (entry.isFile() && !entry.name.endsWith('.tmp')) {
                    const stat = await fs.stat(file);
                    files.push({ file, name: this.relative(file), bytes: stat.size, changed: stat.mtime });
                }
            }
        };
        await visit(base, 0);
        return files;
    }
}

/**
 * The files folder at its place: the first version's `notes/` is renamed to `files/` when there is no `files/` yet
 * (docs/tools.md, Built-in tools).
 */
export async function moveNotesFolder(notesDir: string, filesDir: string): Promise<boolean> {
    if ((await exists(filesDir)) || !(await exists(notesDir))) return false;
    await fs.rename(notesDir, filesDir);
    return true;
}

/** Text, as far as can be told: no NUL characters, and no replacement characters from bytes that aren't UTF-8. */
function isText(text: string): boolean {
    return !text.includes('\u0000') && !text.includes('�');
}

async function exists(file: string): Promise<boolean> {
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

/** Writes to a temporary file renamed over the file, so a crash can't leave half of it. */
async function writeAtomic(file: string, text: string): Promise<void> {
    const temporary = `${file}.${process.pid}.tmp`;
    await fs.writeFile(temporary, text, 'utf8');
    await fs.rename(temporary, file);
}

function lineCount(text: string): number {
    return text.replace(/\n$/, '').split('\n').length;
}
