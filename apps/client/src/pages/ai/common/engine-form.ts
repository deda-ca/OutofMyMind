import type { EngineKind, EngineKindView, EngineSettings } from '@jarvis/api';
import { has, t, type TranslationKey } from '../../../i18n/index.ts';

// The engine dialog on AI → Engines (docs/engines.md, Adding and editing engines on the screen): its presets, and the form
// to and from an engine's settings. Pure, so it is tested without a page.

/** What an engine's API (`apis`) can be. */
export type EngineApiName = 'openai' | 'anthropic';

/** The form as the dialog edits it: lists as text, one item per line; a flag the file has as text (`${NAME}`) kept as it is. */
export interface EngineForm {
    id: string;
    name: string;
    kind: EngineKind;
    url: string;
    /** On (docs/engines.md, Turning an engine off); a text when the file has a `${NAME}` there. */
    enabled: boolean | string;
    /** Jarvis starts and stops it: the command and what goes with it are saved. */
    local: boolean;
    command: string;
    args: string;
    cwd: string;
    env: string;
    modelDir: string;
    preset: boolean | string;
    autoStart: boolean | string;
    startTimeout: string;
    gateway: boolean | string;
    apis: EngineApiName[];
}

/** A preset's id: the client's own (`openai`, `compatible`, `other`, …), or a plugin's kind (`basalt`). */
export type EnginePresetId = string;

/** A preset of the Add dialog: it only fills the form. */
export interface EnginePreset {
    id: EnginePresetId;
    /** Its label: an i18n key, or (a plugin's kind) its plugin's name, as written. */
    label: TranslationKey | { text: string };
    /** A cloud service: no command, and the privacy line. */
    cloud: boolean;
    form: Partial<EngineForm>;
}

export const ENGINE_PRESETS: readonly EnginePreset[] = [
    { id: 'openai', label: 'ai.engine.presetOpenai', cloud: true, form: { name: 'OpenAI', kind: 'openai', url: 'https://api.openai.com' } },
    { id: 'anthropic', label: 'ai.engine.presetAnthropic', cloud: true, form: { name: 'Anthropic', kind: 'anthropic', url: 'https://api.anthropic.com' } },
    { id: 'compatible', label: 'ai.engine.presetCompatible', cloud: true, form: { kind: 'openai' } },
    {
        id: 'llamacpp',
        label: 'ai.engine.presetLlamacpp',
        cloud: false,
        form: { name: 'llama.cpp', kind: 'llamacpp', url: 'http://127.0.0.1:7001', local: true, args: '--host\n127.0.0.1\n--port\n7001' }
    },
    { id: 'audiocpp', label: 'ai.engine.presetAudiocpp', cloud: false, form: { name: 'audio.cpp', kind: 'audiocpp', url: 'http://127.0.0.1:5455', local: true, args: '--port\n5455' } },
    { id: 'other', label: 'ai.engine.presetOther', cloud: false, form: {} }
];

/** OpenAI-compatible services offered as the URL's suggestions: their API addresses, nothing loaded from them. */
export const COMPATIBLE_URLS: readonly { name: string; url: string }[] = [
    { name: 'OpenRouter', url: 'https://openrouter.ai/api' },
    { name: 'Groq', url: 'https://api.groq.com/openai' },
    { name: 'Together', url: 'https://api.together.xyz' },
    { name: 'DeepSeek', url: 'https://api.deepseek.com' },
    { name: 'Mistral', url: 'https://api.mistral.ai' }
];

/** The core's kinds (docs/engines.md, Kinds), with their labels. The plugins' come from the server (`GET /ai/engine/kinds`). */
export const ENGINE_KINDS: readonly { kind: EngineKind; label: TranslationKey }[] = [
    { kind: 'openai', label: 'ai.engine.kindOpenai' },
    { kind: 'anthropic', label: 'ai.engine.kindAnthropic' },
    { kind: 'llamacpp', label: 'ai.engine.kindLlamacpp' },
    { kind: 'audiocpp', label: 'ai.engine.kindAudiocpp' }
];

