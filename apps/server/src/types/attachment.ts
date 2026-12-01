import z from 'zod';
import { IdSchema, IsoDate } from './common.ts';

// A file given to Jarvis in a conversation (docs/attachments.md): dropped on the message box, kept on the server, and
// sent to the model with the message it came with.

/** The largest file, in bytes. */
export const ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024;
/** The most of a file's text the model is given, in characters; past it, the text is cut and the model is told. */
export const ATTACHMENT_TEXT_MAX = 100_000;
/** The most files one message can carry. */
export const MESSAGE_ATTACHMENTS_MAX = 10;
/** The longest file name, in characters. */
export const ATTACHMENT_NAME_MAX = 255;

/**
 * How the model reads a file: `text` (text and code, given as it is), `image` (sent as an image: a vision model reads
 * it), `pdf` (its text, read out of it when it was added), `other` (kept, and only its name, type and size are given).
 */
export const AttachmentKindSchema = z.enum(['text', 'image', 'pdf', 'other']);

export type AttachmentKind = z.infer<typeof AttachmentKindSchema>;

/** A file, as kept and as each message carries it. */
export const AttachmentSchema = z.object({
    _id: IdSchema,
    /** The file's name, without folders. */
    name: z.string().min(1).max(ATTACHMENT_NAME_MAX),
    /** Its media type: what its bytes are, when Jarvis can tell, else what the browser said. */
    type: z.string().max(128),
    /** In bytes. */
    size: z.int().nonnegative(),
    kind: AttachmentKindSchema,
    createdAt: IsoDate,
    /** A PDF: its page count. */
    pages: z.int().nonnegative().optional()
});

export type Attachment = z.infer<typeof AttachmentSchema>;

/** `POST /assistant/attachment?name=…`: the body is the file itself. */
export const AttachmentUploadQuerySchema = z.object({ name: z.string().trim().min(1).max(1024) });

/** A file as the model is given it: its text (cut to `ATTACHMENT_TEXT_MAX`), or the image as a data URL. */
export interface AttachmentForModel {
    attachment: Attachment;
    /** `text` and `pdf`: what it says. Empty for a PDF with no text in it (a scan). */
    text?: string;
    /** The text was longer than `ATTACHMENT_TEXT_MAX` characters: this many. */
    fullLength?: number;
    /** `image`: `data:<type>;base64,…`. */
    dataUrl?: string;
}
