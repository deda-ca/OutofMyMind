import z from 'zod';
import { ModelRefSchema, type VoiceWait } from './engine.ts';
import { SPEED_MAX, SPEED_MIN } from '../utility/speech.ts';

// The voices Jarvis speaks with (docs/voices.md): a library of recordings in the data folder, each a WAV and what it
// says, sent with every speech request so the engine clones it; and the speech model and voice chosen to speak with.

/** The largest recording: audio.cpp takes an inline voice of up to 5 MiB. */
export const VOICE_AUDIO_MAX = 5 * 1024 * 1024;

/** The longest transcript. */
export const VOICE_TRANSCRIPT_MAX = 2000;

/** A voice's name: its folder in the data folder, so letters, digits, spaces, - and _, starting with a letter or digit. */
export const VoiceNameSchema = z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$/, 'Expected letters, digits, spaces, - and _, up to 40, starting with a letter or digit');

/** `POST /ai/voice`: a new voice. `audio` is the WAV, base64. */
export const VoiceCreateSchema = z.object({
    name: VoiceNameSchema,
    transcript: z.string().trim().min(1).max(VOICE_TRANSCRIPT_MAX),
    // Base64 grows by a third; the decoded size is checked by the model.
    audio: z
        .string()
        .max(Math.ceil((VOICE_AUDIO_MAX * 4) / 3) + 4)
        .regex(/^[A-Za-z0-9+/]*={0,2}$/, 'Expected base64')
});

export type VoiceCreate = z.infer<typeof VoiceCreateSchema>;

/** `PUT /ai/voice/:name`: a new transcript and/or a new recording (the name stays). */
export const VoiceUpdateSchema = z
    .object({ transcript: VoiceCreateSchema.shape.transcript, audio: VoiceCreateSchema.shape.audio })
    .partial()
    .refine((value) => value.transcript !== undefined || value.audio !== undefined, 'Expected a transcript or a recording');

export type VoiceUpdate = z.infer<typeof VoiceUpdateSchema>;

/** How fast Jarvis speaks: 1 as the model speaks, 1.2 a fifth faster. */
export const VoiceSpeedSchema = z.number().min(SPEED_MIN).max(SPEED_MAX);

/**
 * The speech model, voice and speed chosen to speak with, and the speech-to-text model to listen with (docs/dictation.md),
 * as stored. Null: the default (`ai.voice.tts`, `ai.voice.stt`; no voice from the library). `speed` and `stt` are absent in
 * a file from before they existed, so they default to 1 and null.
 */
export const VoiceChoiceSchema = z.object({
    model: ModelRefSchema.nullable(),
    voice: VoiceNameSchema.nullable(),
    speed: VoiceSpeedSchema.default(1),
    stt: ModelRefSchema.nullable().default(null)
});

export type VoiceChoice = z.infer<typeof VoiceChoiceSchema>;

/** `PUT /ai/voice/choice`: any of them; null goes back to the default. (Not `.partial()`: it would apply the defaults.) */
export const VoiceChoiceUpdateSchema = z.object({ model: ModelRefSchema.nullable(), voice: VoiceNameSchema.nullable(), speed: VoiceSpeedSchema, stt: ModelRefSchema.nullable() }).partial();

export type VoiceChoiceUpdate = z.infer<typeof VoiceChoiceUpdateSchema>;

/** `POST /ai/voice/speak`: a few words said with a voice (absent: the chosen one; null: none from the library), to try it. */
export const VoiceSpeakSchema = z.object({
    text: z.string().trim().min(1).max(500),
    voice: VoiceNameSchema.nullable().optional(),
    /** Kept, and said from what was kept the next time (docs/voices.md, The speech cache): for the same few words said often. The chosen voice only. */
    cache: z.boolean().optional()
});

/** The most texts one `POST /ai/voice/prepare` may ask for. */
export const VOICE_PREPARE_MAX = 200;

/** `POST /ai/voice/prepare`: the texts to say ahead, into the speech cache, with the chosen voice. */
export const VoicePrepareSchema = z.object({
    texts: z.array(z.string().trim().min(1).max(500)).min(1).max(VOICE_PREPARE_MAX)
});

export type VoicePrepare = z.infer<typeof VoicePrepareSchema>;

export type VoiceSpeak = z.infer<typeof VoiceSpeakSchema>;

/** A voice name from a URL path. */
export const VoiceNameParamSchema = VoiceNameSchema;

/** One voice of the library, as the screens see it. */
export interface VoiceInfo {
    name: string;
    transcript: string;
    /** The recording's size in bytes, and its length in seconds. */
    bytes: number;
    seconds: number;
    rate: number;
    channels: number;
}

/** `GET /ai/voice`: the library, and what speaks. */
export interface VoiceListView {
    /** The folder the voices are in. */
    dir: string;
    voices: VoiceInfo[];
    /** The speech model chosen; null: the default. */
    model: string | null;
    /** The default speech model (`ai.voice.tts`); null when none is set. */
    defaultModel: string | null;
    /** The voice chosen; null: none from the library (the engine's own, from `ai.voice.ttsOptions`). */
    voice: string | null;
    /** How fast it speaks: 1 as the model speaks. */
    speed: number;
    /** The speech-to-text model chosen to listen with (docs/dictation.md); null: the default. */
    stt: string | null;
    /** The default speech-to-text model (`ai.voice.stt`); null when none is set. */
    sttDefault: string | null;
    /** When the waiting lines are said (`ai.voice.wait`), in milliseconds. */
    wait: VoiceWait;
}

/** `POST /ai/voice/speak`: the words, as 16-bit little-endian PCM, base64. */
export interface VoiceSpoken {
    rate: number;
    channels: number;
    pcm: string;
}

/** The recording a voice clones, and what it says: added to each speech request. */
export interface VoiceSample {
    name: string;
    wav: Buffer;
    transcript: string;
}
