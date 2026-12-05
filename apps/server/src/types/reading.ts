import z from 'zod';
import { IdSchema, IsoDate, type Id } from './common.ts';

// A text kept to be read aloud (docs/reading.md): Applications → Read aloud. Each is kept in its own file,
// `<data>/readings/<id>.json`, through this schema, as a conversation is.

/** The longest text, in characters: a long article or a book chapter. */
export const READING_TEXT_MAX = 500_000;
/** The longest title, in characters. */
export const READING_TITLE_MAX = 120;
/** The longest preview in the list (the text's start, on one line), in characters. */
export const READING_PREVIEW_MAX = 120;

/** A text to read aloud, as its file holds it. */
export const ReadingSchema = z.object({
    _id: IdSchema,
    /** Empty until named: the list shows the text's start instead. */
    title: z.string().trim().max(READING_TITLE_MAX),
    /** As pasted or typed; shown as Markdown. */
    text: z.string().max(READING_TEXT_MAX),
    /** The sentence reading stopped at, so it goes on from there. */
    sentence: z.int().nonnegative(),
    /** Kept at the top of the list; absent (texts kept before pinning): not pinned. */
    pinned: z.boolean().optional(),
    createdAt: IsoDate,
    /** When its text or title last changed. Moving through it doesn't change it. */
    updatedAt: IsoDate
});

export type Reading = z.infer<typeof ReadingSchema>;

/** A text in the list: no text, its start instead. */
export interface ReadingSummary {
    _id: Id;
    title: string;
    pinned: boolean;
    /** The text's start, on one line, cut to `READING_PREVIEW_MAX` characters; empty when it has none. */
    preview: string;
    /** The text's length, in characters. */
    length: number;
    createdAt: Date;
    updatedAt: Date;
}

/** The summary of a text, for the list. */
export function summarizeReading(reading: Omit<Reading, 'sentence'>): ReadingSummary {
    const flat = reading.text
        .slice(0, READING_PREVIEW_MAX * 4)
        .replace(/\s+/g, ' ')
        .trim();
    return {
        _id: reading._id,
        title: reading.title,
        pinned: reading.pinned ?? false,
        preview: flat.length > READING_PREVIEW_MAX ? `${flat.slice(0, READING_PREVIEW_MAX - 1)}…` : flat,
        length: reading.text.length,
        createdAt: new Date(reading.createdAt),
        updatedAt: new Date(reading.updatedAt)
    };
}

// Request bodies.

/** `POST /app/reading`: a new text, maybe empty (New, before anything is pasted). */
export const ReadingCreateSchema = z.object({ title: z.string().trim().max(READING_TITLE_MAX), text: z.string().max(READING_TEXT_MAX) }).partial();

export type ReadingCreate = z.infer<typeof ReadingCreateSchema>;

/** `PUT /app/reading/:id`: any of its title, its text (which goes back to the first sentence), where reading is, and whether it is pinned. */
export const ReadingUpdateSchema = z
    .object({ title: z.string().trim().max(READING_TITLE_MAX), text: z.string().max(READING_TEXT_MAX), sentence: z.int().nonnegative(), pinned: z.boolean() })
    .partial();

export type ReadingUpdate = z.infer<typeof ReadingUpdateSchema>;
