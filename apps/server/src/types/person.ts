import z from 'zod';
import { IdSchema, IsoDate } from './common.ts';

// People (docs/hands-free.md, Who is speaking): the voices Jarvis knows, by voiceprint: the owner's, trained on AI → People;
// other people's, named from what they said; and Jarvis's own (from its speech model, not stored). A clip is a recording of
// a voice kept to match against: its record here, in the database; its audio and voiceprint as files (`<data>/people/<id>.wav`,
// `.f32`). Nothing is deleted: removing a clip or a person sets `deletedAt`, and Restore clears it; a person's changes are
// kept in their history.

/** The longest sentence kept with a clip. */
export const CLIP_TEXT_MAX = 500;
/** The longest microphone name kept with a clip. */
export const CLIP_DEVICE_MAX = 200;
/** The longest name of a person. */
export const PERSON_NAME_MAX = 60;
/** The most phrases named at once. */
export const NAME_PHRASES_MAX = 20;

/** A clip of a known voice: the owner's, or a person's (by id). */
export const VoiceClipSchema = z.object({
    _id: IdSchema,
    person: z.union([z.literal('owner'), IdSchema]),
    /** What was said in it (the sentence read, or the phrase heard). */
    text: z.string().max(CLIP_TEXT_MAX),
    /** The microphone it was recorded with (its name in the browser); null when unknown. */
    device: z.string().max(CLIP_DEVICE_MAX).nullable(),
    /** Its speech, in seconds (silence trimmed). */
    seconds: z.number().nonnegative(),
    /** How close it was to the person's clips before it, when it was added; null for the first. */
    similarity: z.number().nullable(),
    /** The hands-free phrase it was taken from (its recording); absent for a training clip. */
    recording: IdSchema.nullable().default(null),
    createdAt: IsoDate,
    /** Removed: not matched against, and restorable. */
    deletedAt: IsoDate.nullable()
});
export type VoiceClip = z.infer<typeof VoiceClipSchema>;

/** Letting a person make requests (by voice: "answer her question", "Maria can use you"): once, or until revoked. */
export const GRANT_KINDS = ['once', 'always'] as const;
export const GrantSchema = z.object({ kind: z.enum(GRANT_KINDS), at: IsoDate });
export type Grant = z.infer<typeof GrantSchema>;

/** What changed about a person. */
export const PERSON_ACTIONS = ['created', 'renamed', 'deleted', 'restored', 'granted', 'revoked', 'used', 'merged', 'unmerged', 'ignored', 'unignored'] as const;

/** Where a person was merged: into the owner, or another person (by id). */
export const MergeTargetSchema = z.union([z.literal('owner'), IdSchema]);
export type MergeTarget = z.infer<typeof MergeTargetSchema>;

/**
 * A person Jarvis knows by voice, other than the owner (docs/scribe.md, Speakers). A voice heard that matches nobody becomes
 * one, numbered ("Speaker 3", `named` false) until it is named; the number is never given again.
 */
export const PersonSchema = z.object({
    _id: IdSchema,
    name: z.string().trim().min(1).max(PERSON_NAME_MAX),
    /** Their speaker number, when Jarvis made them from a voice it didn't know; null when they were named from the start. */
    number: z.number().int().positive().nullable().default(null),
    /** Named by the owner; false while they are "Speaker N". */
    named: z.boolean().default(true),
    /** Merged into the owner or another person: their clips count for them, and they show as them. Unmerging clears it. */
    mergedInto: MergeTargetSchema.nullable().default(null),
    /** Ignored (the TV, a voice that doesn't matter): still recognised, so not made again, but hidden and not given to the model. */
    ignoredAt: IsoDate.nullable().default(null),
    /** May make requests now; null: only heard, as context. */
    grant: GrantSchema.nullable(),
    createdAt: IsoDate,
    deletedAt: IsoDate.nullable(),
    /** Every change, oldest first: never trimmed. */
    history: z.array(
        z.object({
            at: IsoDate,
            action: z.enum(PERSON_ACTIONS),
            name: z.string(),
            grant: z.enum(GRANT_KINDS).nullable().optional(),
            /** Merged into: the owner, or that person's name then. */
            into: z.string().optional(),
            /** Who made it: on the screen, or by voice (a tool). */
            by: z.enum(['user', 'jarvis'])
        })
    )
});
export type Person = z.infer<typeof PersonSchema>;

