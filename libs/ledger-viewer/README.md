# Ledger Viewer

**A read-only viewer for a [Ledger DB](../ledger-db/README.md) file**, in the manner of MongoDB Compass: the collections, their records, each record's versions, the changes (who made them and when), the schemas and the file's health. One package, three parts that only work together:

| Part      | What                                                                                                                     | Imports                                            |
| --------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| `server/` | `createViewer` (the queries, over a read-only `LedgerReader`), `viewerHandler` (the routes, in no framework), `loadMask` | `@jarvis/ledger-db`, zod, `api/`, Node's built-ins |
| `api/`    | The routes (`ROUTES`), the wire types, and the API client: `ViewerSource` and `httpSource(request)`                      | nothing                                            |
| `client/` | Vue components in Bootstrap 6's markup, that talk only to a `ViewerSource`                                               | Vue, `api/`, `i18n/`                               |
| `i18n/`   | Its English text, `domain.leaf` keys                                                                                     | nothing                                            |

Exported as `.` (the server part), `./api`, `./client` and `./i18n`. Its one dependency is `@jarvis/ledger-db`; zod and Vue are peers (Vue only for the client). A test holds the imports to this table.

> **It has no auth of its own. Never mount it where anyone can reach it:** behind your app's sign-in, like any route that shows your data.

## The server

```ts
import { createViewer, loadMask, viewerHandler } from '@jarvis/ledger-viewer';

const viewer = createViewer({
    db, // a LedgerDB, typed as a LedgerReader: a write call doesn't compile
    file: '/path/to/app.ledger', // optional: for Check, which reads the file read only
    mask: loadMask('/path/to/ledger-viewer.mask.json'), // optional: mask.default.json when left out
    meta: { columns: ['by', 'action'], filters: ['by'] }, // your change meta's fields worth a column and a filter
    limits: {}, // DEFAULT_LIMITS: 50 a page (200 at most), a scan 5,000 bodies or 1 s, a value cut at 1 MB…
    log // optional info/warn/error callbacks
});
const handle = viewerHandler(viewer); // ({ method, path, query }) => Promise<{ status, body }>
```

Mounted in Express (two lines; any framework the same way):

```ts
router.get('/database/*path', requireSignIn, async (request, response) => {
    const { status, body } = await handle({ method: request.method, path: request.path.slice('/database'.length), query: request.query });
    response.status(status).json(body);
});
```

The routes, all `GET`: `/collections`, `/collections/:name/schema`, `/collections/:name/records`, `/collections/:name/records/:id`, `/collections/:name/records/:id/versions/:v`, `/changes`, `/changes/:id`, `/health` (see `api/index.ts` for their queries and answers). Anything else is `405`. A refusal is `{ error: code }`, never a sentence: `not-found` (404), `bad-request` (400), `busy` (409, a Check already running), `too-large` (413, a page over the limit), `masked` (403, a filter on what the mask hides). Any other error (the database closed) is thrown, for your error handler.

**What it reads.** Rows are records' headers, from the index: no body is read for a page unless previews are on (50 bodies). A field or text filter on a collection read on demand is a scan with a budget, and says how far it got; going on carries a cursor. Pages go by cursor, never by skip. Nothing is cached but Check's last report. It never writes and never calls the access signal.

## The mask file

What is secret is yours to say, in a JSON file of glob patterns (`*` any run of characters, case ignored), read once with `loadMask(path)` and checked: a file that isn't one stops the start rather than showing everything.

```json
{
    "collections": ["auth.*", "vault.*"],
    "fields": ["password*", "*secret*", "*token*", "*Hash", "apiKey", "privateKey", "env"]
}
```

- A **masked collection** is listed, with its counts and rules, and its records shown whole: every key and the type of each value, each value replaced by `{ "$masked": "string", "length": 12 }` and the like, except `_id`.
- A **masked field**, by its name at any depth, is masked the same way, in every collection.
- Everywhere a value goes: rows' previews, a record, its versions, a change's before and after (a masked field "changed", never its values), the change meta. A filter on a masked field, or a text filter in a masked collection, is refused (`masked`); a text filter never matches a masked value.
- With no file, `mask.default.json`: no collections, and `password*`, `*secret*`, `*token*`, `*Hash`, `apiKey`, `privateKey`. Your file replaces it whole.

## The client

```vue
<script setup lang="ts">
import { LedgerViewer, httpSource } from '@jarvis/ledger-viewer/client';

const source = httpSource((path, query) => fetch(`/api/database${path}?${new URLSearchParams(query)}`).then((r) => r.json()));
</script>

<template>
    <LedgerViewer :source="source" />
</template>
```

`LedgerViewer` is all of it, kept in the URL's hash. A host with a layout of its own places the parts instead: `CollectionList` (a list for a panel, or the overview table), `ViewerMain` (the tabs and what each shows), or each of `RecordTable`, `RecordView`, `ChangeList`, `ChangeView`, `SchemaView`, `HealthView`, `JsonTree`, `DiffView`. Each takes:

- `source`: a `ViewerSource`. `httpSource(request)` makes one over your request function, so your base URL, token and errors are yours; a project with no HTTP passes `createViewer(…)` itself.
- `v-model`: a `ViewerLocation` (`{ view, collection?, filter?, id?, change?, … }`), a plain object to keep in your router's query (`toQuery`, `fromQuery`).
- `t(key, params)`: your translate function, for the keys of `i18n/en.ts`. Left out, the package's English.
- `describe(error)`: an error from your request function as a sentence. Left out, a general one.
- `link(target)`: links out, `{ meta: 'conversationId', value }` or `{ change: id }`, to an `href` or null.

Your app loads Vue, Bootstrap 6 and Font Awesome; the package brings none of them, and has a small scoped stylesheet for the tree and the diff, from Bootstrap's `--bs-*` variables.

## Tests

`npm test` in this folder: the queries on a database in memory (every typed value, 100,000 records read on demand, masked collections and fields with no secret in any answer, a purge, the file unchanged after every query), the handler by request, `httpSource` against it, the client's plain parts, each component on a stubbed source, and the imports.
