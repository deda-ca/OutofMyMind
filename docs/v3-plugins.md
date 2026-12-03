# v3: Jarvis as modules you add

> **Status: notes for later (2026-12-03).** Nothing here is built or decided in full. It collects what v2's features show about pulling them out, so v3's design starts from it.

v3 is planned as a **modular Jarvis**: each feature (the web, Memory, Schedules, To-dos, …) a plugin the user adds or leaves out. v2 builds features in place, but behind seams that make them easy to lift out. This page keeps what each one shows.

## Two kinds of plugin

v2 already has plugins: **MCP servers**, each a process of its own, talked to over a pipe ([Tools → Built in, or a plugin](tools.md#built-in-or-a-plugin)). They suit someone else's code: Jarvis only sends them arguments.

Jarvis's own features need a second kind: **in-process modules**, loaded into the server, as the built-in tools are now. MCP can't give them what they need:

- **Asking the model.** `web__fetch` with a `question` has the reply's own model read the page. An MCP server can't call back into Jarvis's engines.
- **Effects declared in code.** A built-in tool says in code that it is `external`, and the taint rule rests on that: once a reply has read the web, Memory's write tools are refused ([Web → Untrusted text](web.md#untrusted-text)). An MCP plugin's effects are hints, and can be changed on the Tools screen.
- **Their own data, settings, screen and text**, kept by Jarvis like the rest.

## What the host gives a module

The 🌐 Web provider was written against one interface, `WebBackend` (`apps/server/src/tools/web.ts`). It never imports the database, the config, the engines or Express. What that interface holds is a first draft of what the host gives every module:

1. **A logger**, a child with the module's name (today a `LOG_MODULES` entry in `apps/shared`).
2. **Its settings section**, checked by the module's own zod schema, and read again when the config is saved (today `tools.web` in `types/tool.ts`).
3. **A place for its data**: records of its own (today `assistant.webSearchUsage` in `JsonDB`, seen by the web code only as `SearchUsageStore`, two functions). With [Ledger DB](ledger-db.md), collections the module declares with their schemas.
4. **The model**: ask a model once, without tools (today `WebBackend.ask`, through `engine.chat`), and the reply's own model in `ToolContext.model`.
5. **Notices on the Tools screen**: an i18n key, its parameters, a level and a since (`ToolNotice`, `ToolProvider.notices()`). Already generic: any provider can use them.
6. **Its own text.** Today all text is in the client's one catalog, `en.ts` (the Web's ten `assistant.tool.search*` keys). A module needs to bring its own keys and English text, still type-checked.
7. **Its tools**, registered, with their effects (today `builtInProviders()` and `BUILTIN_PROVIDER_IDS` in `tools/index.ts`).
8. **The cache folder** ([What lives where](ledger-db.md#what-lives-where)), a folder of its own in it, for what it fetched.
9. **Its npm packages** (the Web's are `@mozilla/readability`, `linkedom`, `undici`), installed with it, not with Jarvis.

Later modules will add to this: routes, a client screen and a menu entry, a place on the bubble, events from other modules.

## The Web, as the first case

> Done: the Web is `modules/web/` ([Modules](modules.md)). What follows is how it was before, and what each piece became.

Built 2026-12-03. What would move out as a folder, untouched:

- `apps/server/src/tools/web.ts` (the provider, its tools and instructions)
- `apps/server/src/utility/web-page.ts` (fetching safely, a page to text)
- `apps/server/src/utility/web-search/` (the search APIs, DuckDuckGo, taking turns)
- `apps/server/src/types/web.ts` (its settings and records)
- its tests, `tests/fixtures/web/`, and [docs/web.md](web.md)

What it touches outside that folder, about 160 lines in 16 files, in two kinds.

**Made for it, but generic**, so they stay in the host and other modules use them:

- Notices on the Tools screen: `ToolNotice`, `notices` on `ToolProviderView` (server types and `apps/api`), how `ToolPage.vue` shows them.
- The reply's model passed to every tool: `ToolContext.model` (`tools/tool.ts`, `toolset.ts`, `models/conversation.ts`).
- `ToolProvider.notices?()`.

**Wiring for the Web alone**, what the host does for every module in v3:

| Where today                  | What                                                                                  | In v3                                         |
| ---------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------- |
| `models/index.ts`            | Builds `WebBackend`: its settings, a logger, the usage store over the database, `ask` | The host builds each module's backend         |
| `models/tool.ts`             | Passes `web` through and reads `tools.web` again on save                              | The host reads each module's settings on save |
| `tools/index.ts`             | `new WebProvider(…)`; `'web'` in `BUILTIN_PROVIDER_IDS`                               | The module registers itself                   |
| `types/tool.ts`, `config.ts` | The `tools.web` section                                                               | The module's schema, given its section        |
| `db/json-db.ts`              | `assistant.webSearchUsage` and its two queries                                        | The module's own collection                   |
| `apps/client/src/i18n/en.ts` | Ten `assistant.tool.search*` texts                                                    | The module's own text                         |
| `apps/shared/index.ts`       | `'Web'` in `LOG_MODULES`                                                              | The host names the module's logger            |

The most woven-in part is the data, a field in `JsonDB`'s schema. The web code only sees two functions, so moving it changes where they point, not the search.

## Building v2 features so they lift out

What the Web did, to keep doing:

- **Everything the feature needs comes in through one backend interface**, built in `models/index.ts`. The feature imports no database, config, engine or Express.
- **Its data goes through a small store interface** of the few queries it uses, not `db` itself.
- **What the host gives is made generic** when a feature first needs it (notices, the reply's model), not special-cased for the feature.
- **Its files sit together**: a provider in `tools/`, its utilities in a folder of their own, its types in one file, its tests beside them.

## Starting in v2

**Built (2026-12-03): [Modules](modules.md).** As proposed in [Browser → The first module](browser.md#the-first-module), v2 has a small module host now, in-process, with a contract package (`@jarvis/module`) modules import instead of the server, and modules as npm workspaces in `modules/`. The Web moved onto it first (no new behaviour, its tests unchanged); the browser is the first new module. The host gets only what those two use (the browser added its data folder, notifications, a "changed" signal, backup paths, and actions on the Tools screen); the rest of this page is what v3 adds to it.

## Open questions

- Is a module a workspace package (`apps/modules/web`) with its own `package.json`, or a folder the server loads?
- Can modules be added and removed while Jarvis runs, or on restart?
- Do modules depend on each other (research on the web; a reminder from a to-do), and how is that declared?
- Where a module's text lives, and how its keys stay type-checked.
- What happens to a removed module's data: kept, hidden, or offered for deletion.
