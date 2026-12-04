import { isUtf8 } from 'node:buffer';
import fs from 'node:fs/promises';
import path from 'node:path';
import { extractText } from 'unpdf';

import { AppError, StatusCode, generateId, type Logger } from '../utility/index.ts';
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_NAME_MAX, ATTACHMENT_TEXT_MAX, AttachmentSchema } from '../types/index.ts';
import type { Attachment, AttachmentForModel, AttachmentKind, Id } from '../types/index.ts';

/** In a file's folder: what it is, its bytes, and (a PDF) the text read out of it. */
const META_FILE = 'attachment.json';
const CONTENT_FILE = 'content';
const TEXT_FILE = 'text.txt';

/** A text file has no NUL byte in this much of its start. */
const TEXT_SNIFF_BYTES = 8192;

/** The images a vision model is sent, by their first bytes. */
const IMAGE_SIGNATURES: { type: string; test: (bytes: Buffer) => boolean }[] = [
    { type: 'image/png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
    { type: 'image/jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
    { type: 'image/gif', test: (b) => b.subarray(0, 4).toString('latin1') === 'GIF8' },
    { type: 'image/webp', test: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
    { type: 'image/bmp', test: (b) => b.subarray(0, 2).toString('latin1') === 'BM' && b.length > 26 }
];

/** What the attachment model receives. */
export interface AttachmentContext {
    logger: Logger;
    /** Where the files are kept: a folder each. */
    dir: string;
}

/**
 * The files given to Jarvis in conversations (docs/attachments.md). Each is kept in its own folder, `<dir>/<id>/`: its
 * bytes as they came (`content`), what it is (`attachment.json`), and for a PDF the text read out of it when it was added
 * (`text.txt`). Like the voice library, these are files, not records, so they stay out of the database. What kind of file
 * it is (text, image, PDF, other) is decided once, from its bytes, when it is added.
 */
export class AttachmentModel {
    private readonly logger: Logger;
    private readonly dir: string;

    constructor(ctx: AttachmentContext) {
        this.logger = ctx.logger;
        this.dir = ctx.dir;
    }

    /** Called when the server starts: makes the folder. */
    public async start(): Promise<void> {
        await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
        this.logger.debug({ dir: this.dir }, 'Attachment model started.');
    }

    public stop(): void {}

    /**
     * Keeps a file: its name (folders are dropped), the media type the browser gave, and its bytes. `413 tooLarge` past
     * `ATTACHMENT_MAX_BYTES`, `422 empty` for no bytes.
     */
    public async add(name: string, declaredType: string, bytes: Buffer): Promise<Attachment> {
        if (bytes.length > ATTACHMENT_MAX_BYTES) throw new AppError(StatusCode.PayloadTooLarge, 'api.attachment.tooLarge', { params: { size: String(ATTACHMENT_MAX_BYTES / 1024 / 1024) } });
        if (bytes.length === 0) throw new AppError(StatusCode.UnprocessableEntity, 'api.attachment.empty');

        const { kind, type } = classify(bytes, declaredType);
        let text: string | null = null;
        let pages: number | undefined;
        if (kind === 'pdf') ({ text, pages } = await this.pdfText(bytes, name));

        const attachment: Attachment = { _id: generateId(), name: cleanName(name), type, size: bytes.length, kind, createdAt: new Date(), ...(pages !== undefined ? { pages } : {}) };
        // Written beside it, then renamed: a half-written file is never found.
        const folder = this.folder(attachment._id);
        const temporary = `${folder}.tmp`;
        await fs.mkdir(temporary, { recursive: true, mode: 0o700 });
        try {
            await fs.writeFile(path.join(temporary, CONTENT_FILE), bytes, { mode: 0o600 });
            if (text !== null) await fs.writeFile(path.join(temporary, TEXT_FILE), text, { mode: 0o600 });
            await fs.writeFile(path.join(temporary, META_FILE), JSON.stringify(AttachmentSchema.encode(attachment), null, 4) + '\n', { mode: 0o600 });
            await fs.rename(temporary, folder);
        } catch (error) {
            await fs.rm(temporary, { recursive: true, force: true });
            throw error;
        }
        this.logger.info({ attachmentId: attachment._id, kind, type, size: attachment.size }, 'File added.');
        return attachment;
    }

    /** What a file is. `404 notFound`. */
    public async get(id: Id): Promise<Attachment> {
        let json: string;
        try {
            json = await fs.readFile(path.join(this.folder(id), META_FILE), 'utf8');
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw notFound();
            throw error;
        }
        return AttachmentSchema.decode(JSON.parse(json));
    }

    /** Several files, in the order asked for, for a message. `404 notFound` when one is missing. */
    public async getMany(ids: Id[]): Promise<Attachment[]> {
        return Promise.all(ids.map((id) => this.get(id)));
    }

    /** A file and its bytes, to download it. `404 notFound`. */
    public async content(id: Id): Promise<{ attachment: Attachment; bytes: Buffer }> {
        const attachment = await this.get(id);
        return { attachment, bytes: await fs.readFile(path.join(this.folder(id), CONTENT_FILE)) };
    }

    /**
     * A file as the model is given it: the text of a text file or a PDF (cut to `ATTACHMENT_TEXT_MAX` characters), or an
     * image as a data URL. `404 notFound`.
     */
    public async forModel(id: Id): Promise<AttachmentForModel> {
        const attachment = await this.get(id);
        const folder = this.folder(id);
        if (attachment.kind === 'image') {
            const bytes = await fs.readFile(path.join(folder, CONTENT_FILE));
            return { attachment, dataUrl: `data:${attachment.type};base64,${bytes.toString('base64')}` };
        }
        if (attachment.kind === 'other') return { attachment };
        const text = await fs.readFile(path.join(folder, attachment.kind === 'pdf' ? TEXT_FILE : CONTENT_FILE), 'utf8').catch(() => '');
        return text.length > ATTACHMENT_TEXT_MAX ? { attachment, text: text.slice(0, ATTACHMENT_TEXT_MAX), fullLength: text.length } : { attachment, text };
    }

    /** Deletes a file. `404 notFound`. */
    public async delete(id: Id): Promise<void> {
        await this.get(id);
        await fs.rm(this.folder(id), { recursive: true, force: true });
        this.logger.info({ attachmentId: id }, 'File deleted.');
    }

    /** Deletes files that may already be gone (a deleted conversation's). */
    public async deleteMany(ids: Id[]): Promise<void> {
        await Promise.all(ids.map((id) => fs.rm(this.folder(id), { recursive: true, force: true })));
        if (ids.length) this.logger.info({ count: ids.length }, 'Files deleted.');
    }

    private folder(id: Id): string {
        return path.join(this.dir, String(id));
    }

    /** A PDF's text, its pages joined by blank lines. One that can't be read (damaged, encrypted) has none. */
    private async pdfText(bytes: Buffer, name: string): Promise<{ text: string; pages?: number }> {
        try {
            const { totalPages, text } = await extractText(new Uint8Array(bytes), { mergePages: false });
            return {
                text: text
                    .map((page) => page.trim())
                    .join('\n\n')
                    .trim(),
                pages: totalPages
            };
        } catch (error) {
            this.logger.warn({ name, err: error }, 'No text could be read from a PDF; it is kept as it is.');
            return { text: '' };
        }
    }
}

function notFound(): AppError {
    return new AppError(StatusCode.NotFound, 'api.attachment.notFound');
}

/** A file's name without its folders or control characters, at most `ATTACHMENT_NAME_MAX` long; "file" when nothing is left. */
export function cleanName(name: string): string {
    // eslint-disable-next-line no-control-regex
    const base = (name.split(/[\\/]/).at(-1) ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
    return (base === '.' || base === '..' ? '' : base).slice(0, ATTACHMENT_NAME_MAX) || 'file';
}

/**
 * What kind of file the bytes are, and their media type: an image or a PDF by their first bytes; text when the start has
 * no NUL byte and it reads as UTF-8 (or the browser said it is text); anything else is `other`, with the browser's type.
 */
export function classify(bytes: Buffer, declaredType: string): { kind: AttachmentKind; type: string } {
    const declared = declaredType.split(';')[0]!.trim().toLowerCase().slice(0, 128) || 'application/octet-stream';
    const image = IMAGE_SIGNATURES.find((signature) => signature.test(bytes));
    if (image) return { kind: 'image', type: image.type };
    if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') return { kind: 'pdf', type: 'application/pdf' };
    if (!bytes.subarray(0, TEXT_SNIFF_BYTES).includes(0) && (isUtf8(bytes) || declared.startsWith('text/'))) {
        return { kind: 'text', type: declared === 'application/octet-stream' ? 'text/plain' : declared };
    }
    return { kind: 'other', type: declared };
}
