# Ledger Viewer: the database, as it is

> **Status: design (2026-12-05), not built; for the owner's review.** A read-only viewer for a [Ledger DB](ledger-db.md) file, in the manner of MongoDB Compass or Studio 3T: the collections, their records, each record's versions, and the changes, who made them and when. A package of its own, `@jarvis/ledger-viewer` (`apps/ledger-viewer/`), the standalone companion of `@jarvis/ledger-db`, mounted in Jarvis as **System → Database**. The open questions are at the end ([Open questions](#open-questions)).

## Why

Since step 4 everything Jarvis keeps is in one file, `db.ledger`, and the only ways to see it are `npm run db -- dump` (all of it, as JSON, in a terminal) and `check`. When something looks wrong on a screen ("why is this to-do back?", "what did Jarvis write to that memory?", "what does the settings record really hold?"), the answer is in the file: the record, its versions, the change that wrote each, and who made it. The viewer shows that, on a screen, without reading the whole file.

It is a **technical, raw view**. It is not [System → History](undo.md) (the owner's everyday list of changes in sentences, with Undo); see [How it relates to History](#how-it-relates-to-history).

## What it is, and is not

- **Read-only.** v1 has no write route at all: no edit, no delete, no undo, no purge, no compaction. A bug in it can't change the database.
- **Of the package, not of Jarvis.** It knows Ledger DB's collections, versions, changes and typed JSON, and nothing of Jarvis's areas, apps, naming or meta. Jarvis gives it what it needs to know (which fields are secret, how to link a conversation) when it mounts it.
- **For large files.** Ledger DB is meant for many GB and millions of versions. The viewer reads the index, and a body only when it is shown: a page at a time, never a whole collection.
- **Core, not a module.** It reaches nothing outside Jarvis's own data, so by [the v3 rule](v3-plugins.md#the-principle-the-core-is-data-plugins-reach-the-outside) it is core; and a module can't have routes of its own yet ([Modules → Not yet](modules.md#not-yet-v3)). It is an `apps/` package, like `ledger-db`.

## The isolation boundary

### The options

| Option                                                                                                                                       | Reusable                                           | In Jarvis                                                                                                                                                 | Cost                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| **A. Jarvis's own screen**: routes in `router.ts`, a page in `apps/client`                                                                   | No                                                 | Fits every rule as is                                                                                                                                     | Least now; rewritten for any other project. Fails the owner's ask. |
| **B. A query library only**: the package turns a `LedgerDB` into plain, paged, JSON-safe answers; each project writes its routes and screens | The hard half                                      | Routes, API client and screen written by hand                                                                                                             | Every project writes the UI again                                  |
| **C. A library, an HTTP handler and Vue components** (recommended)                                                                           | All of it, in any server framework, in any Vue app | One mount line on the `authed` router, one API client call, one page that places the package's components in Jarvis's layout, text through `t()`          | One package with three parts                                       |
| **D. A self-contained page**: a built HTML page the handler serves, as Mongo Express does                                                    | Most: any project, with or without Vue             | An iframe or a page outside Jarvis's layout and theme; its own sign-in (Jarvis's token is in memory, a page apart can't carry it); text not through `t()` | A build step in the package; a second auth story                   |

**Recommended: C**, with D as [Later](#later), built from C's components. C keeps the viewer in Jarvis's layout, theme and text, and needs nothing new of Jarvis's auth; D would bypass all three.

### The package

```text
apps/ledger-viewer/
├── index.ts            the server part: createViewer, viewerHandler, the redaction and their types
├── client.ts           the client part: the Vue components and httpSource (exported as ./client)
├── types.ts            the wire types, plain interfaces shared by both parts (exported as ./types)
├── i18n/en.ts          its English text, keys to strings (exported as ./i18n)
├── package.json        @jarvis/ledger-db a dependency; zod a peer (as ledger-db's); vue an optional peer
├── README.md           how another project mounts it
├── src/
│   ├── server/
│   │   ├── viewer.ts       createViewer: the queries, over a LedgerReader
│   │   ├── scan.ts         paging by the index, filters, the scan budget
│   │   ├── redact.ts       the redaction rule, applied before any value leaves
│   │   ├── values.ts       a record as typed JSON, cut to size
│   │   └── http.ts         viewerHandler: paths and query strings to queries, zod-checked, errors as codes
│   └── client/
│       ├── LedgerViewer.vue        all of it in one, for a project with no layout of its own
│       ├── CollectionList.vue      the collections (a list, or the overview table)
│       ├── RecordTable.vue         a collection's records, paged
│       ├── RecordView.vue          a record: its JSON, header, versions, diff, parent and children
│       ├── ChangeList.vue, ChangeView.vue
│       ├── SchemaView.vue, HealthView.vue
│       ├── JsonTree.vue            typed JSON, the tags shown as what they are
│       ├── diff.ts                 the diff of two typed-JSON values (tested on its own)
│       ├── typed.ts                reading the tags for display
│       ├── location.ts             where the viewer is (a plain object, for the host's router)
│       └── source.ts               ViewerSource, and httpSource
└── test/
```

**Its imports, held by a test** (as `ledger-db`'s "stands alone" test):

| Part                       | May import                                             | Never                                                       |
| -------------------------- | ------------------------------------------------------ | ----------------------------------------------------------- |
| `index.ts`, `src/server/`  | `@jarvis/ledger-db`, zod, `types.ts`, Node's built-ins | Vue, anything of Jarvis, any server framework (no Express)  |
| `client.ts`, `src/client/` | Vue, `types.ts`, `i18n/en.ts`                          | `@jarvis/ledger-db` (at run time), Node, anything of Jarvis |
| `types.ts`, `i18n/en.ts`   | nothing                                                |                                                             |

So the server never loads Vue, the browser never loads the database, and nothing of Jarvis is imported anywhere: it could leave for a repository of its own with `ledger-db`.

### The server part

```ts
import { createViewer, viewerHandler } from '@jarvis/ledger-viewer';

const viewer = createViewer({
    db, // a LedgerDB; the viewer types it as a LedgerReader, so a write call doesn't compile
    file: '/path/to/db.ledger', // optional: for Check (the package's check(), reading the file read-only)
    redact: { collections: { 'auth.user': 'all', 'vault.*': 'all' }, fields: /password|secret|token|apiKey|hash|sealed|privateKey/i },
    meta: { columns: ['by', 'action'], filters: ['by'] }, // the change meta's fields worth a column and a filter; any shape otherwise
    limits: {}, // the defaults in Performance, below
    log // optional info/warn/error callbacks, as ledger-db's
});

const handle = viewerHandler(viewer); // (request: { method, path, query }) => Promise<{ status, body }>
```

- **`createViewer`** is the query interface: one async method per thing shown (below), each returning plain JSON-safe objects (`types.ts`). A project that wants no HTTP (a desktop app, a CLI) calls it directly.
- **`LedgerReader`** is the read calls of `LedgerDB` only (`listCollections`, `collection(name)` with `get`, `version`, `childIds` and the index reads, `listChanges`, `getChange`, `stats`, `damage`). The viewer takes that, so it can't write by construction, and a test checks the file's size and last change are the same after every query.
- **`viewerHandler`** is framework-agnostic: a method, a path relative to where it is mounted, and the query string in; a status and a JSON body out. It checks every parameter with zod, and answers `405` to anything but `GET`. Errors are codes, never sentences: `{ error: 'not-found' | 'bad-request' | 'busy' | 'too-large' | 'redacted' }`. A two-line adapter mounts it in Express, Fastify, Hono or `node:http`; the README shows Express's.
- **No auth of its own.** It is mounted behind the host's: Jarvis's `authed` router. The README says so in bold: never mount it where anyone can reach it.

### The routes

Relative to the mount (Jarvis: `/api/v1/system/database`). All `GET`.

| Path                                         | Query                                                                                                           | Returns                                                                                                                                                                                                                                                              |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/collections`                               |                                                                                                                 | Every collection, 0 and 1 included: number, name, kind, history, load, parent, schema version, documents, deleted, versions, bytes now and in history, its child collections, whether redacted                                                                       |
| `/collections/:name/schema`                  |                                                                                                                 | The JSON Schema now, and every version of the collection's record in collection 0: when, by which change, what changed (schema, rule, load, parent)                                                                                                                  |
| `/collections/:name/records`                 | `after`, `limit`, `order`, `deleted`, `id`, `parent`, `field` + `value`, `contains`, `sort` (start-loaded only) | A page of rows `{ id, v, at, change, bytes, deleted, preview }`, `next`, and for a scan `scanned` and `more`                                                                                                                                                         |
| `/collections/:name/records/:id`             |                                                                                                                 | The record: its value as typed JSON (redacted), its header (version, schema version written at, parent, bytes, offset, change, time), every version's index entry (no body), its parent and its children's counts by collection; or, when purged, the purge's change |
| `/collections/:name/records/:id/versions/:v` |                                                                                                                 | One version's value (`null` for a delete), with its change and time                                                                                                                                                                                                  |
| `/changes`                                   | `before`, `limit`, `collection`, `id`, `since`, `until`, `meta.<field>`, `purges`                               | A page of changes, newest first: id, time, meta, how many records, `undoes`, purged                                                                                                                                                                                  |
| `/changes/:id`                               | `after`, `limit`                                                                                                | The change and, a page at a time, each record it wrote: collection, id, version, the value before and after                                                                                                                                                          |
| `/health`                                    | `check=1`                                                                                                       | `stats()`, `damage()`, the space by collection; with `check=1`, runs `check` on the file (one at a time, `busy` otherwise) and returns its report, kept with its time until the next                                                                                 |

### The client part

- **Components, not a page.** `CollectionList`, `RecordTable`, `RecordView`, `ChangeList`, `ChangeView`, `SchemaView`, `HealthView`, and `JsonTree`; `LedgerViewer` arranges all of them for a project that has no layout of its own. A host places the parts in its own layout: Jarvis puts the collections in its right-hand panel and the rest in its page.
- **They talk only to a `ViewerSource`**: an interface with one method per route above, typed by `types.ts`. `httpSource(get)` builds one from a function `(path, query) => Promise<unknown>`, so the host decides how a request travels (its base URL, its token, its errors). A project without HTTP can implement `ViewerSource` over `createViewer` directly.
- **Where they are is a plain object**, `ViewerLocation` (`{ view: 'records', collection: 'assistant.todo', filter, id?, v? }`), given as a `v-model`. The host keeps it in its router's query, so back and forward, a reload and a pasted link all work; `LedgerViewer` keeps it in the URL's hash when no host does.
- **Links out are the host's**: an optional `link(target)` prop, `target` a meta field and its value (`conversationId`), or a change (`{ change: id }` → History), returning an `href` or null. Nothing is linked when the host gives none.
- **Styling: Bootstrap 6's classes.** The components are written in Bootstrap 6 markup (`table`, `btn-subtle`, `badge theme-*`, `fg-2`, `bg-2`, `text-sm`), checked against `bootstrap.css` as the client's rules say, plus a small scoped stylesheet for what Bootstrap has no class for (the JSON tree's indent, the diff's added and removed lines, from `--bs-*` variables so the dark theme follows). The host loads Bootstrap; the package doesn't. A project on another CSS gets readable, unstyled tables; a stylesheet of its own is [Later](#later).
- **Icons**: Font Awesome class names (`fa-solid fa-database`), as the rest of Jarvis; the host loads the font. A project without it sees the `aria-label`s and titles.

### Text: English, through the host's `t()`

The package's text is its own catalog, `i18n/en.ts` (keys to English strings, with `{name}` placeholders), exported as `@jarvis/ledger-viewer/i18n`. **Every component takes a `t(key, params)` prop**; left out, it uses its own catalog, so a project gets English with nothing to set up.

Jarvis does as it does for a module's text ([Modules → Its text](modules.md#its-text)): `apps/client/src/i18n/en.ts` puts the package's catalog under `ledgerViewer`, so its keys are in the one catalog and type-checked, and the page passes a `t` that prefixes them. All visible text still goes through Jarvis's `t()`, in English only, and nothing of the package's is hard-coded in a component. Error codes from the handler become `api.database.<code>` keys on Jarvis's side, so no English crosses the wire ([Mounted in Jarvis](#mounted-in-jarvis)).

## Mounted in Jarvis

| Where            | Name                                                                                                                                                                                                                                                                  |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Domain, area     | `database`, `system`                                                                                                                                                                                                                                                  |
| Menu             | `{ area: 'system', domain: 'database', about: 'the database, raw: collections, records, versions and changes' }` in `MENU_SCREENS`, after `config`; `menu.item.database`, `menu.card.database`, `ICONS.database` (`fa-database`)                                      |
| Route            | `authed.get('/system/database/*path', this.database.handle)`: Express 5's wildcard, on the `authed` router, so it needs the access token like any route                                                                                                               |
| Routes object    | `this.database.handle`: a plain function that calls the package's handler with the path after `/system/database` and the query, sends its body, and turns an error code into `AppError` (`api.database.notFound`, `badRequest`, `busy`, `tooLarge`, `redacted`)       |
| Where it is made | `Server` creates the viewer from `Database`'s ledger, which hands it out as a `LedgerReader` only (`db.reader()`): models still never touch the ledger; the file's path for Check; the redaction and the meta below                                                   |
| Log              | A child logger, module `DB` (already in `LOG_MODULES`)                                                                                                                                                                                                                |
| API client       | `api.database.get(path, query)`: one method, since the route is one; the page wraps it with `httpSource`. Its types are the package's (`@jarvis/ledger-viewer/types`), imported as types only, not written again by hand: they would only drift. _(Open question 3.)_ |
| Page             | `pages/system/DatabasePage.vue`: `PageHeader` (title, a refresh button, the panel button), `CollectionList` in a `SidePanel`, the page's tabs (Records, Changes, Health) from the package's components; `ViewerLocation` kept in the route's query                    |
| Text             | `system.database.*` for the page's own few strings; the package's under `ledgerViewer.*`; `api.database.*` for the errors                                                                                                                                             |
| Deploy           | `@jarvis/ledger-viewer` added to `LOCAL_PACKAGES`, as `ledger-db` is                                                                                                                                                                                                  |

**Jarvis's redaction**: `auth.user`, `auth.key`, `auth.session`, `vault.key`, `vault.account`, `vault.apiKey` fully ([Safety](#safety)); and the field rule everywhere, which catches an MCP server's `env` and an engine's `apiKey` in `settings.*`, `ai.device`'s `tokenHash`, and the like.

**Jarvis's meta**: `{ by, action, conversationId? }` ([Database → Who made a change](database.md#who-made-a-change)): `by` and `action` as columns, `by` as a filter (owner, jarvis, system), `conversationId` linked to Assistant → Conversations.

## What it shows

### The screen

```
┌ System → Database ─────────────────────────────────────────── [⟳] [▤] ┐ ┌ Collections ────────────────┐
│ assistant.todo   [Records] [Changes] [Schema] [Health]                │ │ Filter…                     │
│ ─────────────────────────────────────────────────────────────────────  │ │ 0  system.collection     24 │
│ Filter: [ id │ field = value │ contains ]  ☐ deleted   Sort: _id ▾    │ │ 1  system.change      8,412 │
│                                                                        │ │ 2  auth.user        🔒    1 │
│ _id              v  changed            bytes  preview                  │ │ …                           │
│ 223633158776834  4  today 15:12 owner    57  {title:"Buy milk",done…}  │ │ 14 assistant.todo  ⟳ S    83 │
│ 223633158776901  1  Mon 09:03 jarvis     61  {title:"Call Zoe",due:…}  │ │ 22 assistant.message ⟳ D 1,176│
│ …                                                                      │ │ …                           │
│                                                    [Next 50 ›]         │ │ db.ledger 2.4 MB, 71% wanted│
│ ┌ Record 223633158776834 · v4 of 4 · schema v1 ───────────────────────┐ │ └─────────────────────────────┘
│ │ [JSON] [Versions] [Children]                                        │ │   ⟳ history forever
│ │ { "_id": 223633158776834,                                          │ │   S load at start, D on demand
│ │   "listId": 223633158770001  ↗ assistant.todoList                  │ │   🔒 redacted
│ │   "title": "Buy milk",                                             │ │
│ │   "done": true,                                                    │ │
│ │   "createdAt": 2026-12-04 14:03:11  (date) }                       │ │
│ │ v1 Mon 09:01 owner · v2 … · v3 deleted · v4 today 15:12 (undo)     │ │
│ │ Compare [v2 ▾] with [v4 ▾]:   - "done": false   + "done": true     │ │
│ └────────────────────────────────────────────────────────────────────┘ │
└────────────────────────────────────────────────────────────────────────┘
```

On a narrow screen the panel slides over the page, as every panel does ([Client → The right-hand panel](client.md#the-right-hand-panel)), and the record opens below the table, full width.

### Collections

The panel lists them by number, each with its count and marks for its rules; the page's **Overview** (no collection chosen) is the same as a table:

| Column         | From                                                                                                                       |
| -------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Number, name   | `listCollections()`                                                                                                        |
| Kind           | `code`, `file` or `none` ([Ledger DB → Schemas](ledger-db.md#schemas))                                                     |
| History, load  | `forever` / `none`; `start` / `demand`                                                                                     |
| Parent         | its field and collection, linked                                                                                           |
| Schema version | `version`                                                                                                                  |
| Documents      | current; and deleted, as a second figure                                                                                   |
| Versions, size | all versions; bytes of the current versions and of history, from the index ([Needs from Ledger DB](#needs-from-ledger-db)) |

Collections 0 and 1 are listed first, as the system's. Choosing collection 0 opens Schema for each collection; choosing 1 opens Changes.

### Records

- **A page at a time**, by `_id` (Ledger DB's ids sort by when they were made), newest or oldest first, 50 a page (up to 200), with **Next** and **Previous** by cursor, never by skip: a deep page costs what the first does, and a record added meanwhile doesn't shift them.
- **Each row** is from the index: id, version, when and by whom it last changed, its size; and a one-line preview of the body, cut at 200 characters. For a collection read on demand, the preview is read for that page's 50 records only.
- **Filters**, one at a time in v1:
    - **id**: one record, from the index.
    - **parent**: the records of one parent, from the index (`p`): a conversation's messages.
    - **field = value**: a field (a dot path, `due.at`) equal to a value (read as JSON when it parses, else text).
    - **contains**: text anywhere in the record's JSON, ignoring case.
    - **deleted**: records whose last version is a delete, from the index.
- **Sorted** by any top-level field in a collection held in memory (`load: 'start'`); a collection read on demand sorts by `_id` only, since a sort by a field would read every body.
- **A field or text filter on a collection read on demand is a scan with a budget** ([Performance](#performance)): "Scanned 5,000 of 1,176,302: 3 found. **Go on**". Each Go on carries a cursor, so nothing is read twice.

### A record

- **JSON**, as a tree folded below the second level, with **typed values shown as what they are**: a `{"$date": …}` as the date in local time (the ISO string on hover), a `$bigint` as the number with a `bigint` badge, `$bytes` as its size and the first 64 bytes in hex, `$map` and `$set` as such, `$regex`, `$number` (`NaN`, `-0`), `$undefined`, and a `$literal` shown as the plain object it is ([Ledger DB → Values JSON can't hold](ledger-db.md#values-json-cant-hold)). A record that is bytes whole is its size and the first 256 bytes in hex. **Copy** copies the JSON.
- **The value is as the app reads it today**: decoded by its schema, old versions carried forward by the migrations. When a version was written at an older schema version, the header says so ("written at schema 1, shown at 3"). The body exactly as stored is [Later](#later).
- **Its header**, from the index: version, schema version written at, parent, body size, offset in the file, the change that wrote it and when.
- **Versions**: every version, from the index, with its change, time and who; a delete is a version ("deleted"); an undo's version says which change it undid. A version's body is read only when it is opened. **Compare** any two: a diff of their typed JSON, field by field (added, removed, changed), with unchanged fields folded. A `none` collection has only its current version, and says so.
- **Parent and children**: the parent's id links to it; for each collection whose parent is this one, how many children it has (from the index) and a link to the Records filtered by this parent.
- **A purged record** shows only the purge: "Purged in change 223633158790001, by owner, on 4 Dec": nothing of what it held, because nothing is left.

### Changes

- **Newest first, a page at a time** (50), by cursor. A row: time, the change's id, the host's meta columns (Jarvis: who, action), how many records and in which collections, and marks: **undo** (with the change it undid, linked), **purge**, **system** (collection 0's).
- **Filters**: who (the host's meta filters: Jarvis's `by`), a collection, a record (from a record's Versions), a time range.
- **A change opens** to its records, 50 at a time: for each, the collection, id, version, and the value before and after, as a diff; a delete shows the value before; an insert the value after; a purge the ids only. Links to each record and, in Jarvis, to the conversation and to the change on System → History.

### Schema

A collection's JSON Schema now, as a tree, and its history: every version of its record in collection 0, with when, which change, and what changed (the schema, the history rule, the load, the parent, the name), any two compared as a diff. For a collection kept in the file, its migration steps (`{ rename: […] }`) are shown with the version they led to.

### Health

- **From the index, at once**: the file's size, what is still wanted (`stats()`), and so what a compaction would free; a purge whose rewrite is pending; the damage found at the last open or compaction (`damage()`), each with its offset and reason.
- **Check** (a button): the package's `check` on the file, read-only, beside the open database: every header and body checked, an unfinished change at the end, blocks no change names, records their schemas refuse, and the space by collection. It reads the whole file, so it runs on request only, one at a time, and its report is kept with its time until the next.

## Safety

- **No write route, and no write call.** The handler answers only `GET`; the core holds a `LedgerReader`, so a write doesn't compile; a test runs every query and checks the file is unchanged. The viewer never calls the access signal either ([Ledger DB → What is used](ledger-db.md#what-is-used-the-access-signal)): looking is not using.
- **It must not widen what a session can read.** Today no Jarvis route returns a password hash, a signing key, a session's hash, a device's token hash or a Vault secret, sealed or not. The viewer must not be the first, so **redaction is on the server, in the package, before any value leaves**:
    - **Redacted collections** (Jarvis: `auth.*`, `vault.*`) are **listed, with their counts and rules, and their records shown masked**: the record's shape, every key and its type, with each value replaced by `redacted` (strings by their length), except `_id`. Hiding them would make the collection list lie about what is in the file; showing them masked shows the shape, which is in the schema anyway, and nothing else. _(Open question 1.)_
    - **Redacted fields** anywhere, by name (Jarvis's pattern above), masked the same way.
    - **Everywhere a value goes**: rows' previews, a record, its versions, a change's before and after, diffs (a masked field "changed", never its values).
    - **Filters run on what can be seen**: a field filter on a masked field, or a text filter in a redacted collection, is refused (`redacted`), so a filter can't be used to guess a secret one character at a time.
- **Secrets' history is not kept anyway**: these collections are `none`, so their old versions leave the file at the next compaction. The viewer shows the versions still in the index, masked.
- **Purged is gone**: a purged record shows its purge's change and ids only ([Ledger DB → Purge](ledger-db.md#purge)).
- **Behind the access token**, on the `authed` router, like every route. The package has no auth and says so.

## Performance

The rule: **the index answers, a body is read only to be shown, and every answer has a limit.**

| What                                     | Costs                                                                                            | Limit (default, the host can lower)   |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------- |
| Collections, counts, sizes               | The index only                                                                                   |                                       |
| A page of records by id, parent, deleted | The index, then 50 bodies for the previews (none for a collection held in memory)                | 50 a page, 200 at most                |
| A field or text filter, held in memory   | A loop over the decoded records, in memory                                                       | Pages as above                        |
| A field or text filter, read on demand   | A scan: reads bodies in id order until the page is full or the budget is spent; returns a cursor | 5,000 bodies or 1 s a request         |
| A record                                 | One body; its versions from the index                                                            | A value over 1 MB is cut, and says so |
| A version, a diff                        | One or two bodies                                                                                |                                       |
| Changes                                  | The index for time and order; 50 change bodies a page                                            | 50 a page                             |
| A change's records                       | Two bodies each (before and after)                                                               | 50 records a page                     |
| Long strings in a preview or a tree      | Cut at 200 characters in a row, 10,000 in a record, "+ 12,345 more"                              |                                       |
| Bytes                                    | The first 256 bytes, never the whole                                                             |                                       |
| Check                                    | The whole file, read once                                                                        | One at a time                         |

- **Reads go through the package's read calls**, which wait while a compaction moves the file, so the viewer never reads a moved offset ([Ledger DB → In memory](ledger-db.md#in-memory)). Reads run beside the writes and never wait on them.
- **Nothing is cached by the viewer** on the server, beyond Check's report: the database's index is the cache, and the operating system keeps what was read recently.
- **The client keeps one page** of each list; leaving a view lets it go.

### Needs from Ledger DB

The package's public calls almost suffice, but a few read whole collections or every change body where the index would do. Small, read-only additions to `@jarvis/ledger-db`, each with tests, to be written into [Ledger DB → Its calls](ledger-db.md#its-calls) when built (they help [History](undo.md) the same way):

| Addition                                                                                                                                                                                         | Why                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `collection.entries({ after?, before?, limit, order?, deleted?, parent? })`: current versions from the index, `{ id, v, deleted, parent, change, at, bytes, type, schemaVersion }`, no body read | Paging by cursor, deleted records, sizes and times without reading bodies. Today `ids()` returns every id at once, and `find` reads every body of a collection read on demand. |
| `collection.versions(id)`: every version's index entry, no body                                                                                                                                  | `history(id)` reads every version's body; a record with thousands of versions would read them all to list them.                                                                |
| `stats()` by collection: documents, deleted, versions, current and history bytes, from the index                                                                                                 | The sizes `check` gives, without reading the file.                                                                                                                             |
| `listChanges({ before? , purges? })`, with time and `x` taken from the index before a body is read                                                                                               | Today a time filter reads the bodies of every newer change first, and deep pages start over from the newest. `purges` finds a purged record's purge.                           |
| Change bodies read for a listing not kept in the engine's cache (or the cache bounded)                                                                                                           | Listing every change of a large file would otherwise keep every change body in memory.                                                                                         |

Until they are built the viewer works on today's calls, with the limits above held by stopping early; they are step 1 of the [order of work](#order-of-work) so that it never has to.

## How it relates to History

[Undo](undo.md) designs **System → History**: the owner's list of changes, in sentences ("Jarvis deleted the list 'Groceries' and 12 to-dos"), by app, the server's hidden, with Undo and Redo, and a history component on each record's own screen. The viewer is a different view of the same changes:

|                      | System → History ([Undo](undo.md))                             | System → Database (this)                                                 |
| -------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------ |
| For                  | Everyday: what happened, and taking it back                    | Looking under the hood: what is stored, exactly                          |
| Shows                | Changes, named by Jarvis's layer (nouns, verbs, titles)        | Collections, records, versions, changes, schemas, the file's health, raw |
| The server's changes | Hidden by default, never undone                                | Shown like any other                                                     |
| Acts                 | Undo, Redo, Restore                                            | Nothing (v1)                                                             |
| Code                 | Jarvis's: `ChangeModel`, `/system/change`, `ChangeHistory.vue` | The package's: `@jarvis/ledger-viewer`, `/system/database`               |

- **No duplication of what History does.** The viewer doesn't name changes in words, offer undo or hide anything by Jarvis's rules; History doesn't show raw JSON, headers, schemas or collections. Both read the ledger's changes; the additions above serve both.
- **Linked both ways.** A change in the viewer links to it on History (the host's `link`); a change on History gets a small **Raw** link to `/system/database?change=<id>`.
- **History may use the viewer's diff** (`diff.ts`, `JsonTree`) for a setting's or a record's before and after, if it wants a JSON view; that is History's choice, not needed by either.
- **Built in either order.** Neither needs the other; the links appear when both are there.

## v1 and Later

**v1** is the viewer: the collections, records, a record with its versions and diff, parent and children, changes, schema, health and Check; read-only, redacted, paged; the package with its server part, handler and components; mounted as System → Database.

## Later

Each has its seam now, and no code:

- **Editing** a record, through its schema, as a change with meta `{ by: 'owner', action: 'database.edit' }`, so History lists it and Undo takes it back. Seam: the core takes a `LedgerReader`; editing would take the full `LedgerDB` under a separate, opt-in `editable` option, and add `PUT`/`DELETE` routes behind it.
- **Purge from the screen**, with a confirmation naming what goes; and **compact** from Health. The same seam.
- **A query language**: MongoDB's filter operators (`$lt`, `$in`, `$exists`) once Ledger DB has them ([Ledger DB → Later](ledger-db.md#later)), combined filters, and a saved query. The filter is one object in `ViewerLocation`, so it grows there.
- **Export**: a record, a page, a collection, or a filter's result as JSON (typed JSON, redaction kept), streamed; and a value over the size limit downloaded whole.
- **Another file**: a backup's snapshot, or any `.ledger` file, opened read-only beside the live one. Seam: the core takes any `LedgerReader`; this needs a read-only open in Ledger DB (`LedgerDB.open({ readOnly: true })`: no declarations synced, nothing cut back, nothing compacted). With it, **compare a record now with the backup's**.
- **The body as stored**: the header line and the body exactly as in the file, before migrations and decoding: for a damaged block, a record a schema refuses, or an old version at its old schema.
- **The self-contained page** (option D): `LedgerViewer` built into one HTML page with its own small stylesheet, served by the handler at its root, for a project without Vue or Bootstrap, and **`npm run db -- view <file>`** opening it on a file on this machine.
- **Live**: the lists following new changes through `watch()`, as a stream.
- **Indexes on a field** shown with the collection, once Ledger DB has them.
- **A stylesheet of its own** for hosts without Bootstrap 6.

## Order of work

Each step tested before the next; nothing on screen until the server part answers.

1. **Ledger DB's read additions** ([Needs from Ledger DB](#needs-from-ledger-db)): `entries`, `versions`, `stats` by collection, `listChanges` by cursor with the index first, the bounded change-body cache. Tests in `apps/ledger-db/test/`, including that none reads a body it doesn't return.
2. **The package's server part**: `createViewer` over a `LedgerReader`, the paging and the scan budget, typed JSON out, cut to size, redaction; tests on a `MemoryStorage` database with every typed value, a collection read on demand of 100,000 records (a page reads 50 bodies; a scan stops at its budget), redacted collections and fields (no secret in any answer, filters refused), purged records, and the file unchanged after every query. The standalone test of its imports.
3. **The handler**: paths and query strings to queries, zod, codes, `405` for anything but `GET`; tests by request.
4. **Mounted in Jarvis's server**: `db.reader()`, the viewer made by `Server`, `this.database.handle` on the `authed` router, `api.database.*` keys in `en.ts`, `api.database.get` in the API client with its test.
5. **The client part**: `JsonTree` and `diff.ts` first, tested as plain `.ts` (every tag, nested; a diff of added, removed, changed and moved fields); then the components, each on `httpSource` over a stub.
6. **System → Database**: the menu entry, the page, the panel, the location in the route's query, the links; the text under `ledgerViewer` and `system.database`.
7. **Tried by the owner** on the real `db.ledger`, with the dev server running on it: the viewer only reads.

## Open questions

1. **Secret collections: masked, or hidden?** Recommended: **listed and masked** (shape and counts, every value but `_id` redacted), as above. The other choice is to leave `auth.*` and `vault.*` out of the viewer altogether; safer by a little, but the list would no longer be the whole file.
2. **One package, or two?** Recommended: **one**, `@jarvis/ledger-viewer`, with a server and a client part (`.` and `./client`), as `@jarvis/module-browser` has its `./client`; a test keeps the two apart. Two packages (`-server`, `-client`) would only matter if a project wanted one half without the other's `package.json`.
3. **The API client's types: the package's, or written again in `apps/api`?** Recommended: **the package's**, imported as types (`@jarvis/ledger-viewer/types`), with `api.database.get(path, query)` as the one method. It bends two rules ("one method per route", "types written by hand in `apps/api`"), because the route is one and its types belong to a package meant to leave Jarvis; a hand-written copy would only drift. The other choice is a method per route in `apps/api`, typed by hand.
4. **The name**: `@jarvis/ledger-viewer` and System → **Database** (recommended: the screen says what it shows, the package says what it views); or **Ledger** for both.
5. **v1's filters: one at a time, or combined** (a parent _and_ a text)? Recommended: **one at a time** in v1, since that is what is needed to find a record; combined filters come with the query language ([Later](#later)).
