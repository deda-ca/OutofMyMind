import z from 'zod';
import { IdSchema, IsoDate } from './common.ts';

// Transcripts (docs/scribe.md): everything hands-free hears, in order, with who said it. One a day; a meeting is one of
// its own (step 3). The list is in `<transcriptDir>/index.json` (`TranscriptSchema`); each transcript's lines are a JSON-lines file of rows
// (`TranscriptRowSchema`), appended and never rewritten: a change is a row that knows what it replaced.

/** The longest title. */
export const TRANSCRIPT_TITLE_MAX = 120;
/** The longest line kept (a phrase, or a sentence Jarvis said). */
export const TRANSCRIPT_TEXT_MAX = 4000;
/** The longest minutes. */
export const MINUTES_MAX = 20_000;

/** What a transcript is: a day's, or a meeting's. */
export const TRANSCRIPT_KINDS = ['day', 'meeting'] as const;
export type TranscriptKind = (typeof TRANSCRIPT_KINDS)[number];

/** What changed about a transcript (its record). */
export const TRANSCRIPT_ACTIONS = ['created', 'renamed', 'deleted', 'restored', 'ended', 'minutes'] as const;

/** The minutes of a transcript: the model's write-up (decisions, action items), saved by `transcript__minutes`. */
export const MinutesSchema = z.object({ text: z.string().max(MINUTES_MAX), at: IsoDate, by: z.enum(['user', 'jarvis']) });
export type Minutes = z.infer<typeof MinutesSchema>;

/** A transcript, as the list holds it (`index.json`). Its lines are in its file; the counts here are kept as lines are added. */
export const TranscriptSchema = z.object({
    _id: IdSchema,
    kind: z.enum(TRANSCRIPT_KINDS),
    /** The local day it started: `2026-12-01`. */
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    /** A meeting's title; null for a day. */
    title: z.string().trim().min(1).max(TRANSCRIPT_TITLE_MAX).nullable(),
    startedAt: IsoDate,
    /** When its last line was said. */
    endedAt: IsoDate,
    /** How many lines it has. */
    lines: z.number().int().nonnegative(),
    /** The people heard in it (as they were tagged; shown as whom they are now). */
    people: z.array(IdSchema),
    /** A meeting going on: what is heard goes to it, not to the day's (step 3). */
    open: z.boolean().default(false),
    /** The minutes, when written (the last ones; earlier ones are in the history). */
    minutes: MinutesSchema.nullable().default(null),
    deletedAt: IsoDate.nullable(),
    history: z.array(
        z.object({
            at: IsoDate,
            action: z.enum(TRANSCRIPT_ACTIONS),
            title: z.string().nullable().optional(),
            /** The minutes replaced (a `minutes` change), so none is lost. */
            minutes: z.string().nullable().optional(),
            by: z.enum(['user', 'jarvis'])
        })
    )
});
export type Transcript = z.infer<typeof TranscriptSchema>;

/** Who said a line, as kept: the owner, a person (by id), Jarvis, or a voice put to nobody ("not sure"). */
export const LINE_WHO = ['owner', 'person', 'jarvis', 'other'] as const;
export const LineSpeakerSchema = z.object({
    who: z.enum(LINE_WHO),
    person: IdSchema.nullable(),
    /** How close the voice was (to the person's clips, or the owner's); null when nothing was matched. */
    score: z.number().nullable(),
    /** Not a guess: matched with enough speech (or given by hand). */
    sure: z.boolean()
});
export type LineSpeaker = z.infer<typeof LineSpeakerSchema>;

/** A row of a transcript's file. */
export const TranscriptRowSchema = z.discriminatedUnion('type', [
    /** Something said: a phrase heard (its recording, when kept), or a sentence of Jarvis's reply. */
    z.object({
        type: z.literal('line'),
        /** Its number in the transcript, from 1. */
        line: z.number().int().positive(),
        at: IsoDate,
        speaker: LineSpeakerSchema,
        text: z.string().max(TRANSCRIPT_TEXT_MAX),
        recording: IdSchema.nullable(),
        /** What hands-free took it for: a request, a command, words not for Jarvis; `reply` for Jarvis's. */
        use: z.enum(['request', 'command', 'context', 'reply'])
    }),
    /** Off the record from here (`off`), or back on it (`on`). */
    z.object({ type: z.literal('mark'), at: IsoDate, mark: z.enum(['off', 'on']) }),
    /** In a day's transcript: a meeting started here (its own transcript). */
    z.object({ type: z.literal('meeting'), at: IsoDate, meeting: IdSchema }),
    /** A line's speaker changed (by hand, or by Find matches): what it was, and what it is. */
    z.object({ type: z.literal('speaker'), at: IsoDate, line: z.number().int().positive(), from: LineSpeakerSchema, to: LineSpeakerSchema, by: z.enum(['user', 'jarvis']) })
]);
export type TranscriptRow = z.infer<typeof TranscriptRowSchema>;
export type TranscriptLineRow = Extract<TranscriptRow, { type: 'line' }>;

