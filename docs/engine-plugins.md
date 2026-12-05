# Engine plugins

> **Status: built (2026-12-05)**, branch `engine-plugins`, for the owner to try on a real Basalt. Every step of the [order of work](#order-of-work): the interface, the registry of kinds, an engine held back while its kind's plugin is off, the Basalt plugin bringing the `basalt` kind, models set up as rows for any kind that says how to write them, Basalt's own file, the API client, and one models dialog for every kind, with Import. How to use it: [Basalt](basalt.md); how to write one: [Plugins → Adding an engine kind](plugins.md#adding-an-engine-kind).

An **engine kind** (Basalt, llama.cpp, audio.cpp, …) should be something anyone can write and add, not a branch in Jarvis's core. This doc adds one extension point to [Plugins](plugins.md): **a plugin may bring an engine kind**, and the file its models are written to. **Basalt** is the first, and the only one this work moves: its models are set up on AI → Engines → **Models** in the same dialog as llama.cpp's, without editing `basalt_config.json` by hand.

It is the step [Plugins](plugins.md) lists last ("Add an engine kind"), started small: the interface holds only what Basalt needs. llama.cpp and audio.cpp move later, and each move adds what that kind needs ([Later](#later)).

## Goals

- **A new engine kind needs no change to core.** Its plugin, in `plugins/<id>/`, says what the kind is (its APIs, its health check, its preset on the Add engine form) and how the models set up on the screen become its file.
- **Basalt's models on the screen, exactly as llama.cpp's.** Add, duplicate, edit, turn on or off and remove a model (its file, alias, and settings as rows: GPUs, KV cache, context, …), with every change kept in the database and undoable. **Import** reads the `basalt_config.json` there is now, so nothing is typed twice.
- **Core keeps working with every plugin off.** An engine whose kind has no plugin running is still listed, and the owner is told which plugin to turn on.

**Not in scope:** installing a plugin without building Jarvis again (that is [v3](v3-plugins.md)); moving llama.cpp, audio.cpp, `openai` or `anthropic` out of core; Basalt's Load/Unload and its `/metrics` ([Engines → Later](engines.md#later)).

## What there is now

- A kind is the `EngineKindSchema` enum (`types/engine.ts`: `openai`, `llamacpp`, `basalt`, `audiocpp`, `anthropic`), a row in `ENGINE_KIND_INFO` (`utility/engine.ts`: `apis`, `task`, `healthPath`), a preset on the Add engine form (`engine-form.ts`) and its text, and about 20 `kind ===` branches in `models/engine.ts`, `utility/engine.ts`, `utility/anthropic.ts` and `utility/transcription.ts`.
- **"Models set up here"** (`preset: true`) exists for llama.cpp and audio.cpp only. Their models are data in the database; Jarvis writes the file the engine reads (`<presetDir>/<id>.ini` or `.json`), passes it on the command line (`--models-preset`, `--config`), and shows **Restart to apply** when the file it would write differs from the one the engine runs (`runHash`). Each had its own dialog (`LlamaModelsDialog.vue`, now `EngineModelsDialog.vue`, and `AudioModelsDialog.vue`) and routes (`/ai/engine/:id/preset`, `/audio-preset`, `/import-audio`).
- **Basalt has almost no code of its own:** its row in `ENGINE_KIND_INFO`, its form preset, and its text. Everything else it does is the plain OpenAI path. That makes it the cheapest kind to move first.
- A plugin can't add anything to the engines today: `PluginDefinition` and `PluginInstance` (`apps/plugin/src/plugin.ts`) have no engine field, and a plugin has no routes of its own.

## The design

### A kind is a plugin's `engine`

A plugin's definition may name **one engine kind**, `engine`. It is on the **definition**, not returned by `create`, because the settings must know the kind before any plugin starts (an engine record is checked when the settings are read). It stays light: plain data and a few small functions, no packages.

```ts
// plugins/basalt/index.ts
export default definePlugin({
    id: 'basalt',
    name: 'Basalt',
    icon: '🪨',
    description: 'Basalt engines: its models set up on AI → Engines (docs/basalt.md).',
    enabledByDefault: true,
    settings: z.object({}),
    engine: {
        kind: 'basalt',
        apis: ['openai', 'anthropic'],
        task: 'chat',
        healthPath: '/health',
        preset: { url: 'http://127.0.0.1:5554', args: ['--port', '5554'] },
        models: basaltModels // below
    },
    create: () => ({ provider: new BasaltProvider() })
});
```

`@jarvis/plugin` gets the interface:

```ts
/** An engine kind a plugin brings (docs/engine-plugins.md). Read before the plugin starts: keep it light. */
export interface EngineKindDefinition {
    /** The `kind` in an engine's settings: a slug no other kind has (core's or another plugin's). */
    kind: string;
    /** The dialects it serves, unless the engine's `apis` says otherwise. */
    apis: ('openai' | 'anthropic')[];
    /** What its models are for, unless the engine reports it. */
    task: 'chat' | 'stt' | 'tts' | null;
    /** What answers 200 once it is up. */
    healthPath: string;
    /** What the Add engine form fills in when this kind is chosen: the plugin's name is its label. */
    preset: { url: string; args?: string[] };
    /** Its models set up on AI → Engines (`preset: true`). Without it, the engine's models are only what it reports. */
    models?: EngineModelsDefinition;
}
```

The kind needs no text of its own: the Kind list and the Add engine preset are labelled with the plugin's name (`basalt: Basalt`). Its words in the models dialog are the plugin's own `i18n/en.ts` ([below](#the-screen-llamacpps-dialog-for-every-kind)).

### Its models: the same dialog, its own file

llama.cpp's models dialog ([llama.cpp models](engines.md#llamacpp-models-the-router-preset)) already edits a shape that isn't llama.cpp's: **shared settings**, then **models**, each with a **name**, an **alias**, a **model file**, **notes**, **On/Off**, and its **settings** as rows (an argument and a value, each row with its own On/Off, headers to group them, dragged to order, or typed as text). Only the **file** written from it is llama.cpp's (the INI). So that shape becomes core's for every kind, and a kind's plugin says only how its file is written and read:

```ts
/** How a kind's models become the file its engine reads (`apps/plugin/src/engine.ts`). */
export interface EngineModelsDefinition {
    /** The file's extension, without the dot: `json`. */
    extension: string;
    /** The file, from the models with every path absolute: only the models and settings that are On. Pure. */
    file(models: EngineModelsData): string;
    /** The arguments that make the engine read it, added after the engine's own: `['--config', file]`. */
    args(file: string): readonly string[];
    /** What of the file the engine reads, for Restart to apply (llama.cpp's INI without its comments). Default: all of it. */
    effective?(text: string): string;
    /** The settings whose value is a file or a folder, besides the model's file. */
    fileKeys: readonly string[];
    /** How many aliases a model may have: several (comma-separated), or one. */
    aliases: 'one' | 'many';
    /** The id the engine serves a model by, on `/v1/models` and in a request: its name by default (Basalt: its alias, else its name). */
    served?(model: EngineModelSetup): string;
    /** More rules on a save, in words. */
    check?(models: EngineModelsData): string[];
    /** Reads the engine's own file, for Import, every path absolute: the models and warnings. Throws an `Error` in words. */
    import?(text: string, file: string): EngineModelsImported;
}
```

`EngineModelsData` is today's `PresetData` (`{ global, models }`, `apps/shared/src/preset.ts`), re-exported by `@jarvis/plugin` (with `EngineModelSetup` and `EngineModelParam`) so a plugin can name it. llama.cpp's INI is the core's own `EngineModelsDefinition`, `LLAMA_MODELS` in `utility/engine-kinds.ts`.

What the host does with it, the same for every kind, and what it does for llama.cpp now:

- **Keeps the models** in the database as llama.cpp's are (`db.ai.preset`, one record per engine), so each save is one change with its history and can be undone ([Undo](ledger-db.md#changes-undo-and-redo)). Deleting the engine deletes the record.
- **Checks them** as now: names unique, an alias free among the models that are On, `model` and `alias` only in their own boxes, one alias when the kind says `one`, then the kind's own `check`.
- **Makes the paths absolute** as now (from `modelDir`; a file setting's `./` from the model file's folder), and **warns of missing files** on save and refuses to start without them (`422 api.engine.missingFiles`).
- **Writes the file** to the engines' folder (`system/engines/<id>.<extension>`, where llama.cpp's INI is), atomically, before the engine starts and on each save. The engine runs with its own `args` and then `models.args(file)`.
- **Restart to apply** when the file it would write differs from the one the engine started with (the run hash), as now.
- **The card's models**: the models set up, matched with what the engine reports on `/v1/models` while it runs (its `status.value`), each with its On/Off button, as llama.cpp's.

### The screen: llama.cpp's dialog, for every kind

`LlamaModelsDialog.vue` becomes **`EngineModelsDialog.vue`**: the same dialog, with nothing of llama.cpp left in it. Everything in it works for every kind that sets up models: Shared settings, the model list, **Add model**, **Duplicate**, **Remove**, **On/Off**, name, alias, model file, notes, the settings rows with headers, dragging and their own On/Off, and the **Rows / Text** switch (today's Rows / INI: the same `key = value` lines, for pasting settings in bulk). Its text is `ai.models.*`, and a kind's own word for one of them is under the same name: llama.cpp's in `ai.llama.*` (its INI, its router), a plugin kind's in its plugin's text (`plugin.basalt.model` is **Model file (.basalt)**), found by `modelsText(kind, plugin)` (`common/models-text.ts`). The settings' rows (`EngineParamRows.vue`) take the same words, and offer llama.cpp's common arguments as one types a name only for llama.cpp. What stays llama.cpp's:

- The **Loads** column on the card (`load-on-startup`): only for llama.cpp, until another kind has it (an optional `startup` on the kind, [Later](#later)).
- The text view's label: **INI** for llama.cpp, since the lines are its file's; **Text** for the others.

**Import** is a button in the dialog for a kind with `import` (from `GET /ai/engine/kinds`): it asks for the file's path, reads it on the server, and adds what it found to the dialog, unsaved: Save keeps it. A model whose name is taken is renamed; a shared setting already here is kept. The import's warnings are listed under it.

On the card, a model is opened and turned On or Off by its `name` (its `id` is the one the engine serves it by). An engine whose plugin is off says so, with **Turn on the Basalt plugin**, a link to AI → Tools.

A kind whose models don't fit these rows (audio.cpp's, today) needs a screen of its own, the plugin's Vue component ([Plugins → Its screen](plugins.md#its-screen)). That is for when audio.cpp moves ([Later](#later)); Basalt doesn't need it.

### Routes: llama.cpp's, for every kind

The routes llama.cpp's dialog uses now serve every kind that sets up models: `GET` and `PUT /api/v1/ai/engine/:id/preset`, `POST …/preset/enabled` (the card's On/Off), and `POST …/preset/startup` (llama.cpp only). New: `POST /api/v1/ai/engine/:id/preset/import` with `{ file }` → `{ global, models, warnings }`, read by the kind's `import`, **not saved**, with what a save would refuse among the warnings; `422 api.engine.importFailed` with the plugin's words, `409 api.engine.noImport` for a kind without one. An engine whose kind sets up no models, or whose `preset` is off, answers `409 api.engine.noPreset` as now; one whose plugin is off, `409 api.engine.kindOff`. The API client's `api.engine.preset*` methods are unchanged, and get `importPreset`.

### Kinds in core

- **`EngineKindSchema`** becomes a slug (`z.string().regex(…)`), not an enum. A kind is **known** when it is core's (`openai`, `anthropic`, `llamacpp`, `audiocpp` for now) or a plugin's `engine.kind` in the registry. `EngineKindSchema` refuses an unknown kind, so the settings model leaves out only that engine (as any engine it can't read), and two plugins naming the same kind, or a plugin naming a core kind, is an error at start-up. A plugin's kind is known while the plugin is in the registry, on or off: off only holds the engine back.
- **`ENGINE_KIND_INFO`** becomes the registry, `EngineKinds` (`ENGINE_KINDS.info(kind)`, `kindInfo(kind)`), over the core's rows and the plugins' definitions. Everything that reads it now (`engineApis`, health checks, the model task) calls it instead.
- **`preset: true`** is allowed for llama.cpp, audio.cpp, and a kind with `models`.
- **The Add engine form** gets its presets and the Kind list from the server (`GET /api/v1/ai/engine/kinds`: each kind's id, its plugin (`{ id, name, on }`), `apis`, `preset`, whether it sets up models and imports), so a new kind needs no client change.

### When the plugin is off

The engine model is told which plugins are on with the plugins' settings (`applyPlugins`, from `settings.onChange('plugins')`): what the owner turned on, not whether the plugin started, so it is known before anything starts and doesn't depend on the plugins' start order. Its view has `plugin: { id, name, on }` (null for a core kind). The engine's settings are kept and it stays on AI → Engines, with **Turn on the Basalt plugin** on its card (a link to AI → Tools, where the plugin's card is). It isn't started (a running one is stopped, as a turned-off engine is), its models can't be chosen, and the gateway doesn't offer it; a choice that names it fails with `api.engine.kindOff`. Turning the plugin on brings it back as it was. This is how `enabled: false` behaves already ([Turning an engine off](engines.md#turning-an-engine-off)), so there is one rule to learn.

## Basalt

The plugin `plugins/basalt/` (`@jarvis/plugin-basalt`). It has no tools: its provider is only its card on the Tools screen, as Telegram's is. Its own doc is [Basalt](basalt.md), which took the Basalt section of Engines.

### Its models

The dialog is llama.cpp's ([above](#the-screen-llamacpps-dialog-for-every-kind)): you add a model, name it, give it an alias and its `.basalt` file, and add its settings as rows, `gpu = 2,3`, `kv = fp8`, `max-context = 262144`, with headers, On/Off and dragging, or pasted as lines. Duplicate makes a variant; variants share an alias with one On at a time, as on llama.cpp. Basalt's settings are named as in its `basalt_config.json` (its `models.md`), and Basalt checks them itself when it starts, so Jarvis doesn't list or check them.

- **Name and alias.** Basalt serves a model by its alias, and one with no alias by the name stored inside its model file, which Jarvis can't know. So the file always has an alias: the model's own, else its name. The id on the card and in a request is that alias (`served`); the name stays Jarvis's own, for the list and for variants. One alias per model (`aliases: 'one'`).
- **Shared settings** are Basalt's `engine` block (applied to every model that takes it). A setting named `server.<name>` goes to the `server` block instead: `server.model-cache-mib = 65536`. Refused on save (`check`): `server.host` and `server.port` (the engine's arguments and URL set them), a `server.` setting in a model (it is shared), an API key (Basalt takes it only on the command line), `version` (Jarvis writes it), `engine-bin` (`basalt serve` sets it).
- **The file** is Basalt's `version: 2` JSON: `server`, `engine` (each only when it has settings), and `models`, one entry per model that is On: `model` (absolute), `alias`, then its settings that are On, in order. A value is written as Basalt's reader wants it, since its switches take only booleans: a flag (no value) and `true` as `true`, `false` as `false`, a number as a number, the rest as text (`gpu = 2,3` stays text, which Basalt reads). Two settings of one key that are On make a list (a flag given several values). Headers and notes aren't in it, so changing them asks for no restart. It is `system/engines/<id>.json`.
- **File settings** (`fileKeys`): `tokenizer`, `image-dir` and `server.image-dir`, besides the model file, as Basalt reads them relative to its file.
- **Starting it.** `run.sh` already passes `--config basalt_config.json`; Jarvis's `--config <file>` comes after it, and Basalt's argument parser keeps the last one. So `run.sh` stays the command (its `PATH` and folder setup stays in one place), and Basalt's own file is left alone. Checked in step 2: `basalt serve` passes each `--config` on in order, and the last one wins.
- **Import** reads a `basalt_config.json` (`version: 2` only): each model as a model named by its alias, with no alias of its own (an alias can't be the model's own name, and Basalt serves it by that name either way), its other keys as rows (`true` a flag, a list several rows, `gpu`'s numbers one row), On; `engine` as the shared settings; `server` as `server.<name>` rows without `host` and `port`. Paths (`model`, and the file settings) are made absolute from the file's folder, `~/` from home. A model with no alias is named by its file (`Inkling-2-Mini-NVFP4-MX8`), with a warning: from then on Basalt serves it by that name. Tested against a copy of the real `basalt_config.json`: imported, then written back, it is the same file without `server.port`, with the second model's alias.

### Your Basalt now

Your engine `basalt` is `kind: "basalt"` with `preset` off: it keeps working as it does, reading `basalt_config.json` (the plugin is on by default). To set its models up here: **Edit** → **Models set up here**, then **Models** → **Import** `~/Programs/AI/basalt/basalt_config.json` → **Save**, then **Restart**. From then on the file Jarvis writes is the one Basalt reads. Nothing is moved by code: Jarvis isn't released, so there is no migration.

## What moves out of core

| Where                                            | What                                                                                     |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `types/engine.ts`                                | `basalt` leaves the enum (which becomes a slug); `checkAiRules` asks the kinds.          |
| `utility/engine.ts`                              | Basalt's row in `ENGINE_KIND_INFO`, which becomes `kindInfo()`.                          |
| `apps/client/src/pages/ai/common/engine-form.ts` | The Basalt preset and kind row; the presets and kinds come from `GET /ai/engine/kinds`.  |
| `apps/client/src/i18n/en.ts`                     | `ai.engine.presetBasalt`, `kindBasalt`: gone, the plugin's name labels them.             |
| `apps/api/src/types.ts`                          | `EngineKind` becomes `string`.                                                           |
| `docs/engines.md`                                | The Basalt section moved to `docs/basalt.md`; the Kinds table says which kinds are core. |

New in core: `utility/engine-kinds.ts` (the registry of kinds: core's and the plugins'), `GET /ai/engine/kinds`, the import route, and `EngineModelsDialog.vue` (llama.cpp's dialog, renamed and made kind-neutral). In `EngineModel`, the preset code asks the kind for the file, its arguments and its file settings instead of assuming llama.cpp's INI; llama.cpp's own answers stay in core for now.

## Order of work

Each step tested before the next, server → API → client.

1. ✅ **The interface and the registry.** `EngineKindDefinition` in `@jarvis/plugin`; `engine-kinds.ts`; `kindInfo()` in place of `ENGINE_KIND_INFO`; the kind a slug checked against the registry; an engine whose plugin is off is held back (`api.engine.kindOff`). Tests: a fake kind from a test plugin, an unknown kind refused, two plugins with one kind refused, a kind whose plugin is off.
2. ✅ **The Basalt plugin, kind only.** `plugins/basalt/` with its `engine` (no `models` yet), on by default; Basalt leaves the core's kinds. The owner's engine works as before. The Add engine form keeps its Basalt preset in the client until step 6. `--config` coming last: `basalt serve` (`src/program/cli/serve.cpp`) passes every `--config` on in order, made absolute, and the server's `argparse` keeps the last; tried on a real start in step 6.
3. ✅ **Models for any kind, server side.** `EngineModelsDefinition` in `@jarvis/plugin`; the preset code made kind-neutral (the kind's file, arguments, file settings, served id, rules), with llama.cpp's INI as `LLAMA_MODELS`; the import route. llama.cpp's tests pass unchanged; a test kind writes JSON, and the fake engine serves what its `--config` file says. On the card, a model's `id` and `ref` are the id the engine serves it by, and its `name` is its name in the dialog; `loadOnStartup` is llama.cpp's only (null for others).
4. ✅ **Basalt's models.** Its `file`, `check` and `import` (`plugins/basalt/src/models.ts`), tested against a copy of the real `basalt_config.json` (import, then write, gives the same file), and through the engine model with the real registry (import, save, listed by alias).
5. ✅ **The API client**: `engine.kinds` (`GET /ai/engine/kinds`: each kind, its plugin and whether it is on, its APIs, its form preset, whether it sets up models and imports) and `importPreset`; `EngineKind` is a `string`.
6. ✅ **The client.** The form's presets and kinds from the server; `EngineModelsDialog.vue` with Import; **Models** and On/Off on every preset engine's card.
    - Then on this machine: import the Basalt config, restart Basalt, and talk to each model (not yet: it starts the real engine).
7. ✅ **Docs**: [Basalt](basalt.md), [Engines](engines.md#kinds) (the Kinds table, kinds in code, the routes), [Plugins](plugins.md#its-engine-kind) (the new extension point and [Adding an engine kind](plugins.md#adding-an-engine-kind)), the index.

## Later

- **llama.cpp and audio.cpp as plugins.** Each adds to the interface what it needs: the effort fields and `/props` (llama.cpp), the speech body and live listening (audio.cpp), and audio.cpp's dialog becomes the plugin's own screen, since its models aren't rows. Then `openai` and `anthropic` are the only kinds in core, as [Plugins](plugins.md) plans.
- **Load and Unload** for kinds that have them (Basalt's `POST /v1/load`, `/v1/unload`), as an optional `load(model)` on the kind.
- **Load on startup for other kinds**: an optional `startup` on the kind, for the card's Loads column.
- **Basalt's numbers**: tokens per second and totals from `/metrics`.
- **Adding a plugin without building Jarvis again**, so someone else's engine kind is dropped in: [v3](v3-plugins.md).

## Decided

- **One extension point, started small.** The kind interface has only what Basalt needs; the next kind to move adds the rest ([build only what is used](plugins.md)).
- **The kind is on the definition**, not returned from `create`, because the settings need to know it before plugins start.
- **Jarvis keeps the models and writes the file**, as for llama.cpp: the models are records with their history, so they can be undone, and the engine's own file (`basalt_config.json`) is never edited by Jarvis.
- **One models dialog for every kind**: llama.cpp's, made kind-neutral. A plugin supplies only its file format (write, read for Import, its file settings, its rules), so Basalt's models are added exactly as llama.cpp's are. A plugin's own screen waits for a kind whose models aren't rows.
- **Core owns the data, the routes and the dialog**; the plugin owns its file.
- **A kind whose plugin is off** behaves like an engine turned off, with the plugin to turn on named on its card.
- **Basalt's plugin is on by default**, so an engine of `kind: "basalt"` keeps working.

## Open questions

None left: Jarvis writes its own Basalt file, Basalt's settings are rows as llama.cpp's, and the plugin is on by default.
