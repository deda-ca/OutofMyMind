import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AttachmentModel, classify, cleanName } from '../../src/models/attachment.ts';
import { messageContent } from '../../src/models/conversation.ts';
import { AppError, createLogger } from '../../src/utility/index.ts';
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_TEXT_MAX, type Attachment } from '../../src/types/index.ts';

let dir: string;
let files: AttachmentModel;

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-attachment-'));
    files = new AttachmentModel({ logger: createLogger({ console: false }), dir: path.join(dir, 'attachments') });
    await files.start();
});

afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

/** A one-page PDF that says `text`, with a correct cross-reference table. */
function pdf(text: string): Buffer {
    const stream = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`;
    const objects = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
    ];
    let out = '%PDF-1.4\n';
    const offsets: number[] = [];
    objects.forEach((body, i) => {
        offsets.push(out.length);
        out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = out.length;
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
    out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
}

const key = async (promise: Promise<unknown>) => {
    try {
        await promise;
    } catch (error) {
        return error instanceof AppError ? `${error.statusCode} ${error.key}` : String(error);
    }
    return 'resolved';
};

describe('classify', () => {
    it('tells images and PDFs by their bytes, text by its encoding, and the rest is other', () => {
        expect(classify(PNG, 'application/octet-stream')).toEqual({ kind: 'image', type: 'image/png' });
        expect(classify(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), '')).toEqual({ kind: 'image', type: 'image/jpeg' });
        expect(classify(Buffer.from('%PDF-1.7\n'), 'text/plain')).toEqual({ kind: 'pdf', type: 'application/pdf' });
        expect(classify(Buffer.from('# Notes\n'), 'text/markdown; charset=utf-8')).toEqual({ kind: 'text', type: 'text/markdown' });
        expect(classify(Buffer.from('const a = 1;\n'), '')).toEqual({ kind: 'text', type: 'text/plain' });
        expect(classify(Buffer.from('{"a":1}'), 'application/json')).toEqual({ kind: 'text', type: 'application/json' });
        // Latin-1, said to be text: still text.
        expect(classify(Buffer.from([0x63, 0x61, 0x66, 0xe9]), 'text/plain').kind).toBe('text');
        expect(classify(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]), 'application/zip')).toEqual({ kind: 'other', type: 'application/zip' });
        expect(classify(Buffer.from([0xe9, 0xff, 0xfe]), '')).toEqual({ kind: 'other', type: 'application/octet-stream' });
    });
});

describe('cleanName', () => {
    it('drops folders and control characters', () => {
        expect(cleanName('../../etc/passwd')).toBe('passwd');
        expect(cleanName('C:\\Users\\me\\notes.txt')).toBe('notes.txt');
        expect(cleanName('a\u0000b\nc.md')).toBe('abc.md');
        expect(cleanName('..')).toBe('file');
        expect(cleanName('x'.repeat(300))).toHaveLength(255);
    });
});

describe('AttachmentModel', () => {
    it('keeps a text file, gives it to the model, and deletes it', async () => {
        const added = await files.add('notes/plan.md', 'text/markdown', Buffer.from('# Plan\n'));
        expect(added).toMatchObject({ name: 'plan.md', type: 'text/markdown', size: 7, kind: 'text' });
        expect(fs.statSync(path.join(dir, 'attachments', String(added._id), 'content')).mode & 0o777).toBe(0o600);
        expect(await files.get(added._id)).toEqual(added);
        expect((await files.content(added._id)).bytes.toString()).toBe('# Plan\n');
        expect(await files.forModel(added._id)).toEqual({ attachment: added, text: '# Plan\n' });
        await files.delete(added._id);
        expect(await key(files.get(added._id))).toBe('404 api.attachment.notFound');
        expect(await key(files.delete(added._id))).toBe('404 api.attachment.notFound');
    });

    it('reads a PDF’s text when it is added', async () => {
        const added = await files.add('report.pdf', 'application/pdf', pdf('Hello from a PDF'));
        expect(added).toMatchObject({ kind: 'pdf', type: 'application/pdf', pages: 1 });
        expect((await files.forModel(added._id)).text).toBe('Hello from a PDF');
    });

    it('keeps a PDF it can’t read, with no text', async () => {
        const added = await files.add('broken.pdf', 'application/pdf', Buffer.from('%PDF-1.4\nnot really'));
        expect(added.kind).toBe('pdf');
        expect((await files.forModel(added._id)).text).toBe('');
    });

    it('sends an image as a data URL, and another file as only what it is', async () => {
        const image = await files.add('photo.png', '', PNG);
        expect(await files.forModel(image._id)).toEqual({ attachment: image, dataUrl: `data:image/png;base64,${PNG.toString('base64')}` });
        const zip = await files.add('a.zip', 'application/zip', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]));
        expect(await files.forModel(zip._id)).toEqual({ attachment: zip });
    });

    it('cuts a long text for the model', async () => {
        const added = await files.add('long.txt', 'text/plain', Buffer.from('a'.repeat(ATTACHMENT_TEXT_MAX + 5)));
        const given = await files.forModel(added._id);
        expect(given.text).toHaveLength(ATTACHMENT_TEXT_MAX);
        expect(given.fullLength).toBe(ATTACHMENT_TEXT_MAX + 5);
    });

    it('refuses an empty or too large file', async () => {
        expect(await key(files.add('a.txt', 'text/plain', Buffer.alloc(0)))).toBe('422 api.attachment.empty');
        expect(await key(files.add('a.bin', '', Buffer.alloc(ATTACHMENT_MAX_BYTES + 1)))).toBe('413 api.attachment.tooLarge');
        expect(fs.readdirSync(path.join(dir, 'attachments'))).toEqual([]);
    });

    it('deletes several, some already gone', async () => {
        const a = await files.add('a.txt', '', Buffer.from('a'));
        const b = await files.add('b.txt', '', Buffer.from('b'));
        await files.deleteMany([a._id, b._id, 999]);
        expect(fs.readdirSync(path.join(dir, 'attachments'))).toEqual([]);
    });
});

describe('messageContent', () => {
    const at = new Date();
    const file = (extra: Partial<Attachment>): Attachment => ({ _id: 7, name: 'a.txt', type: 'text/plain', size: 3, kind: 'text', createdAt: at, ...extra });

    it('puts each file in a <file> block before the text', () => {
        expect(messageContent('Summarize it.', [{ attachment: file({ name: 'my "notes".txt' }), text: 'abc' }])).toBe(
            '<file id="7" name="my &quot;notes&quot;.txt" type="text/plain" size="3 bytes">\nabc\n</file>\n\nSummarize it.'
        );
    });

    it('says what it can’t give: a cut text, a scanned PDF, a binary, a file no longer kept', () => {
        const content = messageContent('', [
            { attachment: file({}), text: 'ab', fullLength: 10 },
            { attachment: file({ kind: 'pdf', type: 'application/pdf', pages: 2 }), text: '' },
            { attachment: file({ kind: 'other', type: 'application/zip' }) },
            file({ name: 'gone.txt' })
        ]) as string;
        expect(content).toContain('ab\n[Cut: only the first 2 of its 10 characters are shown.]');
        expect(content).toContain('pages="2">\n[No text could be read from this PDF');
        expect(content).toContain('[Kept on the server; its content can’t be read as text.]');
        expect(content).toContain('name="gone.txt" type="text/plain" size="3 bytes">\n[This file is no longer kept');
        expect(content.endsWith('</file>')).toBe(true);
    });

    it('sends images as image parts after the text', () => {
        expect(messageContent('What is this?', [{ attachment: file({ kind: 'image', type: 'image/png' }), dataUrl: 'data:image/png;base64,AA==' }])).toEqual([
            { type: 'text', text: '<file id="7" name="a.txt" type="image/png" size="3 bytes">\n[An image: it is sent with this message.]\n</file>\n\nWhat is this?' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }
        ]);
    });
});
