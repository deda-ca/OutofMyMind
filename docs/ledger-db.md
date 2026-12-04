# Ledger DB: one file, written a record at a time, every version kept

> **Status: step 1 built (2026-12-04): the database itself, the package `@jarvis/ledger-db` ([The package](#the-package)), with its tests. Jarvis doesn't use it yet: that is step 2 ([Order of work](#order-of-work)).** Designed 2026-12-02; the format (JSON lines), collection 0, purge and the undo rule decided by the owner on 2026-12-04. Replaces how [the database](database.md) keeps its data: `db.json` rewritten whole on every change, conversations and texts to read aloud one file each, transcripts in JSON-lines files. Every change becomes a version, and changes can be undone and redone. The queries (`db.auth.user.findOne(id)`) stay as they are, so no model, route or test of a model changes. Based on the owner's **Vault DB** project (`~/Projects/vault-db`, v3), brought into Jarvis and reworked for it, not copied: see [What changes from Vault DB](#what-changes-from-vault-db). In Jarvis it is **Ledger DB** (renamed 2026-12-03, so that "Vault" names the [password manager](vault.md)): written in order, never erased, every change a version. Below, "Vault DB" always means that project.

## Why

Every change to `db.json` writes the whole file, 152 KB today, and every new message rewrites its whole conversation (the largest is 345 KB, after two days). Both grow, and so does what changes all the time: to-dos, voice clips, notifications, schedules, memories, transcripts. And there is no undo: a change, by you or by Jarvis, replaces what was there. Only memories keep a history, each in an array inside the memory.

What it must not be: SQLite, MongoDB, or any other third-party store. It is ours, small enough to read in a sitting, and every record in it is JSON you can read.

## What this is

Not another general database: there are plenty, and the storage underneath here is deliberately the plainest part (an append-only log with an index in memory, a shape proven by others). What there isn't, for a private assistant, is **one local store for everything an AI agent knows and does**, built around what an agent needs:

1. **The record of truth.** The apps' data (to-dos, memories, people, conversations, transcripts) and the collections Jarvis makes for itself, each with a schema, so the agent and the screens read the same well-formed records.
2. **What happened, and taking it back.** Every change kept, with who made it (you, Jarvis, the server), when, and in which conversation; undo and redo by change. An agent that acts for you will sometimes act wrongly, and this makes every action reversible and accountable.
3. **Finding it again.** One search across every kind of thing (records, messages, transcripts, workspace files, skills), by words and by meaning together, so the agent can find what it is looking for without knowing where it was kept.

It is built for Jarvis first, and only what Jarvis uses, in two layers: the **database**, a package of its own with no dependencies ([The package](#the-package)): lines, versions, changes, codecs, undo, purge, compaction, plain and small; and **Jarvis's layer** on it, in `apps/server/src/db/` (the queries, the schemas, who made a change, search), where its value is.

## Goals

1. **A change writes only what changed**, not the file, and not a whole conversation.
2. **Every change is a version.** Any record can go back to an earlier version; a change can be undone and redone, whoever made it. Old versions are let go by a rule per collection, and [compaction](#compaction) takes their space back.
3. **One file for all of Jarvis's records**, `db.ledger`. The data folder holds four things: the settings, the database, the workspace and the cache ([What lives where](#what-lives-where)).
4. **Nothing is lost to a crash.** A crash at any moment leaves each change done whole or not at all.
5. **The rules of today hold**: a record is checked by its schema before it is written; a query returns a copy; a damaged record is never overwritten; the queries are async and grouped `db.<area>.<entity>`.
6. **Readable.** The file is JSON lines: every line one JSON object, a record and its header fields together, so it reads with `less` and `grep`. A command prints the current records as plain JSON, and loads plain JSON back.
7. **Jarvis can keep records in it too**: collections it makes when you ask it to keep track of something ([Collections Jarvis keeps](#collections-jarvis-keeps)).
8. **Search is built on it, not into it.** The database tells whoever listens that a record changed; the word index and the embeddings listen ([Search](#search)). They are a design of their own, [Search](search.md), and a release of their own.

## What lives where

The data folder's layout ([Configuration → The data folder](config.md#the-data-folder)), with the ledger in it:

```text
<dataDir>/
├── workspace/      your files, shown on Assistant → Workspace
├── system/         everything Jarvis needs to run
├── .env
└── config.jsonc
```

```text
system/
├── data/        db.ledger (today db.json, conversations/, readings/, transcripts/)
├── media/       attachments/, dictations/, people/, voices/
├── modules/     one folder per module: browser/, calendar/, contacts/, mail/, weather/, web/ (and each one's cache/)
├── scripts/     runs/, state/, undo/, versions/
├── models/
├── engines/     files generated for the engines
├── secrets/     .key-encryption.key, .admin-password, tls/
├── logs/        Jarvis's logs and logs/engines/
├── backups/     the backup zips, and the config editor's copies
└── server.lock
```

A module's data always goes in `system/modules/<id>/`, and a new feature picks one of these groups rather than adding a folder at the top.

| Part                                                                                   | What                                                                                                                                                                                                                                 | Changed by                                    |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| **Settings**: `config.jsonc`, `.env`, `system/secrets/`                                | How Jarvis starts (the port, TLS, the data folder, the logs, backups), and its secrets. Everything set on a screen is a record ([Settings](#settings)).                                                                              | Hand. Rarely.                                 |
| **Database**: `system/data/db.ledger`                                                  | Every record: the user and sessions, agents, skills, memories, to-dos, schedules, notifications, people, voice clips' details, conversations and their messages, texts to read aloud, transcripts, and the collections Jarvis keeps. | The app and Jarvis, all the time. Versioned.  |
| **Workspace**: `workspace/`                                                            | Your files: notes, recipes, receipts, anything you or Jarvis write as a document. Folders you browse on Assistant → Workspace.                                                                                                       | You and Jarvis, as files.                     |
| **Cache**: `system/modules/<id>/cache/` (the module's that fetched it: `…/web/cache/`) | What Jarvis fetched or made to refer back to: web pages and PDFs it read, references, downloads, things worked out once. Files, not records.                                                                                         | Jarvis. **Safe to delete**, whole or in part. |

The rule: **a record goes in the database; a document goes in the workspace; what can be fetched or made again goes in the cache.** A contact, a to-do or an oil change is a record (fields you look up, sort and filter). A note or a meal plan is a document (text you read and edit whole). A web page Jarvis read for a question is cache: kept for reference, and nothing breaks without it.

The workspace and the cache are the two kinds of folder you see:

|           | Workspace                                                    | Cache                                                                                               |
| --------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| Holds     | Your documents, mostly Markdown                              | Copies of what is elsewhere, and what can be made again                                             |
| Deleted   | Only by you, or Jarvis when asked                            | By anyone, any time: Jarvis cleans it by age and size                                               |
| History   | Git ([The workspace's history](#the-workspaces-history-git)) | None                                                                                                |
| Backed up | Yes                                                          | No (left out of the zips)                                                                           |
| Searched  | Yes ([Search](search.md))                                    | To decide: useful for "that article you read me last week", but it mustn't crowd out your own files |

A record may point into the cache (a research report's sources), but must still make sense when the file is gone.

The rest of `system/` holds bytes, not records:

- **Binary files** the database points to, in `system/media/` and `system/models/`: recordings (`dictations/`), voiceprints (`people/`), voices, attachments, models. Their details (who, when, length) are records; the audio stays a file, named by the record's id.
- **The server's own**: `system/logs/` (rotated text, read with `tail`), `system/backups/`, `system/engines/` (files the engines read: generated from records, not edited), `system/scripts/`.

No other JSON file is kept: `db.json`, `conversations/`, `readings/` and `transcripts/` in `system/data/` all move into `db.ledger`.

## Settings

> Decided 2026-12-04, not built. Done after step 2 ([Order of work](#order-of-work)).

**Everything set on a screen is a record; `config.jsonc` keeps only how Jarvis starts.** The owner never has to open a file: engines, plugins and their settings, the voice, listening, notifications and the rest are set in the app. Today those screens write the JSONC file themselves (the engines on AI → Engines, a plugin's switch on the Tools screen), keeping its comments with `jsonc-parser`, which is fragile and has no history. As records, they are ordinary writes.

**The line**: if Jarvis needs it before the database opens, or the owner would need it to fix a Jarvis that won't start, it stays in the file. Everything else is data.

| Stays in `config.jsonc`                                                          | Why                                                                       |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `env`, `port`, `tls`, `trustProxy`, `domain`, `dataDir`, `client.dir`, `restart` | Read before anything else starts; a wrong one is fixed by hand.           |
| `log`                                                                            | The logs are how a database that won't open is debugged.                  |
| `backup`                                                                         | A restore must work when the database is what broke.                      |
| `auth` (the owner's email and name, token lifetimes), `rateLimit`                | Security: not changed from inside a signed-in session.                    |
| `safeMode` (new)                                                                 | Starts Jarvis with every plugin off, for when one stops it from starting. |

| Moves into the ledger                                                                                                          | As                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ai.engines`                                                                                                                   | `ai.engine`: one record per engine, by its id, set on AI → Engines.                                                                                                                       |
| `modules.<id>` (`plugins.<id>` after the rename)                                                                               | One record per plugin, by its id: `enabled` and its settings, checked by its own schema. Removing a plugin and its data purges it ([v3: Plugins](v3-plugins.md#installing-and-removing)). |
| `ai.voice`, `ai.gateway`, `ai.thinkingBudgets`, `listen`, `notification`, `schedule`, `memory`, `script`, `tools.mcp`, `vault` | `system.settings`: one record per section, each with the section's zod schema as its codec.                                                                                               |

- **A plugin sees only its own.** The host gives a plugin its own settings record, by its id, and its own collections; no call reaches another plugin's or the core's, as the [Vault](vault.md) gives a plugin only the accounts and secrets it declared. It is the API's boundary, not a sandbox: [v3: Plugins → Trust](v3-plugins.md#trust).
- **The schemas stay.** Each setting keeps its zod schema, its defaults and its `meta` (the kind and description the screens show). Only where it is kept changes; a missing record is its schema's defaults.
- **History and undo come with it.** A setting changed is a version, by who changed it: "you set the snooze to 15 minutes on Tuesday", and undo puts it back. The config editor's copies in `backups/` are no longer needed for these.
- **Applied when written.** A change reaches what reads it at once (today's "applied on save"), through `onChange`, not by reading a file again.
- **Still seen as JSON.** System → Configuration shows the settings records as one JSON document, with export and import as a file: for looking, copying to another machine, and the rare hand edit. An import is checked by the same schemas and is one change, so it can be undone. It is an advanced view, not where things are set.
- **Secrets aren't settings.** API keys and tokens are in the [Vault](vault.md), not in a settings record and not in `.env`. `.env` keeps only `JARVIS_CONFIG_FILE`.
- **Nothing in the database can stop a start.** A settings record that can't be read is logged and its defaults used; a plugin whose settings fail is shown off with why. With `safeMode`, no plugin starts.
- **Moving the owner's settings** is part of the one-off conversion ([Moving to the ledger](#moving-to-the-ledger)): read from `config.jsonc`, written as records, then cut from the file by hand. No code reads the old sections afterwards.

`ai.gateway` and the thinking budgets are app settings (decided 2026-12-04), and `safeMode` is kept.

## The idea: a log

The file is a **log**: a row of **blocks**, one per version of a record, each a line of JSON: the header fields and the record together ([Lines](#lines)). Nothing in it is ever written over. A change adds its lines at the end, and that is the only place the file is written.

```
{"c":3,"id":223633158776834,"v":1,"p":223633158770001,"ch":223633158780003,"s":1,"r":{"title":"Buy milk","done":false, ...},"crc":"bf848fad"}
{"c":1,"id":223633158780003,"v":1,"ch":223633158780003,"r":{"by":"jarvis","action":"todo.create", ...},"crc":"25af7d16"}
{"c":3,"id":223633158776834,"v":2,"p":223633158770001,"ch":223633158780004,"s":1,"r":{"title":"Buy milk","done":true, ...},"crc":"b4b9d4b0"}   ← a later version of the same record
{"c":1,"id":223633158780004,"v":1,"ch":223633158780004,"r":{"by":"owner","action":"todo.complete", ...},"crc":"6a1844b3"}
...
```

- **At start**, the file is read through once: the lines' header fields become the index (where each version is, its record, its collection and its version). The records of the small collections are kept in memory; the rest stay on disk and are read when asked for ([In memory](#in-memory)).
- **The record as it is now** is its last version in the file. Nothing marks a block "current" or "old": a version is old when a later one of the same record follows it.
- **A new version** goes at the end of the file, always.
- **An old version that is let go** stays in the file until [compaction](#compaction) rewrites it without what is no longer wanted. That is the one place space is taken back.

Vault DB reused the space of freed blocks in place (a free list, best fit, padding after each record so the next version might fit). That is left out, on purpose: once a version is never written over the one before, and the index is in memory, reusing holes saves only disk space between compactions (a few MB a day at most), and it costs the hard parts: writes in the middle of the file, a state to flip in every header, three syncs a change, and a crash that can leave a half-written block anywhere. (It is also why the header could become text: with no state to flip in place, nothing needs a binary field at a fixed byte.) With a log, a crash can only damage the end ([Writing safely](#writing-safely)). Bitcask, the store behind Riak, is this same shape.

**One file, not a file per collection.** A folder with a log per collection (as MongoDB keeps a file per collection) was considered and left out. A change often spans collections: a conversation deleted with its messages, a memory changed with its agents. In one log that is one write and one sync, whole or not at all. Across several files it needs a journal of its own to tie them together, a sync per file, and a start that checks each file against the others; and a backup is no longer one file but a set that must be taken at one moment. What a file per collection would give is a compaction that doesn't rewrite a gigabyte of transcript lines that never change; cutting the one log into segments by age gives the same ([Later](#later)), and keeps a change in one place.

## Decided in this design

| Topic             | Decision                                                                                                                                                                                                          |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where it lives    | A package of its own, `@jarvis/ledger-db`: `apps/ledger-db/` (`format.ts` and `ledger-db.ts`), no dependencies, nothing from Jarvis ([The package](#the-package)). The server is its one user.                    |
| The file          | `<data>/system/data/db.ledger`, mode `600` (it holds the password hash and the signing key).                                                                                                                      |
| The shape         | An append-only log: every write goes at the end, nothing is written over, compaction takes space back. No free list, no padding, no state in the header.                                                          |
| Lines             | JSON lines: a block is one line, its header fields and its record in one JSON object, a CRC-32 its last field ([Lines](#lines)). Decided 2026-12-04 over a 44-byte binary header: start-up time can wait.         |
| Ids               | Jarvis's own ids (`generateId()`), passed in. The package makes no record id; it asks the caller's id maker for a change's.                                                                                       |
| Records           | Every collection has a codec (a zod schema): `encode` on write, `decode` on read, migrations when it changes ([Schemas](#schemas)). Vault DB's TypedJson is dropped.                                              |
| The file's own    | Collection 0 describes every collection (name, history rule, how it loads, parent, JSON Schema); collection 1 holds the changes. The file can be read with nothing but the package ([Collections](#collections)). |
| Changes           | Every write belongs to a **change**: one or more records, done whole or not at all, with who, when and why. One write and one sync. The change is the unit of undo.                                               |
| Workspace history | Git, local, in the workspace: a commit for each change, with who made it ([The workspace's history](#the-workspaces-history-git)).                                                                                |
| History           | Kept per collection by a rule written in collection 0 by the code that declares it: for ever, or none, at first ([Versions](#versions)).                                                                          |
| Undo              | "Undo" takes back the latest change by you or Jarvis, never the server's (`system`) ([Changes](#changes-undo-and-redo)).                                                                                          |
| Purge             | A record can be forgotten for real: every version gone from the file at once ([Purge](#purge)).                                                                                                                   |
| Memory            | The index of every version is in memory. Small collections are held decoded; old versions, messages and transcript lines stay on disk, read when asked for ([In memory](#in-memory)).                             |
| Damaged record    | Logged, left out, never overwritten. The server stops only when the user, the keys or the sessions can't be read (a `strict` collection).                                                                         |
| Binary data       | Not in the ledger (files, named by their record's id), except search's vectors later, which are small and kept as bytes.                                                                                          |
| Search            | Not in this design: [Search](search.md) listens to the database's changes ([Search](#search)).                                                                                                                    |
| Settings          | Everything set on a screen is a record, with history and undo; `config.jsonc` keeps only how Jarvis starts ([Settings](#settings)). Decided 2026-12-04.                                                           |

## The format

### Lines

The file is UTF-8 text, one JSON object a line. The first line names the format and its version; every other line is a block, one version of one record:

```
{"format":"ledger-db","version":1,"crc":"55889243"}
{"c":0,"id":3,"v":1,"ch":223633158780001,"s":1,"r":{"name":"assistant.todo","history":"forever","load":"start","parent":{"field":"listId","collection":"assistant.todoList"},"version":1,"schema":{"type":"object"}},"crc":"53682265"}
{"c":1,"id":223633158780001,"v":1,"ch":223633158780001,"r":{"at":"2026-12-04T14:03:11.000Z","by":"system","action":"ledger.collections","records":[{"c":0,"id":2,"from":0,"to":1},{"c":0,"id":3,"from":0,"to":1}]},"crc":"49851ef0"}
{"c":3,"id":223633158776834,"v":2,"p":223633158770001,"ch":223633158780004,"s":1,"r":{"_id":223633158776834,"listId":223633158770001,"title":"Buy milk","done":true},"crc":"b4b9d4b0"}
{"c":1,"id":223633158780004,"v":1,"ch":223633158780004,"r":{"at":"2026-12-04T14:03:11.000Z","by":"owner","action":"todo.complete","records":[{"c":3,"id":223633158776834,"from":1,"to":2}]},"crc":"6a1844b3"}
```

(Real lines, written by the package: a collection, the change that made it, a to-do's second version, and the change that made that.)

| Field | Meaning                                                                                                                                     |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `c`   | The collection's number: 0 the collections, 1 the changes, 2 and up the data ([Collections](#collections)).                                 |
| `id`  | The record's id. All versions of a record share it. A collection's id is its number; a change's, its own id.                                |
| `v`   | The version: 1 when the record is made, +1 on each change.                                                                                  |
| `p`   | The parent's id, when the collection has a parent and the record names one: a message's conversation, a to-do's list. Left out otherwise.   |
| `ch`  | The change it was written in ([Changes](#changes-undo-and-redo)). A change record carries its own id here.                                  |
| `s`   | The version of the collection's schema the record was written with ([Changing a schema](#changing-a-schema)). Left out of a change record.  |
| `r`   | The record, as its codec encoded it. `null`: the record was deleted in this version.                                                        |
| `crc` | Always last: a CRC-32 (`zlib.crc32`), 8 hex digits, of every byte of the line before `,"crc"`. A half-written or hand-edited line fails it. |

- **The CRC is the last field**, so the line stays valid JSON and the check needs no parsing: every line ends with 18 bytes of one shape, `,"crc":"xxxxxxxx"}`, and the CRC is of the bytes before them. A line is checked before it is parsed.
- **A record never holds a raw newline**: it is JSON, and JSON writes a newline in a string as `\n`. So a line is a block, and the next block starts after the next newline, which is also how a reader finds its way past a damaged line.
- **Room for later**, as fields that are left out until they are used: `"draft":true` for a streamed reply's drafts (step 4), a body of bytes for search's vectors (`"b"`, base64, in place of `r`), and anything else a block needs. A field an older reader must not ignore raises the format's version, in the first line, and a reader refuses a version newer than it knows.
- **What text costs.** A line is ~100 bytes of header where the binary one was 44, and the start parses every line (about a second a million lines). The owner chose readable over fast: start-up time doesn't matter, and the file greps.

### Collections

Two collections are the system's, with fixed numbers, so the file can be read before anything else is known:

| Number | Collection          | A record is                                                                                                                                                                                                                |
| ------ | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0      | `system.collection` | A collection, its id its number: `{ "name": "assistant.todo", "history": "forever", "load": "start", "parent": { "field": "listId", "collection": "assistant.todoList" }, "version": 1, "schema": { ...JSON Schema... } }` |
| 1      | `system.change`     | A change ([Changes](#changes-undo-and-redo)).                                                                                                                                                                              |

- **Collection 0 says what each collection is**: its name, its **history rule** (`forever` or `none` now; the rule's shape leaves room for `{ "days": 90 }`, built when a collection needs it), how it **loads** (`start` or `demand`), its **parent** (the field, and the collection the parent is in), its schema's **version**, and its **schema as JSON Schema**, made by the code that declares the collection (`z.toJSONSchema`).
- **The code declares; the file follows.** At open, each collection the code declares is compared with its record in collection 0; a new collection, or one whose rule, load, parent, version or schema changed, is a new version of that record, all in one change by `system` (`ledger.collections`). A schema's change is a new version of the collection's record, so **the schema's history is the record's history**. Nothing is set in the config.
- **The file describes itself.** Moved anywhere, it can be opened, read, dumped and compacted with nothing but the package: a collection nobody declares is read through a codec that returns its JSON as it is.
- They are records like any other (a line each, appended, read at start), so a collection added or a schema's new version is one small write, not a catalog rewritten whole.

Names follow the queries: `auth.session`, `ai.voiceClip`, `assistant.todo`, `assistant.conversation`, `assistant.message`, `assistant.transcriptLine`. A setting with one value (`voiceChoice`, `toolEffects`, `sharedPrompt`, `scribe`, `toolProvidersOff`) is a record in `settings`, with its key in the record and its own schema, versioned like any record (so "put the voice back as it was" works). Records with a string key today (an engine run by its name, a preset by its engine) get an id like every other record, and their query finds them by the field, in memory. A name starting `system.` is the package's.

## Schemas

**Every collection has a codec, and no record gets in or out without passing it.** All the records of a collection have the same shape, so code can rely on it, a screen can show it, and a bug can't write something the next start can't read.

A collection is declared once, in `db/`, with everything the database needs to know about it, and passed to `LedgerDB.open`:

```ts
const todos: CollectionDeclaration<Todo> = {
    name: 'assistant.todo',
    codec: TodoSchema, // from types/todo.ts: the record's only definition; any object with encode and decode
    schema: z.toJSONSchema(TodoSchema, { io: 'output' }), // its shape as JSON Schema, kept in collection 0 (the suggestion for step 2)
    version: 1, // the schema's version (Changing a schema, below)
    migrations: {}, // { 2: (json) => json' }, one per version step
    history: 'forever', // or 'none' (Versions, below)
    load: 'start', // 'start' (the default): held in memory; 'demand': read from disk when asked for (In memory, below)
    parent: { field: 'listId', collection: 'assistant.todoList' }, // the field that is the line's parent, and must name a record that exists
    strict: false // true: a record that can't be read stops the open (the user, the keys, the sessions)
};
```

All of it but the codec and the migrations is written into the collection's record in collection 0 ([Collections](#collections)). What [Search](search.md) reads (`search: ['title', 'notes']`, and how a record is cut into pieces) will be declared here too, when Search is built.

- **On write: `encode`.** It checks the record and converts it for the file (a `Date` becomes an ISO string). A record that doesn't pass throws, and nothing is written, in memory or on disk. In a change of several records, one that fails stops them all. The JSON written is decoded again at once, so what is held in memory is what the next start will read.
- **On read: `decode`.** It checks again and converts back (an ISO string becomes a `Date`). The current records of the collections loaded at start are decoded at start; the rest (messages, lines, old versions) when they are read. So a query always returns the type in `types/`, never raw JSON.
- **A record that fails on read** was written by a bug or damaged on disk: it is logged, left out, and never overwritten (as a line whose checksum fails), and `check` lists it. The server stops only for a `strict` collection: the user, the keys and the sessions.
- **The parent exists.** A record whose parent field names a record that isn't there (a to-do in a deleted list) is refused, as a failed codec is. And a record with children can't be deleted or purged unless they go in the same change (a list with its to-dos), so no child is left pointing at nothing.
- **Where the checking is.** In the package, through the codecs it is given: it never imports zod. A codec is any object with `encode(value)` and `decode(json)` that throw when invalid, so zod's schemas and codecs fit as they are, and another project brings its own. The JSON Schema in collection 0 describes; the package doesn't check against it.
- **There is no way round.** Every write goes through a change, and every change through the codecs. `load` checks every record the same way before it writes a file.
- **Cheap.** zod 4 decodes thousands of records in milliseconds; at start, parsing the lines and decoding the current records is most of the time taken (a few seconds at a gigabyte).

### Changing a schema

Schemas change as Jarvis grows. A record written last year must still be read.

- **Adding a field** needs nothing but a default: `pinned: z.boolean().default(false)`, and the version raised (so the [schema copy](#where-the-schemas-live) matches), with no migration. An older record decodes with the default (as `db.json`'s `.default(...)`s do today).
- **Any other change** (a field renamed, split, its type changed) raises the collection's `version` and adds a **migration**, a plain function on the stored JSON from one version to the next: `migrations: { 2: (todo) => ({ ...todo, due: todo.dueAt ?? null }) }`.
- **The current records are migrated at open**: each becomes a new version at the new schema version, in the same change by `system` as the collection's new record in collection 0, so the schema and the records move together, the migration is in the history, and it can be looked at, or undone by going back to a version.
- **Old versions are migrated when read**, never rewritten: each line says the version it was written with (`s`), and the migrations from there to now run on its JSON, which is then decoded by today's codec. So history always reads as today's type.
- **So every migration is kept, for as long as a version written before it is.** What stays in the code is the chain of small functions (1 → 2, 2 → 3, ...), not the old zod schemas: an old record is never checked against its old shape again, only carried forward. The old shapes themselves are in the file, as the earlier versions of the collection's record ([below](#where-the-schemas-live)), for reading history as it was. If the chain ever grows long, compaction can rewrite history at today's schema and the old functions can go ([Later](#later)).
- **A schema newer than the code** (a collection at version 3, the code knowing 2: an older release started on newer data) stops the open before it writes anything, naming the collection. Otherwise the older schema would drop the fields it doesn't know on the next write. Deploy the newer release, or restore the backup made before it.

### Where the schemas live

- **The apps' collections: in the code**, in `types/`, as now. A zod schema is partly code (the date codecs, defaults, checks across fields, migrations are functions) and the TypeScript types are made from it, so the code holds the one that checks.
- **The collections Jarvis keeps: in the file**, since they have no code ([below](#the-collections-jarvis-keeps)).
- **A copy of every schema in the file, too**, in the collection's record in collection 0 (`z.toJSONSchema`, of the record as it is stored: a date is its ISO string). Each schema version is a version of that record, so the schema's history is kept like any other. It checks nothing; it describes. **The database is one file that says what is in it**: moved or backed up, its shapes go with it, and nothing beside it is needed to read it. It gives:
    - **The file described by itself.** `dump` prints each collection's shape with its records, without Jarvis's code: a backup can be looked at on its own. (`check` decodes the records through codecs when it is given them; checking against the JSON Schema itself is left for when something needs it.)
    - **History reads with its shape.** An old version can be shown with the fields it had then.
- **A schema changed without its version raised is caught by a test, not at start.** The code's repository keeps the same JSON Schema for each collection and version (`tests/schemas/assistant.todo.1.json`), and a test compares each schema in the code with its file: "`assistant.todo` changed shape at version 1: raise its version and add a migration." (Adding a field with a default is a change too: it raises the version, with no migration needed.) So the mistake stops `npm test`, on the machine of whoever made it. Those files are the code's, for that test only: they are not data, are not in the data folder, and no backup needs them. (Built in step 2.)
- **A zod release that writes JSON Schema differently** adds one small version of each collection's record in collection 0 at the next open (decided 2026-12-04): accepted, with no code to compare schemas, and it never stops a start.
- **What the file can't hold** is the apps' migrations, which are code. So the file describes itself whole, and is migrated by the release that reads it. The collections Jarvis keeps are the exception: their migrations are simple enough to be data ([below](#the-collections-jarvis-keeps)).

### The collections Jarvis keeps

Their schema can't be in code, since Jarvis makes them while it runs. Their fields are kept in their record in collection 0 as JSON Schema, like every other collection's, and made into a zod schema at start (`z.fromJSONSchema`, in zod 4.1 and later: to check against the version installed before step 8); from there they are checked like any other. `records__change_collection` is a change of schema: it raises the collection's version, and its migration is the change asked for (a field added with an empty value, renamed, or dropped; a dropped field's values stay in the history). That migration is kept in the collection's record, as data (`{ "rename": ["km", "odometer"] }`), so these collections are read, and carried forward, from the file alone.

## Writing safely

A change is **one write at the end of the file, and one sync**:

1. **Every record is checked first**, encoded through its collection's [codec](#schemas), and its parent checked; an invalid one throws and changes nothing, in memory or on disk.
2. **The change's lines are written together, at the end**: each new version, then the change record last. Then `fdatasync`.
3. **Memory is updated, and the query resolves.** Now the change has happened.

The change record is what makes the change real: it is written last, and it names every version in the change. At open, the file is read through from the first line to the last, and each line's checksum is checked as it passes; what isn't [held in memory](#in-memory) is let go again once checked. A body read from disk later is checked again when it is read. Then:

- **A change whose record is there** happened, with every line it names that is whole.
- **Lines at the end with no change record after them, or a last line cut short or failing its checksum,** are a change that never finished (a crash during 2): the file is cut back to the end of the last whole change, and the versions before it stand. Since changes are written one at a time, an unfinished one can only be the last. The tests cut a change at every byte and check what loads.
- **A line that fails its checksum with a change record after it** is not a crash but damage (a bad sector, a hand edit): it is logged and left out, the next line starts after the next newline, and nothing is cut. The file is only ever cut at its end. A damaged change record leaves out the lines it named (logged as lines no change names).
- **A write that fails part-way while running** (a full disk) is cut back at once, and the query throws; if even that fails, the database refuses writes until it is opened again, which cuts it back.

Other rules:

- **Writes queue**, one change at a time, in the order they were called (as `JsonFile` does now). A change's callback runs inside the queue, so it reads, changes and writes with nothing in between.
- **One sync a change**, before its query resolves. Jarvis makes a few changes a second at most.
- `write` checks the bytes written (Vault DB's open review item 7).
- **The file only grows** between [compactions](#compaction): a few hundred bytes a change.

## Changes: undo and redo

Every write is part of a change, and the change is kept as a record (collection 1, `system.change`); its id is in the line's `id`:

```json
{
    "at": "2026-12-04T14:03:11.000Z",
    "by": "jarvis",
    "action": "todo.complete",
    "conversationId": 223633158776833,
    "records": [{ "c": 3, "id": 223633158776834, "from": 1, "to": 2 }],
    "undoes": 223633158780002
}
```

- **`by`**: `owner` (you, on a screen or by voice), `jarvis` (a tool call), or `system` (the server itself: a session expiring, an engine starting, a migration). **`conversationId`** when it came from one. **`action`** names what was done (an i18n key, so a history list reads "Marked 'Buy milk' done"). **`undoes`** only on an undo; **`purged`** only on a [purge](#purge). **`records`**: each record's version before (0: it was made) and after.
- **One change, many records.** Deleting a to-do list deletes its to-dos in the same change; a memory changed with its agents is one change. Undo takes the change back whole.
- **Undo** writes, for each record, its version from before the change, as a new version, in a new change that `undoes` the first. The old version is found by the index and read from the file (old versions aren't held in memory); its record is appended at the end as it was, under the next version number. Nothing is rewritten and nothing is lost by undoing: the undo is itself a change, and **redo** is undoing the undo.
- **Undo is refused when a record has changed since** (its version now isn't the change's `to`), naming what changed it, rather than undoing over a later change. Undo that change first, or go back to a version by hand. It is refused too for a change to collection 0, and for a purge.
- **Records in a collection that keeps no history are skipped** (decided 2026-12-04): a session or key written in the same change as yours is left as it is, and never blocks the undo. A change of nothing but such records can't be undone, and `latestUndoable()` passes over it.
- **"Undo" means the latest change by you or Jarvis** (decided 2026-12-04): `latestUndoable()` skips the server's changes, skips undos (so saying "undo" twice goes two changes back), and counts a redo as the change it brought back. The server's changes stay in the history, and a record can still be put back to a version from before one, by hand. The example that decided it: at 3:00 you say "remind me at 3:10 to call Zoe" (Jarvis); at 3:05 you mark "Buy milk" done (you); at 3:10 the reminder fires (the server); at 3:11 "undo" means the milk, not the reminder.
- **Going back to a version** of one record ("the to-do as it was on Monday") is the same thing for one record: its old version, written as the new one.
- **A delete is a version too** (the record `null`), so it is undone like any change. A record whose latest version is `null` is gone from every query but its history.

Queries make changes without saying so: `db.assistant.todo.replaceMany(todos)` is one change. Who made it comes from the request's context (the `by` and conversation the route or tool loop already knows), passed in once rather than through every query. What undo looks like on screen, in the bubble ("no, wait, undo that") and as a tool, is a design of its own; the database gives it the changes to work with.

## Purge

Some things must be forgotten for real, not kept as history: a password pasted into the wrong note, something said that shouldn't have been recorded. Deleting keeps every version (that is what makes undo work); **purging** removes the record and all its versions from the file.

- **A change of its own.** `purge(meta, [{ collection, id }])` writes a change with `purged: [{ "c": 3, "id": ... }]` and no record lines, so the history shows that something was purged, when and by whom, with no content.
- **Gone at once** from every query, its history, `children`, and undo: an earlier change that touched it can't be undone (its versions are gone), and the purge itself can't be undone.
- **Gone from the file** by a [compaction](#compaction) that runs before the purge resolves. A change left with no record by it goes too. A crash between the purge's line and the compaction is finished at the next open, which compacts whenever a purge left lines behind. The tests check that the purged text can't be found in the file's bytes afterwards.
- **Children first.** A record with children is purged only with them, in the same purge.
- **Not in the backups already made.** A snapshot taken before the purge still holds it; those are the backups' to age out.

## Versions

Each collection has a **history rule**, set by the code that declares it (`history: 'none'`, `forever` when left out) and written in its record in collection 0, so the file knows its own rules and a compaction run with nothing but the package keeps the right versions. Changing a rule is a new version of that record, like a schema change. There are two rules at first; the rule's shape leaves room for `{ "days": 90 }` ([Later](#later)):

| Rule        | Old versions                                                              | For                                                                                                                                                               |
| ----------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"forever"` | All kept.                                                                 | Everything that is yours: memories (never trimmed, as decided), to-dos, schedules, people, agents, skills, settings, conversations, the collections Jarvis keeps. |
| `"none"`    | Not kept: gone from memory at once, from the file at the next compaction. | Sessions, keys, engine runs, transcript lines, search's vectors: the server's, or written once. Undo skips them.                                                  |

Why only two: history is small. A to-do changed 50 times a day for a year is ~9 MB. A rule that trims by age or by count is code that can let go of the wrong thing, for space nobody is short of, so it waits until `check` shows a collection that needs it ([Later](#later)).

- **Letting go** is [compaction](#compaction)'s work: it leaves out the old versions of a `none` collection (and a deleted one's last), and a change record when none of its versions is left; a change record that keeps some is written again naming only those.
- **A streamed reply** (step 4, not built) is written as it grows, every couple of seconds, not at every token. Those writes are drafts (a `"draft": true` field on the line): a draft stands on its own checksum, belongs to no change, and is replaced by any later line of the same record; the finished reply is one version, in a change. A crash mid-reply leaves the last draft as the message. Compaction drops the drafts that were replaced.
- **Space.** A to-do changed 50 times is 50 lines of ~550 bytes. `check` shows what history takes, by collection.
- **Memories** keep their history in an array inside each memory today. They move to versions: the same who, when and why, from the change records, and Restore becomes going back to a version.

## In memory

**The index of every version is in memory; a record's body is in memory only if its collection is searched by its fields.** That is Vault DB's way (headers at start, bodies when asked for), kept, with one addition: the small collections are held whole.

- **The index: every version of every record.** Its id, collection, version, parent, change and place in the file, read from the lines at start. Built now as a small object a version in a `Map` per collection (~150 bytes a version: a million versions is ~150 MB); typed arrays outside the heap (~50 bytes) are the way to shrink it if it ever matters ([Later](#later)). Finding a record by its id, a parent's records (a conversation's messages), or a record's history is a lookup here, and costs no disk.
- **Collections loaded at start** (`load: 'start'`, the default): the current version of each record, decoded, as objects in a `Map`. These are the collections queried by their fields (to-dos by list and date, people by name, settings, schedules, memories): a read is a lookup and a copy, a query a loop. They are small: all of them together are ~2 MB today.
- **Collections read when asked for** (`load: 'demand'`): messages, transcript lines, texts read aloud, and whatever else grows without end and is only ever fetched by its id or its parent. Only their index is in memory. Opening a conversation reads its messages from the file (the index says where each is) and decodes them; nothing is kept after. There is no cache of our own: the operating system keeps recently read parts of the file in memory, and does it better.
- **Old versions are never loaded**, whatever their collection: history that is never asked for is never read. A version is read from the file when a history screen, an undo or "as it was on Monday" asks for it, then migrated and decoded.
- **Search's vectors** are loaded at start as bytes, side by side, since every search passes over all of them ([Search](search.md#where-the-vectors-are-kept)).

**What this needs of the file**: that a line never moves while the server runs. In a log none does; compaction is the one thing that moves them, and it builds the index again, with reads from the file waiting while it does.

**Why not everything in memory**, when memory isn't short: a JavaScript object takes 3–5 times its JSON, and the garbage collector walks every object on the heap, so a gigabyte of JSON decoded would be over Node's heap limit, with pauses of a second or more in the middle of a spoken reply. And most of a gigabyte would be transcript lines and old versions that are read once in a great while. So memory grows with the number of records (the index) and with the small collections, not with the size of the file.

## Conversations and transcripts

A conversation is a record in `assistant.conversation` (its title, agent, pin, dates, counts: what the list shows), and each message a record in `assistant.message` with the conversation as its parent. A new message is one small insert, not a 345 KB rewrite; opening a conversation decodes its messages, found by the index; deleting a conversation deletes it and its messages in one change, which undo brings back. `FileCollection` and its summaries go.

A transcript is a record, and each line a record in `assistant.transcriptLine` with the transcript as its parent, history `none` (a line is said once). The transcripts' list stops being a file of its own, and its delayed write goes: a count changing is one small version.

## Search

Finding things is most of what Jarvis does, and it is a design of its own: [Search](search.md) (a word index, embeddings, one `db.search` over records, messages, transcripts and the workspace's files). What the database gives it is small, and is all that is built here:

- **Events** (built: `onChange`). The database tells whoever listens, after each change, for each record: its collection, its id, the version before and the version now, whether it was deleted or purged, and the change. The word index and the vectors are classes of their own in `db/` that listen; so would an index on a field. The database knows nothing of words.
- **What to read** (with Search). A collection's declaration says which fields are text (`search: ['title', 'notes']`) and how a record is cut into pieces to embed.
- **Bytes as a body** (with Search). A line whose body is bytes, not JSON (a `"b"` field, base64, in place of `r`), for the vectors.
- **A search of the file**: it is text, so `grep` does it, and `buffer.indexOf` in code, for history, `check` and debugging.

A record is found by its id at once (the index), and by a field with a loop over its collection in memory. Until [Search](search.md) is built, `memory__recall` and `transcript__search` work as they do now, on the same queries.

## What is used: the access signal

A record that is recalled every week matters more than one nobody has looked at in a year. That is worth knowing: to rank what search finds, and one day to let a memory fade or stay ([Memory](memory.md)). The database's part is small:

- **The caller says what was used; the database doesn't guess.** `db.accessed(ids, how)` is called where a read means something: Jarvis recalls a memory, opens a search result, reads a record into its context; you open a conversation. A screen listing every to-do, a backup, `check`, or the word index being built are reads too, and mean nothing, so a count taken inside every read would mostly count those.
- **A read never becomes a write.** The signal goes to listeners, as a change does ([Search](#search)). A listener counts in memory and saves its counts now and then, in one change: a record per record used (`system.access`: its count, and when it was last used), history `none`. Lines stay written once, and a read costs no sync. A crash loses the last few minutes of counts, which is fine for a count.
- **Used first to rank, not to trim.** A count and a last-used date are a boost in search's ranking, beside what is recent. Letting things go by them is the Memory design's to decide (memories are never trimmed, as decided), not the database's.

Built with whichever needs it first, [Search](search.md) or Memory; until then nothing calls it, and nothing is counted.

## The workspace's history: Git

The database versions records; the workspace's files are versioned by **Git**, a repository in the workspace itself (`workspace/.git`). It is the right tool for this one job: the files are mostly text, Git keeps every version of them small (it stores changes compactly and never twice), shows what changed line by line, and is something you can use yourself (`git log notes/house.md`). It is the safety net Memory's design set aside for later ([Memory → Undo and history](memory.md#undo-and-history)), but for the workspace only: `db.json` was a poor fit for Git (one file holding everything, no who or why), the workspace's files are a good one.

- **Local only.** Never pushed, no remote. Git is a program on the machine (as on any Linux server), run by the server; the repository is made when there is none.
- **A commit for every change, with who made it.** A file saved by Jarvis (a tool) is committed at once, its author `Jarvis`, its message the action and the conversation; one saved on Assistant → Workspace, its author you. A file changed outside Jarvis (your editor) is committed when the folder has been quiet for 30 seconds, as "Changed outside Jarvis". Commits queue, one at a time, through the server, so two never collide.
- **Tied to the database's changes.** A change record notes the commits it made (`files: [{ path, commit }]`). So when one action changes records and files ("add milk to the shopping list and the to-do"), undo takes both back, the files by writing their version from before the change and committing that, as the database does: an undo is itself a commit, and nothing is lost.
- **History on screen.** Assistant → Workspace gets a file's history (its commits, newest first, who and when), each version to see, compare with the current one, and restore. Jarvis gets the same through its file tools: what changed, and going back.
- **What isn't kept.** Git keeps every version for ever, and can't let one go without rewriting its history, so large files that change are left out: files over 5 MB (`.gitignore`, written by the server) are not versioned. Text, and small images and PDFs (a receipt, a recipe's photo), are.
- **Out of sight.** `.git` is hidden from Assistant → Workspace, the folder watcher and search.
- **Backed up** with the workspace, so the zips hold its history.

Why not the database's own versions: the files' history would be a copy of every version of every file inside `db.ledger`, Git's work done again and less well (no line diffs, no compact storage), and the files would no longer be plain files you can use with anything. The database already notes which commit a change made, which is all undo needs.

## Collections Jarvis keeps

Some records belong to no app: "keep track of my car's oil changes", "log what I spend on coffee", "my blood pressure each morning". Today there is nowhere for them but a note in the workspace, which Jarvis can't sort, sum or filter. So Jarvis can make collections of its own, in the ledger, through a **Records** tool (a provider in [Tools](tools.md)):

| Tool                              | Does                                                                                                                                           | Effect      |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `records__collections`            | Lists the collections it keeps, with their fields and counts.                                                                                  | read        |
| `records__create_collection`      | Makes one: a name, what it is for, and its fields (text, number, yes/no, date, one of a list, a list of text).                                 | write       |
| `records__add`, `records__change` | Adds or changes records, checked against the fields.                                                                                           | write       |
| `records__find`                   | Records matching some fields (equal, contains, before or after, more or less than), sorted, a page at a time; with sums and counts by a field. | read        |
| `records__delete`                 | Deletes records (a version, so undone like any change).                                                                                        | destructive |
| `records__change_collection`      | Adds, renames or drops a field, renames the collection.                                                                                        | destructive |

- **Their own namespace.** Jarvis's collections are named `user.<name>`; the tool can't see or touch any other (auth, sessions, settings, the apps' collections). The apps' data goes through the apps' own tools, with their own rules.
- **Fields, not free JSON.** A collection has its fields, stored in its record in collection 0 ([Schemas](#the-collections-jarvis-keeps)); a record is checked against them like any other. So "oil changes" stays a table, not a pile of differently shaped notes.
- **Versioned for ever**, every change with who and the conversation: anything Jarvis did can be undone.
- **A screen later**: a table per collection, to read, sort and edit. Until then you ask Jarvis.
- **An app when it earns one.** When a collection matters enough to want its own screen and rules (contacts, say), it becomes an app, with its schema in `types/`, and its records move over.

**Contacts are an app, not one of these.** They have a fixed shape that other apps rely on (a notification to a person, a meeting's speakers, "call Zoe"), and AI → People already holds the people Jarvis knows by voice: contacts are those people with phone numbers, emails, birthdays and notes, one record each, versioned for ever. Its own design, on this database.

### Is that stretching it?

No. For one user and one process it holds up at a scale Jarvis will take years to reach, and the shape is a proven one: Bitcask (the store behind Riak) is the same idea (append, an index of every key in memory, a merge that drops dead space), and Redis keeps all its data in memory with a log on disk.

**How big it gets.** Today, every record Jarvis has is ~2 MB. Transcripts are the fastest-growing: a day of talk is roughly 50,000 words, ~300 KB as lines, so ~100 MB a year; conversations perhaps as much again; history adds a share. A gigabyte is years away. At a gigabyte:

|            | At 1 GB                                                                                                                                                                                                                                                                                                          |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Memory     | The index (~150 bytes a version: a few hundred MB at millions of versions; less with typed arrays), the small collections decoded (tens of MB), and search's vectors and word index. Not the gigabyte: messages, lines and history stay on disk.                                                                 |
| Start      | Reading through the file, checking and parsing each line: several seconds (start-up time doesn't matter to the owner). Decoding the small collections: milliseconds. Nothing else is decoded. The word index is the slow part of a start as the text grows, so it is saved ([Search](search.md#the-word-index)). |
| A query    | By id or parent: a lookup in the index, and a read from the file for a collection kept on disk (a conversation of 500 messages: a few ms). By a field: a loop over a `Map`.                                                                                                                                      |
| A change   | One write at the end and one sync: a few ms, however large the file.                                                                                                                                                                                                                                             |
| Compaction | Rewrites the file: seconds, while writes wait. Done at start or at night.                                                                                                                                                                                                                                        |
| Backup     | A snapshot of the file each day, zipped.                                                                                                                                                                                                                                                                         |

**Where it stops, and what then:**

- **One writer.** Only the server writes (`server.lock` makes sure). The `db` command refuses while it runs, except `dump` and `check`, which only read.
- **No query planner.** A query is code over a `Map`, and a search goes through the [word index](search.md#the-word-index). A lookup by a field that gets slow gets a `Map` of its own, built at start and kept in step like the word index ([Later](#later)); in memory that is cheap.
- **Not for bytes.** Audio and images stay files; the database holds their details.
- **One file to lose.** Every line has its checksum, so damage stays with the records it touched, and the next line starts after the next newline; backups take a clean copy daily.
- **Beyond many GB**, reading through the whole file at start becomes the slow part. The fix then is to read it in pieces, and later only the header fields ([Later](#later)).

## Compaction

The file only grows: old versions that were let go, purged records, drafts that were replaced and changes that never finished all stay in it until compaction. Compaction writes what is still wanted (current versions, the old versions their collection's rule keeps, and the change records with a version left, or a purge), in the file's order, to `db.ledger.compact`, syncs it, and renames it over `db.ledger` (atomic). Lines are copied as they are; only a change record that lost some of its versions is written again, naming those it kept. It is the one place the file gets smaller, and the one place history is let go.

It runs at open, before the server takes requests, when over a third of the file is no longer wanted and the file is over 1 MB, or when a purge left lines behind; after every [purge](#purge); and on demand (`compact()`: each night on the same test, from the Maintenance page and the command line, in step 2). Writes wait while it runs (seconds at a gigabyte), and so do reads from the file. A crash during it leaves `db.ledger` as it was; a leftover `db.ledger.compact` is deleted at the next open.

**Damage is never compacted away on its own.** A file with a damaged line isn't compacted at open, so the line stays for `check` and for fixing by hand; a compaction asked for (or a purge's) drops it, and says so in the log.

## Backups

A backup can no longer zip the file as it is: a write could be under way. Instead it asks the database for a **snapshot** (`snapshot(path)`): a compaction written to the backup's folder, in the write queue, so it is one consistent moment. `db.ledger` and `db.ledger.compact` join `exclude`; the snapshot goes in the zip as `db.ledger`. `manifest.json`'s `dbVersion` is the format's version, from the file's first line. The file is the whole database, its schemas included: nothing beside it is backed up for it.

## Reading and fixing it by hand

The file is text: `less`, `grep` and `jq` read it as it is (`grep '"c":3,' db.ledger | jq .r`). But each line's CRC means a hand edit makes that line damaged, so a fix goes through JSON:

- **`dump`** prints the current records as JSON, by collection, each collection with its rule and schema; with history, every change in order with the versions it wrote (collection 0's among them).
- **`load`** builds a new file from such a dump, every record through its collection's codec and migrations first: one that fails stops the load, and nothing is written. A dump with history loads back with every version and change as they were; a plain dump loads as one change by `system`, and **the history is gone**.
- **`check`** reads every line and reports damaged ones (line number, offset, why), an unfinished change at the end, lines no change names, the space history and unwanted lines take, by collection, and, given the codecs, the current records they refuse.

They are plain functions of the package, reading the file only (`load` writes a new one). The `npm run db -- dump | load | check` command around them is step 2's; it refuses to load while the server runs.

Fixing by hand is: dump with history, edit, load.

## Moving to the ledger

**No automatic move at start.** Jarvis is unreleased and the owner's data is the only copy, so the switch is a **one-off conversion run by hand**, when step 2 switches over, not code that runs at every start looking for old files:

1. Stop the server and take a backup.
2. Run the conversion (`npm run db -- convert`, step 2's): it reads `db.json` (and, at step 4, `conversations/`, `readings/` and `transcripts/`; with the settings, `config.jsonc`'s sections that move) through their schemas, so a damaged file stops it and nothing is changed, and writes `db.ledger` as one change by `system` (a memory's history array becomes its versions), checked by opening it.
3. Check it (`npm run db -- check`, and the app), then move `db.json` aside (`db.json.migrated`). Nothing is deleted.

The conversion is removed once it has run; nothing at start knows the old files.

## The package

`@jarvis/ledger-db`, in `apps/ledger-db/`, in two files (split 2026-12-04, as one was too long to read in one go), its tests beside them in `ledger-db.test.ts`:

- **`format.ts`** (~480 lines): the format and storage. The lines, their CRC, reading a file into blocks (with the cut-back point of an unfinished change and the damaged lines), `FileStorage` and `MemoryStorage`.
- **`ledger-db.ts`** (~1,100 lines), the package's entry: the database on it. Collections, the index, changes, versions, undo, purge, compaction, snapshot, and `dump`, `load` and `check`. It re-exports what the format's callers need.

- **Standalone.** No npm dependencies, only Node's built-ins (`fs`, `path`, `zlib`); nothing imported from Jarvis, and a test checks it. What it needs is injected: an id maker for changes (Jarvis's `generateId`), a logger (optional `info`, `warn`, `error` callbacks), a clock, and each collection's codec.
- **Why.** The file must outlive the code that wrote it: moved anywhere, it is opened, dumped and compacted with these two files. And it keeps the engine plain and small enough to read in a sitting, with Jarvis's rules (its types, its queries `db.<area>.<entity>`) on top, in `apps/server/src/db/`. It could leave for a project of its own, or go back into Vault DB, without change.

What it gives:

| Call                                                             | Does                                                                                                                            |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `LedgerDB.open({ storage, collections, newId, log, onChange })`  | Opens (creates) the file, cuts back an unfinished end, loads, brings collection 0 in step and migrates, compacts when worth it. |
| `get`, `all`, `ids`, `children(collection, parentId)`            | The current records, as copies. On demand: read from the file and decoded each time.                                            |
| `history(collection, id)`, `version(collection, id, v)`          | Every version with the change that made it; one version.                                                                        |
| `change(meta, async (tx) => { tx.get; tx.put; tx.delete })`      | A change of several records, whole or not at all, inside the write queue. `meta` is `{ by, action, conversationId? }`.          |
| `undo(changeId, meta)`, `latestUndoable()`                       | Takes a change back (redo: undo the undo); the change "undo" means.                                                             |
| `purge(meta, [{ collection, id }])`                              | Forgets records, every version, from the file at once.                                                                          |
| `compact()`, `snapshot(path)`, `dump()`, `close()`               | As above.                                                                                                                       |
| `getChange`, `listChanges`, `collections`, `damage`, `stats`     | What is in it.                                                                                                                  |
| `dump(file)`, `load(dump, file, { collections })`, `check(file)` | Plain functions over a file, with nothing open.                                                                                 |
| `FileStorage`, `MemoryStorage`                                   | Where the bytes are. `MemoryStorage` can stop part-way through a write, as a crash would, and fail a rewrite: the tests use it. |

Errors it means are a `LedgerError` with a `code` (`invalid`, `parent`, `children`, `conflict`, `not-undoable`, `not-found`, `newer`, ...), for step 2 to turn into `AppError` keys.

## What changes from Vault DB

Kept: a header in front of each record, the index built from the headers at start, headers at start and bodies when asked for, collections kept as records, the rename-over commit for a rewrite, the load-time checks, a storage that can be swapped for memory in tests.

| Vault DB                                                    | In Jarvis                                                                                  | Why                                                                                    |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| Update in place when it fits                                | Never in place: a new version at the end, the one before kept                              | A crash mid-overwrite loses the record; and the one before is the undo.                |
| Freed blocks reused: a free list, first, worst and best fit | A log: every write at the end, space taken back by compaction                              | Nothing written in the middle, so a crash can only damage the end.                     |
| Padding after each record                                   | None                                                                                       | It was there so an update might fit in place; nothing is updated in place.             |
| A state in each header (used, free)                         | None: the last version in the file is the record                                           | A line is written once, and a change is one write and one sync.                        |
| One catalog record                                          | Collection 0: a record per collection, its rule and JSON Schema; a schema change a version | Adding one is a small write; the file describes itself, its schemas' history included. |
| One version of a record                                     | Versions, kept by a rule per collection                                                    | Undo, redo and history for every app.                                                  |
| No transactions                                             | Changes: several records whole, with who, when and why                                     | Undo takes back what one action did.                                                   |
| No checksum                                                 | A CRC-32 as each line's last field                                                         | Finds a half-written or hand-edited line (review item 7).                              |
| 128-byte JSON header, then the record                       | One JSON line: short header fields (`c`, `id`, `v`, `p`, `ch`, `s`), the record, the CRC   | Reads with `less` and `grep`; a newline finds the next line, so no lengths or magic.   |
| Headers at start, bodies by LRU                             | Index at start; small collections held decoded, the rest read when asked for               | Queries by a field need the records; the rest is found by id or parent.                |
| TypedJson (dates, binary, regex, bigint)                    | The caller's codecs (zod's) `encode`/`decode`                                              | Jarvis's types already do it, and are checked.                                         |
| Binary blocks                                               | None now; bytes in a field for search's vectors, later                                     | Recordings and images stay in files; a vector is small and searched in memory.         |
| Ids made by the engine, per collection                      | The caller's ids; a change's from the injected id maker                                    | One id scheme, no reserved range below 10000.                                          |
| `_id` and `_rev` written into the record                    | The record is the caller's (Jarvis's keeps `_id`); the version is in the line's `v`        | The types don't change.                                                                |
| Memory storage                                              | A memory storage that can fail mid-write                                                   | To test the crash rules.                                                               |
| The LRU cache                                               | Gone                                                                                       | The operating system's file cache does it.                                             |
| Delete is final                                             | Delete is a version (undone like any change); purge forgets for real                       | Undo needs the version; some things must be gone from the file.                        |

The review's open items either go with the code they were in (the update's rollback (2), padding on a moved record (1), the free list's scan (14), the dead `isCompacting` (10)) or are fixed on the way: a line's end is found by its newline, not a length read from the file (9), the caller's object is never changed (3), the version is the line's, never the record's (13), and `write` checks the bytes written (7).

## Order of work

1. **The database** (built, 2026-12-04): `@jarvis/ledger-db`, standalone ([The package](#the-package)): the JSON-lines log, the CRC, the cut-back of an unfinished change, damage skipped, versions, changes, the two history rules, collection 0 and the schema's history, migrations, the parent check, loading at start or on demand, undo and the latest undoable change, purge, compaction, snapshot, `dump`, `load` and `check`, the `onChange` callback, with tests that crash it at every byte of a write (the memory storage) and check what loads.
2. **`db.json`'s data into the ledger**: collections declared with their codecs, JSON Schemas, versions and migrations, the schema files and their test, the queries rewritten on it with the same signatures, who made a change passed from the routes and the tool loop, the one-off conversion ([Moving to the ledger](#moving-to-the-ledger)), the `db` command, compaction each night. `tests/db.test.ts` passes unchanged.
3. **Backups** take a snapshot.
4. **Conversations, readings and transcripts** into the ledger: messages and lines as records, drafts for a streamed reply, their conversion.
5. **[Search](search.md)**, its own design: the word index and the vectors, `db.search`, the `search__find` tool, the workspace's files in it; `memory__recall` and `transcript__search` moved onto it.
6. **Memories on versions**: their history array becomes versions.
7. **Undo**: its own design (the screens, the bubble, a tool), on the changes.
8. **Collections Jarvis keeps**: the Records tool.
9. **Contacts**: its own design, on People.
10. **The workspace's history**: Git in `workspace/`, commits by who changed the file, the change records noting them, and history on Assistant → Workspace.

After step 2, before step 3: **settings into the ledger** ([Settings](#settings)): the settings collections, the screens writing records instead of the file (AI → Engines, the plugin switch, System → Configuration's JSON view), `safeMode`, and the owner's settings carried over by the conversion.

Each step is its own release; after step 2, Jarvis runs on the ledger.

## Open questions

None open. Both are answered (2026-12-04):

1. **How far undo reaches**: "undo" takes back the latest change by you or Jarvis, and skips the server's ([Changes](#changes-undo-and-redo)).
2. **A text header**: yes, and more: the whole file is JSON lines, each line its header fields and record together ([Lines](#lines)).

Decided since: the file is an append-only log, with no free list, padding or state, and a change is one write and one sync; it is JSON lines with a CRC-32 last on each line; collection 0 describes the collections, their history rules and their schemas as JSON Schema, so the file describes itself and is read with nothing but the package; history rules are set by the code, `forever` or `none` at first (to-dos and schedules for ever); a record can be purged; the move from `db.json` is a one-off conversion run by hand; the index is in memory, small collections are held decoded, and messages, lines and old versions are read from disk when asked for; one file, not a file per collection; what is used is a signal the caller sends, counted by a listener; search is [a design of its own](search.md), listening to the database's changes; a schema changed without its version is caught by a test.

## Later

- **History rules that trim**: `{ "days": 90 }` (and always the last version before the current), `{ "versions": 10 }`, when `check` shows a collection whose history is worth trimming. The rule's place in collection 0 takes either; compaction already is where versions are let go.
- **Drafts** of a streamed reply (`"draft": true`, step 4), **bytes** as a body for search's vectors (Search), the **access signal** (Search or Memory), and **events** beyond `onChange`: each has its room in the format or the API, and is built with what needs it.
- **Segments**: the log as several files (`db.ledger.0001`, ...), cut by age, so that compaction rewrites the old ones while writes go on in the newest, and leaves alone those where nothing changed (years of transcript lines). A change is still written in one place. For when writes waiting on a compaction is felt.
- **Indexes on a field** (to-dos by list, records by date), if a scan in memory ever shows up as slow. The parent (`p`) covers the one case needed now.
- **Unique fields** (`unique: ['email']`), kept with a `Map`, when a collection needs one (contacts).
- **A smaller index**: typed arrays outside the heap, ~50 bytes a version, if millions of versions make it felt.
- **Reading the file in pieces** at start, not whole into memory, and later only the header fields, checking a body when it is read, if reading through the file gets slow (many GB).
- **Checking against the JSON Schema** in collection 0 (for `check` without the code, or the collections Jarvis keeps), when something needs it.
- **History rewritten at today's schema** by compaction, if the chain of migrations grows long: the old functions can then be deleted.
- Search's own: [Search → Later](search.md#later).