/** Whether Jarvis is writing: off the record until a time (the next local midnight), or on (null). Kept in the database. */
export const ScribeStateSchema = z.object({ offUntil: IsoDate.nullable() });
export type ScribeState = z.infer<typeof ScribeStateSchema>;

/** Changing a transcript: its title (a meeting's), or deleting and restoring it. */
export const TranscriptUpdateSchema = z.object({
    title: z.string().trim().min(1).max(TRANSCRIPT_TITLE_MAX).optional(),
    deleted: z.boolean().optional()
});
export type TranscriptUpdate = z.infer<typeof TranscriptUpdateSchema>;

/** Giving a line to someone: the owner, a person, or nobody ("not sure"). */
export const LineSpeakerUpdateSchema = z.object({ who: z.enum(['owner', 'person', 'other']), person: IdSchema.nullable().default(null) });
export type LineSpeakerUpdate = z.infer<typeof LineSpeakerUpdateSchema>;

/** Giving lines to a person (Find matches): which, by transcript and line number. */
export const AssignLinesSchema = z.object({
    lines: z
        .array(z.object({ transcript: IdSchema, line: z.number().int().positive() }))
        .min(1)
        .max(500)
});
export type AssignLines = z.infer<typeof AssignLinesSchema>;

/** How far back Find matches looks, in days. */
export const MatchesQuerySchema = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) });

/** A line that may be a person's (Find matches): where it is, what was said, and how close the voice is. */
export interface MatchLine {
    transcript: number;
    /** The transcript's day, and title (a meeting's). */
    date: string;
    title: string | null;
    line: number;
    at: Date;
    text: string;
    recording: number;
    score: number;
}

/** The lines that may be a person's, by whom they are now: a voice put to nobody, or another person. */
export interface MatchGroup {
    from: { who: 'person' | 'other'; person: number | null; name: string | null; named: boolean };
    /** The matching lines, best first. */
    lines: MatchLine[];
    /** How many of their lines (with a recording) were looked at. */
    total: number;
    /** Most of their lines match: they may be the same person (merge them). */
    sameVoice: boolean;
}

/** Find matches: the person, the threshold, and the lines found, grouped. */
export interface PersonMatches {
    person: number;
    name: string;
    threshold: number;
    days: number;
    groups: MatchGroup[];
    /** Lines looked at, and whether there were more than are looked at in one go. */
    looked: number;
    more: boolean;
}

/** Going off the record, or back on. */
export const RecordUpdateSchema = z.object({ on: z.boolean() });

/** Which transcripts the list shows: from and to a day (`2026-12-01`, both included), and words in them. */
export const TranscriptListQuerySchema = z.object({
    from: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
    to: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
    q: z.string().trim().max(200).optional()
});
export type TranscriptListQuery = z.infer<typeof TranscriptListQuerySchema>;

/** Who said a line, as shown: whom they are now (a merge followed), with their name. */
export interface ShownSpeaker {
    who: 'owner' | 'person' | 'jarvis' | 'other';
    /** The person, when it is one (whom they were merged into, if they were). */
    person: number | null;
    /** Their name now ("Speaker 3" until named); null for the owner, Jarvis and a voice put to nobody. */
    name: string | null;
    /** An ignored voice: greyed. */
    ignored: boolean;
    score: number | null;
    sure: boolean;
}

/** A line, as the sheet shows it. */
export interface TranscriptLine {
    line: number;
    at: Date;
    speaker: ShownSpeaker;
    text: string;
    recording: number | null;
    use: TranscriptLineRow['use'];
    /** Its speaker was changed (by hand): the change can be undone. */
    changed: boolean;
}

/** A meeting, as a day's transcript shows where it happened. */
export interface MeetingMark {
    _id: number;
    title: string | null;
    startedAt: Date;
    endedAt: Date;
    open: boolean;
}

/** An item of the sheet: a line, off/back on the record, or a meeting (in a day's). */
export type TranscriptItem = ({ type: 'line' } & TranscriptLine) | { type: 'mark'; at: Date; mark: 'off' | 'on' } | { type: 'meeting'; at: Date; meeting: MeetingMark };

/** A transcript, with the people in it by name (as they are now). */
export interface TranscriptSummary extends Transcript {
    names: string[];
}

/** One transcript, as the sheet shows it. */
export interface TranscriptView {
    transcript: TranscriptSummary;
    items: TranscriptItem[];
}

/** The list: the transcripts (deleted ones too, newest first), and whether Jarvis is writing now. */
export interface TranscriptList {
    transcripts: TranscriptSummary[];
    record: RecordState;
}

/** On the record (writing), or off until a time (the next day); and the meeting going on, if one is. */
export interface RecordState {
    on: boolean;
    /** Off: until when (the next local midnight). */
    offUntil: Date | null;
    meeting: MeetingMark | null;
}

/** Starting a meeting: its title. */
export const MeetingStartSchema = z.object({ title: z.string().trim().min(1).max(TRANSCRIPT_TITLE_MAX) });
