# Settings

> **Status: built** (2026-12-04). Step 2½ of [Ledger DB → Order of work](ledger-db.md#order-of-work); the design is in [Ledger DB → Settings](ledger-db.md#settings).

**Everything set in the app is a record in the database; `config.jsonc` keeps only how Jarvis starts.** The engines, the plugins and their settings, the voice, hands-free, notifications, schedules, scripts, memory, the MCP servers and the Vault's settings are kept in `db.ledger`, each change with who made it, so it has a history and can be undone. They are set on their screens (AI → Engines, a plugin's switch on Assistant → Tools) and, for everything, on System → Configuration, which shows them as one JSON document.

**The line**: if Jarvis needs it before the database opens, or the owner would need it to fix a Jarvis that won't start, it stays in the file ([Configuration](config.md)). Everything else is a setting here.

| In `config.jsonc` (how Jarvis starts)                                                                                          | In the database (settings)                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `env`, `port`, `tls`, `trustProxy`, `domain`, `dataDir`, `client`, `restart`, `log`, `backup`, `auth`, `rateLimit`, `safeMode` | `ai` (the engines, the default model, the voice, the gateway, the thinking budgets, `stopOnExit`), `notification`, `schedule`, `script`, `memory`, `listen`, `workspace` (the [files' history](ledger-db.md#what-isnt-kept): `history.types`, `maxBytes`, `days`), `tools`, `plugins`, `vault`, `accounts` |

## How they are kept

Three collections, all with history `forever` ([Database → The collections](database.md#the-collections)):

| Collection         | One record per            | Holds                                                                             |
| ------------------ | ------------------------- | --------------------------------------------------------------------------------- |
| `settings.section` | section (`listen`, `ai`…) | `{ key, value }`: the section **as written**, the engines left out of `ai`.       |
| `settings.engine`  | engine, by its `id`       | `{ id, entry }`: the engine as written. The list's order is the records' (`_id`). |
| `settings.plugin`  | plugin, by its id         | `{ plugin, value }`: `enabled` and the plugin's own settings, as written.         |

- **As written**: a value is kept the way the section's schema takes it in (`"5min"`, `"${JARVIS_GATEWAY_KEY}"`), not as it comes out (milliseconds, the key's value). So the JSON view shows what was typed, a `${NAME}` stays a reference, and a schema's defaults change for everyone who didn't set it.
- **The schemas stay where they were**, in `config.ts` (`SettingsSchema`: `AiSchema`, `ListenSettingsSchema`…), with their defaults and their `meta` (the kind and description the form shows). A section with no record is its schema's defaults.
- A record isn't checked by the database: it holds JSON. **The settings model checks it**, on write and on read.

## The settings model

`SettingsModel` (`apps/server/src/models/settings.ts`, `model.settings`):

- **Read once the database is open, before any model starts**: `Server` calls `settings.load()` right after `db.connect()`. Until then the models have the defaults.
- **Each model listens to its part**, wired in `createModels`: `settings.onChange('listen', (value) => listen.applySettings(value))`. A listener is told the part's value at load, then after each change to that part, and only then. The engines, the tools and the plugins apply theirs at once, as their `reload` used to: an engine removed or turned off is stopped, a plugin turned off is stopped, a plugin changed is restarted. The gateway's settings apply at the next start, as before.
- **`current`**: the settings as the models use them, every default applied, durations in milliseconds, `${NAME}` replaced from the environment (`settingsValues` in `config.ts`).
- **Writes**: `setSection(key, value)`, `setEngine(id, entry | null)`, `setPlugin(id, value)`, and `replace(document)` (every setting at once). Each is **checked whole first** by the settings' schemas (so an engine is checked with the rest of `ai`: its id unique, its preset allowed), refused with `422` and the first problem (`api.settings.invalid`, or the caller's own key: `api.engine.settingsInvalid`, `api.plugin.configInvalid`), and only a **new** problem refuses it: a setting already unreadable doesn't block a change to another. A write is **one change**, by who made it ([Database → Who made a change](database.md#who-made-a-change)); one that changes nothing writes nothing. Writes run one at a time.
- **By path** (built 2026-12-05 for [setting up by talking](setup-by-talking.md)): `apply([{ path, value }])` sets settings by their paths, as written (`listen.pause`, `plugins.weather.home`, `plugins.mail.enabled`, `ai.engines.llama.enabled`; `null` for the default), all of them **one change**, checked and applied as any write; `preview` says what they would change without writing; `describe()` is every setting from the schema. A path that isn't a setting is `404 api.settings.pathNotFound`. Who may set what is the caller's: the Settings tools refuse what only the owner sets (`meta({ ownerOnly: true })` and their own list).
- **Nothing can stop a start.** Each section, each engine and each plugin is read **on its own**: one that can't be read (a value its schema refuses, a `${NAME}` not set) is logged, listed in `issues` (shown on System → Configuration), and its defaults are used; an engine is left out; a plugin is off. An unknown key is left out with a warning. A plugin the registry doesn't have is ignored with a warning.

## Safe mode

`safeMode: true` in `config.jsonc` starts Jarvis with **every plugin off**: every plugin, whatever its settings say, and no MCP server, neither `tools.mcp` nor the MCP folder. It is for when one stops Jarvis from starting: turn it on, start, fix or turn off the culprit, turn it off again. The Tools screen and System → Configuration say it is on.

## System → Configuration

The page opens the **settings** by default, as one JSON document in the shape of `SettingsSchema`: `{ "ai": { …, "engines": [ … ] }, "listen": { … }, "plugins": { "weather": { … } }, … }`. Only what was set is there. It is the same editor as the config file's: a form drawn from the schemas, and the source, checked by the server as you type. A switch at the top opens the **config file** instead ([Config editor](config-editor.md)).

- **Save** puts the document in place of every setting, in **one change** (so it is undone as one), applied at once. An invalid one changes nothing; unknown keys are dropped, with a warning.
- **Export** downloads the document as `jarvis-settings-<date>.json`: to keep, or to take to another machine.
- **Import** opens such a file into the editor, checked as you type; nothing is saved until **Save**.
- A link from elsewhere (an engine's **Settings**, the Tools screen's) opens the page at its setting: `?focus=ai.engines[1]`. `?source=file` opens the config file.

| Route                                   | Body           | Answer                                                                                            |
| --------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------- |
| `GET /api/v1/system/settings`           |                | `{ document, issues, settings, safeMode }`: as written, what couldn't be read, the form's fields. |
| `POST /api/v1/system/settings/validate` | `{ document }` | `{ issues }`, by the settings' rules. No side effects.                                            |
| `PUT /api/v1/system/settings`           | `{ document }` | `{ issues }` (the warnings): every setting replaced, in one change. `422 api.settings.invalid`.   |

## Adding a setting

1. Add it to its section's schema in `config.ts`, with a default and a `meta({ description })`: the form, the JSON view and its check follow, and Jarvis can read and set it by talking ([Setting up by talking](setup-by-talking.md)). Mark it `meta({ ownerOnly: true })` when it runs a program, opens Jarvis up or loosens its safety: Jarvis then never sets it. A section that needs more than its fields' words to set up gets `meta({ setup })`. A new section is a key of `SettingsSchema`, a key of `SETTING_SECTIONS` (`db/collections.ts`), and a field of `settingsValues`.
2. Read it from what the model is given (`applySettings`), or listen to it in `createModels` with `settings.onChange`. Never read the config file for it.
3. A start-up setting (needed before the database opens) goes in `ConfigFileSchema` instead ([Configuration → Adding a setting](config.md)).

## Later

- **Secrets out of the settings.** `${NAME}` references (an engine's `apiKey`, `ai.gateway.keys`, `accounts.google`) still read `.env`; they move to the [Vault](vault.md), and `.env` keeps only `JARVIS_CONFIG_FILE`.
- **Undo from the screens.** Each change is kept with who made it; the history and undo screens come with [Ledger DB → Changes: undo and redo](ledger-db.md#changes-undo-and-redo).
- **A plugin sees only its own settings**, through the host: [v3: Plugins](v3-plugins.md).
