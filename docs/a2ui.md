# A2UI: forms in a conversation, and views over your data

> **Status: steps 1 to 4 built (2026-12-05): `@jarvis/a2ui`, forms in a conversation, code-built forms with a password box, and System → A2UI; for the owner to try ([What to try](#what-to-try)). Step 5 is [Records](records.md), built. Step 6 built (2026-12-05): saved views on the server (`assistant.view`, `ViewModel`, the routes, the API client), with no screen yet ([What to try → Saved views on the server](#saved-views-on-the-server-step-6)). Steps 7 to 9 follow. Designed and reviewed by the owner 2026-12-05 ([Decided](#decided)); what was decided while building is in [Built: notes](#built-notes).** Jarvis adopts Google's [A2UI](https://a2ui.org) (Agent-to-User Interface) **v1.0**, an open protocol (Apache 2.0) in which an agent describes a screen as JSON data and the app draws it with its own components. Two uses: **forms in a conversation** (the model asks with one form instead of many questions; "set up my email" is one box), and **saved views** (the AI builds a screen over a collection once, from a conversation; it is stored, versioned and undoable, opens at once, and its buttons act without the model). Jarvis writes its own Vue renderer, in Bootstrap 6, in a package of its own, `@jarvis/a2ui`. So a skill becomes a small app without a plugin.

The name of this page is the protocol's and the package's, as [Ledger DB](ledger-db.md) and [Ledger Viewer](ledger-viewer.md) are named for theirs: forms and views are its two uses, each a domain of its own (`form`, `view`), and `views.md` would hide the forms that [Setting up by talking](setup-by-talking.md) builds on.

```
You:     I had a turkey sandwich and a coffee for lunch.
Jarvis:  Logged: sandwich (385 kcal) and coffee (23 kcal). Today: 1,021 kcal.
You:     Show me my meals as a table, by day, with the calories added up.
Jarvis:  Made the view Meals and opened it.                          ← view__create, once
         ┌ Meals ────────────────────────────────────────────────────────┐
         │ Today  1,021 kcal                                             │
         │ [Food or drink      ] [Amount   ] [kcal ] (Lunch)(Dinner) [Add]│
         │ ▾ Thu 4 Dec                                       1,021 kcal  │
         │   12:22  Lunch   Turkey sandwich   1 sandwich   385    🗑     │
         │   ...                                                          │
         └────────────────────────────────────────────────────────────────┘
You:     (later, on the view) Add a protein column.
Jarvis:  Added a Protein column. Say undo to take it back.             ← view__change
```

Opening the view the next day doesn't ask the model anything: the view is a record, its data a query, its **Add** button a call to the records with no model in the loop.

## What A2UI is

An agent sends a **surface**: a flat list of components (each with an `id`, its `component` type and its properties, children referred to by id), and a **data model** (plain JSON). Components bind to the data model with JSON Pointers (`{ "@path": "/draft/food" }`); inputs write back to it as you type; nothing goes back to the agent until an **action** (a button). Which components and functions exist is a **catalog**, a JSON Schema document; the renderer draws only what its catalogs define. The agent sends data, never code: no HTML, no scripts, no styles (1.0 removed `theme`: styling is the host's).

Read from the spec itself ([v1.0 protocol](https://a2ui.org/specification/v1.0-a2ui/); the repository, now [a2ui-project/a2ui](https://github.com/a2ui-project/a2ui), `specification/v1_0/` and `catalogs/basic/v1/`), released 2026-11-11 as the first stable version ("previously known as version 0.10"). What Jarvis relies on:

### The messages

**Agent to renderer** (`specification/v1_0/json/agent_to_renderer.json`): each message is `{ "version": "1.0", <exactly one key> }`.

| Message                 | Jarvis uses it                                                                                                   | Shape (abridged)                                                                |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `createSurface`         | **Yes**: a form, a view opened. In 1.0 it carries the components and the data in one message.                    | `{ surfaceId, catalogId?, sendDataModel?, components?, dataModel?, metadata? }` |
| `updateComponents`      | **Yes**, as the shape of a view's edit (components replaced by id); not sent to a screen in v1 (a view reopens). | `{ surfaceId, components }`                                                     |
| `updateDataModel`       | **Yes**: a view's data after a button changed a record, or after Jarvis or an undo did.                          | `{ surfaceId, path?, value }` (`value: null` deletes the key)                   |
| `deleteSurface`         | No: a form ends with its call, a view with its page.                                                             | `{ surfaceId }`                                                                 |
| `callRendererFunction`  | No: the model never calls functions in the browser.                                                              | `{ surfaceId?, functionCallId, callFunction: { "@call", catalogId, args? } }`   |
| `agentFunctionResponse` | **Yes**: the server's answer to a view's button.                                                                 | `{ functionCallId, value }` or `{ functionCallId, error: { code, message } }`   |

**Renderer to agent** (`renderer_to_agent.json`, not `client_to_server`: 1.0 renamed client and server to _renderer_ and _agent_): exactly one of

| Message                    | Jarvis uses it                                       | Shape                                                                                                                               |
| -------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `action`                   | **Yes**: a form's Submit or Cancel.                  | `{ name, surfaceId, sourceComponentId, timestamp, context, userMessage?, metadata? }`: `context` is the button's, bindings resolved |
| `callAgentFunction`        | **Yes**: a view's Add, Change, Delete.               | `{ surfaceId, functionCallId, callFunction: { "@call", catalogId, args } }`: `args` resolved                                        |
| `rendererFunctionResponse` | No (nothing calls the renderer).                     | `{ functionCallId, value \| error }`                                                                                                |
| `error`                    | **Yes**, in its validation form, fed back to models. | `{ code: "VALIDATION_FAILED" \| "UNALLOWED_PARENT" \| "UNALLOWED_CHILD", surfaceId, path, message }`                                |

```json
{
    "version": "1.0",
    "createSurface": {
        "surfaceId": "form_call_7",
        "catalogId": "jarvis:catalog/1",
        "components": [
            { "id": "root", "component": "Column", "children": ["email", "uses"] },
            { "id": "email", "component": "TextField", "label": "Email address", "value": { "@path": "/email" } },
            {
                "id": "uses",
                "component": "ChoicePicker",
                "label": "Use it for",
                "variant": "multipleSelection",
                "options": [
                    { "label": "Mail", "value": "mail" },
                    { "label": "Calendar", "value": "calendar" }
                ],
                "value": { "@path": "/uses" }
            }
        ],
        "dataModel": { "email": "", "uses": ["mail"] }
    }
}
```

### Components, bindings, lists

- **A flat list, one `root`.** The surface's implicit `Surface` holds `"child": "root"`; everything else hangs from `root` by id. Ids, component names, function names and argument names must be **UAX #31 identifiers** (`^[\p{XID_Start}_][\p{XID_Continue}]*$`): `meal_table` is valid, `meal-table` and `records.add` are not.
- **`@` marks the protocol's keys**: `@path` (a binding), `@call` (a function), `@checks`, `@accessibility`, `@catalogId`, `@metadata` on a component; `id` and `component` stay bare. A literal object key that starts with `@` is written `@@`.
- **Dynamic values**: a literal, `{ "@path": "/a/b" }`, or `{ "@call": "formatNumber", "args": { … } }`. `DynamicString`, `DynamicNumber`, `DynamicBoolean`, `DynamicStringList` narrow it.
- **Lists**: a container's `children` is either a list of ids or a template, `{ "componentId": "meal_row", "path": "/meals" }` (here `path` is bare: it is not a binding). Inside the template a path without a leading `/` is relative to the item (`{ "@path": "food" }`), and `{ "@call": "@index" }` is its position.
- **Two-way binding is local**: typing changes the data model at once (creating the path if needed); the agent sees it only through an action's `context`. `sendDataModel: true` would send the whole model with every message (A2A's metadata); Jarvis doesn't use it.
- **Checks**: input components and `Button` take `@checks`, a list of `{ condition, message? }`; a condition is a binding or a function returning a boolean or a `ValidationResult` (`{ valid, code?, message?, severity? }`). A `Button` whose checks fail is disabled.

### Actions and functions

- **An action is one thing**: `{ "event": { name, context?, userMessage? } }` (sent to the agent as `action`), **or** `{ "functionCall": { "@call", args } }`. Not both, and no chain: a function's result doesn't change the data model by itself. So Jarvis's server answers a view's call with `agentFunctionResponse` **and** the `updateDataModel` messages for the data that changed.
- **Where a function runs** is decided by the renderer: one it implements runs in the browser; one the catalog declares without the renderer implementing it (a _schema-only declaration_) is sent to the agent as `callAgentFunction`. This is how a view's button reaches the records.
- **`allowedCallers` is who may call, not where it runs**: `rendererOnly` (the default: the UI's bindings, checks and actions), `agentOnly` (only the agent, through `callRendererFunction`; never bound to the UI), `rendererOrAgent`. **`requiresUserActivation: true`** (forcing `rendererOnly`) means only a click may run it, never a binding or a check; the renderer must refuse otherwise. Jarvis's record functions are schema-only, `rendererOnly`, `requiresUserActivation: true`.
- **The basic catalog's functions**: `required`, `regex` (a portable ECMAScript subset, at most 256 code points, checked for safety), `length`, `numeric`, `email` (return `validationResult`); `formatString` (`"Hello ${/user/name}"`), `formatNumber`, `formatCurrency`, `formatDate` (Unicode TR35 patterns), `pluralize`; `and`, `or`, `not`; `openUrl` (activation only).

### The basic catalog, and what v1 draws

`catalogs/basic/v1/catalog.json` (`catalogId` `https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json`), every property as the spec has it. **v1** is what forms and the first views need:

| Component                       | Properties (required in bold)                                                                                                                                                                                 | v1                                                               |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `Text`                          | **`text`** (`DynamicString`; simple Markdown, "without HTML, images, or links"), `variant`: `caption` \| `body`. Headings are Markdown (`"## Meals"`): 1.0 dropped `h1`…`h5`.                                 | Yes                                                              |
| `Row`, `Column`                 | **`children`** (`ChildList`), `justify` (`start`, `center`, `end`, `spaceBetween`, `spaceAround`, `spaceEvenly`, `stretch`), `align` (`start`, `center`, `end`, `stretch`)                                    | Yes                                                              |
| `List`                          | **`children`**, `direction`: `vertical` \| `horizontal`, `align`                                                                                                                                              | Yes (views)                                                      |
| `Card`                          | **`child`** (one id: wrap several in a `Column`)                                                                                                                                                              | Yes                                                              |
| `Tabs`                          | **`tabs`**: `[{ title, child }]`                                                                                                                                                                              | Yes (views)                                                      |
| `Divider`                       | `axis`: `horizontal` \| `vertical`                                                                                                                                                                            | Yes                                                              |
| `Icon`                          | **`name`**: one of 59 names (`add`, `delete`, `edit`, `check`, `calendarToday`…), or `{ svgPath }`, or a binding                                                                                              | The names only, mapped to Font Awesome; `svgPath` refused        |
| `Button`                        | **`child`** (a `Text`, or an `Icon`), **`action`**, `variant`: `default` \| `primary` \| `borderless`, `@checks` (failing: disabled)                                                                          | Yes                                                              |
| `TextField`                     | **`label`**, **`value`** (required in 1.0), `placeholder`, `variant`: `shortText` \| `longText` \| `number` \| `obscured`, `@checks` (`validationRegexp` is gone: use `regex`)                                | Yes; `obscured` only in surfaces Jarvis's code builds            |
| `CheckBox`                      | **`label`**, **`value`** (`DynamicBoolean`), `@checks`                                                                                                                                                        | Yes                                                              |
| `ChoicePicker`                  | **`options`** `[{ label, value }]`, **`value`** (a **string list**, even for one choice), `label`, `variant`: `mutuallyExclusive` \| `multipleSelection`, `displayStyle`: `checkbox` \| `chips`, `filterable` | Yes                                                              |
| `Slider`                        | **`value`**, **`max`**, `min` (default 0), `steps` (the number of divisions, not a step size), `label`, `@checks`                                                                                             | Yes                                                              |
| `DateTimeInput`                 | **`value`** (ISO 8601; `""` when unset), `enableDate`, `enableTime` (**both default false**: set one), `min`, `max` (ISO), `label`, `@checks`                                                                 | Yes                                                              |
| `Modal`                         | **`trigger`**, **`content`**                                                                                                                                                                                  | Later                                                            |
| `Image`, `Video`, `AudioPlayer` | **`url`** …                                                                                                                                                                                                   | **No**: a URL to load ([Safety](#safety)); workspace files Later |

Every component may also carry `weight` (its flex-grow in a `Row` or `Column`, not a font weight). There is **no table, chart or figure** in the basic catalog: those are Jarvis's own ([below](#jarviss-catalog)).

### What Jarvis takes from the project, and what it doesn't

- **The protocol, the schemas and the basic catalog's definitions**: yes.
- **A renderer**: none exists for Vue (the project has React, Angular and Lit for the web, Flutter, SwiftUI, Jetpack Compose). Jarvis writes its own, in Bootstrap 6 ([The renderer](#the-renderer-jarvisa2ui)).
- **`@a2ui/web_core`** (the TypeScript engine the React, Angular and Lit renderers share; 0.17, Apache 2.0): no. It depends on `lit`, `@lit/context`, `@preact/signals-core` and zod 3 (Jarvis is on zod 4), its API still moves (an 88 KB changelog), and Jarvis needs a small part of it; Vue's reactivity does what its signals do.
- **The transports** (AG-UI, A2A, MCP): no. Jarvis's renderer and agent are its own client and server, so the messages travel over its routes and its reply stream; the spec's "request-response transport (HTTP POST)" pattern is what the view routes are.
- **The prompt-generate-validate loop**: yes ([Local models](#local-models)): validate what the model made, send back the errors in the spec's format, let it try again.
- **A2UI Express** (a compact syntax, `root = Column([a, b])`, compiled to 1.0 JSON; claimed 55 to 70% fewer output tokens, aimed at Gemma 4 E2B/E4B): a **proposal**, not part of 1.0 (`specification/proposals/express/`, Python tooling behind `A2UI_EXPRESS_ENABLED`). Later, if JSON proves too much for the owner's models ([Local models](#local-models)).
- **The VegaChart catalog** (`catalogs/vegachart/v1`: a Vega-Lite spec as a property): no. Vega is large, and a Vega-Lite spec can load its data from a URL. Jarvis's `Chart` is its own, drawn with the Mermaid the client already has ([Chart: drawn by Mermaid](#chart-drawn-by-mermaid)).

**License.** Apache 2.0. The schemas Jarvis uses are **vendored** into the package (`libs/a2ui/spec/v1_0/`: `agent_to_renderer.json`, `renderer_to_agent.json`, `common_types.json`, `catalog_definition.json`, and `catalogs/basic/v1/catalog.json`), unchanged, with the project's `LICENSE` and a `NOTICE` saying where they came from, the commit, and that Jarvis's catalog copies parts of the basic catalog. They are used **in tests** ([Validation](#validation)); nothing fetches them at run time (the spec forbids fetching a `$ref` anyway).

## The pieces in Jarvis

| Piece                                         | Name                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The package                                   | `@jarvis/a2ui` (`libs/a2ui/`): the wire types, Jarvis's catalog, validation, the data model and functions (`core/`), the Vue renderer (`vue/`), its text (`i18n/`), the vendored spec                                                                                                                                                                                                                                                                                                                                           |
| Jarvis's catalog                              | `libs/a2ui/catalog/jarvis.json`, `catalogId` `jarvis:catalog/1` (an id, not an address: the spec says it needn't resolve)                                                                                                                                                                                                                                                                                                                                                                                                       |
| A form in a conversation (domain `form`)      | 📝 **Form**, a built-in provider: `form__ask`. Saved on the reply's call (`ToolCallRecord.form`). The answer's route is the conversation's, beside approvals: `POST /assistant/conversation/:id/tool/:callId/form`; `api.conversation.formNotFound`                                                                                                                                                                                                                                                                             |
| Saved views (domain `view`, area `assistant`) | Types `types/view.ts` (`ViewSchema`, `ViewCreateSchema`, `ViewUpdateSchema`); collection `assistant.view`; `db.assistant.view.*`; `ViewModel`, `Model.view`, log module `'View'`; routes `/api/v1/assistant/view…`; error keys `api.view.*`; `api.view.list()`, `.get(id)`, `.open(id)`, `.call(id, message)`, `.update(id, input)`, `.delete(id)`; screen `assistant-view` (`/assistant/view`, `/assistant/view/:id`), `pages/assistant/ViewPage.vue`; text `menu.item.view`, `assistant.view.*`; tools 🪟 **Views** `view__…` |
| Host functions                                | In Jarvis's catalog: `addRecord`, `changeRecord`, `deleteRecord` (camelCase, since `records.add` isn't a valid A2UI name); run by `ViewModel` over the [Records](ledger-db.md#collections-jarvis-keeps) model                                                                                                                                                                                                                                                                                                                   |
| The records                                   | The collections Jarvis keeps, `user.<name>` ([Ledger DB → Collections Jarvis keeps](ledger-db.md#collections-jarvis-keeps), step 8), and their query, the one `records__find` takes                                                                                                                                                                                                                                                                                                                                             |

### The renderer: `@jarvis/a2ui`

A package of its own, as [`@jarvis/ledger-viewer`](ledger-viewer.md#the-package) is, for the same reasons: the protocol is not Jarvis's, the renderer is useful to any Vue app, and a boundary held by a test keeps Jarvis's rules out of it and A2UI's out of Jarvis.

```text
libs/a2ui/
├── package.json     exports: "." (core), "./vue", "./i18n", "./catalog.json"; zod a peer; vue an optional peer
├── LICENSE-A2UI, NOTICE    the A2UI project's license and where the vendored files came from
├── spec/v1_0/       the vendored schemas and the basic catalog, unchanged (tests only)
├── catalog/jarvis.json     Jarvis's catalog: a valid catalog_definition (protocolVersion "1.0")
├── core/
│   ├── types.ts     the wire messages as plain interfaces (no zod): CreateSurface, Action, CallAgentFunction…
│   ├── schema.ts    the zod schemas of what Jarvis accepts: the catalog's components and functions, per profile
│   ├── validate.ts  a surface checked whole: zod, then the tree (one root, ids unique and UAX #31, references, no
│   │                cycles, templates), paths (JSON Pointer), functions and their callers, sizes → A2UI errors
│   ├── nest.ts      a nested surface (children inline, ids optional) flattened to the standard list
│   ├── data.ts      the data model: JSON Pointer get and set, scopes for templates
│   ├── functions.ts the basic catalog's functions (formatString's ${…} parser, formatDate on Intl, the regex subset)
│   ├── checks.ts    @checks evaluated; an answer checked against its form on the server
│   └── describe.ts  a surface as short text (what the model and the bubble read)
├── vue/
│   ├── A2uiSurface.vue   draws a surface; props: the surface, t, and the host's handlers (action, call, open)
│   └── components/       one per catalog component: A2uiText.vue, A2uiTextField.vue, A2uiTable.vue…
├── i18n/en.ts       its own text (Submit, Cancel, Required, Total, "This can't be shown"…)
└── test/
```

| Part    | May import            | Never                                            |
| ------- | --------------------- | ------------------------------------------------ |
| `core/` | zod, its own files    | Vue, Node's built-ins, anything of Jarvis        |
| `vue/`  | Vue, `core/`, `i18n/` | Node, anything of Jarvis, any other UI framework |

- **The server imports `core`** (validation, flattening, describing); **the client imports `vue`**; `@jarvis/api` imports only `core`'s types (type-only), so the wire types are written once.
- **Bootstrap 6 and Font Awesome are the host's**, as for the Ledger Viewer: the components use Bootstrap 6 classes (`btn-solid theme-primary`, `bg-2`, `fg-2`, `text-sm`, `table`), each checked in `bootstrap.css`, and a small scoped style where Bootstrap has none (the chart).
- **Its text through the host's `t()`**: every component takes a `t` prop; Jarvis puts the package's catalog under `a2ui` in `en.ts`, as it does `ledgerViewer`. **The surface's own words** (a label, a title the model wrote) are data, as a message's text is: shown as written, never through `t()`.
- **Drawing is an allow-list**: each component type maps to one Vue component; a type that isn't there draws a muted "This can't be shown" (and can't be stored anyway). No `v-html` but `Text`'s Markdown, through Jarvis's Markdown with DOMPurify told to keep no links, images or HTML.
- **Accessibility**, as the spec requires: `@accessibility` mapped to `aria-label`, `aria-describedby`, `aria-live`, `aria-hidden`; labels from the visible text otherwise.

### Jarvis's catalog

One catalog, `jarvis:catalog/1`, so a surface names one `catalogId` and no component needs `@catalogId`. It **copies the basic catalog's definitions for what v1 draws** (word for word, credited in `NOTICE`; a catalog may only `$ref` its own entries and `common_types.json`), and adds Jarvis's own:

| Component     | Properties                                                                                                                                                                                                                                                                                                                                                                | For                                                                                                                                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Table`       | **`rows`** (a binding to a list of records), **`columns`** `[{ field, label, format?: text \| number \| date \| time \| datetime \| minutes, total?: sum \| avg \| min \| max \| count }]`, `groupBy` `{ field, by?: day \| week \| month \| value, order?: desc \| asc }`, `totals` (a grand total row), `rowActions` `[{ icon, label, action }]`, `selectable`, `empty` | A log: rows grouped by day, each group's totals in its header, a delete per row. A row action's bindings are relative to its row (`{ "@path": "_id" }`), as a template's are.                        |
| `Stat`        | **`label`**, **`value`** (`DynamicValue`), `unit`, `format`, `caption`                                                                                                                                                                                                                                                                                                    | One figure: "Today 1,021 kcal".                                                                                                                                                                      |
| `Chart`       | **`kind`**: `line` \| `bar` \| `pie`, **`rows`**, **`x`** (a field), **`y`** (a field, or a list for several lines), `groupBy` `{ by: day \| week \| month, value: sum \| avg \| last }`, `label`, `unit`, `height`                                                                                                                                                       | Weight over time, calories by week, a day's meals as a pie. The renderer writes it as Mermaid (`xychart-beta`, `pie`) from the bound rows, and the host draws it ([below](#chart-drawn-by-mermaid)). |
| `SecretField` | **`label`**, **`slot`** (static), `hint`, `link` (`{ label, url }`)                                                                                                                                                                                                                                                                                                       | A password that goes to its destination (the Vault), never to the data model, the conversation or the model ([Secrets](#secrets)). Code-built surfaces only.                                         |

| Function                           | Runs                                                     | Callers, activation                      | Args → returns                                                                                                                                                   |
| ---------------------------------- | -------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The basic catalog's, but `openUrl` | In the browser                                           | `rendererOnly`                           | As the spec                                                                                                                                                      |
| `addRecord`                        | On the server (schema-only: sent as `callAgentFunction`) | `rendererOnly`, `requiresUserActivation` | `{ collection, record: { field: DynamicValue… }, clear?: path }` → `{ _id, change }`; on success the renderer puts `clear` back to the view's starting data      |
| `changeRecord`                     | On the server                                            | the same                                 | `{ collection, id, fields }` → `{ change }`; `null` or `""` empties a field                                                                                      |
| `deleteRecord`                     | On the server                                            | the same                                 | `{ collection, id }` → `{ change }`                                                                                                                              |
| `openPlace`                        | In the browser: Jarvis's router                          | `rendererOnly`, `requiresUserActivation` | `{ place }`, a [screen place](bubble.md#step-3-opening-places) (`{ place: 'file', path }`, a to-do list, a conversation, another view): never an address outside |

### Chart: drawn by Mermaid

Decided 2026-12-05. The client already draws Mermaid for Markdown (`components/mermaid-diagrams.ts`): loaded only when needed, `securityLevel: 'strict'`, no HTML labels, system fonts, nothing fetched, its SVG cleaned again. A `Chart` uses it rather than a chart library of its own:

- **The model never writes Mermaid in a view.** It writes a `Chart` with its fields; **the renderer** turns the rows bound at that moment into Mermaid source (`xychart-beta` with `x-axis` and one `line` or `bar` per series; `pie` with a slice per row), grouped as `groupBy` says. So a chart follows its data, and the model can't put anything in the drawing but numbers and labels (each label escaped).
- **The host draws it.** `@jarvis/a2ui` stays standalone (`libs/`: nothing of Jarvis), so it doesn't import Mermaid: the Vue renderer takes a `drawDiagram(source) => Promise<{ svg } | { error }>` from the host, and Jarvis passes its `mermaid-diagrams.ts`. Without one, a `Chart` shows its rows as a small table.
- **Tables are not Mermaid**: Mermaid has none. `Table` stays the package's own (rows, group totals, row actions), and a static table in a reply is Markdown's, as now.
- **Diagrams the model writes** (a flowchart in a view, `Diagram` with Mermaid source) are [Later](#later): Markdown in a reply already draws them.

### Profiles: who may use what

A surface is checked against a **profile**, by where it comes from. The model never chooses its profile.

| Profile | Made by                                      | May use                                                                                                                                                                                                                                 |
| ------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `form`  | The model, `form__ask`                       | Layout (`Column`, `Row`, `Card`, `Divider`), `Text`, `Icon`, the inputs (`TextField` without `obscured`, `CheckBox`, `ChoicePicker`, `Slider`, `DateTimeInput`), `Button` with an `event` action; the checking and formatting functions |
| `view`  | The model, `view__create` and `view__change` | `form`'s, and `List`, `Tabs`, `Table`, `Stat`, `Chart`; buttons with `addRecord`, `changeRecord`, `deleteRecord` (on the view's own collections) and `openPlace`; no `event` actions (there is no agent listening)                      |
| `code`  | Jarvis's code (a tool's ask, setup)          | Everything, `SecretField` and `obscured` included                                                                                                                                                                                       |

### Validation

- **At the edge, with zod** (the repo's rule): `core/schema.ts` holds the zod schemas of what Jarvis accepts, per profile, as plain as the catalog. Then `validate.ts` checks what a schema can't: one `root`; ids unique, UAX #31, every reference found, no cycles, each component reachable; `weight` only under a `Row` or `Column`; a template's component used only as one; paths valid JSON Pointers; functions known, with their arguments; record functions only on the view's collections; `@index` only in a template; sizes (a form at most 60 components, a view 300; a data model 256 KB).
- **The answer is a list of A2UI errors**, the spec's format: `{ code: 'VALIDATION_FAILED', surfaceId, path: '/components/4/options', message: 'ChoicePicker needs at least one option' }`, the first five, in words a model can act on.
- **The official schemas check Jarvis's, in tests**: the vendored JSON Schemas, through a JSON Schema validator in the package's dev dependencies (Ajv, 2020-12), must accept every surface Jarvis's zod accepts (a set of good and bad fixtures, the basic catalog's own examples among them where they fit v1), and `catalog/jarvis.json` must pass `catalog_definition.json`. So Jarvis can't drift from A2UI 1.0 without a test failing, and the server carries no second validator.

## Forms in a conversation

A form is a question with fields: one box instead of five questions. "Set up my email" asks the address and what it's for at once; "log my workout" asks the exercise, sets and weight; "how did you sleep?" offers the times and a quality. The model makes it, the owner fills it, the answer comes back as the call's result.

### End to end

1. **The model calls `form__ask`** (📝 Form, effect `read`: it changes nothing):

    ```json
    {
        "title": "Log a workout",
        "components": [
            { "component": "TextField", "label": "Exercise", "value": { "@path": "/exercise" } },
            {
                "component": "Row",
                "children": [
                    { "component": "TextField", "label": "Sets", "variant": "number", "value": { "@path": "/sets" } },
                    { "component": "TextField", "label": "Weight (lb)", "variant": "number", "value": { "@path": "/weight" } }
                ]
            }
        ],
        "data": { "exercise": "Bench press", "sets": 3 },
        "submit": "Log it"
    }
    ```

    Children may be written **inline, ids left out** ([Local models](#local-models)); `components` with one item or several (a `Column` is made round them). `submit` and `cancel` name the two buttons Jarvis adds when the model made none. A model's own `Button` with an `event` action ends the form with its name ("Lunch", "Dinner").

2. **The tool flattens and checks it** (profile `form`). A form that doesn't pass is a failed result with the errors, and the model tries again in the same reply. Refused outright: after the reply has read from outside, and unattended ([Safety](#safety)); a `TextField` `obscured` ("Never ask for a password in a form: the tools ask for it in a box of their own").
3. **The call waits**, as an approval does ([Tools → Asking before acting](tools.md#asking-before-acting)) and `screen__act` does ([Bubble → Step 5](bubble.md#step-5-actions-on-a-page)): `ConversationModel.awaitForm(id, callId, signal)`, at most `FORM_WAIT_MS` (10 minutes, as the password box). The reply's stream says so: `tool` with `status: 'waiting'` and `call.form` (the `createSurface` message, with `surfaceId` `form_<callId>`).
4. **The screens draw it**: Conversations' transcript under the call (`ToolCallList.vue`), and the bubble, which opens as it does for an approval (and moves into a dialog with it, [Bubble → Over a dialog](bubble.md#over-a-dialog)). `A2uiSurface` with Submit and Cancel.
5. **Submitted**: the renderer makes the A2UI `action` (`name: 'submit'`, `context`: every input's value by its path, `userMessage`: the button's label), and the tab posts it: `POST /assistant/conversation/:id/tool/:callId/form { action }`. The route checks it with zod, then `checkAnswer(surface, action)` (the button exists; each value fits its input: a number field a number, a choice among the options, a date ISO 8601; the checks the surface declared pass), so the browser's word isn't taken for it. First answer wins; another gets `404 api.conversation.formNotFound`.
6. **The model reads**, as the call's result:

    ```
    The user filled in the form "Log a workout" and pressed "Log it":
    {"exercise":"Bench press","sets":3,"weight":135}
    ```

    Cancel: "The user cancelled the form: nothing was entered." The owner's own answers, so not marked as outside text and not tainting the reply.

### On the message

The reply's call keeps it: `ToolCallRecord.form = { surface, answer?, outcome }`: the `createSurface` the screens drew, the `action` as answered (no secret), and `answered | cancelled | expired | stopped`. Reopened later (the conversation, a reload, another device), the transcript draws the form **as it was answered**, read-only, its data the answer's. `args` keeps what the model wrote, as for any call.

### Not answered in time, and answered later

At 10 minutes the call ends: the model is told "The form wasn't answered in 10 minutes. It stays in the conversation; if they fill it in, it comes as their next message", and the reply goes on (usually "Fill it in when you're ready"). The form stays live in the transcript with **Send** in place of Submit: sending it posts a **new message** `{ text, form: { callId, action } }` (the text the button's `userMessage`, "Log it"), checked as in step 5, the call's `outcome` becoming `answered`. The model reads it as a block before the text, as it reads the screen:

```
<form title="Log a workout" call="call_7">
{"exercise":"Bench press","sets":3,"weight":135}
</form>
Log it
```

So a form is never lost: answered at once, it is the call's result; answered later, the next message.

### Secrets

A model's form can't hold a secret: `obscured` and `SecretField` are refused in the `form` profile, since whatever is typed would reach the model. A secret goes through a **code-built** surface, the password box of [Setting up by talking](setup-by-talking.md#secrets-the-password-box):

- **A tool's `ask` may answer a surface** (`ToolAskAnswer.form`, built by the tool's code with the package's builders), in place of the summary's Allow and Deny. `vault__add_account`'s: the address (filled from the model's arguments, and changeable), what it's for (a `ChoicePicker` of the uses), the provider's note and link, a `SecretField` (`slot: 'vault.account.password'`), **Save** and **Cancel**. One form instead of four questions, which is the owner's "set up my email" ask.
- **A `SecretField` has no `value` binding.** What is typed stays in the component, out of the data model, so no binding, `formatString`, `action.context` or `describe` can reach it. Save posts it beside the action: `{ action, secrets: { 'vault.account.password': '…' } }`, only to a call whose surface declared that slot.
- **The route hands it to the tool's `run` in `ToolContext.secret`** and to nothing else; the filter learns it before `run`; the route's body is never logged; the call's record keeps `secret: true`, never the value. All as setup by talking designs; this is the box it draws with.
- **The fields beside it are arguments**: the answer's values replace the model's (checked again by the tool's zod), so the owner can correct the address in the box, and the call's record keeps what ran.

### On a phone, and on messengers

- **The phone** (voice only): "I've put a form on your screen", and it waits there, as the password box does. Forms by voice, a question at a time, are Later.
- **Messengers** ([Messengers](messengers.md), being built): v1 sends the surface **as text** ("📝 A form is waiting on a Jarvis screen: Log a workout: Exercise, Sets, Weight"), and the form waits on the screens, answerable there or later as a message. Later, a simple surface (buttons only, or one single-choice `ChoicePicker` of a few options) becomes the messenger's buttons, as `MessengerQuestion` already has for Allow and Deny: the seam is a surface's `describe` and a `simple(surface)` test in `core`.

### Asking before acting, as a surface (Later)

The approval box (summary, **Allow once**, **Always**, **Deny**) is a fixed component today. Drawn as a code-built surface, every box in the transcript is one renderer, and a messenger turns every one into buttons the same way. Not v1: the box works, and the password box is the first code-built surface. The seam is `ToolAskAnswer.form`.

## Saved views

A view is a screen built once, from a conversation, and kept: its components (A2UI), the queries that fill its data, and the collections it may change. Opening it runs the queries and draws it; no model is asked. It changes only when the owner asks Jarvis to change it, and each change is a version that can be undone.

### The record

```ts
// apps/server/src/types/view.ts (sketch)
export const ViewSchema = z.object({
    _id: IdSchema,
    name: z.string().trim().min(1).max(60), // unique without case, as a skill's
    icon: z.string().trim().max(16), // an emoji
    description: z.string().trim().max(300), // for the model: what it shows
    collections: z.array(UserCollectionNameSchema).max(5), // the user.* collections its buttons may change
    sources: z.record(SourceNameSchema, RecordQuerySchema), // each fills /<name> of its data model (below)
    dataModel: z.record(z.string(), z.json()), // the rest of its starting data (a draft's empty fields)
    components: z.array(A2uiComponentSchema).min(1).max(300), // the flat list, checked with the `view` profile
    createdAt: IsoDate,
    updatedAt: IsoDate
});
```

- **In the ledger**, `assistant.view`, history `forever`, held in memory (few, small). Every create and change is a change with its meta: `by: 'jarvis'` and the conversation from the tools, `by: 'owner'` from the screen (rename, icon, delete).
- **Checked whole on every write** (`ViewModel` runs `validate` with the `view` profile, the sources against the collections), and **again when it opens**, with the catalog as it is then.
- **No `surfaceId` stored**: a view opened is `view_<id>`, made fresh each time.

### Its data: sources

A view's data is not stored with it: it is **queried when it opens**. Each **source** is a [Records](ledger-db.md#collections-jarvis-keeps) query, the same shape `records__find` takes (one query language for the tool and the views), and its answer goes in the data model under the source's name:

```json
"sources": {
    "meals": { "collection": "user.meal", "where": { "at": { "after": "-30d" } }, "sort": ["at", "desc"], "limit": 1000 },
    "today": { "collection": "user.meal", "where": { "at": { "on": "today" } }, "sum": "calories" }
}
```

- **Rows** (`/meals`): each record as JSON, `_id` and its fields, a `datetime` as its ISO string, a `date` as `"2026-12-05"`; `/meals` is the array. **A figure** (`/today`): a `sum`, `avg`, `min` or `max` of a field, or a `count`, which takes `true` (the records that match) or a field (those that match and have a value in it); `/today` is the value. A figure is over every record that matches: it ignores `sort`, `limit` and `skip`.
- **What `RecordModel` answers**: `{ kind: 'rows', rows, total }` or `{ kind: 'figure', value, count }`; the view puts `rows` or `value` under the source's name, and reads `total` to say when there are more.
- **Dates relative to now**: `now`, `today`, `yesterday`, `tomorrow` (the start of that day), `startOfWeek` (weeks start on Monday), `startOfMonth`, `startOfYear`, and `-30d`, `-12h`, `-2w`, `+3d`, resolved when the view opens, in the owner's time zone. `-30d` is the last 30 × 24 hours, a window that moves; `on` takes a whole local day (`on: "today"`, `on: "-1d"`). [Records → Dates relative to now](records.md#dates-relative-to-now) has them all.
- **Only `user.*` collections**, and a row limit (1,000 by default, 5,000 at most; the view says when there are more, from `total`). At most 8 sources.
- **Grouping and totals are the view's**, not the query's: a `Table` groups `/meals` by day and adds each day's calories; a `Chart` by week. So one source serves the table, the chart and the day's totals.
- **The rest of the data model** is the view's `dataModel`: the draft an add form binds to (`/draft/food`), its starting values.
- **Lists use A2UI's templates** where a table isn't the shape: a `List` with `{ "componentId": "meal_card", "path": "/meals" }` draws a card per record, its bindings relative (`{ "@path": "food" }`).

### Opening

`GET /api/v1/assistant/view/:id/open` answers `{ messages }`: one `createSurface`, the components and the data model filled from the sources. The page hands it to `A2uiSurface`. Nothing else: a view never streams, and is drawn in the time its queries take (a few milliseconds over records held in memory).

**It follows its data.** The page listens to the socket's `change` events ([Undo → When an undo changes what a model holds](undo.md#when-an-undo-changes-what-a-model-holds)): when one of its collections changes (Jarvis logged a meal by voice, an undo, another tab), it asks for the sources again and applies them as `updateDataModel`s, leaving the draft the owner is typing alone. When the view itself changes (Jarvis edited it, or an undo), it reopens. **A view open across midnight** asks its sources again when the local day turns, since `today` was resolved when it opened.

### Its buttons: host functions

A button's `action` is a `functionCall` to `addRecord`, `changeRecord` or `deleteRecord`. The renderer has no implementation of these (they are declared in the catalog, schema-only), so it sends a `callAgentFunction`, which the page posts:

```
POST /api/v1/assistant/view/:id/call
{ "version": "1.0", "callAgentFunction": { "surfaceId": "view_12", "functionCallId": "c3",
  "callFunction": { "@call": "addRecord", "catalogId": "jarvis:catalog/1",
  "args": { "collection": "user.meal", "record": { "food": "Apple", "calories": 95, "meal": ["Evening"] }, "clear": "/draft" } } } }
```

and the answer is the messages for the renderer, the change's id in the `Jarvis-Change` header (so the [Undo toast](undo.md#after-a-change-on-a-screen) shows: "Added 'Apple' · **Undo**"):

```json
{
    "messages": [
        { "version": "1.0", "agentFunctionResponse": { "functionCallId": "c3", "value": { "_id": 2236, "change": 9921 } } },
        { "version": "1.0", "updateDataModel": { "surfaceId": "view_12", "path": "/meals", "value": [{ "_id": 2236, "at": "2026-12-04T19:04:00.000Z", "food": "Apple", "calories": 95 }] } },
        { "version": "1.0", "updateDataModel": { "surfaceId": "view_12", "path": "/today", "value": 1116 } }
    ]
}
```

**What the server checks** (`ViewModel.call`), each refusal an `agentFunctionResponse` `error` with an i18n key as its `code`, so the renderer shows it in words through `t()`:

1. The view exists, and the function is one of the three (`api.view.unknownFunction`).
2. The collection is in **the view's own `collections`** (stored with the view, not taken from the call) and is `user.*` (`api.view.collectionNotAllowed`). A view can't reach to-dos, settings, the Vault or anything else of Jarvis's, whatever its JSON says.
3. The record **passes the collection's schema**, through the Records model (a `ChoicePicker`'s one-item list taken as the value of a one-of field, and an empty value taking the field's default, `now` for a `datetime`: `RecordModel`'s rules for every caller, not only views'; in `changeRecord`'s `fields`, `null` or `""` empties a field); `changeRecord` and `deleteRecord`'s `id` is a record of that collection. The schema's words come back in the error.
4. Written **`by: 'owner'`** (the owner clicked), with `action: 'view.addRecord'` and the view's id in the meta (`viewId`): in History as "You added the meal 'Apple' (Meals)" (Records' naming gives "the meal 'Apple'"; the "(Meals)" is `ChangeSummary` saying the view, `via: { view, name }`, a small addition to Undo's naming made with Views), undone like anything else. No conversation, no model.

**Only a click calls them** (`requiresUserActivation`): a binding or a check that names one is refused when the view is saved, and the renderer would refuse it anyway. **Deleting doesn't ask**: the toast's Undo is there ([Decided](#decided), 9).

### Where views are

- **Assistant → Views** (`assistant-view`, in `MENU_SCREENS` with a few words for the model): the views in the right-hand panel (icon, name, the skill that has it), the open one in the page. Its menu: Rename, Icon, History (the [per-record history](undo.md#per-record-history) component), Delete. Empty: "Ask Jarvis to make one: _show my meals as a table_".
- **Opening one by voice**: a new [screen place](bubble.md#step-3-opening-places), `{ place: 'view', id }`; `screen__open`'s description lists the views by name with their ids, as it lists the to-do lists. "Show my meals" opens it in one call.
- **From a skill**: its card lists its views, each a button; `skill__load` tells the model the views' names and ids ([Skills](#skills-with-collections-and-views)).
- **To another place** from inside a view: a button with `openPlace` (a note in the workspace, the to-do list, another view).

**The bubble on a view.** The page describes itself (`useScreen`): `app: 'view'`, `title: 'Views › Meals'`, `view`: the surface as short text (`describe`: headings, each figure, a table's groups and rows a line each with their ids, cut to the limit), so "how many calories yesterday?" is answered from the screen. A table row clicked is **selected**: `{ kind: 'user.meal', _id, label: 'Apple' }`, so "delete this one" or "make it 120 calories" goes to the Records tools with its id. Its actions (for `screen__act`) are only the view's own: `select` and `unselect` a row, `tab` to show one of its tabs. Actions never change data ([Bubble → Step 5](bubble.md#step-5-actions-on-a-page)); the records tools do.

### Building and changing a view by talking

🪟 **Views**, a built-in provider (`apps/server/src/tools/view.ts`), for agents that list its tools:

| Tool           | Effect      | Does                                                                                                                                                                                                                                                                                                                                           |
| -------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `view__guide`  | read        | How a view is written: the components as short signatures, the sources, the functions, two whole examples (the catalog's `instructions`). Read before making one, as `skills__guide`; not in the system prompt.                                                                                                                                |
| `view__list`   | read        | The views, a line each: id, name, what it shows, its collections.                                                                                                                                                                                                                                                                              |
| `view__read`   | read        | One view: its sources, its starting data and its components (nested for reading, ids kept), and its problems if any.                                                                                                                                                                                                                           |
| `view__create` | write       | `{ name, icon, description, collections, sources, dataModel?, components }`, checked whole; saved, and **opened** in the tab the message came from (as `screen__open`). Answers "Made the view Meals and opened it", or the errors.                                                                                                            |
| `view__change` | write       | `{ id, name?, icon?, description?, collections?, sources?, dataModel?, components?, remove? }`: `components` replace or add **by id**, as A2UI's `updateComponents` does; `remove` takes ids out (and whatever only they held). Checked whole after the change; one ledger change. "Add a protein column" is one `Table` component sent again. |
| `view__delete` | destructive | Deletes it (a version, so undone like any change); asks first. Its skills lose it from their lists.                                                                                                                                                                                                                                            |

- **Saved at once, no ask** for create and change: a view is data, it is opened so the owner sees it, and "undo that" takes it back ([Decided](#decided), 6).
- **"Add a protein column"**, on the Meals view, from the bubble: the screen says which view; the model reads it (`view__read`), sees `user.meal` has no `protein` (`records__collections`), adds the field (`records__change_collection`, which asks: a field added can't be undone), then `view__change` with the `Table`'s new column. The page reopens on the change. "Show it as a weekly table": the `Table`'s `groupBy` becomes `{ "field": "at", "by": "week" }`.
- **The tools' text says what is wrong in words** the model can fix: "components/7 (Table 'meal_table'): column field 'protien' isn't a field of user.meal (fields: at, meal, food, amount, calories, notes)".

### Versions and undo

Every view is a record with history `forever` ([Undo](undo.md)): "undo that" after an edit puts the view back as it was; History lists "Jarvis changed the view 'Meals'"; the view's History shows each version, with **Restore**. Its naming for Undo: the noun `view`, the title its `name`.

### When a collection's fields change

A view names fields: a source's `where` and `sort`, a column's `field`, a chart's `x` and `y`, a template's relative paths, `addRecord`'s keys. When `records__change_collection` renames or drops a field, views that use it would show empty columns.

- **The tool's answer says so**, at the moment it matters: "Changed user.car: renamed km to odometer. The view Car log uses km (its table, its add form): change it with view\_\_change." The model fixes it in the same reply.
- **Renaming or deleting a collection** breaks its views as a renamed field does: the tool's answer names the views, and the view shows the problem.
- **The view checks its fields when it opens**, against the collection's fields then (`ViewModel.problems(view)`: a field gone, a collection gone or renamed, in `collections`, a source or a function's `collection`, and a source whose `where` no longer fits its field's kind, through `RecordModel.checkQuery`, in the same words the tool gives), and **draws what still works** (a missing field is empty, as the spec's progressive rendering allows) under a banner: "This view uses km, which user.car no longer has. Ask Jarvis to fix it." `view__read` and `view__list` show the same problems.
- **Not rewritten by the code.** A rename could be followed automatically, but a view's paths live in bindings, templates and arguments; a mistake there would be silent, and the model fixing it is one call the owner can watch and undo.

## Skills with collections and views

### What a skill holds

A [skill](skills.md) today is instructions and the tools it needs. It gains two lists:

| Field         | Meaning                                                                             |
| ------------- | ----------------------------------------------------------------------------------- |
| `collections` | The `user.*` collections it keeps its data in. Shown on its card with their counts. |
| `views`       | Its views, by id. Shown on its card as buttons that open them.                      |

- **`skill__load` tells the model both**, after the instructions: "Its data: user.meal (at: date and time; meal: one of Breakfast, Lunch…; food: text; amount: text; calories: number; notes: text). Its views: Meals (view 12), open it with screen\_\_open." So the instructions say how ("log each food as its own record; ask how much when unsure"), not where the table is.
- **A skill never adds tools** ([Skills → Decided](skills.md#decided)): the Records tools are every agent's, as Memory's and History's are ([Records → Decided](records.md#decided), 9), and the Views tools are the agent's, as the Workspace tools are today.
- **On the skill, not the view**: a skill is what is shared, and one view may serve two skills. Deleting a view takes it off its skills; deleting a skill leaves its collections and views (they are data).
- **Shipped together, Later**: a skill exported as a folder (`SKILL.md`, each collection's fields, each view's JSON) and imported with them, with [Skills → Later](skills.md#later)'s import and export.

### The owner's three logs

Today the Meal log, Sleep Tracker and Weight log skills keep Markdown tables in `workspace/logs/` (`meals.md`, `sleep.md`, `weight.md`), and their instructions spend most of their words on the table's layout and on adding up the day by hand. As records:

**`user.meal`**: "What was eaten or drunk, one food a record."

| Field      | Kind                                                                | From the file                             |
| ---------- | ------------------------------------------------------------------- | ----------------------------------------- |
| `at`       | `datetime`, required (default now)                                  | the day's heading and the Time column     |
| `meal`     | one of: Late night, Morning, Mid-morning, Lunch, Afternoon, Evening | Meal (the values the file uses)           |
| `food`     | text, required                                                      | Food/Drink                                |
| `amount`   | text                                                                | Amount ("1 cup + ⅓ cup milk" stays words) |
| `calories` | number                                                              | Calories                                  |
| `notes`    | text                                                                | Notes ("estimated", "no sugar")           |

The **Daily Total** lines are not records: the view adds them up.

**`user.sleep`**: "A night's sleep."

| Field     | Kind                            | From the file                                                              |
| --------- | ------------------------------- | -------------------------------------------------------------------------- |
| `bedtime` | `datetime`, required            | the heading's day and Bedtime                                              |
| `wake`    | `datetime`, required            | Wake-up: the first such time after the bedtime (the next day when earlier) |
| `minutes` | number                          | Duration ("7h 27m" → 447), stored as the skill works it out                |
| `quality` | one of: Poor, Fair, Good, Great | Quality (empty stays empty)                                                |
| `notes`   | text                            | Notes                                                                      |

**`user.weight`**: "A weighing."

| Field     | Kind                 | From the file                  |
| --------- | -------------------- | ------------------------------ |
| `at`      | `datetime`, required | Date and Time                  |
| `weight`  | number, required     | Weight                         |
| `unit`    | one of: kg, lb       | Unit                           |
| `bodyFat` | number               | Body Fat % (`--` → empty)      |
| `bmi`     | number               | BMI, as the skill works it out |
| `notes`   | text                 | Notes                          |

"Date and time" is Records' kind `datetime`, an instant stored in UTC and shown in the owner's time zone. Records' other date kind, `date` (a birthday, an oil change), is a day with no zone, `"2026-12-05"`: the renderer's `formatDate` and a `Table`'s `date` format and `groupBy` by day read it as that local day, never as `new Date("2026-12-05")` (UTC midnight, the day before west of Greenwich).

**The Meals view**, as `view__create` would save it (the flat list; the model may send it nested):

```json
{
    "name": "Meals",
    "icon": "🍽️",
    "description": "What was eaten, by day, with each day's calories; a form to add one.",
    "collections": ["user.meal"],
    "sources": {
        "meals": { "collection": "user.meal", "where": { "at": { "after": "-30d" } }, "sort": ["at", "desc"], "limit": 1000 },
        "today": { "collection": "user.meal", "where": { "at": { "on": "today" } }, "sum": "calories" }
    },
    "dataModel": { "draft": { "food": "", "amount": "", "calories": null, "meal": [] } },
    "components": [
        { "id": "root", "component": "Column", "children": ["today", "add_card", "meal_table"] },
        { "id": "today", "component": "Stat", "label": "Today", "value": { "@path": "/today" }, "unit": "kcal" },
        { "id": "add_card", "component": "Card", "child": "add_row" },
        { "id": "add_row", "component": "Row", "align": "end", "children": ["food", "amount", "calories", "meal", "add"] },
        { "id": "food", "component": "TextField", "label": "Food or drink", "value": { "@path": "/draft/food" }, "weight": 3 },
        { "id": "amount", "component": "TextField", "label": "Amount", "value": { "@path": "/draft/amount" }, "weight": 2 },
        { "id": "calories", "component": "TextField", "label": "kcal", "variant": "number", "value": { "@path": "/draft/calories" }, "weight": 1 },
        {
            "id": "meal",
            "component": "ChoicePicker",
            "label": "Meal",
            "displayStyle": "chips",
            "options": [
                { "label": "Morning", "value": "Morning" },
                { "label": "Lunch", "value": "Lunch" },
                { "label": "Afternoon", "value": "Afternoon" },
                { "label": "Evening", "value": "Evening" }
            ],
            "value": { "@path": "/draft/meal" }
        },
        {
            "id": "add",
            "component": "Button",
            "variant": "primary",
            "child": "add_label",
            "@checks": [{ "condition": { "@call": "required", "args": { "value": { "@path": "/draft/food" } } } }],
            "action": {
                "functionCall": {
                    "@call": "addRecord",
                    "args": {
                        "collection": "user.meal",
                        "record": {
                            "food": { "@path": "/draft/food" },
                            "amount": { "@path": "/draft/amount" },
                            "calories": { "@path": "/draft/calories" },
                            "meal": { "@path": "/draft/meal" }
                        },
                        "clear": "/draft"
                    }
                }
            }
        },
        { "id": "add_label", "component": "Text", "text": "Add" },
        {
            "id": "meal_table",
            "component": "Table",
            "rows": { "@path": "/meals" },
            "groupBy": { "field": "at", "by": "day" },
            "selectable": true,
            "columns": [
                { "field": "at", "label": "Time", "format": "time" },
                { "field": "meal", "label": "Meal" },
                { "field": "food", "label": "Food or drink" },
                { "field": "amount", "label": "Amount" },
                { "field": "calories", "label": "kcal", "format": "number", "total": "sum" },
                { "field": "notes", "label": "Notes" }
            ],
            "rowActions": [
                {
                    "icon": "delete",
                    "label": "Delete",
                    "action": { "functionCall": { "@call": "deleteRecord", "args": { "collection": "user.meal", "id": { "@path": "_id" } } } }
                }
            ]
        }
    ]
}
```

**Weight**: a `Chart` (`kind: 'line'`, `rows: /weighings`, `x: 'at'`, `y: 'weight'`, `unit: 'lb'`), a `Stat` for the last weighing and the change since the one before (two sources: the last two by `at`), the `Table` below, and a small add form. It replaces the Mermaid chart the skill rewrites in `weight.md` today. **Sleep**: a `Table` of the last 30 nights (bedtime, wake, `minutes` as hours and minutes, quality), a `Chart` of `minutes` by night, and a `Stat` of the week's average (`avg` over `-7d`).

**The skills afterwards**: "Log each food with records\_\_add to user.meal (the time now unless {{user}} says; calories estimated when you can, with 'estimated' in the notes). Say the day's total from records\_\_find's sum. To show the log, open the Meals view." Half the words, and no arithmetic by the model.

### The one-off conversion

The owner's rule for data that was never released: **no migration code in the app**, a throwaway script run once on the owner's data, then removed (as the memory conversion was). **Not part of A2UI's work** (decided 2026-12-05): no data of the owner's moves while A2UI is built. It is a change of its own, after Records (step 8) and Views are built:

1. **The dev server stopped first** (it watches `.data/` and restarts on a change: ask the owner).
2. The script (`scripts/oneoff/logs-to-records.ts`, not committed to stay) opens the ledger through `Database`, makes `user.meal`, `user.sleep` and `user.weight` with the fields above (`by: 'owner'`, one change each), reads the three Markdown files, and adds their rows, one change per file.
3. **It prints every row it made beside the line it came from**, and every line it couldn't read, and writes nothing until the owner says yes (`--write`). The rules: the day's heading and a time make `at`; a wake-up earlier than the bedtime is the next day; `--` and empty cells are empty; "Daily Total" lines and the Mermaid block are dropped.
4. It saves the three views (written by hand in the script, checked by the same `validate`), and adds the collections and views to the three skills.
5. **The Markdown files stay** where they are until the owner deletes them; the skills' instructions are rewritten with Jarvis (`skills__change`), by the owner.

Other logs (the bathroom log, a reading list, oil changes) are moved by talking: "keep my reading list as records" is `records__create_collection`, `records__add` for what the file holds, and `view__create`.

### Where the line is

| Kind of thing                                                                                    | Is                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Rich apps**: to-do lists, conversations, the workspace, scripts, schedules, memory             | Hand-built screens, as now: their own rules, dialogs, keyboard, live streams, and data shapes other apps rely on.                                                             |
| **The long tail of logs and lists**: meals, sleep, weight, workouts, a reading list, oil changes | Records (`user.*`) and a view, made by talking, carried by a skill. When one grows its own rules, it becomes an app ([Ledger DB](ledger-db.md#collections-jarvis-keeps)).     |
| **Notes, recipes, meeting minutes**                                                              | Markdown documents in the workspace ("a record goes in the database; a document goes in the workspace"). A view may list a folder of them as cards (Later: a `files` source). |
| **Reaching outside**: mail, calendars, the web, a messenger                                      | Plugins ([v3: Plugins](v3-plugins.md)). A view reaches nothing outside: no URL, no external function.                                                                         |

## Safety

- **Views and forms are data.** JSON checked against Jarvis's catalog, drawn by a fixed set of Vue components. No HTML, script, style, class or theme reaches the page from a surface; `Text`'s Markdown keeps no links, images or HTML.
- **Nothing from outside is loaded.** No `Image`, `Video` or `AudioPlayer` (a URL), no `Icon.svgPath`, no `openUrl`; icons are Font Awesome, named; charts are drawn by Jarvis. The one link is a `SecretField`'s, written by Jarvis's code (Google's app-password page), opened in a new tab when clicked. Images from the workspace (a recipe's photo, served by Jarvis) are Later.
- **What a view can change** is the records of its own `user.*` collections, checked by the server against the view's stored list and the collection's schema, by a click, as the owner, undoable. Not the apps' data, not settings, not the Vault, nothing outside.
- **Outside text can't make or change them.** `form__ask`, `view__create`, `view__change` and `view__delete` refuse after the reply has read from outside (`readOutside`: a web page, an email, an MCP server) and when unattended (a scheduled task's reply), as setup by talking's writes do: "ask again in a new message". A page can't plant a form asking for a password, or a view that lingers. The records a view shows may hold text Jarvis wrote from outside; they are shown as text.
- **Secrets** only in code-built surfaces, out of the data model, posted once, handed to one tool's `run` ([Secrets](#secrets)). A model's form refuses `obscured`.
- **Answers are checked on the server**: a form's answer against its surface, a view's call against its view. The browser's word isn't taken for either.
- **Sizes are capped** (components, depth, data, rows), so a surface can't freeze a screen.

## Local models

Models are local and Jarvis is model-agnostic: build, then the owner tries models. What makes it likely to work:

- **The prompt is short.** The basic catalog is 42 KB of JSON Schema, too much for a small context. The model gets: `form__ask`'s description (its components as one-line signatures, generated from the catalog, as Express's prompt generator does: `TextField(label, value, placeholder?, variant?: shortText|longText|number)`, a two-line example, the rules: bind every input to a path, set `enableDate` or `enableTime`, a `ChoicePicker`'s value is a list); and, for views, `view__guide` (read only when one is made, with two whole examples). The provider's lines in the system prompt are two.
- **The tool's parameters are a JSON Schema the engine can enforce.** `form__ask`'s `components` is a `oneOf` of the `form` profile's components (made from the zod with `z.toJSONSchema`, descriptions short), so an engine that constrains a call to its schema (llama.cpp's grammar) writes only components that exist, with their enums. What a schema can't say (ids, paths, references) the server checks.
- **Nested is accepted.** A flat list joined by ids is the protocol's wire form and easy to stream, but a small model loses track of ids. So the tools take children **inline** too, ids optional (made from the type, `textField_2`), and `nest.ts` flattens them; the stored surface is always the flat standard one, and `view__read` shows it nested with its ids so an edit can name them.
- **Validate and retry.** A surface that fails is a failed result with up to five errors in the spec's format and words; the model tries again within the reply (the [tool loop](tools.md#the-loop-runtoolloop)'s 8 rounds). After three failed tries of the same tool in a reply the result says: "Ask in words instead", so the owner still gets the question.
- **The fallback if JSON is too much**, measured first: a `fields` shorthand for forms (`[{ label, kind, options? }]`, laid out by code), or an Express-like compact syntax compiled by the server. Neither is built until the owner's tries say so.

**What to measure when the owner tries models** (Debug shows each request and answer):

| Measure                     | How                                                                                                                                                                               |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Valid on the first try      | A fixed set of asks: "set up my email", "log a workout", "how did you sleep?", "make a view of my meals by day", "a chart of my weight", "add a protein column", "show it weekly" |
| Tries to valid, and gave up | Failed `form__ask` and `view__*` results per reply                                                                                                                                |
| Right, not only valid       | The inputs fit the question (a number for a number, a date for a date), every input bound and in the answer, labels plain, an edit that changed only what was asked               |
| Cost                        | Output tokens and seconds per surface, and context used (the guide's size)                                                                                                        |
| Constrained or not          | The same asks with the engine's grammar on and off, where it has one                                                                                                              |

## v1 and Later

**v1** is what is used now: the forms setup by talking needs, and views over records. The owner's three logs move to records in a change of their own, after ([The one-off conversion](#the-one-off-conversion)).

- `@jarvis/a2ui`: the core (types, Jarvis's catalog, zod per profile, `validate`, `nest`, the data model, the basic functions but `openUrl`, checks, `describe`), the Vue renderer for `Text`, `Row`, `Column`, `List`, `Card`, `Tabs`, `Divider`, `Icon` (names), `Button`, `TextField`, `CheckBox`, `ChoicePicker`, `Slider`, `DateTimeInput`, `Table`, `Stat`, `Chart` (line, bar), `SecretField`; the vendored schemas and the conformance tests.
- Forms: `form__ask`, the wait, the answer's route, the later answer as a message, the transcript and the bubble, the text on phones and messengers; `ToolAskAnswer.form` for code-built surfaces, which setup by talking's password box uses.
- Views: `assistant.view`, `ViewModel` (sources, open, call, problems), the routes, the API client, Assistant → Views, the place for `screen__open`, the bubble's screen, the `view__` tools, the skill's `collections` and `views`.

**Later**, each with its seam:

- **Approvals drawn as surfaces** (one renderer for every box): `ToolAskAnswer.form`.
- **Messengers drawing simple surfaces as buttons**, and forms a question at a time by voice and in text: `describe` and `simple(surface)`.
- **A chart or a table in a reply** (`view__show`: a saved view, or a one-off surface, drawn under a message): the renderer is there; the reply's parts are not.
- **A `files` source** (a workspace folder's notes as cards: title, path, first lines, opened with `openPlace`), and **images from the workspace**.
- **Sources that follow the view's inputs** (a week picker re-running the query): a source's `where` taking `@path` values, re-run on a renderer function `refresh`.
- **Pinned views in the side menu** ([Decided](#decided), 7).
- **`Diagram`**: Mermaid source written by the model (a flowchart in a view), drawn by the same host function as `Chart`.
- **`Modal`**, and **`openUrl`** for addresses the owner allows.
- **A skill exported with its collections and views**, and imported ([Skills → Later](skills.md#later)).
- **A compact format** for small models, if measured ([Local models](#local-models)).
- **Editing a view's JSON by hand** on its page, checked as the tools' is.

## Order of work

Each step tested before the next; server, then API, then client, as always. Forms come first: they are smaller, need no Records, and unblock setup by talking. **The A2UI work is steps 1 to 4**; steps 5 to 7 and 9 follow Records; step 8 is the owner's data, a change of its own.

1. **`@jarvis/a2ui`'s core**: the vendored schemas and `NOTICE`, `catalog/jarvis.json`, the zod per profile, `validate`, `nest`, the data model and the basic functions, `checkAnswer`, `describe`. Tests: the conformance fixtures against both validators, the catalog against `catalog_definition.json`, the package's imports.
2. **Forms on the server**: 📝 Form, `form__ask` (flatten, check, wait), `awaitForm` and the answer's route, `ToolCallRecord.form`, the later answer as a message with its `<form>` block, the refusals. Tests through the tool loop with the echo responder: answered, cancelled, expired then sent, stopped, a bad answer refused.
3. **The API client**, then **the renderer** (`@jarvis/a2ui/vue`, the form components) in Conversations and the bubble. **Tried by the owner**: forms with the local models ([what to measure](#local-models)).
4. **Code-built surfaces**: `ToolAskAnswer.form`, `SecretField`, the `secrets` part of the answer. This is [setup by talking](setup-by-talking.md#order-of-work)'s step 4 (the password box), built here and used there.
5. **Records** ([Ledger DB](ledger-db.md#order-of-work) step 8, its own design): the `user.*` collections, the Records tool, the query views share, a date with a time. After [Undo](undo.md) (step 7), whose `change` events views follow.
6. **Views on the server**: `assistant.view`, `ViewModel` (sources, open, call and its checks, problems), the routes. Tests: a view's call refused for another collection, a record that fails its schema, the `Jarvis-Change` header, undoing a view's edit.
7. **The API client, Assistant → Views** (the view components: `Table`, `Stat`, `Chart`, `List`, `Tabs`), the place for `screen__open`, the bubble's screen and actions.
8. **The conversion** of the three logs, with their views written by hand, **a change of its own**, not in A2UI's: the renderer tried on the owner's real data before any model makes a view.
9. **The `view__` tools** and the skill's `collections` and `views`; the three skills rewritten with Jarvis. **Tried by the owner**: making and changing views by voice with the local models; each undone.

## What to try

**System → A2UI** draws every component of Jarvis's catalog from fixed examples: a model's form (every kind of input, with Submit and Cancel), a tool's form with a password box, the Meals view (a figure, a box to add a meal, the meals by day with each day's total and a grand total, a row's Change and Delete), a view with tabs (figures, a line chart, a list drawn from the data, a button that opens the to-do), and charts (bars by day, a pie). Nothing is sent: what a button would send (a form's answer, a record function, a place to open) is listed under them, and a password typed is only counted. Try a required field left empty, a wrong email, a long note, the dark theme.

**Forms by voice or by typing, with the local model.** Any agent has 📝 Form (turn it off on the Tools screen to compare). Ask, in Conversations or the bubble:

- **"Log a workout"**: a form with the exercise, sets and weight; fill it in and press the button, and the model reads your answer as the call's result.
- **"How did you sleep?"**: times, a quality, perhaps chips; Cancel, and the model is told nothing was entered.
- **"Set up my email"**: the model should ask for the address and what it's for in one form, never the password (a form asking for one is refused; the password box comes with setup by talking's `vault__add_account`, which this builds the box for).
- Leave a form for 10 minutes: the reply goes on ("fill it in when you're ready"), and the form stays with **Send**; sending it is your next message, which the model reads with a `<form>` block.
- Stop a reply while its form waits: the form is kept as stopped.

What to look at, per model ([Local models](#local-models)): whether the first `form__ask` is valid (Debug shows the call and any `VALIDATION_FAILED` result), how many tries it took, whether the inputs fit the question, and whether it asks for one thing in words rather than a form of one field. On a phone the reply says "I've put a form on your screen"; on Telegram, "📝 A form is waiting on a Jarvis screen: …".

### Saved views on the server (step 6)

**There is no screen for views yet**: Assistant → Views, the renderer's view components and the `view__` tools are steps 7 and 9, and no view exists until one is made. Until then a view is seen only through **System → Database** (the collection `assistant.view`, each version kept) and the API (`/api/v1/assistant/view…`), and made only by code: a test, or the one-off conversion of the three logs (step 8). What can be tried:

- **The tests** (`apps/server/tests/models/view.test.ts`, `tests/view.test.ts`) build the Meals view of this page over a `user.meal` collection and open it, click its buttons, rename and delete it, and rename a field under it.
- **With a view in the file** (made by a script through `Model.view.create`), the API answers as the page will use it: `GET /api/v1/assistant/view` lists it with its problems; `GET …/view/:id/open` gives the `createSurface` with its rows and figures, relative dates worked out now; `POST …/view/:id/call` with a `callAgentFunction` adds, changes or deletes a record, answering `Jarvis-Change`.
- **System → History** then reads "You added the meal “Apple” (Meals)" for a button's change, and "You changed the view “Meals” (name)" for a rename, each undone with **Undo**. History's app filter has **Views** (its link goes to System → Database until step 7).
- **"Rename calories to kcal"** on a collection a view uses: `records__collections` and the change's answer name the view ("Views: Meals (view 12)"), and the view's problems say which parts no longer fit (`GET …/view/:id`).

## Built: notes

Decided while building step 6 (2026-12-05), each where the design left a choice:

1. **The types**: `ViewSchema` as sketched; the components stored as JSON (`z.record`, as a form's surface is) and checked with `validateSurface`; a source's name an identifier (`meals`), and not a key of the view's `dataModel` (a source fills `/<name>`). `ViewCreateSchema` is the model's, for the `view__create` tool (step 9) and the conversion (step 8): **no route makes a view**. `ViewUpdateSchema` is the route's, the words only (`name`, `icon`, `description`): what a view shows is changed by talking, and step 9 adds the shape `view__change` takes.
2. **Checked whole when made**; a change of words checks the name only, so a view a collection's change has broken can still be renamed. Its problems are shown, not a reason to refuse.
3. **Its sources go through `RecordModel.check`** (the design's `checkQuery`: the method's name in Records) for problems and `RecordModel.find(query, 'view')` to run (5,000 rows at most, 1,000 unless set), so relative dates are worked out by Records' clock in the machine's time zone.
4. **Opening answers `{ messages, problems, totals }`**: the one `createSurface`, the problems (drawn anyway: a source that no longer runs is `[]`, or `null` for a figure), and each rows source's `total`, so the page can say "more than shown".
5. **A call to a view that isn't there is `404 api.view.notFound`** (there is no surface to answer). Every other refusal is an `agentFunctionResponse` error, the request answered `200` with no change and no `Jarvis-Change`: `api.view.wrongSurface` (the call's `surfaceId` isn't `view_<id>`), `unknownFunction`, `argsInvalid` (an argument left unresolved, `{ "@path" }`, is one), `collectionNotAllowed`, and Records' refusals as the view's own keys: `recordInvalid`, `recordNotFound`, `collectionMissing`, `callFailed` for any other (a limit). The keys take no params (the renderer says them through `t()`); the error's `message` is the English words (the schema's, "user.meal: food is required"), for the model and the log. An `id` from a binding may come as digits in a string.
6. **A call's answer**: `addRecord`'s value is `{ _id, change }`, the others' `{ change }`; then an `updateDataModel` for each source of that collection, run again.
7. **The change's meta**: `ChangeAuthor` may name the `action` (the query's otherwise) and carries `viewId`; a view's button runs as `{ by: 'owner', action: 'view.addRecord', viewId }`, whatever query writes it, and its change is noted for the request's `Jarvis-Change`.
8. **History's words**: `ChangeSummary.via = { view, name }` from the meta's `viewId`, the view's name now, or its last when deleted since; the tools' sentence and the screens (`undo.line.via`, "{line} ({view})") add "(Meals)". The noun `view` and the app `view` are in `CHANGE_NOUNS` and `CHANGE_APPS`; the History filter's **Views** links to System → Database until the screen exists.
9. **`RecordModel.usedBy` is async** and returns the views that list the collection in `collections` **or read it in a source** (a view that only shows a collection breaks as well when it changes); `RecordModel` is given `views` by `createModels`, as the schedules are given `scripts`.
10. **Problems** are `{ kind: collectionMissing | fieldMissing | sourceInvalid | surfaceInvalid, collection, field, at, message }`, at most 20: `kind`, `collection` and `field` for the screen's words through `t()` (step 7), `message` in the Records tools' words for the model. A field is looked for in: a `Table`'s columns, grouping and row actions, and a `Chart`'s axes, when their `rows` is a whole source (`/meals`); a template over a source (its components' relative paths and `formatString`'s `${…}`); a record function's `collection` and keys. Names as written (case counts: a row's keys are exact). The surface is checked again with the catalog as it is then.
11. **The `change` events needed nothing new**: each change already names its collections, `assistant.view` for a view's own and `user.meal` for a button's; the page (step 7) filters them. No screen event of Views' own.
12. **`@jarvis/a2ui`** gained `CallAgentFunctionMessageSchema` (the route's zod for `callAgentFunction`, beside `ActionSchema`).
13. **Records' tools** name a collection's views through `usedBy` ("Views: Meals (view 12)"); the finer words of [When a collection's fields change](#when-a-collections-fields-change) ("uses km (its table, its add form)") come with the `view__` tools (step 9), from these problems.
14. **What is new in the file**: the collection `assistant.view` (version 1, its snapshot `tests/schemas/assistant.view.1.json`). No other schema changed; a change's meta may now hold `viewId` (the meta is free JSON). Nothing of the owner's data moved.

Decided while building steps 1 to 4 (2026-12-05), each where the design left a choice:

1. **The package's text** is mounted as it ships under `a2ui` in `en.ts` (as `ledgerViewer` is); a surface's own words (labels, titles, a model's or a tool's) are data, shown as written, never through `t()`. System → A2UI's examples are such surfaces: their words are sample data in `pages/system/a2ui-examples.ts`, the page's own text is in `en.ts`.
2. **`SurfaceMessage`** (a `createSurface` whose surface is whole) is what `buildForm` returns and what Jarvis stores and passes; `CreateSurfaceMessage` stays the wire's, its components optional.
3. **The stored form**: `ToolCallRecord.form = { title, surface, answer?, outcome, late? }`. The surface is stored as JSON (`z.record`), checked when it was made; the answer with the package's `ActionSchema`. `late`: answered after it expired, as a message. `approval.secret: true` when passwords were typed in a tool's form. A user's message carries `form: { callId, title, action }`. `assistant.message` is raised to **version 3** with its snapshot; every field is optional, so no migration step.
4. **A form's title** is an argument of `form__ask` (`title`, at most 120 characters), shown above the form and in the messenger's and phone's words.
5. **The tool loop shows a form while the tool runs**: `ToolContext.form(form)` is called with no outcome (the loop yields the call `waiting` with `form`), then with its outcome (kept on the done call). `form__ask` doesn't ask first: the form is its question.
6. **A tool's ask with a form** goes through the approval: `CallApproval.form`, checked against the `code` profile (a form that fails is the tool's bug: the call asks plainly, with no form). The answer comes on the approval route, `{ allow, always?, action?, secrets? }`: an Allow needs the form's answer (`400 api.conversation.formRequired`), which the form must take (`422 formInvalid`), a secret for each of its `SecretField`s (`422 secretMissing`) and none else (`400 secretNotAsked`); Cancel is a Deny, its action kept. The form's data replace the model's arguments of the same name (the tool's zod checks them again), so `args` keeps what ran. It waits 10 minutes, as `form__ask` does.
7. **Secrets**: the filter learns each before the run, labelled `[from a form: <slot>]` (`SecretFilter.set` takes where a secret came from); the latest `FORM_SECRETS_KEPT` (50) are kept while the server runs. As for the Vault's, a secret under 6 characters isn't replaced. The route's body is never logged; the approval's log line has no answer.
8. **Three tries**: `ToolContext.attempt` is the number of earlier failed calls of the tool in the reply (the `Toolset` counts them); `form__ask` says "Ask in words instead" from the fourth. A form not answered in time isn't a failure.
9. **Answered later**: the late answer is `POST …/message` with `form: { callId, action }` (empty text: the button's `userMessage`). Only a `form__ask` call whose form expired takes one (a tool's ask that expired wasn't done, and is asked again); a late Cancel is refused (`422 formInvalid`: there is nothing to cancel). The call's form becomes `answered`, `late`, and the message is saved, **in one change** (`appendMessages` takes the earlier message changed). A new conversation can't start with one (`404 formNotFound`).
10. **On the screens**: the box under a waiting call (`ToolApproval.vue`) draws its form in place of Allow and Deny; `ToolCallList.vue` draws a done call's form read-only (its data the answer's), or a model's expired form live with **Send** in place of Submit and no Cancel, with a line saying it goes as the next message. The bubble draws waiting forms as it draws approvals. A user's late answer shows "📝 <title>" in its card.
11. **A Text's Markdown** is the client's `renderMarkdown` with links dropped to their text (images and HTML are already refused). A Chart is drawn by the client's Mermaid (`drawing(source, theme)`).
12. **Phones and messengers**: the phone says "I've put a form on your screen: <title>." once and doesn't ask aloud; a messenger is sent "📝 A form is waiting on a Jarvis screen: <title>: <fields>" once, no buttons. A tool's ask with a form is the same: words only, answered on a screen.
13. **📝 Form is every agent's**, as the History tools are, and can be turned off on the Tools screen.
14. **The form's answer for the model** is the action's `context` (every input's value by its top key), in the call's result and in the `<form>` block alike.

## Decided

By the owner, 2026-12-05:

1. **Its own package**, `@jarvis/a2ui`, in `libs/a2ui/` (a library that never imports from `apps/` or `plugins/`).
2. **A form's answer**: the call waits 10 minutes and the answer is its result; after that the form stays live and an answer is the next message.
3. **The model may write nested components**, stored as the flat list.
4. **Zod at run time**, narrowed to what Jarvis draws; the official schemas checked in tests.
5. **Jarvis's own `Chart`, drawn by the client's Mermaid** ([Chart: drawn by Mermaid](#chart-drawn-by-mermaid)); not VegaChart.
6. **`view__create` and `view__change` don't ask**; `view__delete` does.
7. **Assistant → Views**, pinning to the side menu Later.
8. **The converted logs store what the skills work out** (sleep's minutes, the BMI); daily totals are the view's.
9. **A view's Delete doesn't confirm**: the Undo toast is enough.
10. **Forms and view changes are refused after the reply has read from outside.**
11. **No data of the owner's moves in the A2UI work**: the logs' conversion is a change of its own, after Records and Views.

## Later

- Everything in [v1 and Later](#v1-and-later)'s list.
- **Following A2UI's next versions**: the vendored schemas are versioned (`spec/v1_0/`); a 1.x adds a folder and a test run, Jarvis's catalog moves when there is something to draw.
- **The full basic catalog**, if a plugin (v3) brings surfaces of its own: a plugin's surface in the `form` profile at most, wrapped as outside text when the model reads its answer.
