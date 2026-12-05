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
}
