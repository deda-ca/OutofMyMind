import fs from 'node:fs/promises';
import path from 'node:path';
import z from 'zod';

import { BuiltInProvider, ToolFailure, defineTool, type Tool } from './tool.ts';
import { isAppError, StatusCode } from '../utility/error.ts';
import { FILE_IMAGE_TYPES, FILE_MAX_BYTES, FolderPathError, exists, isText, relativeInFolder, resolveInFolder, walkFolder, writeAtomic, type FolderEntry } from '../utility/workspace-folder.ts';

export { FILE_MAX_BYTES };
/** The most files `list` names. */
const LIST_MAX = 200;
/** The most matching lines `search` gives. */
const SEARCH_MAX = 40;

/** A file given in a conversation, as the Workspace tools need it (the attachment model's `content`). */
export interface AttachmentBackend {
    /** Its description and bytes; throws `AppError` 404 when it isn't kept. */
    content(id: number): Promise<{ attachment: { name: string; type: string; size: number }; bytes: Buffer }>;
}

/**
 * Where the Workspace tools write (docs/ledger-db.md, The workspace's history): the files' history, each write and delete
 * a version by Jarvis, in the change of the call. Without it (tests), straight to disk.
 */
export interface WorkspaceFilesBackend {
    /** Writes a file, by its path in the workspace, as a version; its folder made. */
    write(path: string, data: string | Buffer): Promise<unknown>;
    /** Deletes a file as a version. */
    remove(path: string): Promise<unknown>;
    /** Whether its delete can be undone: its content is kept in its history. */
    undoable(path: string): Promise<boolean>;
}

/** Straight to disk, no history: the tools' own tests. */
function diskFiles(dir: string): WorkspaceFilesBackend {
    return {
        write: async (name, data) => {
            const file = path.join(dir, name);
            await fs.mkdir(path.dirname(file), { recursive: true });
            await writeAtomic(file, data);
        },
        remove: async (name) => fs.rm(path.join(dir, name)),
        undoable: async () => true
    };
}

const FilePath = z.string().trim().min(1).max(200).describe('The file, relative to the workspace: "shopping" or "recipes/soup.md". Without an extension, ".md" is added.');

/**
 * 📁 Workspace (docs/tools.md, Built-in tools): text files in the data folder's `workspace/` (a sub-folder each is fine). A path
 * from the model is relative to that folder and can't leave it: no `..`, no absolute path, no symbolic link out, no
 * name starting with a dot. Only text (UTF-8) is read and written, except by `save_attachment`, which copies a file given
 * in the conversation (a photo, a PDF) into the folder as it is: `write` and `append` refuse an image's name, so the
 * model can't leave a note where an image should be.
 */
export class WorkspaceProvider extends BuiltInProvider {
    readonly id = 'workspace';
    readonly name = 'Workspace';
    readonly icon = '📁';
    readonly description = 'Text files Jarvis keeps for you: lists, notes, plans. In the data folder, under workspace/.';
    readonly instructions =
        'Keep anything {{user}} wants remembered (lists, ideas, plans) in files. Look before you write: list or search, read the file, then write or append. A list item is one line ("- milk"). write and append only write text: to keep an image or another file {{user}} gave you, use save_attachment with the id in its <file> block, then link it from a Markdown file with its path from the top of the workspace: ![Soup](recipes/images/soup.jpg).';
    private readonly dir: string;
    private readonly attachments: (() => AttachmentBackend) | null;
    private readonly onChange: (path: string) => void;
    private readonly files: () => WorkspaceFilesBackend;
    private readonly history: boolean;

    /**
     * `attachments`: the files given in conversations, for `save_attachment`; without it there is no such tool (tests).
     * `onChange`: a file was written, added to or deleted, by its path in the folder (the Workspace screen shows it again).
     * `files`: the files' history, which each write and delete goes through as a version; without it, straight to disk.
     */
    constructor(dir: string, attachments?: () => AttachmentBackend, onChange?: (path: string) => void, files?: () => WorkspaceFilesBackend) {
        super();
        this.dir = path.resolve(dir);
        this.attachments = attachments ?? null;
        this.onChange = onChange ?? (() => {});
        const disk = diskFiles(this.dir);
        this.files = files ?? (() => disk);
        this.history = !!files;
    }

