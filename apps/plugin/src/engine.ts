import type { PresetData, PresetModel, PresetParam } from '@jarvis/shared';

// An engine kind a plugin brings (docs/engine-plugins.md): what Jarvis needs to know about an engine of that kind before
// any plugin starts, since the settings name it. Only what the kinds that are plugins use; it grows as kinds move out of
// the core.

/** The API dialects an engine may serve. */
export type EngineApiName = 'openai' | 'anthropic';

/** What an engine's models are for, when the engine doesn't say: chat, speech-to-text, text-to-speech. */
export type EngineModelTask = 'chat' | 'stt' | 'tts';

/** An engine kind a plugin brings: `engine` on its definition. Read before the plugin starts: keep it light. */
export interface EngineKindDefinition {
    /** The `kind` in an engine's settings: a slug no other kind has (the core's or another plugin's). */
    kind: string;
    /** The dialects it serves, unless the engine's `apis` says otherwise. */
    apis: readonly EngineApiName[];
    /** What its models are for, unless the engine reports it; null when each model says. */
    task: EngineModelTask | null;
    /** What answers 200 once it is up (`/health`). */
    healthPath: string;
    /** What the Add engine form fills in when this kind is chosen: its URL, and its arguments, one per item. */
    preset: { url: string; args?: readonly string[] };
    /**
     * Its models set up on AI → Engines → Models (`preset: true` on the engine), in the same dialog as llama.cpp's: how they
     * become the file the engine reads. Without it, the engine's models are only what it reports.
     */
    models?: EngineModelsDefinition;
}

/**
 * The models set up on AI → Engines → Models (docs/engine-plugins.md): the shared settings (`global`), and the models,
 * each with a name, an alias, a model file, notes, On/Off and its settings as rows. The same for every kind: Jarvis keeps
 * them, with their history, and the dialog edits them.
 */
export type EngineModelsData = PresetData;
/** One model set up on AI → Engines. */
export type EngineModelSetup = PresetModel;
/** One row of settings: an argument and its value (empty: a flag), On or Off, or a header (`header`, its name in `value`). */
export type EngineModelParam = PresetParam;

/** What an import read: the models, and what was left out or changed on the way in. */
export interface EngineModelsImported extends EngineModelsData {
    warnings: string[];
}

/**
 * How a kind's models become the file its engine reads (docs/engine-plugins.md). Jarvis keeps the models, checks them (names
 * unique, an alias free among those that are On), makes their paths absolute, writes the file before the engine starts and
 * on each save, and says **Restart to apply** when the file changed under a running engine. The kind says only the rest.
 */
export interface EngineModelsDefinition {
    /** The file's extension, without the dot: `json`. */
    extension: string;
    /**
     * The file, from the models with every path absolute. Write only the models that are On, and only their settings that
     * are On (headers and notes are the owner's: leave them out, or as comments). Pure: the same models give the same text.
     */
    file(models: EngineModelsData): string;
    /** The arguments that make the engine read it, added after the engine's own: `['--config', file]`. */
    args(file: string): readonly string[];
    /** What of the file the engine reads, for Restart to apply: the text without its comments. Default: the whole text. */
    effective?(text: string): string;
    /** The settings whose value is a file or a folder, besides the model's file: checked to exist; `./` starts from the model file's folder. */
    fileKeys: readonly string[];
    /** How many aliases a model may have: several (comma-separated), or one. */
    aliases: 'one' | 'many';
    /** The id the engine serves a model by, on `/v1/models` and in a request: its name by default. */
    served?(model: EngineModelSetup): string;
    /** More rules on a save, in words: each problem names the model or the setting. Empty: none. */
    check?(models: EngineModelsData): string[];
    /** Reads the engine's own file (its text and where it is), for Import, every path made absolute. Throws an `Error` in words. */
    import?(text: string, file: string): EngineModelsImported;
}
