# Ledger DB: one file, written a record at a time, every version kept

> **Status: design (2026-12-02), not built.** Replaces how [the database](database.md) keeps its data: `db.json` rewritten whole on every change, conversations and texts to read aloud one file each, transcripts in JSON-lines files. Every change becomes a version, and changes can be undone and redone. The queries (`db.auth.user.findOne(id)`) stay as they are, so no model, route or test of a model changes. Based on the owner's **Vault DB** project (`~/Projects/vault-db`, v3), brought into Jarvis and reworked for it, not copied: see [What changes from Vault DB](#what-changes-from-vault-db). In Jarvis it is **Ledger DB** (renamed 2026-12-03, so that "Vault" names the [password manager](vault.md)): written in order, never erased, every change a version. Below, "Vault DB" always means that project.

## Why

Every change to `db.json` writes the whole file, 152 KB today, and every new message rewrites its whole conversation (the largest is 345 KB, after two days). Both grow, and so does what changes all the time: to-dos, voice clips, notifications, schedules, memories, transcripts. And there is no undo: a change, by you or by Jarvis, replaces what was there. Only memories keep a history, each in an array inside the memory.

What it must not be: SQLite, MongoDB, or any other third-party store. It is ours, small enough to read in a sitting, and every record in it is JSON you can read.

## What this is

Not another general database: there are plenty, and the storage underneath here is deliberately the plainest part (an append-only log with an index in memory, a shape proven by others). What there isn't, for a private assistant, is **one local store for everything an AI agent knows and does**, built around what an agent needs:

1. **The record of truth.** The apps' data (to-dos, memories, people, conversations, transcripts) and the collections Jarvis makes for itself, each with a schema, so the agent and the screens read the same well-formed records.
2. **What happened, and taking it back.** Every change kept, with who made it (you, Jarvis, the server), when, and in which conversation; undo and redo by change. An agent that acts for you will sometimes act wrongly, and this makes every action reversible and accountable.
3. **Finding it again.** One search across every kind of thing (records, messages, transcripts, workspace files, skills), by words and by meaning together, so the agent can find what it is looking for without knowing where it was kept.

