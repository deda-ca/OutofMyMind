import z from 'zod';
import { AUDIO_FIELD_KEYS, AUDIO_NUMBER_KEYS, extrasObject, optionOf } from '@jarvis/shared';
import { IsoDate } from './common.ts';
import { EngineIdSchema } from './engine.ts';

// audio.cpp's models (docs/engines.md, audio.cpp models): the models and their settings, kept in the database and written
// out as the JSON file the server reads (`--config`). The file itself is written and read by `@jarvis/shared`
// (`audioConfigText`, `parseAudioConfig`).

/** Text on one line. */
const OneLine = (max: number) =>
    z
        .string()
        .max(max)
        .regex(/^[^\r\n]*$/, 'Must be on one line');

/** A model's name: its `id` in the file, and what a client asks for. */
const AudioModelName = z
    .string()
    .min(1)
    .max(120)
    .regex(/^[^\r\n]+$/, 'Must be on one line')
    .refine((value) => value === value.trim(), 'No spaces around it');

/** Checks a row's key and value: a JSON key, not one of the model's own fields, and a whole number where the key is one. */
function checkAudioParam(param: { key: string; value: string }, context: z.RefinementCtx): void {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(param.key)) {
        context.addIssue({ code: 'custom', path: ['key'], message: 'Expected a key, e.g. "lazy" or "load_options.language"' });
        return;
    }
    if (AUDIO_FIELD_KEYS.has(param.key) || param.key === 'models') context.addIssue({ code: 'custom', path: ['key'], message: 'It has its own field: set it there' });
    const option = optionOf(param.key);
    if (option?.option === '') context.addIssue({ code: 'custom', path: ['key'], message: `Name the option: ${option.map}.<option>` });
    if (AUDIO_NUMBER_KEYS.has(param.key) && !/^\d+$/.test(param.value.trim())) context.addIssue({ code: 'custom', path: ['value'], message: 'Expected a whole number' });
}

/** One row of the settings: a JSON key, its value, and whether it is in the file (off: kept, left out). */
export const AudioParamSchema = z
    .object({
        key: z.string().max(80),
        /** Empty for a flag (written as `true`). */
        value: OneLine(2000),
        enabled: z.boolean()
    })
    .superRefine(checkAudioParam);

export type AudioParam = z.infer<typeof AudioParamSchema>;

const AudioParamInputSchema = z
    .object({
        key: z.string().trim().max(80),
        value: OneLine(2000).transform((value) => value.trim()),
        enabled: z.boolean()
    })
    .superRefine(checkAudioParam);

/** More keys as JSON text: empty, or an object. */
const Extras = z
    .string()
    .max(20_000)
    .refine((text) => extrasObject(text) !== null, 'Expected a JSON object, e.g. { "voice_presets": { … } }');

const AudioModelFields = {
    path: OneLine(1000),
    family: OneLine(120),
    task: OneLine(40),
    mode: z.enum(['', 'offline', 'streaming']),
    notes: z.string().max(2000),
    /** Off: kept here, but left out of the file. */
    enabled: z.boolean(),
    extras: Extras
};

/** One model of the server: the `id` it is asked for, its file, and its settings. */
export const AudioModelSchema = z.object({
    name: AudioModelName,
    ...AudioModelFields,
    path: AudioModelFields.path.min(1),
    family: AudioModelFields.family.min(1),
    params: z.array(AudioParamSchema).max(100)
});

export type AudioModel = z.infer<typeof AudioModelSchema>;

const AudioModelInputSchema = z.object({
    name: z.string().trim().pipe(AudioModelName),
    ...AudioModelFields,
    path: AudioModelFields.path.transform((value) => value.trim()).pipe(z.string().min(1, 'The model file is required')),
    family: AudioModelFields.family.transform((value) => value.trim()).pipe(z.string().min(1, 'The family is required: see model_specs/ in audio.cpp')),
    task: AudioModelFields.task.transform((value) => value.trim()),
    params: z.array(AudioParamInputSchema).max(100)
});

/** The rules across the whole file: model names are unique (whatever the case): a name is the model's identity. */
export function checkAudioRules(preset: { models: { name: string }[] }, context: z.RefinementCtx): void {
    const names = new Set<string>();
    preset.models.forEach((model, index) => {
        const lower = model.name.toLowerCase();
        if (names.has(lower)) context.addIssue({ code: 'custom', path: ['models', index, 'name'], message: `Another model is called "${model.name}" already` });
        names.add(lower);
    });
}

/** What the models dialog saves: the server settings, their extras, and the models. */
export const AudioPresetUpdateSchema = z
    .object({
        global: z.array(AudioParamInputSchema).max(100),
        extras: Extras,
        models: z.array(AudioModelInputSchema).max(100)
    })
    .superRefine(checkAudioRules);

export type AudioPresetUpdate = z.infer<typeof AudioPresetUpdateSchema>;

/** An engine's audio models, as the server holds them. */
export const AudioPresetSchema = z.object({
    engine: EngineIdSchema,
    global: z.array(AudioParamSchema),
    extras: Extras,
    models: z.array(AudioModelSchema),
    updatedAt: IsoDate
});

export type AudioPreset = z.infer<typeof AudioPresetSchema>;

/** `POST /ai/engine/:id/audio/import`: the audio.cpp config file to read, a path on the machine Jarvis runs on. */
export const AudioImportSchema = z.object({
    file: z.string().trim().min(1).max(1000)
});

/** `GET /ai/engine/:id/audio`: the models and the file they make. */
export interface AudioPresetView {
    engine: string;
    /** The JSON file the engine is started with. */
    file: string;
    /** Where relative paths start from: the engine's `modelDir`, else the folder it runs in. */
    modelDir: string;
    global: AudioParam[];
    extras: string;
    models: AudioModel[];
    /** The file as written (the models that are on, every path absolute). */
    text: string;
    updatedAt: Date | null;
}

/** `PUT /ai/engine/:id/audio`: the file written, and what to look at. */
export interface AudioPresetSaved {
    success: true;
    text: string;
    /** Files that don't exist, by path (`models[0].path`). */
    warnings: { path: string; message: string; level: 'error' | 'warning' }[];
    /** The engine is running: audio.cpp reads its file when it starts, so restart it to apply. */
    restart: boolean;
}

/** `POST /ai/engine/:id/audio/import`: what the file holds, to look at and save in the dialog. Nothing is saved yet. */
export interface AudioImported {
    global: AudioParam[];
    extras: string;
    models: AudioModel[];
    /** What was left out or changed on the way in. */
    warnings: string[];
}