/** A training recording: a dictation made while reading a sentence, kept as a clip of the owner's voice. */
export const TrainClipSchema = z.object({
    dictation: IdSchema,
    text: z.string().trim().max(CLIP_TEXT_MAX).default(''),
    device: z.string().trim().max(CLIP_DEVICE_MAX).nullable().default(null)
});
export type TrainClip = z.infer<typeof TrainClipSchema>;

/** Naming voices heard: their phrases (recordings) become a person's clips, a new person or one already known. */
export const NamePhrasesSchema = z.object({
    name: z.string().trim().min(1).max(PERSON_NAME_MAX),
    recordings: z.array(IdSchema).min(1).max(NAME_PHRASES_MAX)
});
export type NamePhrases = z.infer<typeof NamePhrasesSchema>;

/** Changing a person: their name, their grant (null ends it), or ignoring them. */
export const PersonUpdateSchema = z.object({
    name: z.string().trim().min(1).max(PERSON_NAME_MAX).optional(),
    grant: z.enum(GRANT_KINDS).nullable().optional(),
    ignored: z.boolean().optional()
});
export type PersonUpdate = z.infer<typeof PersonUpdateSchema>;

/** Merging a person into the owner or another person; null unmerges them. */
export const PersonMergeSchema = z.object({ into: MergeTargetSchema.nullable() });
export type PersonMerge = z.infer<typeof PersonMergeSchema>;

/** Who said a phrase, as hands-free tells it. */
export interface SpeakerTag {
    /** The owner, a person Jarvis knows, Jarvis's own voice (heard back), someone else, or not known (too short, or voices aren't told apart). */
    who: 'owner' | 'person' | 'jarvis' | 'other' | 'unknown';
    /** The person, when it is one: may they make requests now. */
    person: { _id: number; name: string; granted: boolean; ignored: boolean } | null;
    /** How close to the owner's clips (the mean of the three closest); null when there are none or no voiceprint. */
    owner: number | null;
    /** How close to the closest person's clips; null when there are none. */
    match: number | null;
    /** How close to Jarvis's own voice; null when it isn't known. */
    jarvis: number | null;
    /** Under a second of speech: the voiceprint is a guess. */
    short: boolean;
}

/** What "that was Maria" did: named a speaker (or a voice not known), found the name taken by someone else, or found them named already. */
export type NameRecentResult = { done: 'named'; person: Person; phrases: string[] } | { done: 'taken'; speaker: Person; other: Person } | { done: 'known'; person: Person; phrases: string[] };

/** A phrase heard lately, as AI → People and `people__recent` list them. */
export interface HeardPhrase {
    /** Its recording (a dictation id): to play it, and to name it. */
    recording: number;
    text: string;
    at: Date;
    who: SpeakerTag['who'];
    /** The person's name, when it is one. */
    name: string | null;
}

/** A person, with their clips, as AI → People shows them. */
export interface PersonView extends Person {
    clips: VoiceClip[];
    /** When their voice was last heard (in the last three days); null when it wasn't. */
    lastHeard: Date | null;
}

/** AI → People. */
export interface PeopleView {
    /** Voices can be told apart (the voiceprint model is there). */
    enabled: boolean;
    /** Where the voiceprint model is looked for (in the data folder). */
    modelFile: string;
    /** The voice match threshold (`listen.speakerThreshold`). */
    threshold: number;
    /** The owner's clips, newest first, removed ones too. */
    clips: VoiceClip[];
    /** The people, deleted ones too, named first by name. */
    people: PersonView[];
    /** Phrases heard lately whose voice matched nobody, newest first: to name. */
    unknown: HeardPhrase[];
    /** Jarvis's own voice: the voice and model it was learned from; null until it is (the first time hands-free hears). */
    jarvis: { voice: string | null; model: string | null } | null;
}

/** What a training recording came to: kept as a clip, or why not. */
export type TrainResult = { kept: true; clip: VoiceClip } | { kept: false; reason: 'tooShort' | 'notSame' | 'noModel'; similarity: number | null; seconds: number };
