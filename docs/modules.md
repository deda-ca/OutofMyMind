# Modules

> **Status: built (2026-12-03).** The host, 🌐 Web moved onto it, 🧭 [Browser](browser.md), the first new module, 🌤️ [Weather](weather.md), 📧 [Mail](mail.md), 📅 [Calendar](calendar.md), 📇 [Contacts](contacts.md) and ✈️ [Telegram](telegram.md) (moved out of the core 2026-12-04, with notification channels on the host). Where this is going: [v3: Plugins](v3-plugins.md).

A **module** is a feature that lives in a folder of its own, imports nothing of the server, and is turned on or off with its switch on Assistant → Tools (kept in its settings, [Settings](settings.md)). It runs **in Jarvis's process**, like the built-in tools: it declares its tools' effects in code, can ask the model, and keeps its data in Jarvis's database. That is what sets it apart from a **plugin**, an MCP server in a process of its own, which is for other people's code ([Tools → Plugins](tools.md#plugins)).

|              | Built-in tools           | Module                                    | Plugin                                           |
| ------------ | ------------------------ | ----------------------------------------- | ------------------------------------------------ |
| Where        | `apps/server/src/tools/` | `modules/<id>/`, a workspace of its own   | `<dataDir>/system/plugins/<id>/`, or `tools.mcp` |
| Imports      | the server               | `@jarvis/module` only                     | nothing of Jarvis                                |
| Runs         | in Jarvis                | in Jarvis                                 | its own process                                  |
| Effects      | declared in code         | declared in code                          | hints, which you can change                      |
| On or off    | always there             | its card's switch: `modules.<id>.enabled` | its folder, or the config entry                  |
| Its packages | the server's             | its own `package.json`                    | its own                                          |

## The pieces

```
apps/module/              @jarvis/module: the contract, what a module sees of Jarvis
  src/tool.ts               defineTool, ToolFailure, BuiltInProvider, ModuleProvider, the ToolProvider interface
  src/module.ts             defineModule, ModuleDefinition, ModuleHost, ModuleStore, ModuleLogger
  src/notification.ts       NotificationChannel, ChannelHandlers, ChannelUnavailable, Notification: a way to reach the owner (docs/notifications.md)
  src/untrusted.ts          wrapUntrusted, wrapWeb, WEB_LABEL (docs/web.md, Untrusted text): web pages, emails, events
  src/address.ts            isPrivateAddress, isLocalName: what the Web and the browser refuse to reach
  src/vault.ts              ModuleVault, ModuleVaultAccess, VaultAccount, VaultFailure, the account hooks: the Vault's accounts a module is lent (docs/vault.md)
  src/when.ts               what was said about a time, to a time and back: @jarvis/shared's when.ts, as Schedules reads it (docs/schedules.md)
modules/web/              @jarvis/module-web: the first module
modules/browser/          @jarvis/module-browser: Jarvis's own Chromium (docs/browser.md)
modules/weather/          @jarvis/module-weather: the weather, from Open-Meteo (docs/weather.md)
modules/mail/             @jarvis/module-mail: your email accounts over IMAP and SMTP, new mail watched (docs/mail.md)
modules/calendar/         @jarvis/module-calendar: your calendars over CalDAV, with reminders (docs/calendar.md)
modules/contacts/         @jarvis/module-contacts: your address books over CardDAV (docs/contacts.md)
modules/telegram/         @jarvis/module-telegram: your own Telegram bot, to talk to Jarvis and get notifications (docs/telegram.md)
  index.ts                  its definition (light: the rest is imported when it is on)
  src/                      its code
  i18n/en.ts                its text
  tests/                    its tests, run with the rest by npm test
apps/server/src/modules/  the host
  registry.ts               the modules this Jarvis has
  index.ts                  Modules: starts, reloads and stops them; the `modules` config section
```

The tool contract (`defineTool`, `ToolProvider`, …) moved from the server into `@jarvis/module`, so the built-in tools and the modules share one definition; `apps/server/src/tools/tool.ts` re-exports it.

## A module

```ts
// modules/web/index.ts
export default defineModule({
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

- **`id`** is a slug. It names the config section (`modules.web`), the provider and its tools (`web__search`), the text (`module.web.…`) and the data (its records in `modules.value`). No plugin can take it.
- **`index.ts` stays light**: the definition and its settings schema. `create` imports the rest, so a module that is off loads nothing of its code or its packages.
- **`create`** returns `{ provider, channels?, stop?, beforeBackup?, reload? }`: a `ModuleProvider` (a built-in provider whose `source` is `module`), what to do at shutdown, and what to write before each backup (the browser's sign-ins). A module that throws in `create` is logged and left out; the others start.
- **`accounts`**, returned from `create` beside the provider, for a module that uses the [Vault](vault.md)'s accounts: `try(account, secrets, signal)` signs in to the account's servers before it is saved and says what it found (`AccountCheck`s, i18n keys with params; Mail counts the inbox, Calendar lists the calendars, nothing changed); `choices(account)` and `choose(account, values)`, the module's own choices for one account (Mail's watch; Calendar's calendars and remind), shown on the account's page and kept in the module's store by the account's id.
- **`channels`**, returned from `create` beside the provider: its [notification channels](#its-channels).
- **`reload()`**, returned from `create` beside the provider: its settings changed, and `host.settings()` gives the new ones now. For a module that keeps something running from its settings (Mail watches the accounts with `watch` on); the others just read `settings()` on each use.
- **`signInPage(url)`**, returned from `create` beside the provider: opens a page for the owner to sign in on (the Browser's Sign in window, with Jarvis's own profile), or null when it can't (no screen). The host uses the first module offering it to open Google's consent page ([Sign in with Google](accounts.md)).
- **`vault`**: what it uses of the [Vault](vault.md#what-the-browser-and-the-modules-get), `{ uses, scopes? }`: the uses whose accounts it may list and sign in to (`['mail']`), and the Google scopes it may ask a token for. Without it, `host.vault` refuses everything and the Vault's events don't reach it. Declare only what the module uses: Mail `{ uses: ['mail'], scopes: ['mail'] }`.
- **`secrets`**: its own secrets, `[{ name, label, hint? }]` (Telegram's `bot-token`): typed on its card on the Tools screen, kept in the Vault, read with `host.secrets` ([Vault → A module's secrets](vault.md#a-modules-secrets)). Declaring one also lets it hear the Vault's events.
- **`backupExclude`**: what in its data folder the backups leave out (`['chromium', 'profile']`, from `system/modules/<id>/`), on the definition so the `npm run backup` command knows it too.

## The host

What Jarvis gives a module, and all it gets. Built only from what the modules use: add to it when a module needs more.

| `host.`                            | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `logger`                           | A child of Jarvis's log, with the module's name as its `module` (that name is in `LOG_MODULES`, `apps/shared`, for the log viewer).                                                                                                                                                                                                                                                                                                                                                                                               |
| `settings()`                       | Its settings, checked by its schema, without `enabled`. Read on each use: a change reaches a running module.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `store`                            | Its own data: `get(key)` and `set(key, value)`, JSON, kept in the database's `modules.value`, by module id and key. A copy each way; a set that changes nothing writes nothing. The module checks what it reads with its own schema.                                                                                                                                                                                                                                                                                              |
| `ask(model, system, user, signal)` | Asks a model once, without tools, and returns the text. The model replying is in each tool call's `context.model`.                                                                                                                                                                                                                                                                                                                                                                                                                |
| `model()`                          | The model for work no reply waits on (Mail's triage of new mail): the one a scheduled task with no agent uses, the default agent's model, else `ai.defaultModel`; null when none is set up. Asked each time.                                                                                                                                                                                                                                                                                                                      |
| `dataDir`                          | Its own folder, `<dataDir>/system/modules/<id>/`, made before `create`; a module's data always goes there ([The data folder](config.md#the-data-folder)). Backed up, but for `backupExclude`.                                                                                                                                                                                                                                                                                                                                     |
| `notify(text, title?)`             | A notification to the owner (the screens, the phones, the modules' channels), as `notify__send` sends. The browser's handoff.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `publish(name, data?)`             | Tells the open Jarvis screens something: a `module` event (`{ module, name, data }`). The browser's `handoff`, which opens its panel.                                                                                                                                                                                                                                                                                                                                                                                             |
| `changed()`                        | Its state changed: the Tools screens load the list again (a `tool` event), to show a download's progress or the browser opened.                                                                                                                                                                                                                                                                                                                                                                                                   |
| `vault`                            | The [Vault](vault.md#what-the-browser-and-the-modules-get)'s accounts, scoped to the definition's `vault`: `accounts(use)` (a declared use; no secret), `locked()`, `password(id, host)` (an account of a declared use, only for one of its servers' hosts), `token(id, scope, { fresh? })` (an account signed in with Google, a declared scope). A failure is a `VaultFailure` (a `ToolFailure`; `locked`, `notFound`, `badHost`, `scope`, `reconnect`, `notSetUp`, `unreachable`, `notAllowed`) in words the model can pass on. |
| `secrets`                          | Its own secrets, the ones its definition declares: `get(name)` (null when not typed yet), `set(name, value)`. A `VaultFailure` `notAllowed` for another name, `locked` while the Vault is.                                                                                                                                                                                                                                                                                                                                        |
| `events.on(name, listener)`        | The host's events, the start of a general bus: `vault.unlocked`, `vault.locked`, `vault.changed` (an account added, changed or deleted, any use; a module's secret typed or removed), only for a module that declares `vault` or `secrets`. Returns what stops listening; a module that stops is unsubscribed by itself.                                                                                                                                                                                                          |
| `saveSettings(change)`             | Saves some of its settings (its record, the rest kept; checked by its schema), for a setting its card sets: Telegram's voice replies. `422 api.module.configInvalid` when invalid.                                                                                                                                                                                                                                                                                                                                                |
| `channels`, from `create`          | A way to reach the owner: its notification channels, sent on with the screens and the phones while it runs ([Its channels](#its-channels)). Telegram.                                                                                                                                                                                                                                                                                                                                                                             |
| `messengers`, from `create`        | A way the owner writes to Jarvis: its `Messenger`s, whose messages Jarvis answers there while it runs ([Its messengers](#its-messengers)). Telegram.                                                                                                                                                                                                                                                                                                                                                                              |

A module may keep **secrets of its own** (Telegram's bot token): `secrets` on its definition, typed by the owner on its card on the Tools screen, kept in the Vault, read with `host.secrets.get(name)` ([Vault → A module's secrets](vault.md#a-modules-secrets)).

Its provider may also offer **actions**, buttons on its card on the Tools screen: `actions()` lists them now (an id and an i18n key), `act(id)` does one (`POST /assistant/tool/provider/:id/action/:action`). The browser's Open and Close, Mail's Check now.

## Its channels

A module that reaches the owner somewhere (Telegram) returns **`channels`** from `create`: `NotificationChannel`s (`@jarvis/module`, the interface the screens and the phones have: `start(handlers)`, `stop()`, `view()`, `send(notification, sendNo)`, `ended(notification)`). The host adds each to the notifications as the module starts, and takes it away as it stops or is turned off; the notifications start and stop it, and send on it with the others. A module whose settings change keeps its channels and changes them itself (`reload`: Telegram's new bot). Its provider may have no tools: Telegram's is only its card on the Tools screen.

## Its messengers

A module the owner writes to Jarvis through (Telegram) returns **`messengers`** from `create`: `Messenger`s (`@jarvis/module`, `apps/module/src/messenger.ts`: `start(handlers)`, `stop()`, `send(chat, markdown)`, `sendVoice`, `typing`, `ask`, `settled`). The host adds each to the core's `MessengerModel` as the module starts and takes it away as it stops; the model starts and stops it, and answers the messages it hands over in the last conversation opened. The module only moves messages and says who the owner is; the reply, the queue, the commands and asking first are the core's ([Messengers](messengers.md)).

## Its socket

A module that returns `socket(socket)` from `create` takes WebSockets from the Jarvis screens at **`/api/v1/module/<id>/socket`**: signed in only (the token in the protocol list, as dictation's: `['jarvis', 'bearer.<jwt>']`), messages of 64 KB at most. It sees a `ModuleSocket` (`send`, `close`, `onMessage`, `onClose`, `buffered`), never `ws`. A module that is off, or takes none, is a `404`. The browser's panel is the first.

## Its screen

A module's screen is a menu item with `module: '<id>'` in `apps/client/src/pages/sections.ts`, shown only while the module is on (`GET /api/v1/module`: `{ modules }`, the ids running, read when the app opens and on each `tool` event; `apps/client/src/modules.ts`). Its page in `router.ts` is a small client page that renders the **module's own Vue component**, exported by its package (`@jarvis/module-browser/client`): the component imports nothing of the client, and gets what it needs as props (the client's `t` for its `module.<id>.…` keys, a function opening its socket). Vue is the package's optional peer dependency; the server never loads the component.

Not yet: a cache folder, routes of its own, loading a module's screen without building the client again (v3). Added when a module uses them.

## Settings

`modules.<id>` in the settings ([Settings](settings.md)): the module's own settings and `enabled`, one `settings.module` record per module. They are checked by the module's schema with `enabled` added, so System → Configuration knows them like any other section. **Applied on save**: a module turned on is started, one turned off is stopped, and a running one reads its new settings. A module whose settings can't be read at start is off, and System → Configuration says why; with `safeMode` in the config file, every module is off ([Settings → Safe mode](settings.md#safe-mode)).

**On or off on the screen** (built 2026-12-04): nobody has to edit anything to turn a module on. Every module has a card on Assistant → Tools, on or off, and the card's switch is the module: `PUT /api/v1/module/:id` `{ enabled }` sets `enabled` in its settings record (its other settings kept) and applies it at once. `404 api.module.notFound` for an id the registry doesn't have; `422 api.module.configInvalid` when its settings would be invalid. A module that needs setting up (Telegram's bot token, Mail's account) just starts, and its card says what is missing. A module's start, reload and stop run one at a time, so two changes close together never start a module twice.

```jsonc
"modules": {
    "web": {
        "enabled": true,
        "providers": [{ "id": "tavily", "apiKey": "${TAVILY_API_KEY}" }],
        "duckduckgo": true
    }
}
```

## Its text

A module's English text is its own file, `i18n/en.ts`, exported by its package as `@jarvis/module-<id>/i18n`. The client's catalog (`apps/client/src/i18n/en.ts`) puts it under `module.<id>`, so its keys are type-checked like the rest. A notice from the Web uses `module.web.searchRefused`.

## The Tools screen

Every module has a card with a **Module** badge, on or off. One that is **off** shows its icon, name and description from its definition, **Off**, and no tools; one that is on but didn't start says **Didn't start** and why. The card's switch turns **the module itself** on or off (above). It has no separate provider switch: the database's provider switch (`PUT /assistant/tool/provider/:id`, still the plugins' and the built-in groups') is refused for a module (`400 api.tool.moduleProvider`), not read for one, and cleared when its switch is used. One switch that means one thing: a module that is on offers its tools, each while its own switch is on; to keep it running without its tools, turn the tools off with **All off**. A running module behaves as a built-in provider: its tools start on, their effects can't be changed, the built-in agent gets them, and the taint rule counts it as built in (only its `external` tools taint a reply).

## Deploying

`scripts/deploy.sh` stages Jarvis's own packages next to the server (`shared/`, `module/`, `ledger-db/`, `ledger-viewer/`, `modules/<id>/`: each one's `package.json`, `index.ts`, `src/` and `i18n/`, and the ledger viewer's `server/`, `api/` and default mask) and links them as `file:` dependencies, with every other dependency pinned to the version the tests ran on. A new module is added to `LOCAL_PACKAGES` in `scripts/deploy/deploy.ts`.

## Adding a module

1. `modules/<id>/` with `package.json` (`@jarvis/module-<id>`, its dependencies, `@jarvis/module: "*"`), `tsconfig.json` (as the Web's), `index.ts` (`defineModule`), `src/`, `tests/`.
2. Its provider extends `ModuleProvider`; its tools use `defineTool` with their effects, and `ask` for what the owner allows first ([Tools → Asking before acting](tools.md#asking-before-acting)).
3. Its text in `i18n/en.ts`, exported as `./i18n`; added under `module` in the client's catalog.
4. Its log name in `LOG_MODULES`.
5. The server's dependencies get `@jarvis/module-<id>`; `apps/server/src/modules/registry.ts` lists it.
6. `LOCAL_PACKAGES` in the deploy script.
7. `npm install`, then `npm run config-example`; `npm run typecheck`, `npm test`, `npm run build`.
8. A doc, `docs/<id>.md`.

## Not yet (v3)

Installing or removing a module's packages on their own, loading its client code without building the client again, modules depending on each other, versions, and the log names and text registered at run time instead of listed. See [v3](v3-plugins.md).