/**
 * The presets of the Add dialog: the client's own, with a preset for each kind a plugin that is on brings (docs/engine-
 * plugins.md) before Other. Its plugin's name is its label and the engine's name; it runs here, at the URL and with the
 * arguments the plugin gives.
 */
export function enginePresets(kinds: readonly EngineKindView[]): EnginePreset[] {
    const plugins = kinds
        .filter((kind) => kind.plugin?.on && kind.preset)
        .map((kind): EnginePreset => ({
            id: kind.kind,
            label: { text: kind.plugin!.name },
            cloud: false,
            form: { name: kind.plugin!.name, kind: kind.kind, url: kind.preset!.url, local: true, args: kind.preset!.args.join('\n') }
        }));
    const other = ENGINE_PRESETS.findIndex((preset) => preset.id === 'other');
    return [...ENGINE_PRESETS.slice(0, other), ...plugins, ...ENGINE_PRESETS.slice(other)];
}

/** A preset's label, as shown. */
export function presetLabel(preset: EnginePreset): string {
    return typeof preset.label === 'string' ? t(preset.label) : preset.label.text;
}

/**
 * The kinds the dialog offers, labelled: the core's, then the plugins' (`basalt: Basalt`, said when its plugin is off). A
 * kind the server doesn't list but the engine has (a hand edit) is kept, as it is, so editing doesn't change it.
 */
export function kindOptions(kinds: readonly EngineKindView[], current?: EngineKind): { kind: EngineKind; label: string }[] {
    const options = ENGINE_KINDS.map((item) => ({ kind: item.kind, label: t(item.label) }));
    for (const kind of kinds) {
        if (!kind.plugin) continue;
        options.push({ kind: kind.kind, label: t(kind.plugin.on ? 'ai.engine.kindPlugin' : 'ai.engine.kindPluginOff', { kind: kind.kind, plugin: kind.plugin.name }) });
    }
    if (current && !options.some((option) => option.kind === current)) options.push({ kind: current, label: current });
    return options;
}

/** An engine id: the server's rule. */
export const ENGINE_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** An empty form: an engine Jarvis only talks to. */
export function emptyForm(): EngineForm {
    return {
        id: '',
        name: '',
        kind: 'openai',
        url: '',
        enabled: true,
        local: false,
        command: '',
        args: '',
        cwd: '',
        env: '',
        modelDir: '',
        preset: false,
        autoStart: false,
        startTimeout: '',
        gateway: true,
        apis: []
    };
}

/** The form a preset fills. */
export function presetForm(preset: EnginePreset): EngineForm {
    const form = { ...emptyForm(), ...preset.form };
    return { ...form, id: slugify(form.name) };
}

/** An id from a name: lower-case letters, digits and -, up to 40 (`"llama.cpp (GPU)"` → `llama-cpp-gpu`). */
export function slugify(name: string): string {
    return name
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+/, '')
        .slice(0, 40)
        .replace(/-+$/, '');
}

/** An id not taken yet: the base, else the base with -2, -3, … */
export function freeId(base: string, taken: readonly string[]): string {
    if (!base || !taken.includes(base)) return base;
    for (let n = 2; ; n += 1) {
        const id = `${base.slice(0, 40 - String(n).length - 1)}-${n}`;
        if (!taken.includes(id)) return id;
    }
}

/** The arguments typed one per line: each line as it is (spaces kept), empty lines left out. */
export function parseLines(text: string): string[] {
    return text
        .split('\n')
        .map((line) => line.replace(/\r$/, ''))
        .filter((line) => line.trim() !== '');
}

/** The environment typed as `NAME=value` lines: the variables, and the number (from 1) of each line that isn't one. */
export function parseEnv(text: string): { env: Record<string, string>; bad: number[] } {
    const env: Record<string, string> = {};
    const bad: number[] = [];
    text.split('\n').forEach((raw, index) => {
        const line = raw.replace(/\r$/, '');
        if (line.trim() === '') return;
        const equals = line.indexOf('=');
        const name = equals > 0 ? line.slice(0, equals).trim() : '';
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) bad.push(index + 1);
        else env[name] = line.slice(equals + 1);
    });
    return { env, bad };
}

