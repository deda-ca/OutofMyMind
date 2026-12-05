# Ledger DB: one file, written a record at a time, every version kept

> **Status: step 2 built (2026-12-04): `db.json`'s data is in the ledger, `system/data/db.ledger` ([The database](database.md)). The settings set in the app followed the same day ([Settings](settings.md)), and step 3, backups from a snapshot ([Backup](backup.md#the-database-a-snapshot)). Step 4 followed on 2026-12-05: conversations, texts to read aloud and transcripts are in it too ([Conversations and transcripts](#conversations-and-transcripts)); `system/data/` holds only `db.ledger`. Step 6 the same day: memories on versions, their history array gone ([Versions](#versions)). Step 1 (built 2026-12-04): the database itself, the package `@jarvis/ledger-db` ([The package](#the-package)), with its tests.** **Reworked on 2026-12-04, and built the same day (step 1b): each block a header line and a body after it, so the start reads headers only and a body can be bytes ([Blocks](#blocks)); each change's time in its change record, as seconds since the file's base time; zod in the package, and a collection with no schema takes anything, dates and other values JSON can't hold kept as they were ([Schemas](#schemas), [Values JSON can't hold](#values-json-cant-hold)); the package laid out as `src/` and `test/` ([The package](#the-package)).** It is meant for other projects too, so it is built to hold large data sets, not only Jarvis's few MB. Designed 2026-12-02; the format (JSON lines), collection 0, purge and the undo rule decided by the owner on 2026-12-04. Replaces how [the database](database.md) keeps its data: `db.json` rewritten whole on every change, conversations and texts to read aloud one file each, transcripts in JSON-lines files. Every change becomes a version, and changes can be undone and redone. The queries (`db.auth.user.findOne(id)`) stay as they are, so no model, route or test of a model changes. Based on the owner's **Vault DB** project (`~/Projects/vault-db`, v3), brought into Jarvis and reworked for it, not copied: see [What changes from Vault DB](#what-changes-from-vault-db). In Jarvis it is **Ledger DB** (renamed 2026-12-03, so that "Vault" names the [password manager](vault.md)): written in order, never erased, every change a version. Below, "Vault DB" always means that project.

## Why

Every change to `db.json` writes the whole file, 152 KB today, and every new message rewrites its whole conversation (the largest is 345 KB, after two days). Both grow, and so does what changes all the time: to-dos, voice clips, notifications, schedules, memories, transcripts. And there is no undo: a change, by you or by Jarvis, replaces what was there. Only memories keep a history, each in an array inside the memory.

What it must not be: SQLite, MongoDB, or any other third-party store. It is ours, small enough to read in a sitting, and every record in it is JSON you can read.

## What this is

Not another general database: there are plenty, and the storage underneath here is deliberately the plainest part (an append-only log with an index in memory, a shape proven by others). What there isn't, for a private assistant, is **one local store for everything an AI agent knows and does**, built around what an agent needs:

1. **The record of truth.** The apps' data (to-dos, memories, people, conversations, transcripts) and the collections Jarvis makes for itself, each with a schema, so the agent and the screens read the same well-formed records.
2. **What happened, and taking it back.** Every change kept, with who made it (you, Jarvis, the server), when, and in which conversation; undo and redo by change. An agent that acts for you will sometimes act wrongly, and this makes every action reversible and accountable.
3. **Finding it again.** One search across every kind of thing (records, messages, transcripts, workspace files, skills), by words and by meaning together, so the agent can find what it is looking for without knowing where it was kept.

It is built for Jarvis first, and only what Jarvis uses, in two layers: the **database**, a package of its own whose one dependency is zod ([The package](#the-package)): blocks, versions, changes, schemas, undo, purge, compaction, plain and small; and **Jarvis's layer** on it, in `apps/server/src/db/` (the queries, the schemas, who made a change, search), where its value is.

## Goals

1. **A change writes only what changed**, not the file, and not a whole conversation.
2. **Every change is a version.** Any record can go back to an earlier version; a change can be undone and redone, whoever made it. Old versions are let go by a rule per collection, and [compaction](#compaction) takes their space back.
3. **One file for all of Jarvis's records**, `db.ledger`. The data folder holds four things: the settings, the database, the workspace and the cache ([What lives where](#what-lives-where)).
4. **Nothing is lost to a crash.** A crash at any moment leaves each change done whole or not at all.
5. **The rules of today hold**: a record is checked by its schema before it is written; a query returns a copy; a damaged record is never overwritten; the queries are async and grouped `db.<area>.<entity>`.
6. **Readable.** Every block is a JSON header line, then its body: a JSON record is a line of its own under its header, so the file reads with `less` and `grep`. A command prints the current records as plain JSON, and loads plain JSON back.
7. **Large data sets.** The start reads the headers and jumps over the bodies; a body is read when asked for; a body can be bytes as well as JSON. So the file can grow to many GB, binary data included, without the start reading it all ([Blocks](#blocks), [Segments](#segments)).
8. **Jarvis can keep records in it too**: collections it makes when you ask it to keep track of something ([Collections Jarvis keeps](#collections-jarvis-keeps)).
9. **Search is built on it, not into it.** The database tells whoever listens that a record changed; the word index and the embeddings listen ([Search](#search)). They are a design of their own, [Search](search.md), and a release of their own.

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
├── data/        db.ledger
├── media/       attachments/, dictations/, people/, voices/
├── plugins/     one folder per plugin: browser/, calendar/, contacts/, mail/, weather/, web/ (and each one's cache/)
├── scripts/     runs/, state/, undo/, versions/
├── models/
├── engines/     files generated for the engines
├── secrets/     .key-encryption.key, .admin-password, tls/
├── logs/        Jarvis's logs and logs/engines/
├── backups/     the backup zips, and the config editor's copies
└── server.lock
```

A plugin's data always goes in `system/plugins/<id>/data/`, and a new feature picks one of these groups rather than adding a folder at the top.

| Part                                                                                        | What                                                                                                                                                                                                                                 | Changed by                                    |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| **Settings**: `config.jsonc`, `.env`, `system/secrets/`                                     | How Jarvis starts (the port, TLS, the data folder, the logs, backups), and its secrets. Everything set on a screen is a record ([Settings](#settings)).                                                                              | Hand. Rarely.                                 |
| **Database**: `system/data/db.ledger`                                                       | Every record: the user and sessions, agents, skills, memories, to-dos, schedules, notifications, people, voice clips' details, conversations and their messages, texts to read aloud, transcripts, and the collections Jarvis keeps. | The app and Jarvis, all the time. Versioned.  |
| **Workspace**: `workspace/`                                                                 | Your files: notes, recipes, receipts, anything you or Jarvis write as a document. Folders you browse on Assistant → Workspace.                                                                                                       | You and Jarvis, as files.                     |
| **Cache**: `system/plugins/<id>/data/cache/` (the plugin's that fetched it: `…/web/cache/`) | What Jarvis fetched or made to refer back to: web pages and PDFs it read, references, downloads, things worked out once. Files, not records.                                                                                         | Jarvis. **Safe to delete**, whole or in part. |

The rule: **a record goes in the database; a document goes in the workspace; what can be fetched or made again goes in the cache.** A contact, a to-do or an oil change is a record (fields you look up, sort and filter). A note or a meal plan is a document (text you read and edit whole). A web page Jarvis read for a question is cache: kept for reference, and nothing breaks without it.

The workspace and the cache are the two kinds of folder you see:

|           | Workspace                                                       | Cache                                                                                               |
| --------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Holds     | Your documents, mostly Markdown                                 | Copies of what is elsewhere, and what can be made again                                             |
| Deleted   | Only by you, or Jarvis when asked                               | By anyone, any time: Jarvis cleans it by age and size                                               |
| History   | The ledger ([The workspace's history](#the-workspaces-history)) | None                                                                                                |
| Backed up | Yes                                                             | No (left out of the zips)                                                                           |
| Searched  | Yes ([Search](search.md))                                       | To decide: useful for "that article you read me last week", but it mustn't crowd out your own files |

A record may point into the cache (a research report's sources), but must still make sense when the file is gone.

The rest of `system/` holds bytes, not records:

- **Binary files** the database points to, in `system/media/` and `system/models/`: recordings (`dictations/`), voiceprints (`people/`), voices, attachments, models. Their details (who, when, length) are records; the audio stays a file, named by the record's id.
- **The server's own**: `system/logs/` (rotated text, read with `tail`), `system/backups/`, `system/engines/` (files the engines read: generated from records, not edited), `system/scripts/`.

No other JSON file is kept: `conversations/`, `readings/` and `transcripts/` in `system/data/` moved into `db.ledger` too, at step 4 (2026-12-05).

## Settings

> Decided 2026-12-04, **built the same day**: [Settings](settings.md) is how it works now. Below is the design as decided; where the build differs, the settings page says so.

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
| `plugins.<id>` (`plugins.<id>` after the rename)                                                                               | One record per plugin, by its id: `enabled` and its settings, checked by its own schema. Removing a plugin and its data purges it ([v3: Plugins](v3-plugins.md#installing-and-removing)). |
| `ai.voice`, `ai.gateway`, `ai.thinkingBudgets`, `listen`, `notification`, `schedule`, `memory`, `script`, `tools.mcp`, `vault` | `settings`: one record per section, each with the section's zod schema as its codec.                                                                                                      |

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

The file is a **log**: a row of **blocks**, one per version of a record, each a header line of JSON and then the record, its body ([Blocks](#blocks)). Nothing in it is ever written over. A change adds its blocks at the end, and that is the only place the file is written.

```
{"c":3,"i":223633158776834,"p":223633158770001,"n":58,"b":"…","k":"…"}
{"listId":223633158770001,"title":"Buy milk","done":false}
{"c":1,"i":223633158780003,"a":191,"n":95,"b":"…","k":"…"}
{"meta":{"by":"jarvis","action":"todo.create"},"records":[{"c":3,"i":223633158776834,"v":1}]}
{"c":3,"i":223633158776834,"v":2,"p":223633158770001,"n":57,"b":"…","k":"…"}   ← a later version of the same record
{"listId":223633158770001,"title":"Buy milk","done":true}
...
```

- **At start**, the headers are read and the bodies jumped over: the headers, and what the file's order says, become the index (where each version is, its record, its collection, its version, its change and when it was written). The records of the small collections are then read and kept in memory; the rest stay on disk and are read when asked for ([In memory](#in-memory)).
- **The record as it is now** is its last version in the file. Nothing marks a block "current" or "old": a version is old when a later one of the same record follows it.
- **A new version** goes at the end of the file, always.
- **An old version that is let go** stays in the file until [compaction](#compaction) rewrites it without what is no longer wanted. That is the one place space is taken back.

Vault DB reused the space of freed blocks in place (a free list, best fit, padding after each record so the next version might fit). That is left out, on purpose: once a version is never written over the one before, and the index is in memory, reusing holes saves only disk space between compactions (a few MB a day at most), and it costs the hard parts: writes in the middle of the file, a state to flip in every header, three syncs a change, and a crash that can leave a half-written block anywhere. (It is also why the header could become text: with no state to flip in place, nothing needs a binary field at a fixed byte.) With a log, a crash can only damage the end ([Writing safely](#writing-safely)). Bitcask, the store behind Riak, is this same shape.

**One log, not a file per collection.** A folder with a log per collection (as MongoDB keeps a file per collection) was considered and left out. A change often spans collections: a conversation deleted with its messages, a memory changed with its agents. In one log that is one write and one sync, whole or not at all. Across several files it needs a journal of its own to tie them together, a sync per file, and a start that checks each file against the others; and a backup is no longer one file but a set that must be taken at one moment. What a file per collection would give is a compaction that doesn't rewrite a gigabyte of transcript lines that never change; cutting the one log into [segments](#segments) by size gives the same, and keeps a change in one place.

### Segments

> Later ([Later](#later)), designed now so that nothing in the format or the index has to change for it.

The log can be cut into several files, `db.ledger.0001`, `db.ledger.0002`, and so on. Only the newest is written; when it reaches a size (256 MB, say) it is **sealed** and a new one begun. A sealed segment's bytes never change again.

- **A change is still written in one place**: in the newest segment, whole. Nothing ties segments together but the order of their numbers.
- **What is left alive in each segment is counted.** A sealed segment's bytes don't change, but what they hold can go out of date: a to-do written in segment 1 and changed in segment 5 leaves a version in segment 1 that a `none` history no longer wants. The index knows, for each segment, its bytes still wanted and its bytes in all.
- **A segment is compacted only when it is worth it**: over a third of it no longer wanted, or a purge touched it (purged bytes must leave the file). The others are left alone. Years of transcript lines, never changed, are never rewritten. Compacting a sealed segment writes it again beside itself and renames it over, while writes go on in the newest, so nothing waits.
- **A sealed segment's index is saved beside it once** (`db.ledger.0001.index`), since what is in it never moves. At start, the saved indexes are read and only the newest segment's headers; a saved index that is missing or doesn't match its segment (its size and CRC are in it) is made again from the segment's headers. The log stays the only truth: an index file can always be thrown away.
- **History by age** ([Versions](#versions)) lets go of whole old segments' worth of versions, found by the time in their headers.
- **What the index needs now**: every version's place is a segment and an offset (segment 0 while there is one file), so segments add files and code, not a new format.

## Decided in this design

| Topic             | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Where it lives    | A package of its own, `@jarvis/ledger-db`: `libs/ledger-db/`, laid out as a package (`src/`, `test/`), zod its one dependency, nothing from Jarvis ([The package](#the-package)). The server is its first user; other projects are meant to be.                                                                                                                                                                                                                                |
| The file          | `<data>/system/data/db.ledger`, mode `600` (it holds the password hash and the signing key).                                                                                                                                                                                                                                                                                                                                                                                   |
| The shape         | An append-only log: every write goes at the end, nothing is written over, compaction takes space back. No free list, no padding, no state in the header.                                                                                                                                                                                                                                                                                                                       |
| Blocks            | A JSON header line (with the body's length, the body's CRC-32 and its own), then the body: JSON or bytes ([Blocks](#blocks)). The start reads headers and jumps over bodies. Decided 2026-12-04, replacing JSON lines (a block one line), so the file holds large data sets and binary.                                                                                                                                                                                        |
| Time              | A change record's header has `a`, seconds since the file's base time in its first line; every block of the change has that time, so the index knows every version's age without reading a body ([Blocks](#blocks)). Decided 2026-12-04.                                                                                                                                                                                                                                        |
| The header        | As small as it can be: one-letter keys, a field left out at its usual value (`v` of 1, `t` of JSON), `_id` taken out of the body, and what the file's order says (a block's change, its schema version) not written ([Blocks](#blocks)). Decided 2026-12-04.                                                                                                                                                                                                                   |
| Ids               | A number that sorts by when it was made, from the id maker (`newId`): the package has one, and Jarvis passes its `generateId`, the same scheme. The id is the document's `_id`, as in MongoDB, kept in the header's `i` and not in the body. Decided 2026-12-04.                                                                                                                                                                                                               |
| Calls             | MongoDB's shape and names: a database of collections, collections of documents (`insertOne`, `find`, `updateOne`, `deleteMany`, `renameCollection`, ...), plus history, undo and purge. Filters only as they are needed. A change's meta (who and why) is the caller's, any shape, and optional ([Its calls](#its-calls)). Decided 2026-12-04.                                                                                                                                 |
| Records           | zod is in the package. A collection with a schema has every record checked and converted by it, with migrations when it changes; a collection with none takes any JSON, or bytes, as MongoDB does ([Schemas](#schemas)). Decided 2026-12-04. Vault DB's TypedJson comes back, as readable tags. Every JSON body is written as typed JSON, so a `Date`, a `bigint`, bytes, a `Map` come back as they went in, schema or not ([Values JSON can't hold](#values-json-cant-hold)). |
| The file's own    | Collection 0 describes every collection (name, history rule, how it loads, parent, JSON Schema); collection 1 holds the changes. The file can be read with nothing but the package ([Collections](#collections)).                                                                                                                                                                                                                                                              |
| Changes           | Every write belongs to a **change**: one or more records, done whole or not at all, with who, when and why. One write and one sync. The change is the unit of undo.                                                                                                                                                                                                                                                                                                            |
| Workspace history | In the ledger: each save a version, in the same change as whatever else the action did; the files stay plain files ([The workspace's history](#the-workspaces-history)).                                                                                                                                                                                                                                                                                                       |
| History           | Kept per collection by a rule written in collection 0 by the code that declares it: for ever, or none, at first ([Versions](#versions)).                                                                                                                                                                                                                                                                                                                                       |
| Undo              | "Undo" takes back the latest change by you or Jarvis, never the server's (`system`) ([Changes](#changes-undo-and-redo)).                                                                                                                                                                                                                                                                                                                                                       |
| Purge             | A record can be forgotten for real: every version gone from the file at once ([Purge](#purge)).                                                                                                                                                                                                                                                                                                                                                                                |
| Memory            | The index of every version is in memory. Small collections are held decoded; old versions, messages and transcript lines stay on disk, read when asked for ([In memory](#in-memory)).                                                                                                                                                                                                                                                                                          |
| Damaged record    | Logged, left out, never overwritten. The server stops only when the user, the keys or the sessions can't be read (a `strict` collection).                                                                                                                                                                                                                                                                                                                                      |
| Binary data       | The format takes it: a body can be bytes, stored as they are. Which of Jarvis's files move in (voice clips, attachments) is decided per collection, after [segments](#segments), so that compaction doesn't copy them. Today: none, except search's vectors later.                                                                                                                                                                                                             |
| Search            | Not in this design: [Search](search.md) listens to the database's changes ([Search](#search)).                                                                                                                                                                                                                                                                                                                                                                                 |
| Settings          | Everything set on a screen is a record, with history and undo; `config.jsonc` keeps only how Jarvis starts ([Settings](#settings)). Decided 2026-12-04.                                                                                                                                                                                                                                                                                                                        |

## The format

### Blocks

> Decided 2026-12-04, replacing JSON lines (each block one line, header fields and record in one object), which built step 1 still writes. Why: with the record inside the line, the start had to read and parse every byte of the file to find the headers, and a body could only be JSON (bytes as base64). With the header apart, the start reads headers only, and a body can be anything. The header is kept **as small as it can be**, since a million records means a million headers: its keys are one letter (this table says what they mean), a field is left out when it has its usual value, and what the file's order already says isn't written at all ([What the order says](#what-the-order-says)).

The file begins with a line naming the format, its version, and its **base time** (seconds since 1970, when the file was made). Every block after it is **a header line, then the body, then a newline**:

```
{"format":"ledger-db","version":2,"base":1796220000,"k":"1992387f"}
{"c":0,"i":3,"n":161,"b":"77a1998f","k":"d26cb55f"}
{"name":"assistant.todo","history":"forever","load":"start","parent":{"field":"listId","collection":"assistant.todoList"},"version":1,"schema":{"type":"object"}}
{"c":1,"i":223633158780001,"a":191,"n":106,"b":"73110634","k":"c097d59a"}
{"meta":{"by":"system","action":"ledger.collections"},"records":[{"c":0,"i":2,"v":1},{"c":0,"i":3,"v":1}]}
{"c":3,"i":223633158776834,"v":2,"p":223633158770001,"n":57,"b":"f90c51d9","k":"cabdd834"}
{"listId":223633158770001,"title":"Buy milk","done":true}
{"c":1,"i":223633158780004,"a":260,"n":94,"b":"df0aa76b","k":"d6879820"}
{"meta":{"by":"owner","action":"todo.complete"},"records":[{"c":3,"i":223633158776834,"v":2}]}
```

(A collection, the change that made it, a to-do's second version, and the change that made that; the CRCs are real.) **A change record is a block like any other**, in collection 1: its header, then its body, which holds the change's meta and the versions it wrote ([Changes](#changes-undo-and-redo)). A block whose body is bytes has `"t":"bytes"` in its header and its bytes, as they are, where the JSON would be.

The header's fields, in this order:

| Key | Meaning                                                                                                                                           | Written                                                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `c` | The collection's number: 0 the collections, 1 the changes, 2 and up the data ([Collections](#collections)).                                       | Always                                                    |
| `i` | The record's id: the document's `_id`, which is taken out of the body and put back on read. A collection's id is its number; a change's, its own. | Always                                                    |
| `v` | The version: 1 when the record is made, +1 on each change.                                                                                        | Left out when 1, and on a change record                   |
| `p` | The parent's id: a message's conversation, a transcript line's transcript ([Parents](#parents)).                                                  | When the collection has a parent and the record names one |
| `t` | The body's type: `"bytes"`, stored as they are. Room for more.                                                                                    | Left out for [typed JSON](#values-json-cant-hold)         |
| `a` | When the change was made: seconds since the file's base time (8 digits for a year, 9 for ten).                                                    | On a change record only                                   |
| `x` | This change purged records ([Purge](#purge)).                                                                                                     | On a purge's change record only                           |
| `d` | A draft, belonging to no change ([Versions](#versions)). [Later](#later): the key is kept for it, not built.                                      | Not yet                                                   |
| `m` | Fields of the caller's, kept in the index so they can be filtered on without reading a body. [Later](#later): the key is kept for it, not built.  | Not yet                                                   |
| `n` | The body's length in bytes, not counting the newline after it.                                                                                    | Always                                                    |
| `b` | The body's CRC-32 (`zlib.crc32`), 8 hex digits.                                                                                                   | Always                                                    |
| `k` | The header's own CRC-32, of every byte of the line before `,"k"`, so it covers `n` and `b` too.                                                   | Always, last                                              |

The body is the record as its collection's [schema](#schemas) encoded it (or as it was given, in a collection with none), as [typed JSON](#values-json-cant-hold), without its `_id`. A deleted record's version has no body: `n` is 0, and the newline follows the header.

**What it comes to**: a to-do's second version, with a parent, is a 91-byte header; a message's first version is ~65; a change record's ~75. The first design's headers were ~145, with `_id` written again in the body.

#### What the order says

**The file's order means something, and nothing ever changes it**: a change appends, and compaction, segments, `load` and a snapshot all keep blocks in the order they were written. Two things are read from it rather than written in every header:

- **Which change a block belongs to: the next change record after it.** A change's blocks are always written together, directly before its change record ([Writing safely](#writing-safely)), so a block's change is the first block of collection 1 that follows it. An exception would say so in its own header: a draft (`d`, [Later](#later)) would belong to no change. A change record names the versions it wrote in its body (`records`) too, which `check` compares with what the order says.
- **Which schema a body was written with: the one in force at its place.** A collection's schema changes by a new version of its record in collection 0, written in the file before the records migrated to it ([Changing a schema](#changing-a-schema)). So a body was written with the version of the collection's record last written before it: after schema 2's record and before schema 3's, it is at schema 2. Collection 0 keeps its history for ever, so this can always be found.
- **When a block was written: its change's time.** `a` is on the change record, and every block of the change has it.

The index keeps all three for each version, worked out once as the headers are read at start.

#### Reading the blocks

- **The start reads headers only.** It reads a header line, checks its CRC, parses it, and jumps `n + 1` bytes to the next. No body is read or parsed, except the records held in memory ([In memory](#in-memory)), the last change in the file ([Writing safely](#writing-safely)), and a purge's change record (`x`). So the start costs the number of versions, not the size of the file: a gigabyte of audio is a few thousand headers.
- **Two CRCs, for two reasons.** The header's own (`k`) is checked before `n` is trusted: a damaged length would send the reader into the middle of a body, and everything after would be read wrong. The body's (`b`) is checked whenever the body is read: at start for what is read then, when asked for, by `check`, and by compaction.
- **What the start needs is in the header or in the order**, never only in a body. A new field the start must know goes in the header.
- **No header is ever written again.** A flag is written once, on a new block, at the end: `x` on the purge's own change record (and `d` on each draft, when built), each a block of its own. Nothing goes back to set or clear a flag.
- **JSON bodies still read as lines.** A JSON body never holds a raw newline (JSON writes one in a string as `\n`), so each JSON record is a line under its header: `less` reads the file, and `grep -B1` finds a record with its header. Bytes are bytes: `grep -a` passes over them, and [`dump`](#reading-and-fixing-it-by-hand) shows them as base64.
- **Finding the next block past a damaged header.** A header whose CRC fails can't give its length, and a newline can't be trusted either, since a body of bytes may hold any byte. So the reader looks forward for the next place where a line parses as a header, its CRC matches, and the `n` bytes after it match its `b`. Two CRCs agreeing by chance is not a thing to plan for. The tests damage a header at every byte and check what is found after it.
- **A damaged change record** leaves the blocks before it without a change the order can name: they stand, as versions of a change that can't be undone or shown until it is fixed, and `check` lists them.
- **Room for later**: a new key, left out until it is used. A key an older reader must not ignore raises the format's version, in the first line, and a reader refuses a version newer than it knows.
- **What it costs.** A JSON record and its header are two lines, not one, so `grep` alone finds the record without its header; the keys need this table to be read. Bytes in the file make it less of a text file; that is why [which binary moves in](#decided-in-this-design) is decided per collection.

### Values JSON can't hold

> Decided 2026-12-04, for this version: a collection with no schema must read back what it was given, nothing lost.

JSON has strings, numbers, true and false, null, arrays and objects. A record can hold more, and without a schema to convert it, a `Date` would come back a string and a `bigint` couldn't be written at all. So **every JSON body is written as typed JSON**: plain JSON, with the values it can't hold written as an object of one tagged field, as MongoDB's Extended JSON does:

| Value                                                                                        | Written as                                                                                                         |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `Date`                                                                                       | `{"$date":"2026-12-04T14:03:11.000Z"}` (an invalid date: `{"$date":null}`)                                         |
| `bigint`                                                                                     | `{"$bigint":"123456789012345678901234567890"}`                                                                     |
| `Uint8Array`, `Buffer` inside a record                                                       | `{"$bytes":"<base64>"}`. A record that is bytes, whole, is a [body of bytes](#blocks) instead, stored as they are. |
| `RegExp`                                                                                     | `{"$regex":["^buy","i"]}`                                                                                          |
| `Map`                                                                                        | `{"$map":[[key, value], ...]}`, keys of any kind                                                                   |
| `Set`                                                                                        | `{"$set":[value, ...]}`                                                                                            |
| `NaN`, `Infinity`, `-Infinity`, `-0`                                                         | `{"$number":"NaN"}`, and so on                                                                                     |
| `undefined` in an array                                                                      | `{"$undefined":true}`                                                                                              |
| An object of the record's own that looks like a tag (`{"$date": …}`, one field starting `$`) | `{"$literal":{...}}`, so it comes back as it was, not as a date                                                    |

- **Nothing is lost, or nothing is written.** A value typed JSON can't carry is refused on write, with the field's path, never changed on the way: a function, a symbol, an object that refers to itself, an instance of a class of the caller's (its prototype would be lost; it comes back a plain object only if the caller makes it one). A field set to `undefined` is left out, as JSON does, and reads back `undefined`.
- **Reads as JSON.** The tags are ordinary JSON, so the file still reads with `less`, `grep` and `jq` (`{"due":{"$date":"2026-12-05T09:00:00.000Z"}}`), and `dump` prints them as they are.
- **For every collection, not only those with no schema.** A schema's `encode` runs first (a zod codec may turn a `Date` into a string; a plain `z.date()` leaves it a `Date`); whatever is left that JSON can't hold is tagged the same way. So the same record round-trips whatever kind of collection it is in.
- **Equal on the way back.** The tests write every type above, nested in objects, arrays, maps and sets, with and without a schema, and check that what is read equals what was written; and that an object of the caller's shaped like a tag comes back as an object.

### Collections

Two collections are the system's, with fixed numbers, so the file can be read before anything else is known:

| Number | Collection          | A record is                                                                                                                                                                                                                                |
| ------ | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0      | `system.collection` | A collection, its id its number: `{ "name": "assistant.todo", "kind": "code", "history": "forever", "load": "start", "parent": { "field": "listId", "collection": "assistant.todoList" }, "version": 1, "schema": { ...JSON Schema... } }` |
| 1      | `system.change`     | A change ([Changes](#changes-undo-and-redo)).                                                                                                                                                                                              |

- **Collection 0 says what each collection is**: its name, its **kind** of schema (`code`, `file` or `none`: [Schemas](#schemas)), its **history rule** (`forever` or `none` now; the rule's shape leaves room for `{ "days": 90 }`, built when a collection needs it), how it **loads** (`start` or `demand`), its **parent** (the field, and the collection the parent is in), its schema's **version**, and its **schema as JSON Schema**, made by the package from the collection's zod schema (`z.toJSONSchema`). A collection with no schema has `"schema": null` and version 0.
- **The code declares; the file follows.** At open, each collection the code declares is compared with its record in collection 0; a new collection, or one whose rule, load, parent, version or schema changed, is a new version of that record, all in one change, with the meta the caller gives the package for its own changes (`systemMeta`; Jarvis's is `{ by: 'system', action: 'ledger.collections' }`, so "undo" passes over it). A schema's change is a new version of the collection's record, so **the schema's history is the record's history**. Nothing is set in the config.
- **A collection can also be made while running**, without the code declaring it ([Schemas](#schemas)): with no schema (written to for the first time, as MongoDB makes one on its first insert), or with a schema kept only in the file (the [collections Jarvis keeps](#the-collections-jarvis-keeps)). Its record in collection 0 is written in the change that first uses it.
- **The file describes itself.** Moved anywhere, it can be opened, read, dumped and compacted with nothing but the package. A collection whose code isn't there is returned as its stored JSON, checked against the JSON Schema in its record (made back into zod, `z.fromJSONSchema`) when it has one.
- They are records like any other (a block each, appended, read at start), so a collection added or a schema's new version is one small write, not a catalog rewritten whole.

Names follow the queries: `auth.session`, `ai.voiceClip`, `assistant.todo`, `assistant.conversation`, `assistant.message`, `assistant.transcriptLine`. A setting with one value (`voiceChoice`, `toolEffects`, `sharedPrompt`, `scribe`, `toolProvidersOff`) is a record in `settings`, with its key in the record and its own schema, versioned like any record (so "put the voice back as it was" works). Records with a string key (an engine run by its id, a preset by its engine) get an id like every other record, and their query finds them by the field, in memory. A name starting `system.` is the package's, so Jarvis's settings are `settings`, not `system.settings`.

### Parents

> Decided 2026-12-04: `p` is the one field the index can find records by without reading their bodies, kept for owners whose children grow without end.

**A parent is an owner whose children are many, keep growing, are read by their owner, and are too many or too large to live inside its document.** A conversation and its messages are the case that made this design: one document, rewritten whole on every message, was 345 KB. As children, a new message is one small block.

| Parent         | Children              | Why not one document                                                                |
| -------------- | --------------------- | ----------------------------------------------------------------------------------- |
| A conversation | Its messages          | Hundreds, one added at a time; the conversation was a 345 KB file rewritten on each |
| A transcript   | Its lines             | Thousands a day, each written once                                                  |
| A mail thread  | Its emails            | Tens of thousands in all, opened a thread at a time                                 |
| A document     | Its pieces for search | A long PDF is hundreds of embedded pieces                                           |
| A large binary | Its bytes in pieces   | A 2 GB recording as 4 MB blocks, read a piece at a time, never whole in memory      |
| A person       | Their voice clips     | Clips are bytes, which don't belong in the person's document                        |

What it gives:

- **Finding the children without reading anything.** Children like these are usually [read when asked for](#in-memory): their bodies stay on disk. Their parent's id is in their header, so the index knows a conversation's 500 messages, and opening it reads those 500 bodies and no others. Without `p`, the conversation's id would be only inside each body, and finding its messages would mean reading every message ever written. MongoDB does this with an index on `conversationId`; `p` is that index, built in, for this one case.
- **No orphans.** A record whose parent isn't there is refused, as a failed schema is.
- **Cascades.** A parent with children can't be deleted or purged unless they go in the same change, and `deleteOne` and `purge` on a parent take its children with them, so nothing is left pointing at nothing, and undo brings them back together.

A collection declares it: `parent: { field: 'conversationId', collection: 'assistant.conversation' }`. The field stays in the document, as the caller wrote it, and is copied into the header on write. Small collections held in memory don't need a parent to be found (a filter on a field is a loop in memory), so they declare one only for the no-orphans and cascade rules, if they want them. Whether Jarvis's to-dos are records of a list or items inside the list's document is Jarvis's choice, for step 2.

`p` is the first of what may become several: a collection declaring other fields to copy into the header, so the index can find records by them too ([`m`](#blocks), [Later](#later)). It waits until a project needs to find records by a second field without reading them.

## Schemas

> Decided 2026-12-04: zod moves into the package, and a schema is optional. Before, the package had no dependencies and every declared collection needed a codec (any object with `encode` and `decode`); that interface goes, since zod was the only one used and two ways to give a shape is one too many.

**A collection with a schema lets no record in or out without passing it; a collection with none takes anything**, as MongoDB does. Three kinds:

| Kind                 | Its schema                                                                            | Checked                               | For                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------- |
| **Declared by code** | A zod schema (or zod codec) in its declaration                                        | On write and on read, with migrations | The apps' collections: to-dos, sessions, messages                                      |
| **Kept in the file** | JSON Schema in its record in collection 0, made into zod at open (`z.fromJSONSchema`) | The same                              | Collections made while running: [the ones Jarvis keeps](#the-collections-jarvis-keeps) |
| **No schema**        | None                                                                                  | Not at all: any JSON, or bytes        | Another project's loose data; anything not worth a shape yet                           |

A collection is declared once, in `db/`, with everything the database needs to know about it, and passed to `LedgerDB.open`:

```ts
const todos = defineCollection({
    name: 'assistant.todo',
    schema: TodoSchema, // from types/todo.ts: the record's only definition; the package writes it into collection 0 as JSON Schema
    version: 1, // the schema's version (Changing a schema, below)
    migrations: {}, // { 2: (json) => json' }, one per version step
    history: 'forever', // or 'none' (Versions, below)
    load: 'start', // 'start' (the default): held in memory; 'demand': read from disk when asked for (In memory, below)
    strict: false // true: a record that can't be read stops the open (the user, the keys, the sessions)
});

const messages = defineCollection({
    name: 'assistant.message',
    schema: MessageSchema,
    load: 'demand', // many, and growing: only their index is in memory
    parent: { field: 'conversationId', collection: 'assistant.conversation' } // copied into the header as `p` (Parents, above)
});

const db = await LedgerDB.open({ storage, collections: [todos, messages], newId, log, onChange });
```

All of it but the zod schema itself and the migrations is written into the collection's record in collection 0, and the schema as JSON Schema ([Collections](#collections)). What [Search](search.md) reads (`search: ['title', 'notes']`, and how a record is cut into pieces) will be declared here too, when Search is built.

**A collection is used through a handle**, typed by its schema, with MongoDB's names ([The package](#the-package) has every call):

```ts
const todos = db.collection(TodoCollection); // Collection<Todo>, its type inferred from TodoSchema
await todos.get(id);
await todos.find({ listId, done: false });
await todos.insertOne({ listId, title: 'Buy milk', done: false }); // its own change; returns the new _id

const jarvis = db.as({ by: 'jarvis', action: 'todo.complete', conversationId }); // every write through it carries this meta
await jarvis.collection(TodoCollection).updateOne(id, { done: true });

await db.change({ by: 'owner', action: 'todoList.delete' }, async (tx) => {
    // several writes, one change: whole or not at all, undone together
    await tx.collection(TodoCollection).deleteMany({ listId });
    await tx.collection(TodoListCollection).deleteOne(listId);
});

const notes = db.collection('scratch.notes'); // no schema: Collection<unknown>, made by its first write
await notes.insertOne({ text: 'anything', at: new Date() }); // the Date comes back a Date
```

Every write is a change, whole or not at all, and can be undone; a write on its own is a change of one record. Who made it and why is the change's [meta](#changes-undo-and-redo), when the project wants one.

- **On write: `encode`.** zod checks the record and converts it for the file (a `Date` becomes an ISO string). A record that doesn't pass throws, and nothing is written, in memory or on disk. In a change of several records, one that fails stops them all. The JSON written is decoded again at once, so what is held in memory is what the next start will read.
- **On read: `decode`.** zod checks again and converts back (an ISO string becomes a `Date`). The current records of the collections loaded at start are decoded at start; the rest (messages, lines, old versions) when they are read. So a query always returns the type in `types/`, never raw JSON.
- **With no schema**, a record is stored as given and returned as given: a `Date` comes back a `Date`, a `bigint` a `bigint`, bytes as bytes ([Values JSON can't hold](#values-json-cant-hold)). A value that can't be carried is refused, never changed. There is no schema version, so no migration: a record stays as it was written.
- **A schema added to a collection that had none** is a change of schema like any other: its version starts at 1, and the records already there are checked at open; one that fails stops the open, naming it, until a migration carries it.
- **A record that fails on read** was written by a bug or damaged on disk: it is logged, left out, and never overwritten (as a block whose checksum fails), and `check` lists it. The server stops only for a `strict` collection: the user, the keys and the sessions.
- **The parent exists** ([Parents](#parents)). A record whose parent field names a record that isn't there (a message in a deleted conversation) is refused, as a failed schema is. A collection with no schema can still declare a parent; its field is read from the record as it is.
- **Where the checking is.** In the package. zod is a **peer dependency**: the app and the package share one zod, so a schema made in the app is the one the package checks with. The JSON Schema in collection 0 is what a collection kept in the file is checked with; for a collection declared by code, it describes, and the zod schema checks.
- **There is no way round.** Every write goes through a change, and every change through the schemas. `load` checks every record the same way before it writes a file.
- **Cheap.** zod 4 decodes thousands of records in milliseconds; at start, reading the headers and decoding the current records of the collections held in memory is most of the time taken.

### Changing a schema

Schemas change as Jarvis grows. A record written last year must still be read.

- **Adding a field** needs nothing but a default: `pinned: z.boolean().default(false)`, and the version raised (so the [schema copy](#where-the-schemas-live) matches), with no migration. An older record decodes with the default. The same for an optional field. A version with no step in `migrations` passes the record on as it is, and today's schema decides: a change that needed a step and was given none fails there, and the record is logged and left out, never rewritten.
- **Any other change** (a field renamed, split, its type changed) raises the collection's `version` and adds a **migration**, a plain function on the stored JSON from one version to the next: `migrations: { 2: (todo) => ({ ...todo, due: todo.dueAt ?? null }) }`.
- **The current records are migrated at open**: each becomes a new version at the new schema version, in the same change by `system` as the collection's new record in collection 0, so the schema and the records move together, the migration is in the history, and it can be looked at, or undone by going back to a version.
- **Old versions are migrated when read**, never rewritten: the file's order says the schema version its body was written with ([What the order says](#what-the-order-says)), and the migrations from there to now run on its JSON, which is then decoded by today's schema. So history always reads as today's type.
- **So every migration is kept, for as long as a version written before it is.** What stays in the code is the chain of small functions (1 → 2, 2 → 3, ...), not the old zod schemas: an old record is never checked against its old shape again, only carried forward. The old shapes themselves are in the file, as the earlier versions of the collection's record ([below](#where-the-schemas-live)), for reading history as it was. If the chain ever grows long, compaction can rewrite history at today's schema and the old functions can go ([Later](#later)).
- **A schema newer than the code** (a collection at version 3, the code knowing 2: an older release started on newer data) stops the open before it writes anything, naming the collection. Otherwise the older schema would drop the fields it doesn't know on the next write. Deploy the newer release, or restore the backup made before it.

### Where the schemas live

- **The apps' collections: in the code**, in `types/`, as now. A zod schema is partly code (the date codecs, defaults, checks across fields, migrations are functions) and the TypeScript types are made from it, so the code holds the one that checks.
- **The collections Jarvis keeps: in the file**, since they have no code ([below](#the-collections-jarvis-keeps)).
- **A copy of every schema in the file, too**, in the collection's record in collection 0 (`z.toJSONSchema`, of the record as it is stored: a date is its ISO string). Each schema version is a version of that record, so the schema's history is kept like any other. It checks nothing; it describes. **The database is one file that says what is in it**: moved or backed up, its shapes go with it, and nothing beside it is needed to read it. It gives:
    - **The file described by itself.** `dump` prints each collection's shape with its records, without Jarvis's code: a backup can be looked at on its own. (`check` decodes the records through their zod schemas when the code gives them, and through the JSON Schema for a collection kept in the file.)
    - **History reads with its shape.** An old version can be shown with the fields it had then.
- **A schema changed without its version raised is caught by a test, not at start.** The code's repository keeps the same JSON Schema for each collection and version (`tests/schemas/assistant.todo.1.json`), and a test compares each schema in the code with its file: "`assistant.todo` changed shape at version 1: raise its version and add a migration." (Adding a field with a default is a change too: it raises the version, with no migration needed.) So the mistake stops `npm test`, on the machine of whoever made it. Those files are the code's, for that test only: they are not data, are not in the data folder, and no backup needs them. Built in step 2: `apps/server/tests/db-schemas.test.ts` and `tests/schemas/`; a new snapshot is written with `UPDATE_SCHEMAS=1`, and only where there is none, so a changed shape at the same version still fails.
- **A zod release that writes JSON Schema differently** adds one small version of each collection's record in collection 0 at the next open (decided 2026-12-04): accepted, with no code to compare schemas, and it never stops a start.
- **What the file can't hold** is the apps' migrations, which are code. So the file describes itself whole, and is migrated by the release that reads it. The collections Jarvis keeps are the exception: their migrations are simple enough to be data ([below](#the-collections-jarvis-keeps)).

### The collections Jarvis keeps

Their schema can't be in code, since Jarvis makes them while it runs. Their fields are kept in their record in collection 0 as JSON Schema, like every other collection's, and made into a zod schema at open by the package (`z.fromJSONSchema`, in the zod installed today, 4.6); from there they are checked like any other ([Schemas](#schemas): a collection kept in the file). `records__change_collection` is a change of schema: it raises the collection's version, and its migration is the change asked for (a field added with an empty value, renamed, or dropped; a dropped field's values stay in the history). That migration is kept in the collection's record, as data (`{ "rename": ["km", "odometer"] }`), so these collections are read, and carried forward, from the file alone.

## Writing safely

A change is **one write at the end of the file, and one sync**:

1. **Every record is checked first**, encoded through its collection's [schema](#schemas) if it has one, and its parent checked; an invalid one throws and changes nothing, in memory or on disk.
2. **The change's blocks are written together, at the end**: each new version, then the change record last. Then `fdatasync`.
3. **Memory is updated, and the query resolves.** Now the change has happened.

The change record is what makes the change real: it is written last, and it names every version in the change. At open, every header is read from the first to the last, its CRC checked, and the bodies jumped over ([Blocks](#blocks)). A version belongs to the next change record after it ([What the order says](#what-the-order-says)), so which changes finished is known from the headers alone. Bodies are read, and their CRCs checked, for the records [held in memory](#in-memory), for the last change in the file, and when asked for later. Then:

- **A change whose record is there** happened, with every version whose header is whole.
- **Blocks at the end with no change record after them, or a last block cut short, or failing either CRC,** are a change that never finished (a crash during 2): the file is cut back to the end of the last whole change, and the versions before it stand. The last whole change is read in full, bodies too, so a crash is always found at open. Since changes are written one at a time, an unfinished one can only be the last. The tests cut a change at every byte and check what loads. A damaged header inside the last change, with its change record whole after it, is damage, not a crash: a crash never gets as far as the change record.
- **Damage with a change record after it** is not a crash but damage (a bad sector, a hand edit), and nothing is cut: the file is only ever cut at its end. A header that fails its CRC is logged and left out with its block, and the reader finds the next block ([Blocks](#blocks)). A body that fails its CRC is found when it is read: at open for the records held in memory, otherwise when asked for, by `check`, or by compaction. It is logged, and that version left out, as a record that fails its schema is. A damaged change record leaves its versions standing, as versions of a change that can't be named (the order names none), and a compaction gives them a change of their own, marked `recovered`.
- **A write that fails part-way while running** (a full disk) is cut back at once, and the query throws; if even that fails, the database refuses writes until it is opened again, which cuts it back.

Other rules:

- **Writes queue**, one change at a time, in the order they were called (as `JsonFile` did). A change's callback runs inside the queue, so it reads, changes and writes with nothing in between.
- **One sync a change**, before its query resolves. Jarvis makes a few changes a second at most.
- `write` checks the bytes written (Vault DB's open review item 7).
- **The file only grows** between [compactions](#compaction): a few hundred bytes a change.

## Changes: undo and redo

Every write is part of a change, and the change is kept as a record (collection 1, `system.change`); its id is in its header's `i`, and when it was made in its header's `a`, which every block of the change shares. Its body:

```json
{
    "meta": { "by": "jarvis", "action": "todo.complete", "conversationId": 223633158776833 },
    "records": [{ "c": 3, "i": 223633158776834, "v": 2 }],
    "undoes": 223633158780002
}
```

- **`records`** (the package's): each version the change wrote, by its collection, id and version; the one before it is always the version less one (none, for a version 1). **`undoes`** only on an undo; **`purged`** only on a [purge](#purge).
- **`meta`** (the caller's, decided 2026-12-04): who made the change and why, in whatever shape the project wants: any object, written as [typed JSON](#values-json-cant-hold), never read by the package. **Optional**: a project that doesn't care writes without it, and its changes have none. It can grow without the package changing. `undo` and `latestUndoable` take the caller's test of it where a rule needs one.
- **Jarvis's meta** is `{ by, action, conversationId? }`, checked by Jarvis's layer, which also requires it on every write. **`by`**: `owner` (you, on a screen or by voice), `jarvis` (a tool call), or `system` (the server itself: a session expiring, an engine starting, a migration). **`conversationId`** when it came from one. **`action`** names what was done (an i18n key, so a history list reads "Marked 'Buy milk' done"). In the package, `by` is no more than a field of the caller's.
- **One change, many records.** Deleting a to-do list deletes its to-dos in the same change; a memory changed with its agents is one change. Undo takes the change back whole.
- **Undo** writes, for each record, its version from before the change, as a new version, in a new change that `undoes` the first. The old version is found by the index and read from the file (old versions aren't held in memory); its body is appended at the end as it was, under the next version number. Nothing is rewritten and nothing is lost by undoing: the undo is itself a change, and **redo** is undoing the undo.
- **Undo is refused when a record has changed since** (its version now isn't the one the change wrote), naming what changed it, rather than undoing over a later change. Undo that change first, or go back to a version by hand. Once the later change is undone, the record's newest version is the same as the one the change wrote (the same bytes, under a later number), and the undo is allowed: undoing both, newest first, works (built with [Undo](undo.md), 2026-12-05). It is refused too for a purge, a change to a collection the code declares, and a change of schema. A collection made, renamed or dropped is undone like a record, with two rules (built with [Records](records.md), 2026-12-05): making a collection is undone only while it holds no records but those the same change wrote (`not-undoable`, naming it), and a drop or a rename only while its old name is free (`exists`).
- **Records in a collection that keeps no history are skipped** (decided 2026-12-04): a session or key written in the same change as yours is left as it is, and never blocks the undo. A change of nothing but such records can't be undone, and `latestUndoable()` passes over it.
- **"Undo" means the latest change by you or Jarvis** (decided 2026-12-04): Jarvis calls `latestUndoable((meta) => meta.by !== 'system')`, so the server's changes are skipped; the package itself skips undos (so saying "undo" twice goes two changes back), and counts a redo as the change it brought back. The server's changes stay in the history, and a record can still be put back to a version from before one, by hand. The example that decided it: at 3:00 you say "remind me at 3:10 to call Zoe" (Jarvis); at 3:05 you mark "Buy milk" done (you); at 3:10 the reminder fires (the server); at 3:11 "undo" means the milk, not the reminder.
- **Going back to a version** of one record ("the to-do as it was on Monday") is the same thing for one record: its old version, written as the new one.
- **A delete is a version too** (one with no body), so it is undone like any change. A record whose latest version is a delete is gone from every query but its history, where its value is `null`.

Queries make changes without saying so: `db.assistant.todo.replaceMany(todos)` is one change. Who made it comes from the request's context (the `by` and conversation the route or tool loop already knows), passed in once rather than through every query (`ledger.as(meta)`, [The package](#the-package)). What undo looks like on screen, in the bubble ("no, wait, undo that") and as a tool, is a design of its own; the database gives it the changes to work with.

## Purge

Some things must be forgotten for real, not kept as history: a password pasted into the wrong note, something said that shouldn't have been recorded. Deleting keeps every version (that is what makes undo work); **purging** removes the record and all its versions from the file.

- **A change of its own.** `purge([{ collection, id }])` (with its meta, as any write) writes a change with `purged: [{ "c": 3, "i": ... }]` in its body, `x` on its header, and no other blocks, so the history shows that something was purged, when and by whom, with no content.
- **Gone at once** from every query, its history, `children`, and undo: an earlier change that touched it can't be undone (its versions are gone), and the purge itself can't be undone.
- **Gone from the file** by a [compaction](#compaction) that runs before the purge resolves. A change left with no record by it goes too. A crash between the purge's block and the compaction is finished at the next open: the header's `x` tells it to read that change's body, and it compacts whenever a purge left blocks behind. With [segments](#segments), only the segments holding the purged blocks are rewritten. The tests check that the purged text can't be found in the file's bytes afterwards. The purge's change record stays afterwards, `x` and all, as the history of what was purged; at each open its body is read, nothing purged is found left, and nothing is done.
- **Children first.** A record with children is purged only with them, in the same purge.
- **Not in the backups already made.** A snapshot taken before the purge still holds it; those are the backups' to age out.

## Versions

Each collection has a **history rule**, set by the code that declares it (`history: 'none'`, `forever` when left out) and written in its record in collection 0, so the file knows its own rules and a compaction run with nothing but the package keeps the right versions. Changing a rule is a new version of that record, like a schema change. There are two rules at first; the rule's shape leaves room for `{ "days": 90 }` ([Later](#later)):

| Rule        | Old versions                                                              | For                                                                                                                                                               |
| ----------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"forever"` | All kept.                                                                 | Everything that is yours: memories (never trimmed, as decided), to-dos, schedules, people, agents, skills, settings, conversations, the collections Jarvis keeps. |
| `"none"`    | Not kept: gone from memory at once, from the file at the next compaction. | Sessions, keys, engine runs, transcript lines, search's vectors: the server's, or written once. Undo skips them.                                                  |

Why only two: history is small. A to-do changed 50 times a day for a year is ~9 MB. A rule that trims by age or by count is code that can let go of the wrong thing, for space nobody is short of, so it waits until `check` shows a collection that needs it ([Later](#later)).

**The rule is the collection's; the age is the version's.** Every version has its change's time (`a` on the change record, [Blocks](#blocks)), so the index knows every version's age without reading a body, and a rule by age (`{ "days": 90 }`) is a look at the index: compaction leaves out what is older, and with [segments](#segments) a segment that holds nothing young enough is let go whole.

- **Letting go** is [compaction](#compaction)'s work: it leaves out the old versions of a `none` collection (and a deleted one's last), and a change record when none of its versions is left; a change record that keeps some is written again naming only those.
- **A streamed reply** is written once, finished, as one version in a change. Saving it as it grows, so a crash mid-reply keeps what was already said, is [Later](#later) (drafts), and need not be the database's: the client or the server can hold the text so far in memory while it streams (decided 2026-12-04).
- **Space.** A to-do changed 50 times is 50 blocks of ~550 bytes. `check` shows what history takes, by collection.
- **Memories** are on versions (step 6, built 2026-12-05): the history array they carried is gone, and their history is read from the versions, the who and why from each change's meta, the when from its time ([Memory → Undo and history](memory.md#undo-and-history)). Restore writes a version's fields again as a new version. A delete stays a field (`deletedAt`), so **Deleted** is a plain query; a delete version would hide the record from every query.

## In memory

**The index of every version is in memory; a record's body is in memory only if its collection is searched by its fields.** That is Vault DB's way (headers at start, bodies when asked for), kept, with one addition: the small collections are held whole.

- **The index: every version of every record.** Its id, collection, version, parent, change and time (from the order and the change's `a`), and place: the segment, the offset and the body's length and type, read from the headers at start ([Blocks](#blocks)). Built now as a small object a version in a `Map` per collection (~170 bytes a version: a million versions is ~170 MB); typed arrays outside the heap (~60 bytes) are the way to shrink it if it ever matters ([Later](#later)). Finding a record by its id, a parent's records (a conversation's messages), a record's history, or what changed since a time is a lookup here, and costs no disk.
- **Collections loaded at start** (`load: 'start'`, the default): the current version of each record, its body read, checked and decoded, as objects in a `Map`. These are the collections queried by their fields (to-dos by list and date, people by name, settings, schedules, memories): a read is a lookup and a copy, a query a loop. They are small: all of them together are ~2 MB today.
- **Collections read when asked for** (`load: 'demand'`): messages, transcript lines, texts read aloud, bytes, and whatever else grows without end and is only ever fetched by its id or its parent. Only their index is in memory. Opening a conversation reads its messages' bodies from the file (the index says where each is and how long) and decodes them; nothing is kept after. There is no cache of our own yet: the operating system keeps recently read parts of the file in memory. A cache of decoded bodies, let go by when each was last used, is [Later](#later), and the index is where its "last used" would be kept: in memory only, since a read must never become a write.
- **Old versions are never loaded**, whatever their collection: history that is never asked for is never read. A version is read from the file when a history screen, an undo or "as it was on Monday" asks for it, then migrated and decoded.
- **Search's vectors** are loaded at start as bytes, side by side, since every search passes over all of them ([Search](search.md#where-the-vectors-are-kept)).

**What this needs of the file**: that a block never moves while the server runs. In a log none does; compaction is the one thing that moves them, and it builds the index again, with reads from the file waiting while it does.

**Why not everything in memory**, when memory isn't short: a JavaScript object takes 3–5 times its JSON, and the garbage collector walks every object on the heap, so a gigabyte of JSON decoded would be over Node's heap limit, with pauses of a second or more in the middle of a spoken reply. And most of a gigabyte would be transcript lines and old versions that are read once in a great while. So memory grows with the number of records (the index) and with the small collections, not with the size of the file.

**Seeing it.** `memoryStats()` reports this from the index, with no body read: the records, versions and changes in it, an estimate of its bytes (measured on Node 26 by building 200,000 of each: about 120 bytes a version, 120 a record for its key and list, 160 a change), and by collection the records held decoded with their bodies' size in the file (measured: small records decoded take about 2.4 times their JSON). System → Maintenance shows it on its Memory card ([Backup → Memory](backup.md#memory)).

## Conversations and transcripts

> **Built at step 4 (2026-12-05)**: [Database → Conversations, transcripts and texts](database.md#conversations-transcripts-and-texts).

A conversation is a record in `assistant.conversation` (its title, agent, pin, dates), and each message a record in `assistant.message` with the conversation as its parent and its place in it (`position`: the order they were added, which their ids and times don't always give). A new message is one small insert, not a 345 KB rewrite, and the conversation isn't written; opening a conversation decodes its messages, found by the index; deleting a conversation deletes it and its messages in one change, which undo brings back. What the list shows of the messages (count, preview, last time) is held in memory, read at open from the index (`childIds`). `FileCollection` is gone.

A transcript is a record (`assistant.transcript`), and each row (a line, a mark, a speaker changed) a record in `assistant.transcriptRow` with the transcript as its parent, history `none` (a row is written once). Its counts (lines, end, people) are `assistant.transcriptTally`, history `none`, written in the same change as each line. The transcripts' list stopped being a file of its own, and its delayed write went.

Texts to read aloud are `app.reading`, read when asked for. Where reading stopped is not kept: the reading model holds it in memory (decided 2026-12-05: it is no record of anything).

## Search

Finding things is most of what Jarvis does, and it is a design of its own: [Search](search.md) (a word index, embeddings, one `db.search` over records, messages, transcripts and the workspace's files). What the database gives it is small, and is all that is built here:

- **Events** (built: `onChange`). The database tells whoever listens, after each change, for each record: its collection, its id, the version before and the version now, whether it was deleted or purged, and the change. The word index and the vectors are classes of their own in `db/` that listen; so would an index on a field. The database knows nothing of words.
- **What to read** (with Search). A collection's declaration says which fields are text (`search: ['title', 'notes']`) and how a record is cut into pieces to embed.
- **Bytes as a body** (in the format: `"t":"bytes"`, [Blocks](#blocks)), for the vectors.
- **A search of the file**: its JSON bodies are lines of text, so `grep` does it, and `buffer.indexOf` in code, for history, `check` and debugging.

A record is found by its id at once (the index), and by a field with a loop over its collection in memory. Until [Search](search.md) is built, `memory__recall` and `transcript__search` work as they do now, on the same queries.

## What is used: the access signal

A record that is recalled every week matters more than one nobody has looked at in a year. That is worth knowing: to rank what search finds, and one day to let a memory fade or stay ([Memory](memory.md)). The database's part is small:

- **The caller says what was used; the database doesn't guess.** `db.accessed(ids, how)` is called where a read means something: Jarvis recalls a memory, opens a search result, reads a record into its context; you open a conversation. A screen listing every to-do, a backup, `check`, or the word index being built are reads too, and mean nothing, so a count taken inside every read would mostly count those.
- **A read never becomes a write.** The signal goes to listeners, as a change does ([Search](#search)). A listener counts in memory and saves its counts now and then, in one change: a record per record used (`system.access`: its count, and when it was last used), history `none`. Lines stay written once, and a read costs no sync. A crash loses the last few minutes of counts, which is fine for a count.
- **Used first to rank, not to trim.** A count and a last-used date are a boost in search's ranking, beside what is recent. Letting things go by them is the Memory design's to decide (memories are never trimmed, as decided), not the database's.

Built with whichever needs it first, [Search](search.md) or Memory; until then nothing calls it, and nothing is counted.

## The workspace's history

> **Status: built (2026-12-05), step 10: steps 1 to 5 of [its order of work](#order-of-work); step 6 is the owner's to try ([What to try](#what-to-try-the-workspaces-history)). Designed and reviewed by the owner the same day ([Decided](#decided-the-workspaces-history)); the choices made building it are in [Built: notes](#built-notes-the-workspaces-history).** Compression is designed, not built. Replaces the first design, which kept the files' history in Git (2026-12-02); [why it changed](#why-not-git) is below.

**The files stay plain files** in `workspace/`, where you, your editor and every tool use them as now. **Their versions are kept in the ledger**, beside every other record: each save you mean (Ctrl+S, not every autosave: [When a version is made](#when-a-version-is-made)) is a version, in the same change as whatever else the action did, with who made it, undone and redone like any change, and shown on the same History screen.

### Why not Git

The first design used Git, a repository in `workspace/.git`. Looked at again with the workspace as it is (about 200 KB of notes, recipes, logs and lists, and 507 MB of media in `sandbox/` that Git would have left out anyway), the ledger is the better fit:

- **One history, not two.** With Git, each database change has to note the commits it made (`files: [{ path, commit }]`), and undo has to drive two systems that can fail apart: a record put back and its file not, or the other way round. In the ledger, "add milk to the shopping list and the to-do" is **one change**, written whole or not at all, undone whole, on one History screen and in one [viewer](ledger-viewer.md).
- **It can let go.** Git keeps every version for ever, and dropping one means rewriting its whole history. The ledger can [purge](#purge) a file's versions for real (a password pasted into a note) and, with a history rule, let old versions go by age; [compaction](#compaction) takes the space back.
- **Nothing to install, run or hide.** No `git` program on the machine, no repository to make, no commit queue, no `.git` folder to keep out of Assistant → Workspace, the folder watcher, search and the backups.
- **What the ledger already does is what this needs.** A body can be [bytes](#blocks); the start reads headers only, so a thousand versions of a note cost a thousand headers, not their text; old versions are never loaded until a history or an undo asks ([In memory](#in-memory)); the [undo rule](#changes-undo-and-redo) (refused when the record changed since) is the rule a file needs.
- **Git's strengths don't count here.** Its compact storage matters for large trees of code, not 200 KB of text; its line diffs are made when looked at, by a small library, as well from whole versions as from Git's; and using `git log` yourself is the one thing given up (an export to a Git repository is [Later](#later), if ever wanted).

### How it works

**Two collections**, both loaded on demand; `workspace.file` keeps its versions for the days the owner sets ([Letting go](#size-compression-and-letting-go)):

| Collection          | A record is                                                                                                                                                                                  | Its versions                                          |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `workspace.file`    | One file, by path: `{ path, bytes, type, hash, content }` (`type` its MIME type, `hash` SHA-256 of the bytes, `content` the id of its content record; none when [not kept](#what-isnt-kept)) | The file's history: each save, rename and delete      |
| `workspace.content` | One file's bytes, as a [bytes body](#blocks), never changed once written                                                                                                                     | None: a content record is written once, and only read |

- **Content apart from the file**, so the same bytes are stored once: a version whose hash is a content already held points to it. **Undo and Restore write no bytes**: going back to a version points the file at the content it had. A content record no version of any file points to any more (after a purge, or old versions let go) is dropped at the next compaction.
- **A version is written** by `WorkspaceModel`, which writes the file to a temporary file, writes the change (the file's new version and its content, beside any other record the action changed, with its meta: `by`, `action`, `conversationId`), then renames the temporary file over the file. A crash between leaves the ledger a version ahead of the disk, found at the next start (below).

### When a version is made

Two levels, so that typing doesn't fill the history (decided 2026-12-05):

- **Typing is the editor's.** Assistant → Workspace still saves to the disk on its own, shortly after you stop typing (as it does today), so the file on disk is always what you see: Jarvis, Search and another tab read what you just typed. **An autosave makes no version.** While you type, undo and redo are the editor's own.
- **A version is a save you mean**, on Assistant → Workspace:
    - **Ctrl+S** (and the Save button): a version of the file as it is;
    - **leaving the file** (another file opened, the page closed) with text saved since the last version;
    - **a safety net**: text saved by autosave and not made a version for **10 minutes** is made one, so an afternoon's writing without Ctrl+S is a handful of versions, never none.

    Until then, `WorkspaceModel` knows the file's last autosave came from the screen, so the watcher doesn't take it for a change outside Jarvis.

- **Each change Jarvis makes is a version**, at once (a Workspace tool's write, edit, append or delete): "undo that" needs it, and it is one change with whatever else the reply did. Jarvis helping you write a document is a version per edit it makes, which is what you would undo one at a time.
- **A file changed outside Jarvis** (your editor, a script, a copy from the desktop) is seen by the folder watcher that [Search](search.md) already runs. Each save there is meant (your editor's Ctrl+S), so each is a version `by: 'owner'`, action "Changed outside Jarvis"; saves closer together than **30 seconds** are one version, so an editor that saves by itself every few seconds doesn't fill the history either.
- **Drafts are not kept in the browser.** Keeping the text in the browser until Ctrl+S was weighed and left out: the disk would be behind what is on screen, so Jarvis and Search would read old text while you write with them, and a tab closed would lose what it held.
- **At start**, every file is compared with its record (size and time, then the hash when they differ), as Search does: a file that changed while Jarvis was stopped is a version "Changed outside Jarvis"; a file gone is deleted; a new file is added. After a crash between the change and the rename, the disk is put back to the ledger's version, since the change was written and the save was answered as done.
- **A delete** is a version with no content (the record deleted), so undo brings the file back. **A rename or a move** is the same record with its new path, so a file's history follows it. A delete and an add of the same bytes within the quiet time, outside Jarvis, are taken as a rename.
- **Undo** follows the [undo rule](#changes-undo-and-redo): refused when the file changed since, and that includes a change made in your editor, which is a version like any other. Undone, `WorkspaceModel` writes the content back to the disk (it [listens to the database's changes](undo.md#when-an-undo-changes-what-a-model-holds), as the models that hold state do) and tells the open screens (`workspace` event).
- **History on screen**: Assistant → Workspace gets a file's History, the [per-record history](undo.md#per-record-history) component every app uses: each version with who and when, opened as it was, compared with the current one line by line (the diff made when shown, by a small library; a binary file shows its size), and **Restore** (the ledger's `revert`). Jarvis gets the same through 🕘 History (`change__list`, `change__undo`, `change__revert` on `workspace.file`), so "put the shopping list back as it was this morning" works on a file as on a record.
- **Naming for Undo**: the noun `file`, the title its path: "Jarvis changed the file 'shopping.md'".

### What isn't kept

The workspace is for every kind of file (images, media, a photo library later), but only what is worth versioning goes into the database. Two settings decide, set on System → Configuration (`workspace.history` in the [settings](settings.md), a record like any setting, not the config file):

| Setting                      | Default                                                                               | Means                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `workspace.history.types`    | Text: `text/*` (Markdown, plain text, CSV, HTML), `application/json`, YAML, TOML, XML | MIME types whose content is kept; a pattern may end in `/*` |
| `workspace.history.maxBytes` | 1 MB                                                                                  | Larger files keep no content, whatever their type           |

- **Any other file has a record without content**: its path, size, type and hash, so History still says when it changed, was renamed or deleted, and can't go back. This is the seam for images: their details (a photo's date, its size, later what is in it) are records, and the photo stays a file.
- **A file that isn't versioned can't be brought back from its history**, so a delete through Jarvis **moves it to the trash** (`system/trash/`, [Workspace → Trash](workspace.md#trash), built 2026-12-05) instead: a Workspace tool's delete of one no longer asks. (Until the trash was built, it asked first.)
- **A setting changed applies from then on**: a type added is versioned from its next save; one taken out keeps the versions it has until they are let go.
- **What Search leaves out** is left out here too: dot names (hidden in the workspace already), and folders of what can be made again (`node_modules`, `.venv`).
- **The cache** (`system/cache/`) has no history: it can be made again ([What lives where](#what-lives-where)).

### Size, compression and letting go

- **Whole versions.** Each version stores the file whole. For the workspace as it is, that is small: a 4 KB note saved a thousand times is 4 MB, and an unchanged save stores nothing (its hash is already held).
- **Letting go of old versions, from the start**: `workspace.history.days` (a setting, default **90**). Versions older than that are let go at compaction, **the newest of each file always kept**, and the content records only they pointed to with them. This is the history rule's `{ days }` shape ([Versions](#versions)), whose place in collection 0 is there but whose code isn't: compaction learns to let go by age (small, with its tests), and the setting's change rewrites the collection's rule (`updateCollection(name, { history: { days } })`) through the settings model's `onChange`.
- **Purge**: a file's whole history can be purged from its History (the name typed, as [Records](records.md) purges a collection): every version and every content only it pointed to, gone from the file's bytes.
- **Compression: designed, not built**, as the data is too small for it today. When it is wanted, a collection flag (`compress: 'old'`) tells compaction to compress **old versions only**: the current version's content stays plain (readable in the file, shown and searched at once), and an older one is compressed as compaction rewrites it (Zstandard or gzip, both in Node, nothing to install; text shrinks three to five times; a body that doesn't get smaller by a tenth, such as media, is left as it is). The header says so (`t: "bytes"` gains a compressed form), so a body is unpacked when read and nothing else changes.
- **Search and compression**: [Search](search.md) indexes a version's text when it is written, before any compaction, and keeps its words and vectors apart from the body; so history stays searchable when old bodies are compressed. Two costs: a snippet from an old version is unpacked to be shown (milliseconds), and a raw `grep` of `db.ledger` no longer finds an old version's text (`npm run db -- dump` still shows it).

### Why not diffs

Storing each version as a diff from the one before (Git's packs, a video's frames between keyframes) was looked at and left out. It isn't needed, and it would make the ledger's simplest parts hard:

- **Reading a version** would mean finding a whole copy and applying every diff after it, not reading one block.
- **Purge and compaction** would rebuild chains: purging a version in the middle breaks every diff after it, which must be made again against a whole copy.
- **Damage spreads.** Today a damaged block loses one version (logged, left out). In a chain it loses every version after it, up to the next whole copy.
- **Undo** writes an old version back, and with diffs that is a chain rebuilt first.
- **The gain is small.** Whole versions, the same bytes stored once, compression at compaction and old versions let go keep a text workspace at a few MB after years. Diffs would save part of that, for the most complex code in the package.

### Changes to Ledger DB

1. **The `{ days }` history rule**: compaction lets go of versions older than the days, the newest of each record always kept. In the first build.
2. **A compressed bytes body** for old versions (`compress: 'old'`), written only by compaction, read back as bytes: a value of the header's `t`, and a test that every body reads the same compressed or not. **Not in the first build**: when the file's size asks for it.

Nothing else: bytes bodies, demand loading, purge and the undo rule are built.

### Order of work

1. **The `{ days }` rule** in Ledger DB, with its tests.
2. **The collections and the versions**: `workspace.file` and `workspace.content`, the `workspace.history` settings (types, size, days), `WorkspaceModel` writing a version as a change (temporary file, change, rename), the Workspace tools through it, the same bytes stored once, what isn't kept. Tests: a version with its meta; a write and a record in one change, undone whole; an unchanged save stores nothing; a file of another type or too large has a record without content; a crash between the change and the rename put right at start.
3. **When a version is made**: autosave without a version, Ctrl+S and the Save button, leaving the file, the 10-minute safety net; outside changes, 30 seconds apart at least; the start's comparison; deletes and renames. Tests with a fixed clock.
4. **Undo and Restore**: the file written back, refused when changed since, the screens told; naming for History; a delete of a file without content asking first (replaced by the [trash](workspace.md#trash), 2026-12-05).
5. **The API client and the screen**: Ctrl+S on Assistant → Workspace, a file's History, the line diff, Restore; Jarvis's "as it was this morning" through 🕘 History.
6. **Tried by the owner**: writing with autosave and Ctrl+S, edits by Jarvis and in an editor, each undone; a file restored; a deleted file brought back; an image saved and not versioned.

Compression is not in the order: it is built when the file's size asks for it ([Size, compression and letting go](#size-compression-and-letting-go)).

The workspace's files are not moved or converted: they stay where they are, and the first start with this built records each one as it is, as one change by `system` ("The workspace's files as they were").

### Decided: the workspace's history

By the owner, 2026-12-05:

1. **Two levels**: autosave keeps the disk current and makes no version; a version is Ctrl+S, leaving the file, or 10 minutes of unversioned saves; each change by Jarvis is a version; outside saves at least 30 seconds apart. No drafts in the browser ([When a version is made](#when-a-version-is-made)).
2. **What is versioned is set by the owner**: MIME types (text by default) and a size (1 MB), as settings; any other file has a record of its details only ([What isn't kept](#what-isnt-kept)).
3. **Not `forever`**: versions kept for the days set (90 by default), the newest of each file always; the `{ days }` rule is built for it.
4. **Compression designed, not built**: when it is, old versions only, the current one plain; Search indexes before compaction, so history stays searchable.

**To decide after it is built**: whether a script run's snapshots ([Scripts → Undo](scripts.md#undo-and-history)) move onto file versions, so a run's files are undone from History like any change. It will be clearer once file versions are in use.

### Built: notes (the workspace's history)

Built 2026-12-05, steps 1 to 5. The choices made where the design left them open:

- **The `{ days }` rule** (in the package, `libs/ledger-db`): a version is let go once it was **replaced** more than the days ago, so the file as it was at any moment within the days can still be had. The newest version of each record is always kept, and a record whose newest version is a delete older than the days goes whole. The days are set at run time with `updateCollection(name, { history: { days } })`, which a declared collection accepts for its days only (and only when its declaration is `{ days }`); the file's days then win over the declaration's at the next open. The settings model's `onChange('workspace')` calls it (`db.workspace.setDays`), as a change by `system`.
- **`keptBy`, a package feature**: `workspace.content` is declared `keptBy: { collection: 'workspace.file', field: 'content' }`, so compaction drops a content record that no kept version of a file points to (after a purge, or versions let go). Its history is `none`, so an undo never touches a content record: undo and Restore only point the file back at a content it had. If a file version's body can't be read, compaction keeps every content, so it never drops what might still be wanted.
- **One `WorkspaceHistory`** (`models/workspace-history.ts`), owned by `WorkspaceModel`, does everything one operation at a time (a queue), so a write, the watcher, the safety net and an undo never cross. It keeps an index in memory of each path's record, and of the deleted records by their last path: **a file made again at a deleted file's path continues its record**, so its History goes on.
- **The folder watcher is new** (`utility/folder-watcher.ts`, recursive `fs.watch`): Search isn't built yet, so there was no watcher to share. It gathers what it hears until the folder is quiet for 1 second (5 at most), and the paths heard together are **one change**. Search can listen to it too. A watch that fails is logged, and changes are then found at the next start.
- **30 seconds**: the first change outside Jarvis to a file is a version at once. Saves within the next 30 seconds are held, and made **one** version when the 30 seconds are up (or at stop). A file renamed outside (gone, and come back with the same bytes in one batch) is the same record with its new path, "renamed" on History.
- **Autosave is known by its hash**: the watcher passes over a file whose bytes are the screen's last autosave. A version made on leaving the file, by Ctrl+S or by the safety net is by you, with action `workspace.save`. Anything else on the disk that isn't a version yet is `workspace.outside` ("outside Jarvis").
- **Before any write or undo, the disk is made a version first** (`flushPath`). If a tool writes a file you were typing in, your text is kept as a version before Jarvis's. After an edit in your editor, an undo of an earlier change is refused by the undo rule (`changedSince`), naming that edit, since the edit is now a version. The database got a hook for this, `db.change.prepare(collections, fn)`, run before an undo or a revert, beside `follow`, run after.
- **Refused before they are made**:
    - A Restore to, or an undo back to, a version whose content isn't kept (`409 api.workspace.notKept`). A rename alone is still undone, by moving the file.
    - An undo of a delete of such a file, once it is no longer in the [trash](workspace.md#trash) (emptied). While it is there, the undo moves it back; and an undo that deletes such a file moves it to the trash, where before it was refused.
    - Anything that would put a file at a path another file holds now (`409 api.workspace.pathTaken`).
- **Written back**: after an undo, a redo or a restore, the file is written at its record's path from its content. The file at the old path (a rename undone, a delete) is removed only if it still has the bytes its record said, so nothing changed outside is lost. The open screens are told (`workspace` event).
- **Each Jarvis tool call is its own change**, with its conversation: "write the list and add the to-do" is two changes, as it is two tool calls. Grouping a reply's calls into one change wasn't built.
- **At start**:
    - A file whose size is its record's, and whose time is within 2 seconds of its version's, is taken as unchanged without reading it; any other file is hashed. What changed while Jarvis was stopped is **one change by you**, outside Jarvis.
    - A crash between a write's change and its rename is put right only from the write's temporary file (`<file>.<pid>.tmp`) holding the record's bytes, never by guessing from times.
    - A crash between a delete's change and the removal is finished only when the file has the deleted version's bytes and its content is kept.
- **The first start** (no `workspace.file` record yet): every file recorded as it is, in **one change by `system`** (action `workspace.initial`), never offered for undo. It writes new records only; no file is moved, renamed or changed. For the owner's workspace (about 200 KB of text and 507 MB of media in `sandbox/`), that change holds:
    - about 200 KB of text, stored once;
    - a record of about 150 to 200 bytes per file;
    - for each media file, a record without content.

    That is about 250 to 350 KB added to `db.ledger`. The 507 MB are read once to hash them (as a stream, never held whole), and not read again at start unless their size or time changes.

- **A file's type** is its extension's MIME type. A name without a known one is `text/plain` when its first 8 KB read as UTF-8, else `application/octet-stream`. SVG is `image/svg+xml`, not kept by default (it can carry a script, and isn't shown as text).
- **Left out of the history**: dot names, `node_modules`, `__pycache__` and the writes' `.tmp` files, as the Workspace screen hides them.
- **The settings** are a new section, `workspace`. `settings.section` is version 2 for it: a key added, its records rewritten once at the first open, by `system`. `types` and `maxBytes` apply from the next save; `days` rewrites the collection's rule at once.
- **The screen**:
    - Save and History are on the toolbar. Ctrl+S (⌘S) saves a version anywhere on the page, the editor included.
    - Leaving the file calls `POST /assistant/workspace/version`, with `keepalive` so it goes on as the page closes. Typing not yet autosaved when the page closes is lost, as before; the safety net still makes a version of what was autosaved.
    - History shows the file's changes (`ChangeHistory`, given two slots for it), each with **Show**: the diff of that version against the one before. The diff is made in the browser by [`diff`](https://www.npmjs.com/package/diff) (jsdiff, no dependencies, nothing loaded from outside), with unchanged runs folded to 3 lines around each change.
- **Naming for Undo**: noun `file`, title its path, app `workspace` (its records link to Assistant → Workspace with the file open). A change of `path` alone reads **renamed**. Size, hash, content and type are left out of "changed (…)". A change outside Jarvis reads "…, outside Jarvis".
- **A script run's file writes** are seen by the watcher as changes outside Jarvis, by you. Whether runs move onto file versions is the open question above.
- **Not built**:
    - Purging a file's whole history from its History (a purge from System → Database works on its records).
    - Compression.

### What to try (the workspace's history)

1. **Writing**: open a note on Assistant → Workspace, Edit, and type. "Saving…" comes and goes, and History shows no new change. Press **Ctrl+S**: "Saved" shows, and History has a version by you. Type more, then open another file: the first one gets a version. Leave a file you typed in for 10 minutes without Ctrl+S: a version comes by itself.
2. **Jarvis's edit, undone**: "add eggs to my shopping list". History (or System → History) shows "Jarvis changed the file 'shopping.md'", and Show gives the line added. Say "undo that", or press Undo on History: the file is as it was, on the screen and on disk.
3. **Your editor's edit, undone**: change the file in another editor and save. Within a couple of seconds History shows "You changed the file … outside Jarvis". Save it several times in a few seconds: one version (two at most). Undo it from History: the file on disk is back. Then try to undo Jarvis's earlier change: it is refused, naming your later change, with Undo both.
4. **A file restored**: on a file with three or four versions, Show an older one, then **Restore** it. The file has that text again, and the Restore is itself a change you can undo.
5. **A deleted file brought back**: "delete old-notes.md" (it doesn't ask, since it can be undone), then "undo that": it is back with its text. Delete one in your file manager: System → History shows the delete, and Undo brings it back.
6. **An image, not versioned**: save a photo into the workspace ("save this photo as pics/cat.jpg"). Its History says its content isn't kept, and has no Show or Restore. "Delete pics/cat.jpg": Jarvis doesn't ask; the file goes to the [trash](workspace.md#trash), and "undo that" brings it back (it asked first until the trash was built).
7. **The settings**: on System → Configuration, `workspace.history`.
    - Lower `maxBytes` (say to 1 KB) and save a longer note: its new version keeps no content, and History says so. Put it back.
    - Set `days` to 30: System → Database shows `workspace.file` with "history kept 30 days".
8. **The first start**: after updating, System → History, with the server's changes shown, has one change, "Server added the file … and N files". Every file in `workspace/` is untouched.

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

|            | At 1 GB                                                                                                                                                                                                                                                                                                                                                              |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Memory     | The index (~170 bytes a version: a few hundred MB at millions of versions; less with typed arrays), the small collections decoded (tens of MB), and search's vectors and word index. Not the gigabyte: messages, lines and history stay on disk.                                                                                                                     |
| Start      | Reading the headers and jumping over the bodies: a time that grows with the number of versions, not the bytes. Decoding the small collections: milliseconds. Nothing else is read. With [segments](#segments), only the newest segment's headers. The word index is the slow part of a start as the text grows, so it is saved ([Search](search.md#the-word-index)). |
| A query    | By id or parent: a lookup in the index, and a read from the file for a collection kept on disk (a conversation of 500 messages: a few ms). By a field: a loop over a `Map`.                                                                                                                                                                                          |
| A change   | One write at the end and one sync: a few ms, however large the file.                                                                                                                                                                                                                                                                                                 |
| Compaction | Rewrites the file: seconds, while writes wait. Done at start or at night.                                                                                                                                                                                                                                                                                            |
| Backup     | A snapshot of the file each day, zipped.                                                                                                                                                                                                                                                                                                                             |

**Where it stops, and what then:**

- **One writer.** Only the server writes (`server.lock` makes sure). The `db` command refuses while it runs, except `dump` and `check`, which only read.
- **No query planner.** A query is code over a `Map`, and a search goes through the [word index](search.md#the-word-index). A lookup by a field that gets slow gets a `Map` of its own, built at start and kept in step like the word index ([Later](#later)); in memory that is cheap.
- **Bytes: the format takes them; Jarvis waits.** A body can be bytes, but audio and images stay files until [segments](#segments) keep compaction from copying them, and then move in by collection, as decided.
- **One file to lose.** Every header and body has its checksum, so damage stays with the records it touched, and the reader finds the next block; backups take a clean copy daily.
- **Beyond many GB**, the start already reads only headers. Past that, it is the number of versions that counts: segments with their saved indexes ([Segments](#segments)) and a smaller index ([Later](#later)).

## Compaction

The file only grows: old versions that were let go, purged records and changes that never finished all stay in it until compaction. Compaction writes what is still wanted (current versions, the old versions their collection's rule keeps, and the change records with a version left, or a purge), in the file's order, to `db.ledger.compact`, syncs it, and renames it over `db.ledger` (atomic). Blocks are copied as they are, each body's CRC checked on the way; only a change record that lost some of its versions is written again, naming those it kept, and blocks whose change record was damaged get a new one, `{ "records": [...], "recovered": true }`, so the order names a change for every block again. It is the one place the file gets smaller, and the one place history is let go.

It runs at open, before the server takes requests, when over a third of the file is no longer wanted and the file is over 1 MB, or when a purge left blocks behind; after every [purge](#purge); and on demand (`compact()`: each night before the backup when over a third of the file is no longer wanted, and `npm run db -- compact`, built in step 2; from the Maintenance page, later). Writes wait while it runs (seconds at a gigabyte), and so do reads from the file; with [segments](#segments), only a sealed segment is rewritten, and writes don't wait. A crash during it leaves `db.ledger` as it was; a leftover `db.ledger.compact` is deleted at the next open.

**Damage is never compacted away on its own.** A file with a damaged block isn't compacted at open, so the block stays for `check` and for fixing by hand; a compaction asked for (or a purge's) drops it, and says so in the log. A compaction that finds a body failing its CRC stops and leaves the file as it was, unless asked to drop it (`compact({ dropDamaged: true })`); a purge's compaction always drops it, since the purge must finish.

## Backups

(Built at step 3.) A backup can no longer zip the file as it is: a write could be under way. Instead it asks the database for a **snapshot** (`snapshot(path)`): a compaction written to the backup's folder, in the write queue, so it is one consistent moment. `db.ledger`, `db.ledger.lock` and `db.ledger.compact` are always left out of the folder's files; the snapshot goes in the zip as `db.ledger`. `manifest.json`'s `dbVersion` is the format's version, from the file's first line. The file is the whole database, its schemas included: nothing beside it is backed up for it.

## Reading and fixing it by hand

The file is mostly text: `less`, `grep` and `jq` read its headers and JSON bodies as they are (`grep -A1 '"c":3,' db.ledger`: each to-do's header and record). Bodies of bytes are not text. And each block's CRCs mean a hand edit makes that block damaged, so a fix goes through JSON:

- **`dump`** prints the current records as JSON, by collection, each collection with its rule and schema, bytes as base64; with history, every change in order with the versions it wrote (collection 0's among them).
- **`load`** builds a new file from such a dump, every record through its collection's schema and migrations first: one that fails stops the load, and nothing is written. A dump with history loads back with every version and change as they were; a plain dump loads as one change by `system`, and **the history is gone**.
- **`check`** reads every block, bodies included, and reports damaged ones (offset, which CRC, why), an unfinished change at the end, blocks no change names, the space history and unwanted blocks take, by collection, and the current records their schemas refuse.

They are plain functions of the package, reading the file only (`load` writes a new one). The `npm run db -- dump | check | compact` command around them is built (step 2, `apps/server/src/cli/db.ts`): `dump` and `check` only read, and are safe while the server runs; `compact` waits for the server to let go of the file. `load` from the command line is left for later.

Fixing by hand is: dump with history, edit, load.

## Moving to the ledger

**No automatic move at start.** Jarvis is unreleased and the owner's data is the only copy, so the switch is a **one-off conversion run by hand**, when step 2 switches over, not code that runs at every start looking for old files:

1. Stop the server and take a backup.
2. Run the conversion (at step 2, a throwaway script, not committed): it reads `db.json` (and, at step 4, `conversations/`, `readings/` and `transcripts/`; with the settings, `config.jsonc`'s sections that move) through their schemas, so a damaged file stops it and nothing is changed, and writes `db.ledger` as one change by `system` (a memory's history array becomes its versions), checked by opening it.
3. Check it (the package's `check`, and the app), then move `db.json` aside (`db.json.migrated`). Nothing is deleted.

The conversion is removed once it has run; nothing at start knows the old files.

**Step 6, memories on versions**, was the same kind of one-off, committed with its test since it reads the ledger itself (fab5d35), run on the owner's data on 2026-12-05 and then removed: `apps/server/src/cli/convert-memories.ts` (and `memory-conversion.ts`, the part the test runs). With the server stopped and a backup taken: `node apps/server/src/cli/convert-memories.ts --file .data/system/data/db.ledger` from the repository's root (or `--env .data/.env` to find it from the config). It dumps the file with history, makes each memory's history entries its versions (an entry made in the ledger stays in its change; those from before, all written in step 2's change, become a change each, at the entry's time, by its who and conversation), sets the memory collection's record to schema version 2, and loads that into `db.ledger.converted`; checks it (every record through today's schemas, every block read, the current records the same but for the array); then puts it in place, the old file kept as `db.ledger.pre-memory-versions`. A file the server has open, or converted already, is refused. Until it runs, the new code can't read the memories (version 1 has no migration, on purpose) and leaves them out, untouched; the conversion still works after such a start. Both files, and the test, were removed once it had run.

## The package

`@jarvis/ledger-db`, in `libs/ledger-db/`, laid out as a package that stands on its own (decided 2026-12-04), so that it can be read, tested and taken to another project as one thing:

```text
libs/ledger-db/
├── index.ts            what the package exports, and nothing else
├── package.json        zod a peer dependency
├── README.md           the database's own design, its calls and its reasoning, for any project that uses it
├── tsconfig.json
├── src/
│   ├── ledger-db.ts    the database: open, the index, changes, versions, undo, purge, compaction, snapshot
│   ├── collection.ts   defineCollection, the three kinds of schema, encoding and decoding a record, migrations, filters, the id maker
│   ├── block.ts        the format: the first line, a header and its CRCs
│   ├── log.ts          reading a file into the index: the order, the last change read in full, finding the next block past damage
│   ├── storage.ts      FileStorage and MemoryStorage
│   ├── tools.ts        dump, load and check: plain functions over a file
│   ├── typed-json.ts   the values JSON can't hold
│   └── errors.ts       LedgerError and its codes
└── test/
    ├── helpers.ts           the test collections, a clock, ids, meta
    ├── block.test.ts        the format, the start reading headers only, damage at every byte of a header
    ├── typed-json.test.ts   the values JSON can't hold, in a collection with no schema
    ├── crash.test.ts        a change cut at every byte, failed writes
    ├── changes.test.ts      versions, changes, undo and redo, purge
    ├── collections.test.ts  MongoDB's calls, parents and children, collections made while running
    ├── schema.test.ts       zod schemas, migrations, strict collections, the parent check
    ├── compaction.test.ts   compaction and snapshot
    └── tools.test.ts        dump, load, check, and that it stands alone
```

Each file small enough to read in one go; the names are where to look, not a rule, and may change as it is built.

- **Standalone.** One npm dependency, zod, as a peer: the app brings it, so the app's schemas are the ones the package checks with. Otherwise only Node's built-ins (`fs`, `path`, `zlib`); nothing imported from Jarvis, and a test checks it. What it needs is injected: an id maker for changes (Jarvis's `generateId`), a logger (optional `info`, `warn`, `error` callbacks), and a clock.
- **Why.** The file must outlive the code that wrote it: moved anywhere, it is opened, dumped and compacted with this package. And it keeps the engine plain and small enough to read in a sitting, with Jarvis's rules (its types, its queries `db.<area>.<entity>`) on top, in `apps/server/src/db/`. It is meant for other projects as well, and could leave for a repository of its own without change.

### Its calls

> Decided 2026-12-04: MongoDB's shape and names (a database of collections, collections of documents), kept small; filters only as they are needed; `_id` in the document; the change's meta the caller's, and optional.

Every call is async. **Writes** take the change's meta from where they are called: `db.as(meta)` for writes of their own, `db.change(meta, …)` for several in one change, and none at all for a project that keeps no meta.

**The database**

| Call                                                                                                  | Does                                                                                                                                                                                                                                                                                                                                                                                    | MongoDB                   |
| ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| `LedgerDB.open({ storage, collections?, newId?, clock?, log?, systemMeta? })`                         | Opens (creates) the file, cuts back an unfinished end, reads the headers, brings collection 0 in step with the declarations and migrates, compacts when worth it.                                                                                                                                                                                                                       | `MongoClient.connect`     |
| `close()`                                                                                             | Waits for the writes queued, and closes.                                                                                                                                                                                                                                                                                                                                                | `client.close()`          |
| `as(meta)`                                                                                            | The same database, every write through it a change carrying `meta`.                                                                                                                                                                                                                                                                                                                     | (none)                    |
| `change(meta?, async (tx) => …)`                                                                      | Several writes, one change: whole or not at all, in the write queue. `tx` has every call below.                                                                                                                                                                                                                                                                                         | `session.withTransaction` |
| `undo(changeId)`, `latestUndoable(test?)`                                                             | Takes a change back (redo: undo the undo); the latest change that can be, of those that pass `test(meta, records)` (the records' collections and ids, so a caller can pass over changes by collection).                                                                                                                                                                                 | (none)                    |
| `getChange(id)`, `listChanges({ since?, until?, collection?, id?, test?, limit?, before?, purges? })` | A change; the changes, newest first, by time, by a collection or record they touched, by their meta; `before` a change's id, the cursor of the next page; `purges` only purges. Time, `before` and `purges` are answered by the index before a body is read, a record's changes by its versions, and the bodies a listing reads aren't kept in memory (the cache holds at most 10,000). | the oplog                 |
| `watch(listener)`                                                                                     | Called after each change, for each record: its collection, id, the versions before and after, deleted or purged, and the change. A collection's own record (made, changed, renamed, dropped, purged) is one too, `system.collection` and its number, with `names`: its names before and after. Returns the call that stops it.                                                          | `watch()`                 |
| `compact({ dropDamaged? })`, `snapshot(path)`, `stats({ collections? })`, `damage()`                  | [Compaction](#compaction); a consistent copy for a backup; the file's size and what is still wanted, and with `collections` the documents, deleted, versions, current and history bytes of each collection (0 and 1 too) from the index, no body read; the damaged blocks found.                                                                                                        | `compact`, `stats`        |
| `LedgerReader`                                                                                        | A type: the read calls only (`collection(name)` with its reads, `listCollections`, `collectionHistory`, `getChange`, `listChanges`, `stats`, `damage`). A `LedgerDB` is one; given as one, a write doesn't compile ([the ledger viewer](ledger-viewer.md)).                                                                                                                             | (none)                    |

**Collections**

`createCollection`, `renameCollection`, `updateCollection`, `dropCollection` and `purgeCollection` resolve with the change they wrote (`null` when nothing changed). Collection 0's records can be read as `collection('system.collection')`, by a collection's number: `versions(n)` and `version(n, v)` (a dropped collection's too); never written.

| Call                                                                                            | Does                                                                                                                                                                                                                                                                                                                                                                       | MongoDB            |
| ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `defineCollection({ name, schema?, version?, migrations?, history?, load?, parent?, strict? })` | A collection declared by the code, typed by its zod schema ([Schemas](#schemas)). Passed to `open`.                                                                                                                                                                                                                                                                        | (none)             |
| `collection(declaration \| name)`                                                               | Its handle (below). A name nobody declared: a collection kept in the file, or one with no schema, made by its first write.                                                                                                                                                                                                                                                 | `db.collection`    |
| `listCollections()`                                                                             | Each collection: its name, kind of schema, history rule, how it loads, parent, its `info`, and how many documents.                                                                                                                                                                                                                                                         | `listCollections`  |
| `createCollection(name, { schema?, history?, load?, parent?, info? })`                          | Makes a collection while running; `schema` is zod or JSON Schema, kept in the file as JSON Schema. `info`: the caller's own words about it (a plain object, kept as typed JSON, never read by the package); changed alone by `updateCollection` (`null` removes it), the collection's record is the only version written, undone like any change.                          | `createCollection` |
| `renameCollection(from, to)`                                                                    | A new version of its record in collection 0. Its number stays, so no block is touched.                                                                                                                                                                                                                                                                                     | `renameCollection` |
| `updateCollection(name, { schema?, migrate?, history?, load?, parent?, info? })`                | A new version of its record: a schema set (its version raised, `migrate` the steps as data: `{ rename: ['km', 'odometer'] }`, `{ add: { field, value } }`, `{ drop: 'field' }`), removed (`schema: null`), or a history rule (`'forever'`, `'none'`, `{ days: 90 }` when built). A collection declared by code is changed in its declaration instead, and this refuses it. | `collMod`          |
| `collectionHistory(name)`                                                                       | Every version of its record in collection 0, oldest first, with the change and time: its name, rules and schema as each change left them.                                                                                                                                                                                                                                  | (none)             |
| `dropCollection(name)`                                                                          | Every document deleted and the collection with them, in one change, undone like any.                                                                                                                                                                                                                                                                                       | `drop`             |
| `purgeCollection(name)`                                                                         | The collection and every version of every document gone from the file ([Purge](#purge)).                                                                                                                                                                                                                                                                                   | (none)             |

**Documents**, on a collection's handle

| Call                                                                      | Does                                                                                                                                                                                                                       | MongoDB                           |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `insertOne(doc)`, `insertMany(docs)`                                      | Adds them; returns the new `_id`s. A document with an `_id` already in the collection is refused (`exists`).                                                                                                               | the same                          |
| `get(id)`                                                                 | The document, or `undefined`.                                                                                                                                                                                              | `findOne({ _id })`                |
| `find(filter?, { sort?, skip?, limit? })`, `findOne(filter)`              | The documents that match, as copies.                                                                                                                                                                                       | the same                          |
| `count(filter?)`                                                          | How many match.                                                                                                                                                                                                            | `countDocuments`                  |
| `children(parentId)`                                                      | The documents whose parent is this one (a conversation's messages), found by the index.                                                                                                                                    | (none)                            |
| `childIds(parentId)`                                                      | Their ids only, from the index: no body read (a count, or which to read). In a change, read from its view.                                                                                                                 | (none)                            |
| `updateOne(id, patch \| (doc) => doc)`, `updateMany(filter, patch \| fn)` | A patch's fields replace the document's (`undefined` removes one); a function returns the new document.                                                                                                                    | `updateOne`, `updateMany`         |
| `replaceOne(id, doc)`                                                     | The whole document replaced.                                                                                                                                                                                               | `replaceOne`                      |
| `upsert(doc)`                                                             | Replaced if its `_id` is there, added if not.                                                                                                                                                                              | `replaceOne(…, { upsert: true })` |
| `deleteOne(id)`, `deleteMany(filter)`                                     | Deleted: a version with no body, undone like any change.                                                                                                                                                                   | the same                          |
| `history(id)`, `version(id, v)`, `revert(id, v)`                          | Every version, with its change and time; one version; that version written again as the newest.                                                                                                                            | (none)                            |
| `entries({ after?, before?, limit?, order?, deleted?, parent? })`         | The records' headers from the index, by id, a page at a time: `{ id, v, deleted, parent, change, at, bytes, type, schemaVersion, offset }`; the current records, the deleted ones, or one parent's children. No body read. | (none)                            |
| `versions(id)`                                                            | Every version's header from the index, oldest first, the same shape: no body read, however many versions.                                                                                                                  | (none)                            |
| `purge(ids)`                                                              | Forgotten: every version gone from the file.                                                                                                                                                                               | (none)                            |

**Plain functions** over a file, with nothing open: `dump(file)`, `load(dump, file, { collections })`, `check(file)` (MongoDB's `mongodump`, `mongorestore`, `validate`; [Reading and fixing it by hand](#reading-and-fixing-it-by-hand)). And `FileStorage`, `MemoryStorage`: where the bytes are; `MemoryStorage` can stop part-way through a write, as a crash would, and fail a rewrite, for the tests.

- **Filters, kept small.** A filter is an object of fields that must be equal (`{ listId, done: false }`; a `Date` equal by its time, a nested object by its JSON), or a function of the document (`(todo) => todo.due < now`). `sort` is `{ field: 1 | -1 }`. MongoDB's operators (`$lt`, `$in`, `$inc`, `$push`) are added one at a time, when something needs them ([Later](#later)).
- **`_id` is in the document**, as in MongoDB, and is the header's `i`: the package takes it out of the body on write and puts it back on read, so it isn't written twice. `insertOne` sets it when it is missing, with the id maker; an `_id` given is kept (a safe integer). An update or a replace can't change it. A document that is bytes, whole, has its id in its header only.
- **The id maker** is `newId`, a number that sorts by when it was made (milliseconds and a counter, below 2^53). The package has one, so a project needs none of its own; Jarvis passes `generateId`, the same scheme.
- **Meta is the caller's.** The package stores it with the change and gives it back; it never reads it. `latestUndoable`, `listChanges` and the like take a test of it, so a rule like Jarvis's "the server's changes aren't undone" is the caller's, in one line.

Errors it means are a `LedgerError` with a `code` (`invalid`, `parent`, `children`, `conflict`, `not-undoable`, `not-found`, `newer`, ...), for step 2 to turn into `AppError` keys.

## What changes from Vault DB

Kept: a header in front of each record with the body's length, so the start reads headers and jumps over bodies; the index built from the headers at start; bodies when asked for; binary bodies; collections kept as records; the rename-over commit for a rewrite, the load-time checks, a storage that can be swapped for memory in tests.

| Vault DB                                                                            | In Jarvis                                                                                                                        | Why                                                                                                         |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Update in place when it fits                                                        | Never in place: a new version at the end, the one before kept                                                                    | A crash mid-overwrite loses the record; and the one before is the undo.                                     |
| Freed blocks reused: a free list, first, worst and best fit                         | A log: every write at the end, space taken back by compaction                                                                    | Nothing written in the middle, so a crash can only damage the end.                                          |
| Padding after each record                                                           | None                                                                                                                             | It was there so an update might fit in place; nothing is updated in place.                                  |
| A state in each header (used, free)                                                 | None: the last version in the file is the record                                                                                 | A block is written once, and a change is one write and one sync.                                            |
| One catalog record                                                                  | Collection 0: a record per collection, its rule and JSON Schema; a schema change a version                                       | Adding one is a small write; the file describes itself, its schemas' history included.                      |
| One version of a record                                                             | Versions, kept by a rule per collection                                                                                          | Undo, redo and history for every app.                                                                       |
| No transactions                                                                     | Changes: several records whole, with who, when and why                                                                           | Undo takes back what one action did.                                                                        |
| No checksum                                                                         | Two CRC-32s: the header's own, and the body's in the header                                                                      | Finds a half-written or hand-edited block (review item 7); a length is trusted only once its header checks. |
| 128-byte JSON header, padded, then the record                                       | A JSON header line of its own length (one-letter keys: `c`, `i`, `v`, `p`, `t`, `a`, `n`, the CRCs), then the body and a newline | Reads with `less`; a JSON record is a line under its header.                                                |
| Headers at start, bodies by LRU                                                     | Index at start; small collections held decoded, the rest read when asked for; an LRU of bodies later                             | Queries by a field need the records; the rest is found by id or parent.                                     |
| TypedJson (dates, binary, regex, bigint), as private-use characters before a string | Typed JSON as readable tags (`{"$date": …}`, MongoDB's Extended JSON), for every body; zod schemas on top                        | Nothing lost with or without a schema, and the file still reads as JSON.                                    |
| Binary blocks                                                                       | Bodies of bytes (`"t":"bytes"`), stored as they are                                                                              | What moves in is decided by collection, after segments.                                                     |
| Ids made by the engine, per collection                                              | The caller's ids; a change's from the injected id maker                                                                          | One id scheme, no reserved range below 10000.                                                               |
| `_id` and `_rev` written into the record                                            | The record is the caller's (Jarvis's keeps `_id`); the version is in the header's `v`                                            | The types don't change.                                                                                     |
| Memory storage                                                                      | A memory storage that can fail mid-write                                                                                         | To test the crash rules.                                                                                    |
| The LRU cache                                                                       | Not now; a cache of decoded bodies by last use is Later                                                                          | The operating system's file cache does it until there is more than memory holds.                            |
| Delete is final                                                                     | Delete is a version (undone like any change); purge forgets for real                                                             | Undo needs the version; some things must be gone from the file.                                             |

The review's open items either go with the code they were in (the update's rollback (2), padding on a moved record (1), the free list's scan (14), the dead `isCompacting` (10)) or are fixed on the way: a length read from the file is trusted only after its header's CRC checks (9), the caller's object is never changed (3), the version is the line's, never the record's (13), and `write` checks the bytes written (7).

## Order of work

1. **The database** (built, 2026-12-04): `@jarvis/ledger-db`, standalone ([The package](#the-package)): the JSON-lines log, the CRC, the cut-back of an unfinished change, damage skipped, versions, changes, the two history rules, collection 0 and the schema's history, migrations, the parent check, loading at start or on demand, undo and the latest undoable change, purge, compaction, snapshot, `dump`, `load` and `check`, the `onChange` callback, with tests that crash it at every byte of a write (the memory storage) and check what loads.

    **1b. The rework** (decided and built 2026-12-04, before anything uses the package): the package laid out as `src/` and `test/`; blocks as a header line and a body, the one-letter header, the two CRCs, the base time and `a`, `x`, what the file's order says (a block's change and schema version), `_id` out of the body, bodies of bytes, the start reading headers only, finding the next block past a damaged header (tested at every byte); the index holding each version's offset; zod in the package as a peer, `defineCollection`, the typed handle with MongoDB's calls ([Its calls](#its-calls)), `_id` in the document and the package's id maker, meta optional and the caller's, collections with no schema, and those kept in the file (`z.fromJSONSchema`); typed JSON for every JSON body. The `Codec` interface goes. No file written by step 1 is kept: nothing uses it yet.

2. **`db.json`'s data into the ledger** (built, 2026-12-04): collections declared with their zod schemas, versions and migrations, the queries rewritten on it with the same signatures, who made a change passed from the routes and the tool loop, the one-off conversion ([Moving to the ledger](#moving-to-the-ledger)), compaction each night. The query tests in `tests/db.test.ts` stayed; those that read or edited the file were rewritten.

    Decided: the collections and their history rules are in [Database → The collections](database.md#the-collections); `ai.engineRun`, not `ai.engine`, since `ai.engine` will be the engine settings; `settings`, not `system.settings`, since `system.` is the package's; `forever` for the owner's records, `none` for secrets and the server's own; Jarvis keeps its own ids, with `checkIdTime: false`. The schema files and their test, and the `npm run db -- dump | check | compact` command, are built.

3. **Backups** take a snapshot (built 2026-12-04, [Backup → The database: a snapshot](backup.md#the-database-a-snapshot)): the server's runs zip `snapshot(path)` as `db.ledger`; the command line, which can't open the file while the server has it, reads it as it is.
4. **Conversations, readings and transcripts** into the ledger (built 2026-12-05, [Conversations and transcripts](#conversations-and-transcripts)): messages and rows as records, a transcript's counts written with each line, where reading stopped kept in memory, `childIds` in the package, the file classes (`FileCollection`, `JsonFile`, `JsonlFile`) gone, and the owner's 8 conversations (1,176 messages), 374 texts and 3 transcripts (2,184 rows) carried over by a one-off conversion.
5. **[Search](search.md)**, its own design: the word index and the vectors, `db.search`, the `search__find` tool, the workspace's files in it; `memory__recall` and `transcript__search` moved onto it.
6. **Memories on versions** (built 2026-12-05, [Memory → Undo and history](memory.md#undo-and-history)): the history array gone from `assistant.memory` (schema version 2), the history read from the versions and their changes' meta (`db.assistant.memory.history`, `GET /assistant/memory/:id/history`), the queries named for what they do (`insertOne`, `replaceOne`, `setDeleted`, `restoreOne`) so the history can say it, delete still `deletedAt`, and the owner's memories carried over by a one-off conversion ([Moving to the ledger](#moving-to-the-ledger)).
7. **Undo** (built 2026-12-05, [Undo](undo.md)): System → History, the Undo toast after a change on a screen, the 🕘 History tools ("undo that", "redo"), one history component for a record (Memory's dialog first), and the models that hold state following an undo or a revert. The package gained one rule for it: an undo is allowed when a record's newest version is the very version the change wrote, the later change having been undone since, so "Undo both" works; and `latestUndoable`'s test is given the change's records as well as its meta.
8. **Collections Jarvis keeps** (built 2026-12-05, steps 1 to 6 of [Records](records.md#order-of-work)): `user.*` collections made and changed by talking, their fields as JSON Schema in their record in collection 0 with their words in its `info`, `db.records`, `RecordModel`, the 🗂️ Records tools, the routes and the API client, and History naming their records by their own words. The package gained `info`, the two undo rules for collections, watch events and returned changes for a collection's record, collection 0 read by number, and a dropped collection's last name ([Records → Built: notes](records.md#built-notes)). Assistant → Records waits for Views' client.
9. **Contacts**: its own design, on People.
10. **The workspace's history** (built 2026-12-05, [Built: notes](#built-notes-the-workspaces-history)): the files' versions in the ledger, each save you mean, each change by Jarvis and each change outside Jarvis a version, undone and restored from History; the files stay plain files ([The workspace's history](#the-workspaces-history), its own order of work; decided by the owner). Replaces Git (2026-12-05). The package gained the `{ days }` history rule, `keptBy`, and a declared collection's days changed at run time.

After step 2, before step 3: **settings into the ledger** (built 2026-12-04, [Settings](settings.md)): the collections `settings.section`, `settings.engine` and `settings.plugin`, the settings model read before the models start and telling each its part, the screens writing records instead of the file (AI → Engines, the plugin switch, System → Configuration's JSON view with export and import), `safeMode`, and the owner's settings carried over by a one-off conversion. The engine records are `settings.engine`, not `ai.engine`: the three are kept together.

Each step is its own release; after step 2, Jarvis runs on the ledger.

## Open questions

None open. Both are answered (2026-12-04):

1. **How far undo reaches**: "undo" takes back the latest change by you or Jarvis, and skips the server's ([Changes](#changes-undo-and-redo)).
2. **A text header**: yes: a JSON header line for each block, its body after it ([Blocks](#blocks)). (First decided as JSON lines, a block one line; reworked the same day so the start can jump over bodies.)

Decided since: the file is an append-only log, with no free list, padding or state, and a change is one write and one sync; a block is a JSON header line (its body's length, the body's CRC and its own, the time) and then its body, JSON or bytes, so the start reads headers only (2026-12-04, replacing JSON lines); zod is in the package, a schema is optional, and a collection with none takes anything; the calls are MongoDB's shape and names, `_id` in the document, the change's meta the caller's and optional; the header is as small as it can be: one-letter keys, fields left out at their usual value, `_id` out of the body, a block's change and schema version read from the file's order, the time only on a change record, in seconds since the file's base time; a flag is never written again, only on a new block (`x` a purge); drafts of a streamed reply are Later, their key `d` kept; every JSON body is typed JSON, so dates and other values JSON can't hold come back as they went in; the package is laid out as `src/` and `test/`; segments, saved indexes and a cache of bodies by last use are designed but Later; collection 0 describes the collections, their history rules and their schemas as JSON Schema, so the file describes itself and is read with nothing but the package; history rules are set by the code, `forever` or `none` at first (to-dos and schedules for ever); a record can be purged; the move from `db.json` is a one-off conversion run by hand; the index is in memory, small collections are held decoded, and messages, lines and old versions are read from disk when asked for; one file, not a file per collection; what is used is a signal the caller sends, counted by a listener; search is [a design of its own](search.md), listening to the database's changes; a schema changed without its version is caught by a test.

## Later

- **History rules that trim**: `{ "days": 90 }` is built with [the workspace's history](#the-workspaces-history) (step 10); `{ "versions": 10 }`, and `{ "days" }` for other collections, when `check` shows a collection whose history is worth trimming. The rule's place in collection 0 takes either; compaction already is where versions are let go.
- **Drafts** of a streamed reply (`d`): saved every couple of seconds as it streams, each a whole block with no change record, the newest block of the record read as it, kept at the end of the file by a crash rather than cut back as an unfinished change, and dropped by compaction once the finished version is written. Adding them raises the format's version; files written before have none, so nothing is rewritten. Only if holding the text in the client or the server's memory proves not enough.
- **Fields of the caller's in the header** (`m`, kept in the index to filter on without reading a body, when a project needs it), **bytes** as a body for search's vectors (Search), the **access signal** (Search or Memory), and **events** beyond `onChange`: each has its room in the format or the API, and is built with what needs it.
- **Segments**, with a saved index for each sealed one ([Segments](#segments)): for when writes waiting on a compaction, or reading every header at start, is felt; and before large binary moves in.
- **A cache of decoded bodies**, let go by when each was last used (kept in the index, in memory only), with a limit on its size: for when what is read often is more than the operating system's cache keeps. A collection queried by its fields stays held whole, since a query by a field passes over every record.
- **Binary collections in Jarvis**: voice clips, attachments, recordings as bodies of bytes, decided one collection at a time, after segments.
- **MongoDB's operators**, one at a time as something needs them: in filters (`$lt`, `$gt`, `$in`, `$exists`) and in updates (`$inc`, `$push`, `$unset`).
- **Indexes on a field** (records by date, people by name), if a scan in memory ever shows up as slow; and **fields in the header** (`m`) for a collection read when asked for that must be found by a field other than its parent. The parent (`p`, [Parents](#parents)) covers the one case needed now.
- **Unique fields** (`unique: ['email']`), kept with a `Map`, when a collection needs one (contacts).
- **A smaller index**: typed arrays outside the heap, ~50 bytes a version, if millions of versions make it felt.
- **`check` against the JSON Schema** in collection 0 for collections declared by code, when the code isn't there, if something needs it (the collections kept in the file are already checked by theirs).
- **History rewritten at today's schema** by compaction, if the chain of migrations grows long: the old functions can then be deleted.
- **The workspace's history exported to a Git repository**, if the owner ever wants `git log` on it ([Why not Git](#why-not-git)).
- Search's own: [Search → Later](search.md#later).