    protected makeTools(): Tool[] {
        return [...this.textTools(), ...(this.attachments ? [this.saveAttachmentTool(this.attachments)] : [])];
    }

    /**
     * `save_attachment`: a file given in the conversation, copied into the folder byte for byte. A file there already is
     * replaced only with `replace` (the copy can't be undone). Without an extension, the given file's is used.
     */
    private saveAttachmentTool(attachments: () => AttachmentBackend): Tool {
        return defineTool({
            name: 'save_attachment',
            effect: 'write',
            description:
                'Saves a file the user gave in the conversation (an image, a PDF, any file) into the workspace exactly as it is: name it by the id in its <file> block. Use it to keep a photo with a recipe or note, then link it in Markdown. Creates the folder if needed.',
            args: z.object({
                attachment: z.number().int().positive().describe('The id in the file\'s <file id="…"> block.'),
                path: z.string().trim().min(1).max(200).describe('Where to save it, relative to the workspace: "recipes/images/soup.jpg". Without an extension, the file\'s own is used.'),
                replace: z.boolean().optional().describe('Replace a file already there. Only when asked to: the file there is lost.')
            }),
            run: async ({ attachment: id, path: name, replace }) => {
                let given: Awaited<ReturnType<AttachmentBackend['content']>>;
                try {
                    given = await attachments().content(id);
                } catch (error) {
                    if (isAppError(error, StatusCode.NotFound)) throw new ToolFailure(`There is no file ${id} kept from a conversation: use the id in its <file id="…"> block.`);
                    throw error;
                }
                const clean = name.replace(/\\/g, '/');
                const withExt = path.extname(clean) !== '' ? clean : `${clean}${path.extname(given.attachment.name).toLowerCase()}`;
                const file = await this.resolve(withExt, { folder: true });
                this.checkNotScript(file);
                const stat = await fs.lstat(file).catch(() => null);
                if (stat && !stat.isFile()) throw new ToolFailure(`"${this.relative(file)}" is a folder: give a file name in it.`);
                if (stat && !replace) throw new ToolFailure(`${this.relative(file)} exists already. Pick another name, or pass replace: true if the user asked to replace it.`);
                await this.files().write(this.relative(file), given.bytes);
                const saved = this.relative(file);
                this.onChange(saved);
                const link = FILE_IMAGE_TYPES[path.extname(file).toLowerCase()] ? `![${path.basename(saved, path.extname(saved))}](${saved})` : `[${path.basename(saved)}](${saved})`;
                return `${stat ? 'Replaced' : 'Saved'} ${given.attachment.name} (${given.attachment.type || 'unknown type'}, ${given.bytes.length} bytes) as ${saved}. Link it from a Markdown file with: ${link}`;
            }
        });
    }

