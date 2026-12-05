# Plugins

> **Status: built (2026-12-03).** The host, 🌐 Web moved onto it, 🧭 [Browser](browser.md), the first new plugin, 🌤️ [Weather](weather.md), 📧 [Mail](mail.md), 📅 [Calendar](calendar.md), 📇 [Contacts](contacts.md) and ✈️ [Telegram](telegram.md) (moved out of the core 2026-12-04, with notification channels on the host). Engine kinds (2026-12-05): 🪨 [Basalt](basalt.md), the first ([Its engine kind](#its-engine-kind)). Called modules until 2026-12-05 ([v3 → The rename](v3-plugins.md#the-rename)). Where this is going: [v3: Plugins](v3-plugins.md).

A **plugin** is a feature that lives in a folder of its own, imports nothing of the server, and is turned on or off with its switch on Assistant → Tools (kept in its settings, [Settings](settings.md)). It runs **in Jarvis's process**, like the built-in tools: it declares its tools' effects in code, can ask the model, and keeps its data in Jarvis's database. That is what sets it apart from a **plugin**, an MCP server in a process of its own, which is for other people's code ([Tools → Plugins](tools.md#mcp-servers)).

|              | Built-in tools           | Plugin                                    | MCP server                                   |
| ------------ | ------------------------ | ----------------------------------------- | -------------------------------------------- |
| Where        | `apps/server/src/tools/` | `plugins/<id>/`, a workspace of its own   | `<dataDir>/system/mcp/<id>/`, or `tools.mcp` |
| Imports      | the server               | `@jarvis/plugin` only                     | nothing of Jarvis                            |
| Runs         | in Jarvis                | in Jarvis                                 | its own process                              |
| Effects      | declared in code         | declared in code                          | hints, which you can change                  |
| On or off    | always there             | its card's switch: `plugins.<id>.enabled` | its folder, or the config entry              |
| Its packages | the server's             | its own `package.json`                    | its own                                      |

## The pieces

```
apps/plugin/              @jarvis/plugin: the contract, what a plugin sees of Jarvis
  src/tool.ts               defineTool, ToolFailure, BuiltInProvider, PluginProvider, the ToolProvider interface
  src/plugin.ts             definePlugin, PluginDefinition, PluginHost, PluginStore, PluginLogger
  src/notification.ts       NotificationChannel, ChannelHandlers, ChannelUnavailable, Notification: a way to reach the owner (docs/notifications.md)
  src/untrusted.ts          wrapUntrusted, wrapWeb, WEB_LABEL (docs/web.md, Untrusted text): web pages, emails, events
  src/address.ts            isPrivateAddress, isLocalName: what the Web and the browser refuse to reach
  src/vault.ts              PluginVault, PluginVaultAccess, VaultAccount, VaultFailure, the account hooks: the Vault's accounts a plugin is lent (docs/vault.md)
  src/when.ts               what was said about a time, to a time and back: @jarvis/shared's when.ts, as Schedules reads it (docs/schedules.md)
  src/engine.ts             EngineKindDefinition, EngineModelsDefinition: an engine kind a plugin brings, and how its models become its file (docs/engine-plugins.md)
plugins/web/              @jarvis/plugin-web: the first plugin
plugins/browser/          @jarvis/plugin-browser: Jarvis's own Chromium (docs/browser.md)
plugins/weather/          @jarvis/plugin-weather: the weather, from Open-Meteo (docs/weather.md)
plugins/mail/             @jarvis/plugin-mail: your email accounts over IMAP and SMTP, new mail watched (docs/mail.md)
plugins/calendar/         @jarvis/plugin-calendar: your calendars over CalDAV, with reminders (docs/calendar.md)
plugins/contacts/         @jarvis/plugin-contacts: your address books over CardDAV (docs/contacts.md)
plugins/telegram/         @jarvis/plugin-telegram: your own Telegram bot, to talk to Jarvis and get notifications (docs/telegram.md)
plugins/basalt/           @jarvis/plugin-basalt: the Basalt engine kind, its models written as Basalt's JSON (docs/basalt.md)
  index.ts                  its definition (light: the rest is imported when it is on)
  src/                      its code
  i18n/en.ts                its text
  tests/                    its tests, run with the rest by npm test
apps/server/src/plugins/  the host
  registry.ts               the plugins this Jarvis has
  index.ts                  Plugins: starts, reloads and stops them; the `plugins` config section
```

The tool contract (`defineTool`, `ToolProvider`, …) moved from the server into `@jarvis/plugin`, so the built-in tools and the plugins share one definition; `apps/server/src/tools/tool.ts` re-exports it.

## A plugin

```ts
// plugins/web/index.ts
export default definePlugin({
    id: 'web',
    name: 'Web',
    icon: '🌐',
    description: '…',
    enabledByDefault: true,
    settings: WebSettingsSchema, // zod, every field with a default
    async create(host) {
        const { WebProvider } = await import('./src/provider.ts');
        return { provider: new WebProvider({ logger: host.logger, settings: host.settings, ask: host.ask, usage: usageStore(host.store) }) };
    }
});
```

- **`id`** is a slug. It names the config section (`plugins.web`), the provider and its tools (`web__search`), the text (`plugin.web.…`) and the data (its records in `plugin.value`). No MCP server can take it.
- **`index.ts` stays light**: the definition and its settings schema. `create` imports the rest, so a plugin that is off loads nothing of its code or its packages.
- **`create`** returns `{ provider, channels?, stop?, beforeBackup?, reload? }`: a `PluginProvider` (a built-in provider whose `source` is `plugin`), what to do at shutdown, and what to write before each backup (the browser's sign-ins). A plugin that throws in `create` is logged and left out; the others start.
- **`accounts`**, returned from `create` beside the provider, for a plugin that uses the [Vault](vault.md)'s accounts: `try(account, secrets, signal)` signs in to the account's servers before it is saved and says what it found (`AccountCheck`s, i18n keys with params; Mail counts the inbox, Calendar lists the calendars, nothing changed); `choices(account)` and `choose(account, values)`, the plugin's own choices for one account (Mail's watch; Calendar's calendars and remind), shown on the account's page and kept in the plugin's store by the account's id.
- **`channels`**, returned from `create` beside the provider: its [notification channels](#its-channels).
- **`reload()`**, returned from `create` beside the provider: its settings changed, and `host.settings()` gives the new ones now. For a plugin that keeps something running from its settings (Mail watches the accounts with `watch` on); the others just read `settings()` on each use.
- **`signInPage(url)`**, returned from `create` beside the provider: opens a page for the owner to sign in on (the Browser's Sign in window, with Jarvis's own profile), or null when it can't (no screen). The host uses the first plugin offering it to open Google's consent page ([Sign in with Google](accounts.md)).
- **`vault`**: what it uses of the [Vault](vault.md#what-the-browser-and-the-plugins-get), `{ uses, scopes? }`: the uses whose accounts it may list and sign in to (`['mail']`), and the Google scopes it may ask a token for. Without it, `host.vault` refuses everything and the Vault's events don't reach it. Declare only what the plugin uses: Mail `{ uses: ['mail'], scopes: ['mail'] }`.
- **`secrets`**: its own secrets, `[{ name, label, hint? }]` (Telegram's `bot-token`): typed on its card on the Tools screen, kept in the Vault, read with `host.secrets` ([Vault → A plugin's secrets](vault.md#a-plugins-secrets)). Declaring one also lets it hear the Vault's events.
- **`setup`**: how it is set up, for the model, in a few lines of English (what to ask, in what order, how to see it works): read by `settings__read` ([Setting up by talking](setup-by-talking.md#setup-notes)). Optional: its settings' descriptions are often enough. A setting only the owner may set is marked `meta({ ownerOnly: true })` in its schema (the Web's search keys).
- **`card`**: the settings shown on its card on the Tools screen, to set there without System → Configuration, `[{ key, label, hint? }]` (Weather's `home` and `units`): each a top-level key of its `settings`, drawn as a text box (its schema's example as the placeholder) or a choice (an enum's values), saved one at a time with `PUT /api/v1/plugin/:id/setting/:key { value }`, checked by its schema (`422 api.plugin.configInvalid`), applied at once. A key not in `card` is refused (`404 api.plugin.settingNotFound`).
- **`engine`**: an [engine kind](#its-engine-kind) it brings, on the definition because the settings check an engine's kind before any plugin starts.
- **`backupExclude`**: what in its data folder the backups leave out (`['chromium', 'profile']`, from `system/plugins/<id>/data/`), on the definition so the `npm run backup` command knows it too.

## The host

What Jarvis gives a plugin, and all it gets. Built only from what the plugins use: add to it when a plugin needs more.

| `host.`                            | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `logger`                           | A child of Jarvis's log, with the plugin's name as its `module` (that name is in `LOG_MODULES`, `apps/shared`, for the log viewer).                                                                                                                                                                                                                                                                                                                                                                                               |
| `settings()`                       | Its settings, checked by its schema, without `enabled`. Read on each use: a change reaches a running plugin.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `store`                            | Its own data: `get(key)` and `set(key, value)`, JSON, kept in the database's `plugin.value`, by plugin id and key. A copy each way; a set that changes nothing writes nothing. The plugin checks what it reads with its own schema.                                                                                                                                                                                                                                                                                               |
| `ask(model, system, user, signal)` | Asks a model once, without tools, and returns the text. The model replying is in each tool call's `context.model`.                                                                                                                                                                                                                                                                                                                                                                                                                |
| `model()`                          | The model for work no reply waits on (Mail's triage of new mail): the one a scheduled task with no agent uses, the default agent's model, else `ai.defaultModel`; null when none is set up. Asked each time.                                                                                                                                                                                                                                                                                                                      |
| `dataDir`                          | Its own folder, `<dataDir>/system/plugins/<id>/data/`, made before `create`; a plugin's data always goes there ([The data folder](config.md#the-data-folder)). Backed up, but for `backupExclude`.                                                                                                                                                                                                                                                                                                                                |
| `notify(text, title?)`             | A notification to the owner (the screens, the phones, the plugins' channels), as `notify__send` sends. The browser's handoff.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `publish(name, data?)`             | Tells the open Jarvis screens something: a `plugin` event (`{ plugin, name, data }`). The browser's `handoff`, which opens its panel.                                                                                                                                                                                                                                                                                                                                                                                             |
| `changed()`                        | Its state changed: the Tools screens load the list again (a `tool` event), to show a download's progress or the browser opened.                                                                                                                                                                                                                                                                                                                                                                                                   |
| `vault`                            | The [Vault](vault.md#what-the-browser-and-the-plugins-get)'s accounts, scoped to the definition's `vault`: `accounts(use)` (a declared use; no secret), `locked()`, `password(id, host)` (an account of a declared use, only for one of its servers' hosts), `token(id, scope, { fresh? })` (an account signed in with Google, a declared scope). A failure is a `VaultFailure` (a `ToolFailure`; `locked`, `notFound`, `badHost`, `scope`, `reconnect`, `notSetUp`, `unreachable`, `notAllowed`) in words the model can pass on. |
| `secrets`                          | Its own secrets, the ones its definition declares: `get(name)` (null when not typed yet), `set(name, value)`. A `VaultFailure` `notAllowed` for another name, `locked` while the Vault is.                                                                                                                                                                                                                                                                                                                                        |
| `events.on(name, listener)`        | The host's events, the start of a general bus: `vault.unlocked`, `vault.locked`, `vault.changed` (an account added, changed or deleted, any use; a plugin's secret typed or removed), only for a plugin that declares `vault` or `secrets`. Returns what stops listening; a plugin that stops is unsubscribed by itself.                                                                                                                                                                                                          |
| `saveSettings(change)`             | Saves some of its settings (its record, the rest kept; checked by its schema), for a setting its card sets: Telegram's voice replies. `422 api.plugin.configInvalid` when invalid.                                                                                                                                                                                                                                                                                                                                                |
| `channels`, from `create`          | A way to reach the owner: its notification channels, sent on with the screens and the phones while it runs ([Its channels](#its-channels)). Telegram.                                                                                                                                                                                                                                                                                                                                                                             |
| `messengers`, from `create`        | A way the owner writes to Jarvis: its `Messenger`s, whose messages Jarvis answers there while it runs ([Its messengers](#its-messengers)). Telegram.                                                                                                                                                                                                                                                                                                                                                                              |

A plugin may keep **secrets of its own** (Telegram's bot token): `secrets` on its definition, typed by the owner on its card on the Tools screen, kept in the Vault, read with `host.secrets.get(name)` ([Vault → A plugin's secrets](vault.md#a-plugins-secrets)).

Its provider may also offer **actions**, buttons on its card on the Tools screen: `actions()` lists them now (an id and an i18n key), `act(id)` does one (`POST /assistant/tool/provider/:id/action/:action`). The browser's Open and Close, Mail's Check now.

## Its channels

A plugin that reaches the owner somewhere (Telegram) returns **`channels`** from `create`: `NotificationChannel`s (`@jarvis/plugin`, the interface the screens and the phones have: `start(handlers)`, `stop()`, `view()`, `send(notification, sendNo)`, `ended(notification)`). The host adds each to the notifications as the plugin starts, and takes it away as it stops or is turned off; the notifications start and stop it, and send on it with the others. A plugin whose settings change keeps its channels and changes them itself (`reload`: Telegram's new bot). Its provider may have no tools: Telegram's is only its card on the Tools screen.

## Its messengers

A plugin the owner writes to Jarvis through (Telegram) returns **`messengers`** from `create`: `Messenger`s (`@jarvis/plugin`, `apps/plugin/src/messenger.ts`: `start(handlers)`, `stop()`, `send(chat, markdown)`, `sendVoice`, `typing`, `ask`, `settled`). The host adds each to the core's `MessengerModel` as the plugin starts and takes it away as it stops; the model starts and stops it, and answers the messages it hands over in the last conversation opened. The plugin only moves messages and says who the owner is; the reply, the queue, the commands and asking first are the core's ([Messengers](messengers.md)).

## Its socket

A plugin that returns `socket(socket)` from `create` takes WebSockets from the Jarvis screens at **`/api/v1/plugin/<id>/socket`**: signed in only (the token in the protocol list, as dictation's: `['jarvis', 'bearer.<jwt>']`), messages of 64 KB at most. It sees a `PluginSocket` (`send`, `close`, `onMessage`, `onClose`, `buffered`), never `ws`. A plugin that is off, or takes none, is a `404`. The browser's panel is the first.

## Its screen

A plugin's screen is a menu item with `plugin: '<id>'` in `apps/client/src/pages/sections.ts`, shown only while the plugin is on (`GET /api/v1/plugin`: `{ plugins }`, the ids running, read when the app opens and on each `tool` event; `apps/client/src/plugins.ts`). Its page in `router.ts` is a small client page that renders the **plugin's own Vue component**, exported by its package (`@jarvis/plugin-browser/client`): the component imports nothing of the client, and gets what it needs as props (the client's `t` for its `plugin.<id>.…` keys, a function opening its socket). Vue is the package's optional peer dependency; the server never loads the component.

Not yet: a cache folder, routes of its own, loading a plugin's screen without building the client again (v3). Added when a plugin uses them.

## Its engine kind

A plugin may bring **one engine kind** ([Engine plugins](engine-plugins.md)): `engine` on its definition, an `EngineKindDefinition` from `@jarvis/plugin`. The kind is then known to the settings (an engine of `kind: "<its kind>"` is read), offered on Add engine while the plugin is on, and run, listed and talked to like the core's. It is plain data and a few small functions, read before the plugin starts, so it imports nothing heavy:

```ts
engine: {
    kind: 'basalt', // a slug no other kind has
    apis: ['openai', 'anthropic'], // the dialects it serves
    task: 'chat', // what its models are for, unless the engine says
    healthPath: '/health', // what answers 200 once it is up
    preset: { url: 'http://127.0.0.1:5554', args: ['--port', '5554'] }, // what Add engine fills in
    models: BASALT_MODELS // optional: its models set up on AI → Engines
}
```

**`models`** (`EngineModelsDefinition`) lets its models be set up on AI → Engines → **Models**, in the dialog llama.cpp's use: the core keeps them (records, with undo), checks them, makes their paths absolute, writes the file and passes it to the engine; the plugin says only how the file is written and read:

- `extension` and `file(models)`: the file, from the models and settings that are On, every path absolute. Pure.
- `args(file)`: the arguments that make the engine read it (`['--config', file]`), after the engine's own.
- `fileKeys`: the settings that are files, made absolute like the model file. `aliases`: `'one'` or `'many'` per model.
- Optional: `served(model)` (the id the engine serves a model by, if not its name), `check(models)` (more rules, in words, refused on save), `effective(text)` (what of the file the engine reads, for **Restart to apply**), `import(text, file)` (reads the engine's own file for **Import**).

The dialog's words are the core's (`ai.models.*`); a word of the kind's own goes in the plugin's `i18n/en.ts` under the same name (`model: 'Model file (.basalt)'`), and is used for its kind.

While the plugin is off, its kind's engines are kept and listed but held back, as an engine turned off is, and their cards say which plugin to turn on.

## Settings

`plugins.<id>` in the settings ([Settings](settings.md)): the plugin's own settings and `enabled`, one `settings.plugin` record per plugin. They are checked by the plugin's schema with `enabled` added, so System → Configuration knows them like any other section. **Applied on save**: a plugin turned on is started, one turned off is stopped, and a running one reads its new settings. A plugin whose settings can't be read at start is off, and System → Configuration says why; with `safeMode` in the config file, every plugin is off ([Settings → Safe mode](settings.md#safe-mode)).

**On or off on the screen** (built 2026-12-04): nobody has to edit anything to turn a plugin on. Every plugin has a card on Assistant → Tools, on or off, and the card's switch is the plugin: `PUT /api/v1/plugin/:id` `{ enabled }` sets `enabled` in its settings record (its other settings kept) and applies it at once. `404 api.plugin.notFound` for an id the registry doesn't have; `422 api.plugin.configInvalid` when its settings would be invalid. A plugin that needs setting up (Telegram's bot token, Mail's account) just starts, and its card says what is missing. A plugin's start, reload and stop run one at a time, so two changes close together never start a plugin twice.

```jsonc
"plugins": {
    "web": {
        "enabled": true,
        "providers": [{ "id": "tavily", "apiKey": "${TAVILY_API_KEY}" }],
        "duckduckgo": true
    }
}
```

## Its text

A plugin's English text is its own file, `i18n/en.ts`, exported by its package as `@jarvis/plugin-<id>/i18n`. The client's catalog (`apps/client/src/i18n/en.ts`) puts it under `plugin.<id>`, so its keys are type-checked like the rest. A notice from the Web uses `plugin.web.searchRefused`.

## The Tools screen

Every plugin has a card with a **Plugin** badge, on or off. One that is **off** shows its icon, name and description from its definition, **Off**, and no tools; one that is on but didn't start says **Didn't start** and why. The card's switch turns **the plugin itself** on or off (above). It has no separate provider switch: the database's provider switch (`PUT /assistant/tool/provider/:id`, still the plugins' and the built-in groups') is refused for a plugin (`400 api.tool.pluginProvider`), not read for one, and cleared when its switch is used. One switch that means one thing: a plugin that is on offers its tools, each while its own switch is on; to keep it running without its tools, turn the tools off with **All off**. A running plugin behaves as a built-in provider: its tools start on, their effects can't be changed, the built-in agent gets them, and the taint rule counts it as built in (only its `external` tools taint a reply).

## Deploying

`scripts/deploy.sh` stages Jarvis's own packages next to the server (`shared/`, `plugin/`, `ledger-db/`, `ledger-viewer/`, `plugins/<id>/`: each one's `package.json`, `index.ts`, `src/` and `i18n/`, and the ledger viewer's `server/`, `api/` and default mask) and links them as `file:` dependencies, with every other dependency pinned to the version the tests ran on. A new plugin is added to `LOCAL_PACKAGES` in `scripts/deploy/deploy.ts`.

## Adding a plugin

1. `plugins/<id>/` with `package.json` (`@jarvis/plugin-<id>`, its dependencies, `@jarvis/plugin: "*"`), `tsconfig.json` (as the Web's), `index.ts` (`definePlugin`), `src/`, `tests/`.
2. Its provider extends `PluginProvider`; its tools use `defineTool` with their effects, and `ask` for what the owner allows first ([Tools → Asking before acting](tools.md#asking-before-acting)).
3. Its text in `i18n/en.ts`, exported as `./i18n`; added under `plugin` in the client's catalog.
4. Its log name in `LOG_MODULES`.
5. The server's dependencies get `@jarvis/plugin-<id>`; `apps/server/src/plugins/registry.ts` lists it.
6. `LOCAL_PACKAGES` in the deploy script.
7. `npm install`, then `npm run config-example`; `npm run typecheck`, `npm test`, `npm run build`.
8. A doc, `docs/<id>.md`.

## Adding an engine kind

A plugin as above (steps 1 to 8), with:

1. **`engine`** on its definition: `kind`, `apis`, `task`, `healthPath` and `preset`. Its provider can have no tools (Basalt's has none).
2. **Its models**, if they are set up on the screen: an `EngineModelsDefinition` in `src/models.ts`, with `file` and `args`, and `import` when the engine has a config file of its own to read. Test that a real config imported, then written, gives the same file.
3. **Its words** in the models dialog, in its `i18n/en.ts`, named as the `ai.models.*` keys they replace: at least `model` and `modelPlaceholder`, `settingsHint` and `keyPlaceholder` with the engine's own settings, `importFile` and `importPlaceholder` with its config file.
4. The server's text: its `i18n/en.ts` in `TEXT`, `apps/server/src/plugins/text.ts`; and the client's dependencies get `@jarvis/plugin-<id>`.
5. A doc saying what the engine is, how Jarvis starts it, and how its file is written ([Basalt](basalt.md) as the example).

Nothing else in the core or the client changes: the kind, its preset on Add engine, the Models dialog and Import come from the plugin.

## Not yet (v3)

Installing or removing a plugin's packages on their own, loading its client code without building the client again, plugins depending on each other, versions, and the log names and text registered at run time instead of listed. See [v3](v3-plugins.md).
