# v3: Plugins

> **Status: plan, for review (2026-12-04).** Nothing on this page is built yet, except what [Plugins](plugins.md) already has, Telegram with notification channels on the host (built 2026-12-04, step 3 below), the untrusted MCP text of step 2 (built 2026-12-04), and the rename of step 1 (done 2026-12-05, but for the MCP merge). It turns the v2 notes into a plan: the principle, the rename, what becomes a plugin, what the host must grow, how plugins are added, and the order of the work. The v2 notes it came from are kept at the end.

## The principle: the core is data, plugins reach the outside

Jarvis has two parts.

- **The core** is Jarvis's own data and the reasoning over it: conversations, memory, to-dos, schedules, the workspace, skills, agents, people and transcripts, notifications, the vault, hands-free listening, backups. It works on what is already in the data folder, or what the owner's own screens and devices send it. It needs nothing outside the machine.
- **Plugins** are everything that reaches the outside: the web, a browser, email, calendars, contacts, the weather, a Telegram bot, a phone, a cloud model, programs on the machine. A plugin is how Jarvis gets a new way in or out.

So a plugin is _the only external thing_. Turning every plugin off leaves a Jarvis that still talks, remembers, schedules and keeps its data, all on the one machine; each plugin turned on is one more door, chosen by the owner, that can be seen and closed.

The rule decides where a feature goes: **does it reach outside Jarvis's own data?** If not, it is core. If it does, the part that reaches out is a plugin, and the part that keeps data stays core when the rest of Jarvis needs it (notifications are core; the Telegram channel that carries them is a plugin).

The existing plugins already fit it: all seven (Web, Browser, Weather, Mail, Calendar, Contacts, and Telegram since 2026-12-04) reach the outside, and none of the core does.

## One word, two kinds