/** The form for an engine's settings as the file has them. */
export function formFromSettings(settings: EngineSettings): EngineForm {
    return {
        id: settings.id,
        name: settings.name,
        kind: settings.kind,
        url: settings.url,
        enabled: settings.enabled ?? true,
        local: Boolean(settings.command),
        command: settings.command ?? '',
        args: (settings.args ?? []).join('\n'),
        cwd: settings.cwd ?? '',
        env: Object.entries(settings.env ?? {})
            .map(([name, value]) => `${name}=${value}`)
            .join('\n'),
        modelDir: settings.modelDir ?? '',
        preset: settings.preset ?? false,
        autoStart: settings.autoStart ?? false,
        startTimeout: settings.startTimeout ?? '',
        gateway: settings.gateway ?? true,
        apis: [...(settings.apis ?? [])]
    };
}

/**
 * The settings to save from the form. An engine that doesn't run here has no command, so what only goes with one
 * (arguments, folder, environment, its models file, starting) is left out, and the server removes it from the block.
 */
export function settingsFromForm(form: EngineForm, kinds: readonly EngineKindView[] = []): EngineSettings {
    const settings: EngineSettings = { id: form.id.trim(), name: form.name.trim(), kind: form.kind, url: form.url.trim(), enabled: form.enabled, gateway: form.gateway };
    if (form.apis.length > 0) settings.apis = [...form.apis];
    if (form.modelDir.trim()) settings.modelDir = form.modelDir.trim();
    if (!form.local) return settings;
    settings.command = form.command.trim();
    settings.args = parseLines(form.args);
    if (form.cwd.trim()) settings.cwd = form.cwd.trim();
    const { env } = parseEnv(form.env);
    if (Object.keys(env).length > 0) settings.env = env;
    settings.preset = hasPresetField(form.kind, kinds) ? form.preset : false;
    settings.autoStart = form.autoStart;
    if (form.startTimeout.trim()) settings.startTimeout = form.startTimeout.trim();
    return settings;
}

/** Whether the kind can have its models set up on the screen (`preset`): llama.cpp, audio.cpp, and a plugin's kind that says so. */
export function hasPresetField(kind: EngineKind, kinds: readonly EngineKindView[] = []): boolean {
    return kind === 'llamacpp' || kind === 'audiocpp' || kinds.some((item) => item.kind === kind && item.models);
}

/** Whether the kind's models are set up as rows, with model files (llama.cpp's and the plugins' kinds that do): it has a model folder. */
export function hasModelRows(kind: EngineKind, kinds: readonly EngineKindView[] = []): boolean {
    return kind !== 'audiocpp' && hasPresetField(kind, kinds);
}

/** What is wrong with the form before it is sent, as i18n keys with their params; empty when it can be saved. */
export function formProblems(form: EngineForm): { key: TranslationKey; params?: Record<string, string | number> }[] {
    const problems: { key: TranslationKey; params?: Record<string, string | number> }[] = [];
    if (!ENGINE_ID.test(form.id.trim())) problems.push({ key: 'ai.engine.idInvalid' });
    if (form.local) for (const line of parseEnv(form.env).bad) problems.push({ key: 'ai.engine.envInvalid', params: { line } });
    return problems;
}

/** An engine's error (an i18n key) as a sentence, with only the values its text asks for; null for a key the screen doesn't know. */
export function engineErrorText(key: string, params: Record<string, string | number>): string | null {
    if (!has(key)) return null;
    const wanted = new Set((t(key).match(/\{(\w+)\}/g) ?? []).map((match) => match.slice(1, -1)));
    const vars = Object.fromEntries(Object.entries(params).filter(([name]) => wanted.has(name)));
    return Object.keys(vars).length > 0 ? t(key, vars) : t(key);
}

/** A saved engine's base URL, as the server has it (its OpenAI URL without `/v1`): what Test sends, so the saved key may go. */
export function engineBaseUrl(engine: { directUrls: { openai: string } }): string {
    return engine.directUrls.openai.replace(/\/v1$/, '');
}