    /** The text tools: list, read, search, write, append, delete. */
    private textTools(): Tool[] {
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
                    this.checkNotScript(file);
                    this.checkNotImage(file);
                    this.checkSize(content);
                    const existed = await exists(file);
                    await this.files().write(this.relative(file), content.endsWith('\n') || content === '' ? content : `${content}\n`);
                    this.onChange(this.relative(file));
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
                    this.checkNotScript(file);
                    this.checkNotImage(file);
                    const before = (await exists(file)) ? await this.readText(file) : '';
                    // Always on a line of its own: a model often leaves the last line without its newline.
                    const joined = before === '' || before.endsWith('\n') ? before : `${before}\n`;
                    const after = `${joined}${content.replace(/^\n+/, '')}${content.endsWith('\n') ? '' : '\n'}`;
                    this.checkSize(after);
                    await this.files().write(this.relative(file), after);
                    this.onChange(this.relative(file));
                    return `Added ${lineCount(content)} line${lineCount(content) === 1 ? '' : 's'} to ${this.relative(file)}${before === '' ? ' (a new file)' : ''}.`;
                }
            }),
            defineTool({
                name: 'delete',
                effect: 'destructive',
                description: this.history
                    ? 'Deletes a file, only when asked to. A text file’s delete can be undone (its versions are kept); a file whose content isn’t kept (an image, a large file) can’t, and asks first.'
                    : 'Deletes a file. It can’t be undone: only when asked to.',
                args: z.object({ path: FilePath }),
                // A file whose content its history doesn't keep can't be brought back: the owner says so first.
                ...(this.history
                    ? {
                          asksByRule: true,
                          ask: async ({ path: name }: { path: string }) => {
                              const file = await this.resolve(name);
                              if (await this.files().undoable(this.relative(file))) return null;
                              return `Delete ${this.relative(file)}: its content isn’t kept in its history (its type or size), so the delete can’t be undone.`;
                          }
                      }
                    : {}),
                run: async ({ path: name }) => {
                    const file = await this.resolve(name);
                    this.checkNotScript(file);
                    const stat = await fs.lstat(file).catch(() => null);
                    if (!stat) throw new ToolFailure(`There is no file "${this.relative(file)}". List the files to see their names.`);
                    if (!stat.isFile()) throw new ToolFailure(`"${this.relative(file)}" is not a file.`);
                    await this.files().remove(this.relative(file));
                    this.onChange(this.relative(file));
                    return `Deleted ${this.relative(file)}.`;
                }
            })
        ];
    }

    /** A file's or folder's path from the model, as a path in the workspace. Throws `ToolFailure` for one outside it. */
    private async resolve(name: string, options: { folder?: boolean } = {}): Promise<string> {
        const clean = name.replace(/\\/g, '/').replace(/^\.\/+/, '');
        const withExt = options.folder || path.extname(clean) !== '' ? clean : `${clean}.md`;
        try {
            return await resolveInFolder(this.dir, withExt);
        } catch (error) {
            if (!(error instanceof FolderPathError)) throw error;
            if (error.problem === 'dot') throw new ToolFailure(`"${name}": names can't start with a dot.`);
            if (error.problem === 'link') throw new ToolFailure(`"${name}" leads outside the workspace.`);
            throw new ToolFailure(`"${name}" is outside the workspace: use a path like "shopping" or "recipes/soup".`);
        }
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
        return relativeInFolder(this.dir, file);
    }

    /**
     * The scripts are changed only with `scripts__save` (docs/scripts.md, The Workspace tools and scripts): otherwise a reply
     * that read a web page could write code into a script that a schedule runs. Reading them is fine.
     */
    private checkNotScript(file: string): void {
        const name = this.relative(file);
        if (name === 'scripts' || name.startsWith('scripts/'))
            throw new ToolFailure(`${name} is in scripts/: scripts are changed with scripts__save, never with the Workspace tools. Nothing was changed.`);
    }

    /** Text can't be an image: the model is pointed at `save_attachment` instead. */
    private checkNotImage(file: string): void {
        if (!FILE_IMAGE_TYPES[path.extname(file).toLowerCase()]) return;
        const how = this.attachments ? 'To keep an image given in the conversation, use save_attachment with the id in its <file> block.' : 'Images can’t be written here.';
        throw new ToolFailure(`${this.relative(file)} is an image, and write and append only write text: nothing was written. ${how}`);
    }

    private checkSize(text: string): void {
        if (Buffer.byteLength(text) > FILE_MAX_BYTES) throw new ToolFailure(`A file can be at most ${FILE_MAX_BYTES / 1024} KB: split it into several files.`);
    }

    /** The files under a folder (`walkFolder`). */
    private walk(base: string): Promise<FolderEntry[]> {
        return walkFolder(this.dir, base);
    }
}

function lineCount(text: string): number {
    return text.replace(/\n$/, '').split('\n').length;
}