Until 2026-12-05 "module" meant an in-process feature package, and "plugin" an MCP server. Now **plugin** is the in-process package and **MCP server** is an MCP server ([The rename](#the-rename)); v3 uses one word, **plugin**, for both, because that is what people expect a thing that adds abilities to be called. The difference is how it runs, and so how far it is trusted:

|            | **Native plugin** (today's plugins)                                 | **MCP plugin** (today's MCP servers)     |
| ---------- | ------------------------------------------------------------------- | ---------------------------------------- |
| Whose code | Jarvis's own, or the owner's                                        | anyone's                                 |
| Runs       | in Jarvis's process                                                 | a process of its own, over a pipe        |
| Imports    | `@jarvis/plugin` only                                               | nothing of Jarvis                        |
| Can        | ask the model, use the Vault, keep data, have a screen and settings | offer tools                              |
| Effects    | declared in code, fixed                                             | hints, which the owner can change        |
| Its tools  | start on                                                            | start off                                |
| Added by   | shipped with Jarvis (later: a catalog the owner trusts)             | the **Add plugin** screen, or its folder |

The owner sees one list of plugins, each with a badge for its kind. The kind only matters for trust, and the screen says so.

### The rename

Done 2026-12-05, but for the MCP merge (the last row), which waits for the Plugins screen. Until then each word has one meaning: built-in tools are **built-in** (`'builtin'`), Jarvis's own packages are **plugins** (`'plugin'`), and the owner's MCP servers are **MCP servers** (`'mcp'`).

| Before                                                                                 | Now                                                                                                                                                                  |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `modules/<id>/`, `@jarvis/module-<id>`                                                 | `plugins/<id>/`, `@jarvis/plugin-<id>`                                                                                                                               |
| `apps/module`, `@jarvis/module`                                                        | `apps/plugin`, `@jarvis/plugin`                                                                                                                                      |
| `defineModule`, `ModuleHost`, `ModuleProvider`, `ModuleInstance`…                      | `definePlugin`, `PluginHost`, `PluginProvider`, `PluginInstance`…                                                                                                    |
| `apps/server/src/modules/`                                                             | `apps/server/src/plugins/`                                                                                                                                           |
| settings `modules.<id>`, records `settings.module`; data `modules.value`               | settings `plugins.<id>` ([Ledger DB](ledger-db.md#settings)), records `settings.plugin`; data `plugin.value`; the owner's moved by a one-off conversion, not by code |
| `ProviderSource` `'module'` (and `'plugin'` for an MCP server)                         | `'plugin'` (and `'mcp'`)                                                                                                                                             |
| `module.<id>.…` text keys, `api.module.*`, `/api/v1/module/…`                          | `plugin.<id>.…`, `api.plugin.*`, `/api/v1/plugin/…`                                                                                                                  |
| data `system/modules/<id>/`                                                            | `system/plugins/<id>/data/`                                                                                                                                          |
| MCP servers called plugins: `system/plugins/<id>/`, `plugin.json`, `<plugin source>`   | MCP servers: `system/mcp/<id>/`, `mcp.json`, `<mcp source>` ([Tools → MCP servers](tools.md#mcp-servers))                                                            |
| **Later**, the MCP merge: `tools.mcp` entries, `system/mcp/<id>/`, `'plugin' \| 'mcp'` | `plugins.<id>` with `kind: "mcp"`, `system/plugins/<id>/` beside the plugin's `data/`, `'native' \| 'mcp'`                                                           |

After the merge, one folder per plugin, whatever its kind: `system/plugins/<id>/` holds an MCP plugin's code and every plugin's `data/`. Removing a plugin is removing one folder (or keeping its `data/`, an open question below).

The rename was mechanical, with no behaviour change, and its tests pass renamed where they name things. The Vault's own name for a plugin's secret stays `module-<id>-<name>`: the id is sealed with the secret, so it can't change without the passphrase. The owner's data is carried over once, by hand, with the server stopped: `node apps/server/src/cli/convert-plugins.ts --env .data/.env` renames the collections (and their records' `module` field), history kept, the file as it was kept as `db.ledger.pre-plugins`, and moves the MCP servers to `system/mcp/` before the plugins' folders to `system/plugins/<id>/data/`; the script ran on 2026-12-05 and was removed.

## What becomes a plugin

Found by going through every tool provider, channel, engine and model in `apps/server/src`.

### Already plugins (only renamed)

🌐 Web, 🧭 Browser, 🌤️ Weather, 📧 Mail, 📅 Calendar, 📇 Contacts, ✈️ [Telegram](telegram.md) (moved out 2026-12-04), and every MCP server.

### To move out

| Plugin                                                                        | Comes from                                                                                        | What it reaches                                                | Effort | Needs from the host                                                                           |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------- |
| **Telegram** (built 2026-12-04: `plugins/telegram/`, [Telegram](telegram.md)) | `channels/telegram.ts`, `utility/telegram.ts` (out of Notify)                                     | the Telegram Bot API                                           | small  | add a notification channel                                                                    |
| **Google**                                                                    | `accounts/google.ts`, Google's parts of `models/vault.ts`, `vault/discover.ts`                    | Google's sign-in and token endpoints                           | medium | add a sign-in provider to the Vault                                                           |
| **Gateway**                                                                   | `models/gateway.ts`                                                                               | other programs, on a port of its own (6082)                    | medium | read the engines (with their keys: a trust question)                                          |
| **Sound**                                                                     | planned ([Sound](sound.md))                                                                       | PipeWire, ffmpeg                                               | medium | routes of its own; the device a request came from                                             |
| **Scripts**                                                                   | `tools/scripts.ts`, `models/script.ts`, `utility/script-sandbox.ts` and the rest                  | programs on the machine, the network                           | large  | collections, the workspace, the Vault's filter, routes, a screen, a runner Schedules can call |
| **Android**                                                                   | `channels/android.ts`, the APK and version routes, `apps/android`                                 | the phone                                                      | large  | a channel, routes, a device kind, reading schedules                                           |
| **Engine backends**                                                           | the `kind ===` branches of `models/engine.ts`, `utility/anthropic.ts`, `utility/transcription.ts` | llama-server, Basalt, audio.cpp, the Anthropic and OpenAI APIs | large  | add an engine kind                                                                            |

### Stays core, and why

| Stays core                                                                                | Why                                                                                                                                                      |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Memory, To-dos, Schedules, Workspace, Skills, Agents, Attachments, Reading                | Jarvis's own data                                                                                                                                        |
| Conversations, the tool loop, the toolset                                                 | what everything else runs through                                                                                                                        |
| Notifications and the Screen channel                                                      | data; only the channels that leave the machine are plugins                                                                                               |
| Hands-free, Dictation, Voices, People, Transcripts (Scribe)                               | the server never touches a mic or speaker: audio comes from Jarvis's own screens and devices over its socket, and the models that hear it run in-process |
| The Vault, sign-in, devices and their pairing                                             | Jarvis's own secrets and who may talk to it                                                                                                              |
| Backup, Maintenance, System, Debug, the Monitor                                           | Jarvis looking after itself (the Monitor reads its own machine)                                                                                          |
| Calculator, Clock                                                                         | computation, nothing outside                                                                                                                             |
| The engine catalog, `chat`, `speak`, `listen`, and **one plain OpenAI-compatible client** | so Jarvis can still reply with every plugin off; each other kind of engine is a plugin                                                                   |
| The plugin host, the MCP client, the plugins folder                                       | what loads plugins                                                                                                                                       |

## What the host must grow

Today a native plugin gets a logger, its settings, a key-value store, the model, a data folder, notifications, events, the Vault, one socket and actions on the Tools screen ([Plugins → The host](plugins.md#the-host)). In the order the plugins above need it:

1. **Add a notification channel.** `NotificationChannel` and `ChannelHandlers` move into `@jarvis/plugin`; `create` may return `channels`; the notification model takes channels as plugins start and stop. Unlocks Telegram, then Android. **Built 2026-12-04** (in `@jarvis/plugin` until the rename; [Plugins → Its channels](plugins.md#its-channels)).
   **Add a messenger**, its pair: `Messenger` and `MessengerHandlers` in the contract; `create` may return `messengers`; the core's `MessengerModel` takes them as plugins start and stop, and answers what they hand over. Unlocks chatting on Telegram, then WhatsApp. **Built 2026-12-05** ([Plugins → Its messengers](plugins.md#its-messengers), [Messengers](messengers.md)).
2. **Collections of its own**, with schemas, instead of one key-value store: what [Ledger DB](ledger-db.md) gives once Jarvis has moved to it. Scripts alone has about 36 queries today. This is why the Ledger DB migration comes before the large moves.
3. **Routes of its own**: signed in, with a link token, or public and rate-limited, under `/api/v1/plugin/<id>/`. For Sound, Android's APK and pairing, and webhooks.
4. **A sign-in provider for the Vault**: consent URL, exchange, refresh, revoke, scopes per use. Google comes out of the Vault.
5. **Its screen without building the client again**: a plugin's prebuilt component, with Vue shared through an import map, loaded from the plugin's route. Needed for a plugin that doesn't ship with Jarvis. Its text then comes with it, and can't be type-checked against the client's catalog.
6. **Read the engines**, for the Gateway. It hands out engine keys, so it is given only to a plugin that declares it.
7. **Add an engine kind**: list models, chat as a stream, a speech body, live listening, effort fields, a health check, how to start its process, its presets screen. The largest: the kinds are branches all through `models/engine.ts` today.
8. **Use each other**, declared: Mail finding an address through Contacts, a reminder from a to-do.

Each is added when the first plugin needing it moves, never ahead of it.

## Adding plugins

### Today

- **An MCP plugin** can be added by hand: its folder copied into `system/plugins/<id>/` (or an entry in `tools.mcp`), then Reload on the Tools screen. Its tools start off. Nothing downloads it, and no screen adds it.
- **A plugin** can't be added: each is wired in about nine places when Jarvis is built (the registry, the server's and the client's `package.json`, the client's text catalog, `LOG_MODULES`, the menu, the router, the deploy script, the config schema), and the client is built again.

### The plan

**Plugins from other people are MCP plugins.** A **Plugins** screen with **Add plugin**:

1. The owner gives where it comes from: a URL to an archive, a git repository, or an npm package name.
2. Jarvis downloads it into `system/plugins/<id>/`, checks it (a checksum when one is given, its manifest), and installs its packages there, inside its own folder, with their install scripts off ([Installing and removing](#installing-and-removing)).
3. The screen shows what it is: its name, what it says it reaches, its tools and their effects.
4. Its tools start off; the owner turns on the ones they want, and an agent gets only those it lists.
5. Update and Remove on the same screen.

No config editing, no client IDs. This also opens Jarvis to the many MCP servers that already exist.

**Native plugins are Jarvis's own, or the owner's.** They ship with Jarvis and are turned on or off on the same screen. Later they come from **Jarvis's catalog** ([Where plugins come from](#where-plugins-come-from)), installed and applied on restart. Native plugins are not added from anywhere else, because of what they can reach ([Trust](#trust)).

### Where plugins come from

Jarvis's own plugins are hosted on **GitHub**, and the app downloads them from there. Between the two is a **catalog**, so the app never knows where a plugin lives:

- **The catalog** is one JSON file: each plugin's id, name, kind, description, versions, the Jarvis versions each works with, a download URL and a SHA-256. It starts in a GitHub repository of its own; the app knows only the catalog's URL.
- **The downloads are GitHub Releases**: one archive per plugin version, built by the release script. Never a branch, which changes under you; never cloning a repository.
- **Read as plain files**, not through GitHub's API (60 requests an hour without signing in).
- **Signed.** Jarvis ships with a public key and refuses a catalog whose signature doesn't match, and an archive whose SHA-256 differs from the catalog's. A hacked account or a changed release then can't put code into a Jarvis: what makes native plugins from the catalog safe.
- **Asked only when the owner acts**: opening the Plugins screen, or Check for updates. Each request tells GitHub this machine's address and what it looks for, so Jarvis doesn't check on its own.

GitHub is free, keeps every version, and needs no server of ours. If the plugins move to Jarvis's own website later, the catalog moves and its URLs change; the app and the plugins don't.

An MCP plugin from someone else comes from wherever its author keeps it (a URL, a git repository, an npm package), unsigned, and is trusted only as an MCP plugin is.

### Installing and removing

**Jarvis cleans up, not the plugin.** Not every plugin would do it well, so none is asked to. Everything a plugin keeps goes through places the host gives it, all named by its id:

| What it keeps                                       | Where                                                                                                       | Removed by                   |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------- |
| Its code (MCP, or a native plugin from the catalog) | `system/plugins/<id>/`                                                                                      | deleting the folder          |
| Its files                                           | `system/plugins/<id>/data/` (before 2026-12-05 `system/modules/<id>/`)                                      | deleting the folder          |
| Its records                                         | its own collections in [Ledger DB](ledger-db.md), tagged with its id (today `plugin.value` in the database) | purging them, in one call    |
| Its settings                                        | its settings record in [Ledger DB](ledger-db.md#settings) (a `settings.plugin` record, built 2026-12-04)    | purging it, with its records |

So removing a plugin is the host's code, a few lines, and the same for every plugin. A native plugin writes only there (it is Jarvis's own code, and the host gives it no other place); an MCP plugin can write anywhere today, until it is sandboxed to its folder ([Trust](#trust)). This is why **Ledger DB's collections carry their plugin's id** from the start.

**Installing**: download into its folder, check it, install its packages there with their install scripts off (a stranger's script would run before the owner agreed to anything). Its settings are its schema's defaults until changed on its card: nothing is written to a file. A plugin has no install script of its own.

**Three ways to stop using one**, on the Plugins screen:

- **Turn off**: it stops; everything stays (what `enabled` does today). **Built 2026-12-04, ahead of the Plugins screen**, on Assistant → Tools: every plugin has a card, on or off, and its switch writes `plugins.<id>.enabled` and starts or stops it at once ([Plugins → Settings](plugins.md#settings)). The Plugins screen takes the switch over, and it becomes a write of the plugin's settings record ([Ledger DB → Settings](ledger-db.md#settings)).
- **Remove**: its code goes, its data stays; installing it again brings everything back. The default.
- **Remove and delete its data**: a choice of its own, confirmed, saying what goes ("Mail's watch choices and its triage history") and that the backups still hold it.

**What a plugin never deletes**, because it became the owner's: accounts in the Vault (one mail account serves Mail, Calendar and Contacts), files it saved to the workspace, conversations, memories, notifications already sent. A schedule that runs a removed plugin's tool stays, shown as unavailable.

**Later, when a plugin needs it**: an `onRemove` hook, best effort, for what lives outside Jarvis (revoking a Google token, removing a Telegram webhook). Not the plugin's data, which the host removes anyway.

### Versions

A plugin says which Jarvis it works with, and one that doesn't fit isn't started.

**What is versioned is the plugin contract**, not Jarvis. Jarvis's own version (`2.0.0`, raised by `release.sh` from the commits) goes up with every feature, most of which no plugin sees; tying plugins to it would stop them after nearly every update. The contract, `@jarvis/plugin`, has a version of its own, changed by hand, by [semver](https://semver.org):

| It changes when…                               | The contract | Plugins built for the one before |
| ---------------------------------------------- | ------------ | -------------------------------- |
| something a plugin uses is removed or changed  | major        | don't fit                        |
| the host gains something (channels, routes, …) | minor        | still fit                        |
| a fix                                          | patch        | still fit                        |
| Jarvis changes, the contract doesn't           | the same     | still fit                        |

**A plugin declares a range**, npm's: `"jarvis": "^1.3"`, 1.3 or later but not 2. A plugin needing what 1.3 added says so; a Jarvis at 1.2 asks for Jarvis to be updated, one at 2.0 for the plugin.

**One that doesn't fit isn't started, but it stays on.** Its `enabled` isn't touched, so it starts again by itself once it fits. The Plugins screen shows it as **Needs an update** ("Weather 1.4 was built for Jarvis plugins 1.x; this Jarvis has 2.0"), with **Update** when the catalog has a version that fits. Its data stays.

**The catalog lists the range of each plugin version**, so Jarvis installs the newest that fits. Later: before Jarvis itself is updated, the catalog can say which installed plugins won't fit the new one yet.

**Not checked**: the plugins that ship with Jarvis (built and tested with it), and MCP plugins (they use none of the contract; MCP agrees its own protocol version when it connects).

### Trust

A native plugin runs inside Jarvis: it can read `.env`, the database, the files and the network, and nothing stops it. So it has to be trusted like Jarvis itself. Before plugins can be added from anywhere, and worth doing now:

- **Its own settings and data only, through the host.** A plugin's `host.settings()` gives its own section, without `enabled`, and never the rest of the config. Its `host.store` holds only its own keys, and its files go under its own folder. There is no host call that reads another plugin's settings or records, or the core's. With [settings as records](ledger-db.md#settings), the host hands a plugin its own settings record and its own collections, tagged with its id, and nothing else. Changing its own settings goes through the host too: a plugin can't turn another one on or off.
- **The limit**: that is a boundary of the API, not a sandbox. A native plugin runs in Jarvis's process, so code that wants to can open `config.jsonc`, `db.ledger` or `.env` itself. The host's scoping keeps honest plugins in their lane and makes clean removal possible. Only running a plugin in a process of its own (as MCP plugins already are, once they are sandboxed below) keeps out one that isn't honest. So native plugins come only from Jarvis's signed catalog.
- **The Vault, scoped per plugin.** Built (2026-12-04): a plugin declares `vault: { uses, scopes? }` on its definition and its `host.vault` gives only those; anything else is refused (`notAllowed`), and a plugin without it gets nothing ([Vault → What the Browser and the plugins get](vault.md#what-the-browser-and-the-plugins-get)).
- **MCP instructions and results as untrusted text.** Built (2026-12-04): a plugin's results, errors and MCP `instructions` reach the model labelled and wrapped as its text (`<plugin source="…">`), as the Web's pages are; its instructions are no longer the system prompt's own words but a wrapped part after the tools list, and its tool descriptions are cut short with no tag whole ([Tools → What the model sees of a plugin](tools.md#what-the-model-sees-of-an-mcp-server)).
- **A native plugin's `external` checked**, not only declared: a plugin whose tools reach the network should taint a reply even if a tool says it doesn't (for instance, every native plugin's tools are external unless the plugin is one of Jarvis's own).
- **MCP plugins sandboxed**, as Scripts are with `bwrap`: their own folder, the network only when they say they need it. Today they run with the owner's full access.

## Order of the work

1. **The rename** (module → plugin; plugin → MCP server). Mechanical, tests renamed. **Done 2026-12-05**; MCP under the same word (the merge) is left for step 4.
2. **Vault scoping** and **untrusted MCP text** (both built 2026-12-04). Small, and needed before anything is added from outside.
3. **Telegram** as a plugin, with notification channels on the host. Small; proves a plugin can carry a core feature's way out. **Built 2026-12-04**, before the rename: `plugins/telegram/`, config `plugins.telegram` (only `enabled`; its token in the Vault, its chat paired on its card); `notify__send` stays external.
4. **The Plugins screen and Add plugin** for MCP plugins, then their sandbox. Its **Turn off / on** is built already (2026-12-04), on the Tools screen: a plugin's card switch writes `plugins.<id>.enabled` and applies it at once.
5. **Ledger DB migration** (separate, under review), which gives plugins collections, and then **settings as records** ([Ledger DB → Settings](ledger-db.md#settings)): a plugin's on/off and settings left `config.jsonc` (built 2026-12-04), so the host can remove them by id like the rest.
6. **Google**, then **Scripts**, then **Android**: each with what it needs from the host.
7. **Engine backends**, the largest, last.
8. **Jarvis's catalog** on GitHub, signed, and native plugins installed from it; screens loaded without a build.

## Open questions

- Plugins added and removed while Jarvis runs (MCP already can), or on restart (native)?
- Plugins depending on each other: declared how, and what happens when one is off?
- Who holds the catalog's signing key, and how a new key reaches Jarvis if it changes.
- Is the Gateway a plugin, or core infrastructure that the engines need anyway?

## v2 notes this plan came from

### What the host gives a plugin

The 🌐 Web provider was written against one interface, `WebBackend`. It never imported the database, the config, the engines or Express. What that interface held was the first draft of the host: a logger, its settings section, a place for its data, the model, notices on the Tools screen, its own text, its tools with their effects, a cache folder, and its own npm packages. [Plugins](plugins.md) built most of it.

### The Web, as the first case

> Done (2026-12-03): the Web is `plugins/web/` ([Plugins](plugins.md)).

What moved out as a folder, untouched: the provider and its tools (`tools/web.ts`), fetching and reading pages (`utility/web-page.ts`), the search APIs (`utility/web-search/`), its types, tests and doc. What it touched outside that folder was about 160 lines in 16 files, of two kinds:

- **Made for it, but generic**, so they stayed in the host: notices on the Tools screen, the reply's model passed to every tool.
- **Wiring for the Web alone**, which the host now does for every plugin: building its backend, reading its settings again on save, registering its provider, its config section, its data in the database, its text, its log name.

### Building v2 features so they lift out

What the Web did, to keep doing until v3:

- **Everything the feature needs comes in through one backend interface**, built in `models/index.ts`. The feature imports no database, config, engine or Express.
- **Its data goes through a small store interface** of the few queries it uses, not `db` itself.
- **What the host gives is made generic** when a feature first needs it, not special-cased for the feature.
- **Its files sit together**: a provider, its utilities in a folder of their own, its types in one file, its tests beside them.
