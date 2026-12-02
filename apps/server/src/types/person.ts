import z from 'zod';
import { IdSchema, IsoDate } from './common.ts';

// People (docs/hands-free.md, Who is speaking): the voices Jarvis knows, by voiceprint. In this step only the owner's,
// trained on AI → People, and Jarvis's own (from its speech model, not stored). A clip is a recording of a voice kept to
// match against: its record here, in db.json; its audio and voiceprint as files (`<data>/people/<id>.wav`, `.f32`).
// Nothing is deleted: removing a clip sets `deletedAt`, and Restore clears it.

/** Whose voice a clip is. Only the owner's for now; other people come next (step 5). */
export const CLIP_PEOPLE = ['owner'] as const;

/** The longest sentence read for a clip. */
export const CLIP_TEXT_MAX = 500;
/** The longest microphone name kept with a clip. */
export const CLIP_DEVICE_MAX = 200;

/** A clip of a known voice. */
export const VoiceClipSchema = z.object({
    _id: IdSchema,
    person: z.enum(CLIP_PEOPLE),
    /** What was said in it (the sentence read, as heard). */
    text: z.string().max(CLIP_TEXT_MAX),
    /** The microphone it was recorded with (its name in the browser); null when unknown. */
    device: z.string().max(CLIP_DEVICE_MAX).nullable(),
    /** Its speech, in seconds (silence trimmed). */
    seconds: z.number().nonnegative(),
    /** How close it was to the clips before it, when it was added; null for the first. */
    similarity: z.number().nullable(),
    createdAt: IsoDate,
    /** Removed: not matched against, and restorable. */
    deletedAt: IsoDate.nullable()
});
export type VoiceClip = z.infer<typeof VoiceClipSchema>;

/** A training recording: a dictation made while reading a sentence, kept as a clip of the owner's voice. */
export const TrainClipSchema = z.object({
    dictation: IdSchema,
    text: z.string().trim().max(CLIP_TEXT_MAX).default(''),
    device: z.string().trim().max(CLIP_DEVICE_MAX).nullable().default(null)
});
export type TrainClip = z.infer<typeof TrainClipSchema>;

/** Who said a phrase, as hands-free tells it. */
export interface SpeakerTag {
    /** The owner, Jarvis's own voice (heard back), someone else, or not known (too short, or voices aren't told apart). */
    who: 'owner' | 'jarvis' | 'other' | 'unknown';
    /** How close to the owner's clips (the mean of the three closest); null when there are none or no voiceprint. */
    owner: number | null;
    /** How close to Jarvis's own voice; null when it isn't known. */
    jarvis: number | null;
    /** Under a second of speech: the voiceprint is a guess. */
    short: boolean;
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
    /** Jarvis's own voice: the voice and model it was learned from; null until it is (the first time hands-free hears). */
    jarvis: { voice: string | null; model: string | null } | null;
}

/** What a training recording came to: kept as a clip, or why not. */
export type TrainResult = { kept: true; clip: VoiceClip } | { kept: false; reason: 'tooShort' | 'notSame' | 'noModel'; similarity: number | null; seconds: number };