It is built for Jarvis first, and only what Jarvis uses. Kept in two layers, it could stand on its own later ([Later](#later)): the **engine** (blocks, versions, changes, compaction), plain and small; and the **agent layer** on it (schemas, provenance, undo, search), where its value is.

## Goals

1. **A change writes only what changed**, not the file, and not a whole conversation.
2. **Every change is a version.** Any record can go back to an earlier version; a change can be undone and redone, whoever made it. Old versions are let go by a rule per collection, and [compaction](#compaction) takes their space back.
3. **One file for all of Jarvis's records**, `db.ledger`. The data folder holds four things: the settings, the database, the workspace and the cache ([What lives where](#what-lives-where)).
4. **Nothing is lost to a crash.** A crash at any moment leaves each change done whole or not at all.
5. **The rules of today hold**: a record is checked by its schema before it is written; a query returns a copy; a damaged record is never overwritten; the queries are async and grouped `db.<area>.<entity>`.
6. **Readable where it counts.** Each record is plain JSON in the file (search's vectors aside); only the small header in front of it is binary. A command prints the whole file as plain JSON, and loads plain JSON back.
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
| **Settings**: `config.jsonc`, `.env`, `system/secrets/`                                | How Jarvis is set up, and its secrets.                                                                                                                                                                                               | Hand, or System → Configuration. Rarely.      |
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

## The idea: a log

The file is a **log**: a row of **blocks**, one per version of a record, each a small binary header and then the record's JSON. Nothing in it is ever written over. A change adds its blocks at the end, and that is the only place the file is written.

```
[header 44 bytes: 874 bytes · collection 4 · id 223633158776833 · version 2 · ...]{"title":"Shopping", ... }
[header: collection 2 · a change record ...]{"by":"owner","action":"todo.create", ... }
[header: ... id 223633158776833 · version 3 · ...]{"title":"Shopping list", ... }     ← a later version of the same record
[header: collection 2 · a change record ...]{"by":"jarvis","action":"todo.rename", ... }
...
```

- **At start**, the file is read through once: the headers become the index (where each version is, its record, its collection and its version). The records of the small collections are kept in memory; the rest stay on disk and are read when asked for ([In memory](#in-memory)).
- **The record as it is now** is its last version in the file. Nothing marks a block "current" or "old": a version is old when a later one of the same record follows it.
- **A new version** goes at the end of the file, always.
- **An old version that is let go** stays in the file until [compaction](#compaction) rewrites it without what is no longer wanted. That is the one place space is taken back.

Vault DB reused the space of freed blocks in place (a free list, best fit, padding after each record so the next version might fit). That is left out, on purpose: once a version is never written over the one before, and the index is in memory, reusing holes saves only disk space between compactions (a few MB a day at most), and it costs the hard parts: writes in the middle of the file, a state to flip in every header, three syncs a change, and a crash that can leave a half-written block anywhere. With a log, a crash can only damage the end ([Writing safely](#writing-safely)). Bitcask, the store behind Riak, is this same shape.

**One file, not a file per collection.** A folder with a log per collection (as MongoDB keeps a file per collection) was considered and left out. A change often spans collections: a conversation deleted with its messages, a memory changed with its agents. In one log that is one write and one sync, whole or not at all. Across several files it needs a journal of its own to tie them together, a sync per file, and a start that checks each file against the others; and a backup is no longer one file but a set that must be taken at one moment. What a file per collection would give is a compaction that doesn't rewrite a gigabyte of transcript lines that never change; cutting the one log into segments by age gives the same ([Later](#later)), and keeps a change in one place.

## Decided in this design (to confirm)

| Topic             | Proposal                                                                                                                                                                              |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where it lives    | `apps/server/src/db/ledger/`: the engine and its file storage. Only the server uses it. A workspace of its own later, if another project wants it.                                    |
| The file          | `<data>/db.ledger`, mode `600` (it holds the password hash and the signing key).                                                                                                      |
| The shape         | An append-only log: every write goes at the end, nothing is written over, compaction takes space back. No free list, no padding, no state in the header.                              |
| Header            | 44 bytes, binary, fixed fields ([Header](#header)). Vault DB's was 128 bytes of JSON text. A text header is possible again ([Open questions](#open-questions)).                       |
| Ids               | Jarvis's own ids (`generateId()`), unique across the whole file. The engine never makes an id.                                                                                        |
| Records           | Every collection has a zod schema: `encode` on write, `decode` on read, migrations when it changes ([Schemas](#schemas)). Vault DB's TypedJson is dropped.                            |
| Changes           | Every write belongs to a **change**: one or more records, done whole or not at all, with who, when and why. One write and one sync. The change is the unit of undo.                   |
| Workspace history | Git, local, in the workspace: a commit for each change, with who made it ([The workspace's history](#the-workspaces-history-git)).                                                    |
| History           | Kept per collection by a rule, set in the config: for ever, or none, at first ([Versions](#versions)).                                                                                |
| Memory            | The index of every version is in memory. Small collections are held decoded; old versions, messages and transcript lines stay on disk, read when asked for ([In memory](#in-memory)). |
| Damaged record    | Logged, left out, never overwritten. The server stops only when the user, the keys or the sessions can't be read.                                                                     |
| Binary data       | Not in the ledger (files, named by their record's id), except search's vectors, which are small and kept as bytes.                                                                    |
| Search            | Not in this design: [Search](search.md) listens to the database's changes ([Search](#search)).                                                                                        |

## The format

### Header

Every header holds only numbers, so it is binary: fixed fields at fixed places, 44 bytes, little-endian. No JSON to parse at start, no field names repeated in every block.

| Bytes | Field      | Meaning                                                                                                                                                 |
| ----- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0–1   | magic      | `VB`: marks the start of a block. After damage, `check` and the start find the next block by it.                                                        |
| 2     | flags      | Bit 0: a draft ([Versions](#versions)). Bit 1: the body is bytes, not JSON (a [vector](search.md#where-the-vectors-are-kept)). The rest kept for later. |
| 3     | (kept)     | 0, for later.                                                                                                                                           |
| 4–7   | length     | The record's length in bytes (up to 4 GB). The next block starts right after it. A deleted record's version is `null` (4).                              |
| 8–11  | version    | 1 when the record is made, +1 on each change.                                                                                                           |
| 12–19 | id         | The record's id. All versions of a record share it.                                                                                                     |
| 20–27 | parent     | The parent's id, or 0: a message's conversation, a line's transcript.                                                                                   |
| 28–35 | change     | The change it was written in ([Changes](#changes-undo-and-redo)). A change record carries its own id here.                                              |
| 36–37 | collection | The collection's number (up to 65,535). Names are in `system.collection` ([Collections](#collections)).                                                 |
| 38–39 | schema     | The version of the collection's schema the record was written with ([Changing a schema](#changing-a-schema)).                                           |
| 40–43 | crc        | A CRC-32 (`zlib.crc32`) of bytes 2–39 and the record: a half-written header or record fails it.                                                         |

A header is written once and never touched again: there is no state to flip and no size apart from the record's length. Ids are 64-bit on disk and JavaScript numbers in memory (Jarvis's ids stay below 2⁵³). The file itself starts with a 16-byte file header: `LEDGERDB`, the format's version, and room for later.

**What 44 bytes buys.** A to-do (~450 bytes) carries 10% more, not 57%; a transcript line (~200 bytes) is one block of its own with no grouping; and the start reads a million headers in a few tens of milliseconds. The records stay JSON; for the headers, `npm run db -- dump` is the readable view.

### Collections

The first three collections are the system's, with fixed numbers, so the file can be read before anything else is known:

| Number | Collection          | A record is                                                                                                 |
| ------ | ------------------- | ----------------------------------------------------------------------------------------------------------- |
| 0      | `system.collection` | A collection: its number and its name. `{ "c": 8, "name": "assistant.memory" }`                             |
| 1      | `system.schema`     | One version of one collection's schema, as JSON Schema ([Where the schemas live](#where-the-schemas-live)). |
| 2      | `system.change`     | A change ([Changes](#changes-undo-and-redo)).                                                               |

They are records like any other (a block each, appended, read at start), so a collection added or a schema's new version is one small write, not a catalog rewritten whole. The format's version is in the file's header.

Names follow the queries: `auth.session`, `ai.voiceClip`, `assistant.todo`, `assistant.conversation`, `assistant.message`, `assistant.transcriptLine`. A setting with one value (`voiceChoice`, `toolEffects`, `sharedPrompt`, `scribe`, `toolProvidersOff`) is a record in `settings`, with its key in the record and its own schema, versioned like any record (so "put the voice back as it was" works). Records with a string key today (an engine run by its name, a preset by its engine) get an id like every other record, and their query finds them by the field, in memory.

Each collection's history rule comes from the config ([Versions](#versions)), not the file, so changing it needs no migration.

## Schemas

**Every collection has a zod schema, and no record gets in or out without passing it.** All the records of a collection have the same shape, so code can rely on it, a screen can show it, and a bug can't write something the next start can't read.

A collection is declared once, in `db/`, with everything the database needs to know about it:

```ts
const todos = ledger.collection('assistant.todo', {
    schema: TodoSchema, // from types/todo.ts: the record's only definition
    version: 1, // the schema's version (Changing a schema, below)
    parent: 'listId', // the field that is the header's parent, and must be a record that exists
    load: 'start', // 'start' (the default): held in memory; 'demand': read from disk when asked for (In memory, below)
    search: ['title', 'notes'] // the text the word index reads
});
```

History is the config's ([Versions](#versions)); what [Search](search.md) reads of it (`search`, and how it is cut into pieces) is declared here too; the shape is the code's.

- **On write: `encode`.** It checks the record and converts it for the file (a `Date` becomes an ISO string). A record that doesn't pass throws, and nothing is written, in memory or on disk. In a change of several records, one that fails stops them all.
- **On read: `decode`.** It checks again and converts back (an ISO string becomes a `Date`). The current records of the decoded collections are decoded at start; those kept as bytes (messages, lines, old versions) when they are read. So a query always returns the type in `types/`, never raw JSON.
- **A record that fails on read** was written by a bug or damaged on disk: it is logged, left out, and never overwritten (as a block whose checksum fails), and `check` lists it. The server stops only for the user, the keys and the sessions.
- **The parent exists.** A record whose `parent` field names a record that isn't there (a to-do in a deleted list) is refused, as a failed schema is.
- **Where the checking is.** In the database's collection layer, over the engine: the engine moves bytes and knows no schema. A collection takes any schema with `encode` and `decode`; Jarvis's are zod. So if the database leaves Jarvis for a project of its own, the checking goes with it, and another project brings its own schemas.
- **There is no way round.** The engine is private to `db/`; the collections are the only way to write, and every query goes through one. `npm run db -- load` checks every record the same way before it writes a file.
- **Cheap.** zod 4 decodes thousands of records in milliseconds; at start, the decoding of the current records is most of the time taken (a few seconds at a gigabyte).

### Changing a schema

Schemas change as Jarvis grows. A record written last year must still be read.

- **Adding a field** needs nothing but a default: `pinned: z.boolean().default(false)`, and the version raised (so the [schema copy](#where-the-schemas-live) matches), with no migration. An older record decodes with the default (as `db.json`'s `.default(...)`s do today).
- **Any other change** (a field renamed, split, its type changed) raises the collection's `version` and adds a **migration**, a plain function from one version's record to the next: `migrations: { 2: (todo) => ({ ...todo, due: todo.dueAt ?? null }) }`.
- **The current records are migrated at start**: each becomes a new version, all in one change by `system`, so the migration is in the history and can be looked at, or undone by going back to a version.
- **Old versions are migrated when read**, never rewritten: each block says the version it was written with (header bytes 38–39), and the migrations from there to now run on its JSON, which is then decoded by today's schema. So history always reads as today's type.
- **So every migration is kept, for as long as a version written before it is.** What stays in the code is the chain of small functions (1 → 2, 2 → 3, ...), not the old zod schemas: an old record is never checked against its old shape again, only carried forward. The old shapes themselves are in the file, as JSON Schema ([below](#where-the-schemas-live)), for reading history as it was. If the chain ever grows long, compaction can rewrite history at today's schema and the old functions can go ([Later](#later)).
- **A schema newer than the code** (a collection at version 3, the code knowing 2: an older release started on newer data) stops the server before it writes anything, naming the collection. Otherwise the older schema would drop the fields it doesn't know on the next write. Deploy the newer release, or restore the backup made before it.

### Where the schemas live

- **The apps' collections: in the code**, in `types/`, as now. A zod schema is partly code (the date codecs, defaults, checks across fields, migrations are functions) and the TypeScript types are made from it, so the code holds the one that checks.
- **The collections Jarvis keeps: in the file**, since they have no code ([below](#the-collections-jarvis-keeps)).
- **A copy of every schema in the file, too.** Each version of each collection's schema is a record in `system.schema`: `{ "collection": 12, "version": 2, "schema": { ...JSON Schema... } }` (`z.toJSONSchema`, of the record as it is stored: a date is its ISO string), written when a version is first seen. It checks nothing; it describes. **The database is one file that says what is in it**: moved or backed up, its shapes go with it, and nothing beside it is needed to read it. It gives:
    - **The file described by itself.** `dump` prints each collection's shape with its records, and `check` validates the records against it, without Jarvis's code: a backup can be looked at, and checked, on its own.
    - **History reads with its shape.** An old version can be shown with the fields it had then.
- **A schema changed without its version raised is caught by a test, not at start.** The code's repository keeps the same JSON Schema for each collection and version (`tests/schemas/assistant.todo.1.json`), and a test compares each schema in the code with its file: "`assistant.todo` changed shape at version 1: raise its version and add a migration." (Adding a field with a default is a change too: it raises the version, with no migration needed.) So the mistake stops `npm test`, on the machine of whoever made it. Those files are the code's, for that test only: they are not data, are not in the data folder, and no backup needs them. At start, a schema that differs from the file's copy for its version is only logged as a warning: the JSON Schema that zod writes can change between its releases, and an update of zod must never stop Jarvis from starting.
- **What the file can't hold** is the apps' migrations, which are code. So the file describes itself whole, and is migrated by the release that reads it. The collections Jarvis keeps are the exception: their migrations are simple enough to be data ([below](#the-collections-jarvis-keeps)).

### The collections Jarvis keeps

Their schema can't be in code, since Jarvis makes them while it runs. Their fields are kept in `system.schema` as JSON Schema, like every other collection's, and made into a zod schema at start (`z.fromJSONSchema`, in zod 4.1 and later: to check against the version installed before step 8); from there they are checked like any other. `records__change_collection` is a change of schema: it raises the collection's version, and its migration is the change asked for (a field added with an empty value, renamed, or dropped; a dropped field's values stay in the history). That migration is kept in the schema's record, as data (`{ "rename": ["km", "odometer"] }`), so these collections are read, and carried forward, from the file alone.

## Writing safely

A change is **one write at the end of the file, and one sync**:

1. **Every record is checked first**, encoded through its collection's [schema](#schemas); an invalid one throws and changes nothing, in memory or on disk.
2. **The change's blocks are written together, at the end**: each new version, then the change record last. Then `fdatasync`.
3. **Memory is updated, and the query resolves.** Now the change has happened.

The change record is what makes the change real: it is written last, and it names every version in the change. At start, the file is read through from the first block to the last, in large pieces, and each block's checksum is checked as it passes (a pass a disk reads at a gigabyte or more a second); what isn't [held in memory](#in-memory) is let go again once checked. A body read from disk later is checked again when it is read. Then:

- **A change whose record is there, with every block it names whole**, happened.
- **Blocks at the end with no change record, or a block that is cut short or fails its checksum at the end** are a change that never finished (a crash during 2): the file is cut back to the end of the last whole change, and the versions before it stand. Since changes are written one at a time, an unfinished one can only be the last.
- **A block that fails its checksum with whole blocks after it** is not a crash but damage (a bad sector, a hand edit): it is logged and left out, the next block is found by its magic, and nothing is cut. The file is only ever cut at its end.

Other rules:

- **Writes queue**, one change at a time, in the order they were called (as `JsonFile` does now).
- **One sync a change**, before its query resolves. Jarvis makes a few changes a second at most.
- `write` checks the bytes written (Vault DB's open review item 7).
- **The file only grows** between [compactions](#compaction): a few hundred bytes a change.

## Changes: undo and redo

Every write is part of a change, and the change is kept as a record (`system.change`):

```json
{
    "_id": 223633158780001,
    "at": "2026-12-02T14:03:11.000Z",
    "by": "jarvis",
    "conversationId": 223633158776833,
    "action": "todo.complete",
    "records": [{ "c": 12, "i": 223630000000001, "from": 4, "to": 5 }],
    "undoes": null
}
```

- **`by`**: `owner` (you, on a screen or by voice), `jarvis` (a tool call), or `system` (the server itself: a session expiring, an engine starting). **`conversationId`** when it came from one. **`action`** names what was done (an i18n key, so a history list reads "Marked 'Buy milk' done").
- **One change, many records.** Deleting a to-do list deletes its to-dos in the same change; a memory changed with its agents is one change. Undo takes the change back whole.
- **Undo** writes, for each record, its version from before the change, as a new version, in a new change that `undoes` the first. The old version is found by the index and read from the file (old versions aren't held in memory); its record is appended at the end as it was, under the next version number. Nothing is rewritten and nothing is lost by undoing: the undo is itself a change, and **redo** is undoing the undo.
- **Undo is refused when a record has changed since** (its version now isn't the change's `to`), with what changed it, rather than undoing over a later change. Undo that change first, or go back to a version by hand.
- **Going back to a version** of one record ("the to-do as it was on Monday") is the same thing for one record: its old version, written as the new one.
- **A delete is a version too** (the record `null`), so it is undone like any change. A record whose latest version is `null` is gone from every query but its history.

Queries make changes without saying so: `db.assistant.todo.replaceMany(todos)` is one change. Who made it comes from the request's context (the `by` and conversation the route or tool loop already knows), passed in once rather than through every query. What undo looks like on screen, in the bubble ("no, wait, undo that") and as a tool, is a design of its own; the database gives it the changes to work with.

## Versions

Each collection has a **history rule**, in the config (`database.collections`), with a default for those not named. There are two rules at first:

```jsonc
"database": {
    "history": "forever",                                // the default
    "collections": {
        "auth.session": { "history": "none" },
        "assistant.transcriptLine": { "history": "none" }
    }
}
```

| Rule        | Old versions                                                              | For                                                                                                                                                               |
| ----------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"forever"` | All kept.                                                                 | Everything that is yours: memories (never trimmed, as decided), to-dos, schedules, people, agents, skills, settings, conversations, the collections Jarvis keeps. |
| `"none"`    | Not kept: gone from memory at once, from the file at the next compaction. | Sessions, keys, engine runs, transcript lines, search's vectors: the server's, or written once. These are never undone.                                           |

Why only two: history is small. A to-do changed 50 times a day for a year is ~9 MB. A rule that trims by age or by count is code that can let go of the wrong thing, for space nobody is short of, so it waits until `check` shows a collection that needs it ([Later](#later)).

- **Letting go** is [compaction](#compaction)'s work: it leaves out the old versions of a `none` collection, and a change record when none of its versions is left.
- **A streamed reply** is written as it grows, every couple of seconds, not at every token. Those writes are drafts (flag bit 0): a draft stands on its own checksum, belongs to no change, and is replaced by any later block of the same record; the finished reply is one version, in a change. A crash mid-reply leaves the last draft as the message. Compaction drops the drafts that were replaced.
- **Space.** A to-do changed 50 times is 50 blocks of ~500 bytes. `npm run db -- check` shows what history takes, by collection.
- **Memories** keep their history in an array inside each memory today. They move to versions: the same who, when and why, from the change records, and Restore becomes going back to a version.

## In memory

**The index of every version is in memory; a record's body is in memory only if its collection is searched by its fields.** That is Vault DB's way (headers at start, bodies when asked for), kept, with one addition: the small collections are held whole.

- **The index: every version of every record.** Its id, collection, version, parent, change and place in the file, read from the headers at start, in typed arrays (about 50 bytes a version: a million versions is ~50 MB, outside the heap). Finding a record by its id, a parent's records (a conversation's messages), or a record's history is a lookup here, and costs no disk.
- **Collections loaded at start** (`load: 'start'`, the default): the current version of each record, decoded, as objects in a `Map`. These are the collections queried by their fields (to-dos by list and date, people by name, settings, schedules, memories): a read is a lookup and a copy, a query a loop. They are small: all of them together are ~2 MB today.
- **Collections read when asked for** (`load: 'demand'`): messages, transcript lines, texts read aloud, and whatever else grows without end and is only ever fetched by its id or its parent. Only their headers are in memory. Opening a conversation reads its messages from the file (the index says where each is) and decodes them; nothing is kept after. There is no cache of our own: the operating system keeps recently read parts of the file in memory, and does it better.
- **Old versions are never loaded**, whatever their collection: history that is never asked for is never read. A version is read from the file when a history screen, an undo or "as it was on Monday" asks for it, then migrated and decoded.
- **Search's vectors** are loaded at start as bytes, side by side, since every search passes over all of them ([Search](search.md#where-the-vectors-are-kept)).

**What this needs of the file**: that a block never moves while the server runs. In a log none does; compaction is the one thing that moves them, and it builds the index again.

**Why not everything in memory**, when memory isn't short: a JavaScript object takes 3–5 times its JSON, and the garbage collector walks every object on the heap, so a gigabyte of JSON decoded would be over Node's heap limit, with pauses of a second or more in the middle of a spoken reply. And most of a gigabyte would be transcript lines and old versions that are read once in a great while. So memory grows with the number of records (the index) and with the small collections, not with the size of the file.

## Conversations and transcripts

A conversation is a record in `assistant.conversation` (its title, agent, pin, dates, counts: what the list shows), and each message a record in `assistant.message` with the conversation as its parent. A new message is one small insert, not a 345 KB rewrite; opening a conversation decodes its messages, found by the index; deleting a conversation deletes it and its messages in one change, which undo brings back. `FileCollection` and its summaries go.

A transcript is a record, and each line a record in `assistant.transcriptLine` with the transcript as its parent, history `none` (a line is said once). The transcripts' list stops being a file of its own, and its delayed write goes: a count changing is one small version.

## Search

Finding things is most of what Jarvis does, and it is a design of its own: [Search](search.md) (a word index, embeddings, one `db.search` over records, messages, transcripts and the workspace's files). What the database gives it is small, and is all that is built here:

- **Events.** The engine tells whoever listens that a record changed: its collection, its id, the version before and the version now. The word index and the vectors are classes of their own in `db/` that listen; so would an index on a field. The engine knows nothing of words.
- **What to read.** A collection's declaration says which fields are text (`search: ['title', 'notes']`) and how a record is cut into pieces to embed.
- **Bytes as a body.** A block whose body is raw bytes, not JSON (flag bit 1), for the vectors.
- **A search of the bytes** (`buffer.indexOf` over the file, read in pieces), for history, `check` and debugging.

A record is found by its id at once (the index from the headers), and by a field with a loop over its collection in memory. Until [Search](search.md) is built, `memory__recall` and `transcript__search` work as they do now, on the same queries.

## What is used: the access signal

A record that is recalled every week matters more than one nobody has looked at in a year. That is worth knowing: to rank what search finds, and one day to let a memory fade or stay ([Memory](memory.md)). The database's part is small:

- **The caller says what was used; the engine doesn't guess.** `db.accessed(ids, how)` is called where a read means something: Jarvis recalls a memory, opens a search result, reads a record into its context; you open a conversation. A screen listing every to-do, a backup, `check`, or the word index being built are reads too, and mean nothing, so a count taken inside every read would mostly count those.
- **A read never becomes a write.** The signal goes to listeners, as a change does ([Search](#search)). A listener counts in memory and saves its counts now and then, in one change: a record per record used (`system.access`: its count, and when it was last used), history `none`. Headers stay written once, and a read costs no sync. A crash loses the last few minutes of counts, which is fine for a count.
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
- **Fields, not free JSON.** A collection has its fields, stored in `system.schema` ([Schemas](#the-collections-jarvis-keeps)); a record is checked against them like any other. So "oil changes" stays a table, not a pile of differently shaped notes.
- **Versioned for ever**, every change with who and the conversation: anything Jarvis did can be undone.
- **A screen later**: a table per collection, to read, sort and edit. Until then you ask Jarvis.
- **An app when it earns one.** When a collection matters enough to want its own screen and rules (contacts, say), it becomes an app, with its schema in `types/`, and its records move over.

**Contacts are an app, not one of these.** They have a fixed shape that other apps rely on (a notification to a person, a meeting's speakers, "call Zoe"), and AI → People already holds the people Jarvis knows by voice: contacts are those people with phone numbers, emails, birthdays and notes, one record each, versioned for ever. Its own design, on this database.

### Is that stretching it?

No. For one user and one process it holds up at a scale Jarvis will take years to reach, and the shape is a proven one: Bitcask (the store behind Riak) is the same idea (append, an index of every key in memory, a merge that drops dead space), and Redis keeps all its data in memory with a log on disk.

**How big it gets.** Today, every record Jarvis has is ~2 MB. Transcripts are the fastest-growing: a day of talk is roughly 50,000 words, ~300 KB as lines, so ~100 MB a year; conversations perhaps as much again; history adds a share. A gigabyte is years away. At a gigabyte:

|            | At 1 GB                                                                                                                                                                                                                                                           |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Memory     | The index (~50 bytes a version: tens of MB), the small collections decoded (tens of MB), and search's vectors and word index. Not the gigabyte: messages, lines and history stay on disk.                                                                         |
| Start      | Reading through the file, checking each block: 1–2 seconds from an SSD. Decoding the small collections: milliseconds. Nothing else is decoded. The word index is the slow part of a start as the text grows, so it is saved ([Search](search.md#the-word-index)). |
| A query    | By id or parent: a lookup in the index, and a read from the file for a collection kept on disk (a conversation of 500 messages: a few ms). By a field: a loop over a `Map`.                                                                                       |
| A change   | One write at the end and one sync: a few ms, however large the file.                                                                                                                                                                                              |
| Compaction | Rewrites the file: seconds, while writes wait. Done at start or at night.                                                                                                                                                                                         |
| Backup     | A snapshot of the file each day, zipped.                                                                                                                                                                                                                          |

**Where it stops, and what then:**

- **One writer.** Only the server writes (`server.lock` makes sure). The `db` command refuses while it runs, except `dump` and `check`, which only read.
- **No query planner.** A query is code over a `Map`, and a search goes through the [word index](search.md#the-word-index). A lookup by a field that gets slow gets a `Map` of its own, built at start and kept in step like the word index ([Later](#later)); in memory that is cheap.
- **Not for bytes.** Audio and images stay files; the database holds their details.
- **One file to lose.** Every block has its checksum, so damage stays with the records it touched, and `check` skips to the next block by its magic; backups take a clean copy daily.
- **Beyond many GB**, reading through the whole file at start becomes the slow part. The fix then is to read only the headers, jumping from one to the next, and check a body when it is read ([Later](#later)).

## Compaction

The file only grows: old versions that were let go, drafts that were replaced and changes that never finished all stay in it until compaction. Compaction writes what is still wanted (current versions, the old versions their collection's rule keeps, and the change records with a version left), in the file's order, to `db.ledger.compact`, syncs it, and renames it over `db.ledger` (atomic). It is the one place the file gets smaller, and the one place history is let go.

It runs at start, before the server takes requests, when over a third of the file is no longer wanted and the file is over 1 MB; each night on the same test; and on demand, from the Maintenance page and the command line. Writes wait while it runs (seconds at a gigabyte). A crash during it leaves `db.ledger` as it was; a leftover `db.ledger.compact` is deleted at the next start.

## Backups

A backup can no longer zip the file as it is: a write could be under way. Instead it asks the database for a **snapshot**: a compaction written to the backup's folder, in the write queue, so it is one consistent moment. `db.ledger` and `db.ledger.compact` join `exclude`; the snapshot goes in the zip as `db.ledger`. `manifest.json`'s `dbVersion` is the format's version, from the file's header. The file is the whole database, its schemas included: nothing beside it is backed up for it.

## Reading and fixing it by hand

The file is text, but its lengths and offsets mean a hand edit breaks it. So:

- `npm run db -- dump [collection] [--history]` prints the current records as JSON (`{ "auth.user": [...], ... }`), as `db.json` looked; with `--history`, every version and change.
- `npm run db -- load <file.json>` builds a new `db.ledger` from such a file (the server stopped), checked by the schemas. A dump made with `--history` loads back with every version and change; a plain dump loads as one change by `system`, and **the history is gone**, which `load` says before it writes.
- `npm run db -- check` reads every block, checks every record against its collection's schema copy, and reports damaged ones, unfinished changes, and the space that is empty or history, by collection.

Fixing by hand is: dump with `--history`, edit, load.

## Moving to the ledger

At start, when there is no `db.ledger`:

1. Read `db.json`, `conversations/`, `readings/` and `transcripts/` as today (through their schemas, so a damaged file stops the move and nothing is changed).
2. Write everything to `db.ledger.new` as one change by `system` (a memory's history array becomes its versions), sync, rename to `db.ledger`.
3. Rename `db.json` to `db.json.migrated`, and the folders likewise (as `engines.jsonc.migrated` was). Nothing is deleted.

A failure at any step leaves the old files in use, and the server stops with the reason.

## What changes from Vault DB

Kept: blocks with a header in front of each record, the index built from the headers at start, headers at start and bodies when asked for, collections kept as records, the rename-over commit for a rewrite, the load-time checks.

| Vault DB                                                    | In Jarvis                                                                           | Why                                                                            |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Update in place when it fits                                | Never in place: a new version at the end, the one before kept                       | A crash mid-overwrite loses the record; and the one before is the undo.        |
| Freed blocks reused: a free list, first, worst and best fit | A log: every write at the end, space taken back by compaction                       | Nothing written in the middle, so a crash can only damage the end.             |
| Padding after each record                                   | None                                                                                | It was there so an update might fit in place; nothing is updated in place.     |
| A state in each header (used, free)                         | None: the last version in the file is the record                                    | A header is written once, and a change is one write and one sync.              |
| One catalog record                                          | A record per collection, and one per version of its schema                          | Adding one is a small write; the file describes itself.                        |
| One version of a record                                     | Versions, kept by a rule per collection                                             | Undo, redo and history for every app.                                          |
| No transactions                                             | Changes: several records whole, with who, when and why                              | Undo takes back what one action did.                                           |
| No checksum                                                 | CRC-32 in the header                                                                | Finds a half-written header or record (review item 7).                         |
| 128-byte JSON header                                        | 44-byte binary header, with the parent, change, checksum and a magic                | Smaller, nothing to parse at start.                                            |
| Headers at start, bodies by LRU                             | Headers at start; small collections held decoded, the rest read when asked for      | Queries by a field need the records; the rest is found by id or parent.        |
| TypedJson (dates, binary, regex, bigint)                    | The zod schemas' `encode`/`decode`                                                  | Jarvis's types already do it, and are checked.                                 |
| Binary blocks                                               | Only for vectors                                                                    | Recordings and images stay in files; a vector is small and searched in memory. |
| Ids made by the engine, per collection                      | Jarvis's ids, unique in the file                                                    | One id scheme, no reserved range below 10000.                                  |
| `_id` and `_rev` written into the record                    | `_id` stays in the record (Jarvis's types have it); the version stays in the header | The types don't change.                                                        |
| Memory storage                                              | A test storage that can fail mid-write                                              | To test the crash rules.                                                       |
| The LRU cache                                               | Gone                                                                                | The operating system's file cache does it.                                     |

The review's open items either go with the code they were in (the update's rollback (2), padding on a moved record (1), the free list's scan (14), the dead `isCompacting` (10)) or are fixed on the way: a block's length is checked against the file at load (9), the caller's object never changed (3), the revision only from an option (13), and `write` checks the bytes written (7).

## Order of work

1. **The engine**, `db/ledger/`: the log's format, load and the cut-back of an unfinished change, versions, changes, the two history rules, compaction, the CRC, the system collections, loading at start or when asked for, the events, with tests that crash it mid-write (the failing storage) and check what loads.
2. **`db.json`'s data into the ledger**, collections declared with their schemas, versions and migrations, the schema files and their test, the queries rewritten on it with the same signatures, who made a change passed from the routes and the tool loop, the move from `db.json`, the `db` command. `tests/db.test.ts` passes unchanged.
3. **Backups** take a snapshot.
4. **Conversations, readings and transcripts** into the ledger: messages and lines as records, drafts for a streamed reply, the move from their folders.
5. **[Search](search.md)**, its own design: the word index and the vectors, `db.search`, the `search__find` tool, the workspace's files in it; `memory__recall` and `transcript__search` moved onto it.
6. **Memories on versions**: their history array becomes versions.
7. **Undo**: its own design (the screens, the bubble, a tool), on the changes.
8. **Collections Jarvis keeps**: the Records tool.
9. **Contacts**: its own design, on People.
10. **The workspace's history**: Git in `workspace/`, commits by who changed the file, the change records noting them, and history on Assistant → Workspace.

Each step is its own release; after step 2, Jarvis runs on the ledger.

## Open questions

1. **How far undo reaches.** Who can be undone: you, Jarvis, and the server (`system`)? An example of why it matters: at 3:00 you say "remind me at 3:10 to call Zoe" (a change by Jarvis). At 3:05 you mark "Buy milk" done (yours). At 3:10 the reminder fires: the server marks it done and sends the notification (a change by `system`). At 3:11 you say "undo", meaning the milk. If the server's changes can be undone, the last change is the reminder firing, so "undo" puts it back to waiting and it fires again. **Proposed:** "undo" takes back the latest change by you or Jarvis and skips the server's; the server's changes stay in the history, and a record can still be put back to a version from before one, by hand. Collections with history `none` (sessions, keys) are never undone.
2. **A text header.** The header was made binary so that a block's state could be flipped as one byte at a known place. The log has no state to flip, so that reason is gone, and a header could be a line of text (`VB 874 3 223633158776833 0 223633158780001 4 1 a3f2c1d9`): the whole file then reads with `less` and `grep`, with no `dump`. Against it: every header is parsed at start (about a second a million blocks, against tens of milliseconds), and it is ~70 bytes, not 44. **Proposed:** stay binary, since `dump` is the readable view and start-up time is what grows; decide before step 1, since it is the format.

Decided since: the file is an append-only log, with no free list, padding or state, and a change is one write and one sync; the header is binary, 44 bytes; history rules are in the config, per collection, `forever` or `none` at first (to-dos and schedules for ever); the index is in memory, small collections are held decoded, and messages, lines and old versions are read from disk when asked for; each schema version is a record in the file, so the file describes itself; one file, not a file per collection; what is used is a signal the caller sends, counted by a listener; search is [a design of its own](search.md), listening to the database's changes; a schema changed without its version is caught by a test, and only warned of at start.

## Later

- A **workspace of its own** (`apps/ledger-db`), or back into the Vault DB project, once it has settled here.
- **History rules that trim**: `{ "days": 90 }` (and always the last version before the current), `{ "versions": 10 }`, when `check` shows a collection whose history is worth trimming. Compaction already is where versions are let go.
- **Segments**: the log as several files (`db.ledger.0001`, ...), cut by age, so that compaction rewrites the old ones while writes go on in the newest, and leaves alone those where nothing changed (years of transcript lines). A change is still written in one place. For when writes waiting on a compaction is felt.
- **Indexes on a field** (to-dos by list, records by date), if a scan in memory ever shows up as slow. The parent in the header covers the one case needed now.
- **Unique fields** (`unique: ['email']`), kept with a `Map`, when a collection needs one (contacts).
- **Only the headers read at start**, jumping from one to the next and checking a body when it is read, not all at start, if reading through the file gets slow (many GB).
- **History rewritten at today's schema** by compaction, if the chain of migrations grows long: the old functions can then be deleted.
- Search's own: [Search → Later](search.md#later).
