# Vault DB: one file, written a record at a time, every version kept

> **Status: design (2026-12-02), not built.** Replaces how [the database](database.md) keeps its data: `db.json` rewritten whole on every change, conversations and texts to read aloud one file each, transcripts in JSON-lines files. Every change becomes a version, and changes can be undone and redone. The queries (`db.auth.user.findOne(id)`) stay as they are, so no model, route or test of a model changes. Based on Vault DB (`~/Projects/vault-db`, v3), brought into Jarvis and reworked for it, not copied: see [What changes from Vault DB](#what-changes-from-vault-db).

## Why

Every change to `db.json` writes the whole file, 152 KB today, and every new message rewrites its whole conversation (the largest is 345 KB, after two days). Both grow, and so does what changes all the time: to-dos, voice clips, notifications, schedules, memories, transcripts. And there is no undo: a change, by you or by Jarvis, replaces what was there. Only memories keep a history, each in an array inside the memory.

What it must not be: SQLite, MongoDB, or any other third-party store. It is ours, a few hundred lines, and every record in it is JSON you can read.

## What this is

Not another general database: there are plenty, and the storage underneath here is deliberately the plainest part (an append-and-reuse file with an index in memory, a shape proven by others). What there isn't, for a private assistant, is **one local store for everything an AI agent knows and does**, built around what an agent needs:

1. **The record of truth.** The apps' data (to-dos, memories, people, conversations, transcripts) and the collections Jarvis makes for itself, each with a schema, so the agent and the screens read the same well-formed records.
2. **What happened, and taking it back.** Every change kept, with who made it (you, Jarvis, the server), when, and in which conversation; undo and redo by change. An agent that acts for you will sometimes act wrongly, and this makes every action reversible and accountable.
3. **Finding it again.** One search across every kind of thing (records, messages, transcripts, workspace files, skills), by words and by meaning together from the first release, so the agent can find what it is looking for without knowing where it was kept.

It is built for Jarvis first, and only what Jarvis uses. Kept in two layers, it could stand on its own later ([Later](#later)): the **engine** (blocks, versions, changes, compaction), plain and small; and the **agent layer** on it (schemas, provenance, undo, search), where its value is.

## Goals

1. **A change writes only what changed**, not the file, and not a whole conversation.
2. **Every change is a version.** Any record can go back to an earlier version; a change can be undone and redone, whoever made it. Old versions are let go by a rule per collection, and their space is reused.
3. **One file for all of Jarvis's records**, `db.vault`. The data folder holds three things: the settings, the database, and the workspace ([What lives where](#what-lives-where)).
4. **Nothing is lost to a crash.** A crash at any moment leaves each change done whole or not at all.
5. **The rules of today hold**: a record is checked by its schema before it is written; a query returns a copy; a damaged record is never overwritten; the queries are async and grouped `db.<area>.<entity>`.
6. **Readable where it counts.** Each record is plain JSON in the file (search's vectors aside); only the small header in front of it is binary. A command prints the whole file as plain JSON, and loads plain JSON back.
7. **Jarvis can keep records in it too**: collections it makes when you ask it to keep track of something ([Collections Jarvis keeps](#collections-jarvis-keeps)).
8. **Jarvis finds things, by words and by meaning**: embeddings are part of the database from the first release, not added on; every piece of text worth finding has its vector, and one search uses both, across everything at once ([Search](#search)).

## What lives where

| Part                                                                | What                                                                                                                                                                                                                                 | Changed by                                   |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| **Settings**: `config.jsonc`, `.env`, `.key-encryption.key`, `tls/` | How Jarvis is set up, and its secrets.                                                                                                                                                                                               | Hand, or System → Configuration. Rarely.     |
| **Database**: `db.vault`                                            | Every record: the user and sessions, agents, skills, memories, to-dos, schedules, notifications, people, voice clips' details, conversations and their messages, texts to read aloud, transcripts, and the collections Jarvis keeps. | The app and Jarvis, all the time. Versioned. |
| **Workspace**: `workspace/` (`files/` today, renamed)               | Your files: notes, recipes, receipts, anything you or Jarvis write as a document. Folders you browse on Assistant → Files.                                                                                                           | You and Jarvis, as files.                    |

The rule: **a record goes in the database; a document goes in the workspace.** A contact, a to-do or an oil change is a record (fields you look up, sort and filter). A note or a meal plan is a document (text you read and edit whole).

Two kinds of folder stay beside these, because they hold bytes, not records:

- **Binary files** the database points to: recordings (`dictations/`), voiceprints (`people/`), voices, attachments, models. Their details (who, when, length) are records; the audio stays a file, named by the record's id.
- **The server's own**: `logs/` (rotated text, read with `tail`), `backups/`, `engines/` (files the engines read: generated from records, not edited).

No other JSON file is kept: `db.json`, `conversations/`, `readings/` and `transcripts/` all move into `db.vault`.

## The idea, from Vault DB

The file is a row of **blocks**, one per version of a record. A block is a small binary header, then the record's JSON, then some free space (padding).

```
[header 48 bytes: current · 874 bytes · collection 4 · id 223633158776833 · version 3 · ...]{"title":"Shopping","createdAt":"2026-12-02T14:03:11.000Z", ... }(padding)
[header: old version ...]{ ... }            ← an old version of a record, kept for undo
[header: empty ...]                         ← an empty block: its space is free for the next version that fits
...
```

- **At start**, the whole file is read: the headers become the index (where each version is, its record, its collection and its version), and the records are kept in memory ([In memory](#in-memory)).
- **A new version** goes in the smallest empty block it fits (best fit), else at the end of the file.
- **An old version that is let go** has its block marked empty, and its space is reused.
- **The file never shrinks by itself**: [compaction](#compaction) rewrites it without the empty blocks.

## Decided in this design (to confirm)

| Topic             | Proposal                                                                                                                                                   |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where it lives    | `apps/server/src/db/vault/`: the engine and its file storage. Only the server uses it. A workspace of its own later, if another project wants it.          |
| The file          | `<data>/db.vault`, mode `600` (it holds the password hash and the signing key).                                                                            |
| Header            | 48 bytes, binary, fixed fields ([Header](#header)). Vault DB's was 128 bytes of JSON text.                                                                 |
| Ids               | Jarvis's own ids (`generateId()`), unique across the whole file. The engine never makes an id.                                                             |
| Records           | Every collection has a zod schema: `encode` on write, `decode` on read, migrations when it changes ([Schemas](#schemas)). Vault DB's TypedJson is dropped. |
| Updates           | **Never in place.** A change writes a new version; the one before becomes an old version (or empty, in a collection without history).                      |
| Changes           | Every write belongs to a **change**: one or more records, done whole or not at all, with who, when and why. The change is the unit of undo.                |
| Workspace history | Git, local, in the workspace: a commit for each change, with who made it ([The workspace's history](#the-workspaces-history-git)).                         |
| History           | Kept per collection by a rule (for ever, for a time, the last few versions, or none), set in the config ([Versions](#versions)).                           |
| Padding           | A default size in the config, which a collection or a single write can change; 0 for records written once and never changed ([Padding](#padding)).         |
| Memory            | The whole database is in memory: current records decoded, everything else as bytes ([In memory](#in-memory)). Every query and search runs in memory.       |
| Damaged record    | Logged, left out, never overwritten. The server stops only when the user, the keys or the sessions can't be read.                                          |
| Binary data       | Not in the vault (files, named by their record's id), except search's vectors, which are small and kept as bytes.                                          |

## The format

### Header

Every header holds only numbers, so it is binary: fixed fields at fixed places, 48 bytes, little-endian. No JSON to parse at start, no field names repeated in every block.

| Bytes | Field      | Meaning                                                                                                                                             |
| ----- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0–1   | magic      | `VB`: marks the start of a block. After damage, `check` finds the next block by it.                                                                 |
| 2     | state      | `0` empty, `1` the record as it is now, `2` an old version. One byte, so changing it is a write a disk can't half do.                               |
| 3     | flags      | Bit 0: a draft ([Versions](#versions)). Bit 1: the body is bytes, not JSON (a [vector](#where-the-vectors-are-kept)). The rest kept for later.      |
| 4–7   | size       | The block's size: header, record and padding (up to 4 GB a block).                                                                                  |
| 8–11  | length     | The record's length in bytes. A deleted record's version is `null` (4).                                                                             |
| 12–15 | version    | 1 when the record is made, +1 on each change.                                                                                                       |
| 16–23 | id         | The record's id. All versions of a record share it.                                                                                                 |
| 24–31 | parent     | The parent's id, or 0: a message's conversation, a line's transcript.                                                                               |
| 32–39 | change     | The change it was written in ([Changes](#changes-undo-and-redo)).                                                                                   |
| 40–41 | collection | The collection's number (up to 65,535). Names are in the catalog ([Collections](#collections)).                                                     |
| 42–43 | schema     | The version of the collection's schema the record was written with ([Changing a schema](#changing-a-schema)).                                       |
| 44–47 | crc        | A CRC-32 (`zlib.crc32`) of bytes 3–43 and the record: a half-written header or record fails it. The state byte is left out, since it changes alone. |

Ids are 64-bit on disk and JavaScript numbers in memory (Jarvis's ids stay below 2⁵³). The file itself starts with a 16-byte file header: `VAULTDB`, the format's version, and room for later.

Text was considered: comma-separated numbers (`1,1280,874,4,…`) are readable with `less`, but a field's place moves as its digits do, so changing the state is no longer one byte at a known place unless every number is zero-padded, which brings it back to ~110 bytes; and each header has to be parsed at start. The records stay JSON; for the headers, `npm run db -- dump` is the readable view.

**What 48 bytes buys.** A to-do (~450 bytes) carries 10% more, not 57%; a transcript line (~200 bytes) is one block of its own with no grouping; and the start reads a million headers in a few tens of milliseconds.

### Collections

Collection 0 is the system's: the **catalog** (the format version, and each collection's number and name) and the **changes**.

```json
{ "version": 1, "collections": [{ "c": 1, "name": "auth.user" }, { "c": 8, "name": "assistant.memory" }, ...] }
```

Names follow the queries: `auth.session`, `ai.voiceClip`, `assistant.todo`, `assistant.conversation`, `assistant.message`, `assistant.transcriptLine`. A setting with one value (`voiceChoice`, `toolEffects`, `sharedPrompt`, `scribe`, `toolProvidersOff`) is a record in `settings`, with its key in the record and its own schema, versioned like any record (so "put the voice back as it was" works). Records with a string key today (an engine run by its name, a preset by its engine) get an id like every other record, and their query finds them by the field, in memory.

Each collection's history rule and padding come from the config ([Versions](#versions), [Padding](#padding)), not the file, so changing them needs no migration.

## Schemas

**Every collection has a zod schema, and no record gets in or out without passing it.** All the records of a collection have the same shape, so code can rely on it, a screen can show it, and a bug can't write something the next start can't read.

A collection is declared once, in `db/`, with everything the database needs to know about it:

```ts
const todos = vault.collection('assistant.todo', {
    schema: TodoSchema, // from types/todo.ts: the record's only definition
    version: 1, // the schema's version (Changing a schema, below)
    parent: 'listId', // the field that is the header's parent, and must be a record that exists
    search: ['title', 'notes'] // the text the word index reads
});
```

History and padding are the config's ([Versions](#versions), [Padding](#padding)); the shape is the code's.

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
- **Old versions are migrated when read**, never rewritten: each block says the version it was written with (header bytes 42–43), and the migrations from there to now run on it, so history always reads as today's type.
- **A schema newer than the code** (a collection at version 3, the code knowing 2: an older release started on newer data) stops the server before it writes anything, naming the collection. Otherwise the older schema would drop the fields it doesn't know on the next write. Deploy the newer release, or restore the backup made before it.

### Where the schemas live

- **The apps' collections: in the code**, in `types/`, as now. A zod schema is partly code (the date codecs, defaults, checks across fields, migrations are functions) and the TypeScript types are made from it, so the code holds the one that checks.
- **The collections Jarvis keeps: in the file**, since they have no code ([below](#the-collections-jarvis-keeps)).
- **A copy of every schema in the file, too.** For each collection and each of its versions, the catalog keeps the schema as JSON Schema (`z.toJSONSchema`), written when a version is first seen. It checks nothing; it describes. It gives:
    - **The file described by itself.** `dump` prints each collection's shape with its records, and `check` validates the records against it, without Jarvis's code: a backup can be looked at, and checked, on its own.
    - **A schema changed without its version raised is caught.** At start, each collection's schema is compared with the copy for its version; a difference stops the server before it writes anything: "`assistant.todo` changed shape at version 1: raise its version and add a migration." Without it, that mistake shows only when old records fail to read. (Adding a field with a default is a change too: it raises the version, with no migration needed.)
    - **History reads with its shape.** An old version can be shown with the fields it had then.

### The collections Jarvis keeps

Their schema can't be in code, since Jarvis makes them while it runs. Their fields are kept in the catalog as JSON Schema, and made into a zod schema at start (`z.fromJSONSchema`, in zod 4); from there they are checked like any other. `records__change_collection` is a change of schema: it raises the collection's version, and its migration is the change asked for (a field added with an empty value, renamed, or dropped; a dropped field's values stay in the history).

## Writing safely

A record is never overwritten. A change:

1. **Writes each new version** in an empty block that fits, or at the end of the file, with the change's id in its header. Sync.
2. **Writes the change record** last. Sync. Now the change has happened.
3. **Marks each version before it** old (state `1` → `2`), or empty in a collection without history: one byte each. Sync.

At start, the change records say what happened:

- A block whose change has no change record is a change that never finished (a crash during 1): it is marked empty, and the versions before it stand.
- Two versions of a record marked `1` (a crash during 3): the higher one is the record, the other becomes old.
- A block whose checksum fails, or a file that ends mid-block, was half written: treated as empty.

Other rules:

- **Writes queue**, one change at a time, in the order they were called (as `JsonFile` does now).
- **Checked first.** Every record is encoded through its collection's [schema](#schemas) before anything is written; an invalid one throws and changes nothing, in memory or on disk.
- **Every change is synced** (`fdatasync`) before its query resolves. Jarvis makes a few changes a second at most.
- `write` checks the bytes written (Vault DB's open review item 7).

## Changes: undo and redo

Every write is part of a change, and the change is kept as a record (collection 0):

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
- **Undo** writes, for each record, its version from before the change, as a new version, in a new change that `undoes` the first. Nothing is lost by undoing: the undo is itself a change, and **redo** is undoing the undo.
- **Undo is refused when a record has changed since** (its version now isn't the change's `to`), with what changed it, rather than undoing over a later change. Undo that change first, or go back to a version by hand.
- **Going back to a version** of one record ("the to-do as it was on Monday") is the same thing for one record: its old version, written as the new one.
- **A delete is a version too** (the record `null`), so it is undone like any change. A record whose latest version is `null` is gone from every query but its history.

Queries make changes without saying so: `db.assistant.todo.replaceMany(todos)` is one change. Who made it comes from the request's context (the `by` and conversation the route or tool loop already knows), passed in once rather than through every query. What undo looks like on screen, in the bubble ("no, wait, undo that") and as a tool, is a design of its own; the database gives it the changes to work with.

## Versions

Each collection has a **history rule**, in the config (`database.collections`), with a default for those not named:

```jsonc
"database": {
    "history": { "days": 90 },                           // the default
    "padding": 64,                                       // bytes, the default
    "collections": {
        "assistant.memory": { "history": "forever" },
        "user.*": { "history": "forever" },              // the collections Jarvis keeps
        "assistant.preset": { "history": { "versions": 10 } },
        "auth.session": { "history": "none" },
        "assistant.transcriptLine": { "history": "none", "padding": 0 }
    }
}
```

| Rule                 | Old versions                                                | Suggested for                                                                                     |
| -------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `"forever"`          | All kept.                                                   | Memories (never trimmed, as decided), people, contacts, agents, skills, collections Jarvis keeps. |
| `{ "days": 90 }`     | Kept that long, and always the last one before the current. | To-dos, schedules, notifications, conversations' details, texts to read aloud, settings.          |
| `{ "versions": 10 }` | The last few.                                               | Records that change often but matter (presets).                                                   |
| `"none"`             | Not kept: the block is freed at once.                       | Sessions, keys, engine runs: the server's, not yours. These are never undone.                     |

- **Letting go** runs once a day, and before a compaction: an old version past its rule has its block marked empty. A change record goes when none of its versions is left. Making a rule longer keeps what is still there; it can't bring back what was let go.
- **A streamed reply** is written many times as it grows. Those writes are drafts (flag bit 0): each replaces the one before without becoming a version; the finished reply is one version.
- **Space.** A to-do changed 50 times is 50 blocks of ~500 bytes. `npm run db -- check` shows what history takes, by collection.
- **Memories** keep their history in an array inside each memory today. They move to versions: the same who, when and why, from the change records, and Restore becomes going back to a version.

## Padding

Padding is free space after a record, so the block can take a bigger record later. Since a version is never written over the one before, a block is reused when it is freed: a record that changes often, in a collection without history, goes back and forth between two blocks, and the padding lets the next version still fit when it has grown a little.

- **A default size** in the config (`database.padding`, 64 bytes).
- **Per collection** in the config, and **per write** (`{ padding: 0 }`), when the code knows better.
- **0 for records written once**: transcript lines, recordings' details, change records, log-like entries. They are only ever read, and padding would be space never used.

## In memory

**The whole database is held in memory**, so every query, search and walk through the records runs in memory, and the disk is only written to.

- **The current version of every record is decoded**, as objects, in a `Map` per collection: a read is a lookup and a copy, a search a loop.
- **Old versions, and the bodies of collections that grow without end (messages, transcript lines), are kept as bytes** (`Buffer`s): read once at start, decoded when asked for. A search of the bytes (`buf.indexOf`) decodes only what matches ([Searching the bytes](#searching-the-bytes)).

Why the split, when memory isn't short: a JavaScript object takes 3–5 times its JSON, and the garbage collector walks every object on the heap. A gigabyte of JSON decoded would be 3–5 GB of objects, over Node's heap limit (4 GB here) and with pauses of a second or more while it is walked, in the middle of a spoken reply. Bytes in a `Buffer` live outside the heap: the collector doesn't walk them, and they have no size limit that matters. So a gigabyte database is a gigabyte of memory, not five, and the heap holds only what is decoded.

## Conversations and transcripts

A conversation is a record in `assistant.conversation` (its title, agent, pin, dates, counts: what the list shows), and each message a record in `assistant.message` with the conversation as its parent. A new message is one small insert, not a 345 KB rewrite; opening a conversation decodes its messages, found by the index; deleting a conversation deletes it and its messages in one change, which undo brings back. `FileCollection` and its summaries go.

A transcript is a record, and each line a record in `assistant.transcriptLine` with the transcript as its parent, history `none` and no padding (a line is said once). The transcripts' list stops being a file of its own, and its delayed write goes: a count changing is one small version.

## Search

Finding things is most of what Jarvis does: "what did Zoe say about the deadline", "that note about the boiler", "when did I last change the oil". A record is found by its id at once (the index from the headers); finding it by what it says needs more. There are three kinds of search, and each gets what it needs:

| Kind           | Example                                                          | How                                                                                     |
| -------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **By a field** | the to-dos in a list, a person by name, records since Monday     | A loop over the collection in memory. Small collections; nothing to build.              |
| **By words**   | "Zoe deadline", "boiler"                                         | The [word index](#the-word-index). Built with the database.                             |
| **By meaning** | "that thing about car insurance", said as "premium" and "policy" | [Embeddings](#search-by-meaning). Built with the database, and searched with the words. |

### Searching the bytes

Every record's JSON is in memory as UTF-8 bytes ([In memory](#in-memory)). To find "Zoe", the text is turned into bytes and found with `buffer.indexOf`, a native search that reads several GB a second with no index at all. A match is a position; the table of where each block starts (searched by halves) gives its record, and only that record is decoded.

It costs nothing to keep and is never out of step, but it is a match of bytes, not a search: case counts ("zoe" isn't "Zoe"), it knows no words ("art" is found in "start"), it finds field names and JSON's escapes too, it can't rank, and it finds only the exact spelling, while speech-to-text writes "Liza" for "Lisa". So it is for **old versions and history** ("what did that to-do say last month"), for `check` and for debugging; not what Jarvis searches with.

### The word index

**What is indexed.** Each collection says which of its fields are text to search, where the collection is declared in code: a message's text, a transcript line's text, a memory's text, a to-do's title and notes, a person's names, a text read aloud. In the [collections Jarvis keeps](#collections-jarvis-keeps), every text field. Only the current version of a record is indexed; history is searched by its bytes.

**Words.** A text is lowercased, its accents taken off (`normalize('NFKD')`), and cut into words with `Intl.Segmenter`. No stemming at first: a prefix finds "meeting" and "meetings".

**The index.** A `Map` from each word to the records that hold it and how often. Two things keep it small:

- **Short numbers.** Each record gets a small number of its own in the index, standing in for its 64-bit id, and each word's records are a `Uint32Array`, outside the heap like the bytes.
- **Few words.** The words used in a lifetime of English are a few hundred thousand, so the `Map`'s keys stay small, however many records there are.

**Kept in step.** The index is not in the file: it is built at start from the records already in memory (milliseconds today, seconds at a gigabyte), and each change updates it (the old version's words out, the new one's in). Built at every start, it can never disagree with the data. Saving it to disk is for when start-up is slow ([Later](#later)).

**Queries.**

- **All the words**: "zoe deadline" finds the records with both.
- **Prefix**: "dead*", by a search by halves in the sorted list of words.
- **Near spellings**: words within one or two letters of a word asked for ("Liza" for "Lisa"), found in the list of words, not the records, so it is cheap. Turned on for names and transcripts, where speech-to-text misspells.
- **Phrases**: "the blue car". The index finds the records with all three words; their text then confirms the words are together. No positions are stored.
- **Filters**: collection, dates, speaker, conversation, person: checked against the records' fields in memory.
- **Ranking**: BM25, the usual score of a search engine (a rare word counts more than a common one; a short text that matches beats a long one), with a boost for what is recent.

**One query, one tool.** The database gets one query, `db.search({ text, collections, filters, limit })`, returning records with the words matched. Jarvis gets one tool, `search__find`, that searches everything it may read at once (memories, conversations, transcripts, to-dos, texts, people, its collections) and returns short snippets around the matches, with where each came from, so it can open the one it wants. `memory__recall`, Scribe's `transcript__search` and the Transcripts screen's search box move onto the same index.

**Apart from the engine.** The engine knows nothing of words. It tells whoever listens that a record changed (from this version to that one); the word index is a class of its own in `db/` that listens. The [vectors](#search-by-meaning), and any index on a field, listen the same way.

### Search by meaning

Words miss what was said differently: "the car insurance" when it was "the premium on the policy". An **embedding model** turns a piece of text into a vector, a list of numbers, so that texts that mean the same are close; a search turns the question into a vector too, and takes the pieces closest to it. This is the database's main way of finding things, built with it, not after: every piece of text worth finding gets its vector when it is written.

**The model.** An embedding model served by one of Jarvis's engines (llama.cpp's `/v1/embeddings`, through the [gateway](engines.md#the-gateway-one-entry-point-by-path)), named in the config like the voice models:

```jsonc
"ai": { "embedding": { "engine": "llama", "model": "<an embedding model>" } }
```

Which model is chosen by trying them once it is built (a small one runs on the CPU, beside the chat model). The database knows only "text in, vector out" and the vector's length; nothing depends on one model.

**Pieces.** A vector is made for a piece of text, not a whole record, so a long text doesn't blur into one point. Each collection says how its records become pieces, where it is declared, beside its words:

```ts
embed: (todo) => `${todo.title}\n${todo.notes ?? ''}`; // one piece; a long text is split
```

| What                                                        | A piece is                                                                                                                           |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| A memory, a to-do, a person, a skill, a record Jarvis keeps | The record (its text fields).                                                                                                        |
| A message                                                   | The message; a long one split at paragraphs, ~400 words a piece.                                                                     |
| A transcript                                                | A window of lines, ~1 minute or a speaker's turn, overlapping the next by a line or two, so a thing said across two lines isn't cut. |
| A workspace file                                            | A heading's section, or a few paragraphs ([The workspace in search](#the-workspace-in-search)).                                      |
| A text read aloud, a conversation's title                   | The text, split like a message.                                                                                                      |

**Made when written.** A change that writes a record puts its pieces in a queue; a worker sends them to the model in batches and writes the vectors. The record's change doesn't wait for its vectors: a write stays a few milliseconds, and a piece is searchable by meaning a moment later (by its words at once).

- **Model not running**: the queue waits (and the engine is started if Jarvis manages it), and search uses the words alone and says so.
- **The first start on the vault** embeds everything already there, in the background, with its progress on the Maintenance page ("Embedded 12,340 of 20,000").
- **A new model chosen** makes every vector again, in the background. Vectors from two models can't be compared, so meanwhile a search by meaning uses the pieces the new model has done, and the words for the rest.

**Searching.** The question is made a vector (a few milliseconds), and compared with every vector in memory: all of a model's vectors are one block of memory, side by side, and the comparison is one pass over it (a dot product each). 100,000 pieces at 1,024 numbers is tens of milliseconds. No approximate index is needed until millions ([Later](#later)). Filters (collection, dates, person, conversation) are applied first, so a narrow search is faster still.

**Both at once.** Every search runs the words and the meaning together, and merges their two lists by rank (reciprocal rank fusion): a piece high in either comes up, a piece in both comes first, with a boost for what is recent. The words find what must be exact (names, numbers, "Zoe"); the vectors find what was meant. `search__find` and `memory__recall` always use both; a caller can ask for one alone.

**What it finds is a record.** A match is a piece; the result is its record (or file, and line), with the piece as the snippet, and a record matched by several pieces listed once.

#### Where the vectors are kept

In the database, unlike the word index. The word index is rebuilt in milliseconds at every start; a vector costs a call to a model, so it is kept.

- **A collection of their own**, `search.vector`: one record a piece, its parent the record (or workspace file) it was made from, history `none`, no padding (a vector is replaced, never edited).
- **Bytes, not JSON.** The vector is the block's body as raw bytes (flags bit 1), read straight into memory. Stored as int8 (each number one byte, scaled to the vector's largest), 1 KB at 1,024 numbers: a quarter of float32, with search results all but the same. As JSON it would be ~4 KB of digits, decoded on every load. The one kind of block whose body isn't JSON; `dump` prints it as base64.
- **What made it.** Each vector notes the model, the piece's place in its record (which piece, which lines), and a hash of the piece's text. A piece whose text is unchanged keeps its vector when its record changes in other fields; one whose text changed is made again.
- **Freed with its record.** A record deleted (or let go) takes its vectors with it, in the same change; undone, its pieces go back in the queue.
- **Space.** 100,000 pieces is ~100 MB, in memory and on disk, outside the heap.

### The workspace in search

The workspace's files (notes, recipes, receipts) are searched like records, by words and by meaning, so `search__find` finds "the boiler" (or "the heating") whether it was said in a conversation or written in `notes/house.md`. The files stay the truth; the database holds what search needs to find them.

- **A record per file**, in `workspace.file`: its path, size, time changed and a hash of its contents. History `none`: the file's own history is not the database's to keep.
- **A record per piece**, in `workspace.chunk`, its parent the file: a heading's section of a Markdown file, or a few paragraphs, with the text and where it starts (line). Its text is word-indexed and made a vector. The text is a copy, so a search and its snippet need no file read: the workspace is 220 KB today, and a copy costs little.
- **Kept in step.** At start, every file is compared with its record (size and time, then the hash when they differ); while the server runs, the folder is watched (`fs.watch`, recursive). A file changed, by Jarvis, on Assistant → Files, or in your own editor, has its pieces made again; a file deleted takes its records with it. A file's own history is kept by [Git](#the-workspaces-history-git), not the database.
- **Text only, at first**: `.md`, `.txt` and other text files. PDFs through the text [Files in conversations](attachments.md) already pulls out of them, and images through a vision model's description, later.
- **Opened as files.** A match says the file and line; Jarvis reads the file itself (as it does now) to see it whole.

## The workspace's history: Git

The database versions records; the workspace's files are versioned by **Git**, a repository in the workspace itself (`workspace/.git`). It is the right tool for this one job: the files are mostly text, Git keeps every version of them small (it stores changes compactly and never twice), shows what changed line by line, and is something you can use yourself (`git log notes/house.md`). It is the safety net Memory's design set aside for later ([Memory → Undo and history](memory.md#undo-and-history)), but for the workspace only: `db.json` was a poor fit for Git (one file holding everything, no who or why), the workspace's files are a good one.

- **Local only.** Never pushed, no remote. Git is a program on the machine (as on any Linux server), run by the server; the repository is made when there is none.
- **A commit for every change, with who made it.** A file saved by Jarvis (a tool) is committed at once, its author `Jarvis`, its message the action and the conversation; one saved on Assistant → Files, its author you. A file changed outside Jarvis (your editor) is committed when the folder has been quiet for 30 seconds, as "Changed outside Jarvis". Commits queue, one at a time, through the server, so two never collide.
- **Tied to the database's changes.** A change record notes the commits it made (`files: [{ path, commit }]`). So when one action changes records and files ("add milk to the shopping list and the to-do"), undo takes both back, the files by writing their version from before the change and committing that, as the database does: an undo is itself a commit, and nothing is lost.
- **History on screen.** Assistant → Files gets a file's history (its commits, newest first, who and when), each version to see, compare with the current one, and restore. Jarvis gets the same through its file tools: what changed, and going back.
- **What isn't kept.** Git keeps every version for ever, and can't let one go without rewriting its history, so large files that change are left out: files over 5 MB (`.gitignore`, written by the server) are not versioned. Text, and small images and PDFs (a receipt, a recipe's photo), are.
- **Out of sight.** `.git` is hidden from Assistant → Files, the folder watcher and search.
- **Backed up** with the workspace, so the zips hold its history.

Why not the database's own versions: the files' history would be a copy of every version of every file inside `db.vault`, Git's work done again and less well (no line diffs, no compact storage), and the files would no longer be plain files you can use with anything. The database already notes which commit a change made, which is all undo needs.

## Collections Jarvis keeps

Some records belong to no app: "keep track of my car's oil changes", "log what I spend on coffee", "my blood pressure each morning". Today there is nowhere for them but a note in the workspace, which Jarvis can't sort, sum or filter. So Jarvis can make collections of its own, in the vault, through a **Records** tool (a provider in [Tools](tools.md)):

| Tool                              | Does                                                                                                                                           | Effect      |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `records__collections`            | Lists the collections it keeps, with their fields and counts.                                                                                  | read        |
| `records__create_collection`      | Makes one: a name, what it is for, and its fields (text, number, yes/no, date, one of a list, a list of text).                                 | write       |
| `records__add`, `records__change` | Adds or changes records, checked against the fields.                                                                                           | write       |
| `records__find`                   | Records matching some fields (equal, contains, before or after, more or less than), sorted, a page at a time; with sums and counts by a field. | read        |
| `records__delete`                 | Deletes records (a version, so undone like any change).                                                                                        | destructive |
| `records__change_collection`      | Adds, renames or drops a field, renames the collection.                                                                                        | destructive |

- **Their own namespace.** Jarvis's collections are named `user.<name>`; the tool can't see or touch any other (auth, sessions, settings, the apps' collections). The apps' data goes through the apps' own tools, with their own rules.
- **Fields, not free JSON.** A collection has its fields, stored in the catalog as a schema ([Schemas](#the-collections-jarvis-keeps)); a record is checked against them like any other. So "oil changes" stays a table, not a pile of differently shaped notes.
- **Versioned for ever**, every change with who and the conversation: anything Jarvis did can be undone.
- **A screen later**: a table per collection, to read, sort and edit. Until then you ask Jarvis.
- **An app when it earns one.** When a collection matters enough to want its own screen and rules (contacts, say), it becomes an app, with its schema in `types/`, and its records move over.

**Contacts are an app, not one of these.** They have a fixed shape that other apps rely on (a notification to a person, a meeting's speakers, "call Zoe"), and AI → People already holds the people Jarvis knows by voice: contacts are those people with phone numbers, emails, birthdays and notes, one record each, versioned for ever. Its own design, on this database.

### Is that stretching it?

No. For one user and one process it holds up at a scale Jarvis will take years to reach, and the shape is a proven one: Bitcask (the store behind Riak) is the same idea (append, an index of every key in memory, a merge that drops dead space), and Redis keeps all its data in memory with a log on disk.

**How big it gets.** Today, every record Jarvis has is ~2 MB. Transcripts are the fastest-growing: a day of talk is roughly 50,000 words, ~300 KB as lines, so ~100 MB a year; conversations perhaps as much again; history adds a share. A gigabyte is years away. At a gigabyte:

|            | At 1 GB                                                                                                                                                               |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Memory     | ~1 GB of bytes, plus the current small records decoded (a few hundred MB at most).                                                                                    |
| Start      | Reading the file: 1–2 seconds from an SSD. The headers: tens of ms. Decoding the current small records: a few seconds; messages and lines are decoded when asked for. |
| A query    | A loop over a `Map`: a million records in tens of ms. A text search over the bytes: a GB in under a second.                                                           |
| A change   | One small write and a sync: a few ms, however large the file.                                                                                                         |
| Compaction | Rewrites the file: seconds, while writes wait. Done at start or at night.                                                                                             |
| Backup     | A snapshot of the file each day, zipped.                                                                                                                              |

**Where it stops, and what then:**

- **One writer.** Only the server writes (`server.lock` makes sure). The `db` command refuses while it runs, except `dump` and `check`, which only read.
- **No query planner.** A query is code over a `Map`, and a search goes through the [word index](#the-word-index). A lookup by a field that gets slow gets a `Map` of its own, built at start and kept in step like the word index ([Later](#later)); in memory that is cheap.
- **Not for bytes.** Audio and images stay files; the database holds their details.
- **One file to lose.** Every block has its checksum, so damage stays with the records it touched, and `check` skips to the next block by its magic; backups take a clean copy daily.
- **Beyond many GB**, start-up reading the whole file becomes the slow part. The fix then is loading the bodies of old versions only when asked for, which the format already allows (the header says where each one is).

## Compaction

Empty blocks are reused, but the file never shrinks. Compaction writes the blocks still in use (current and old versions, and the change records), in order, to `db.vault.compact`, syncs it, and renames it over `db.vault` (atomic). It runs at start, before the server takes requests, when over a third of the file is empty and the file is over 1 MB; and on demand, from the Maintenance page and the command line. Writes wait while it runs. A crash during it leaves `db.vault` as it was; a leftover `db.vault.compact` is deleted at the next start.

## Backups

A backup can no longer zip the file as it is: a write could be under way. Instead it asks the database for a **snapshot**: a compaction written to the backup's folder, in the write queue, so it is one consistent moment. `db.vault` and `db.vault.compact` join `exclude`; the snapshot goes in the zip as `db.vault`. `manifest.json`'s `dbVersion` is the catalog's `version`.

## Reading and fixing it by hand

The file is text, but its lengths and offsets mean a hand edit breaks it. So:

- `npm run db -- dump [collection] [--history]` prints the current records as JSON (`{ "auth.user": [...], ... }`), as `db.json` looked; with `--history`, every version and change.
- `npm run db -- load <file.json>` builds a new `db.vault` from such a file (the server stopped), checked by the schemas.
- `npm run db -- check` reads every block, checks every record against its collection's schema copy, and reports damaged ones, unfinished changes, and the space that is empty or history, by collection.

Fixing by hand is: dump, edit, load.

## Moving to the vault

At start, when there is no `db.vault`:

1. Read `db.json`, `conversations/`, `readings/` and `transcripts/` as today (through their schemas, so a damaged file stops the move and nothing is changed).
2. Write everything to `db.vault.new` as one change by `system` (a memory's history array becomes its versions), sync, rename to `db.vault`.
3. Rename `db.json` to `db.json.migrated`, and the folders likewise (as `engines.jsonc.migrated` was). Nothing is deleted.

A failure at any step leaves the old files in use, and the server stops with the reason.

## What changes from Vault DB

Kept: blocks with padding, the free list with best fit, the index built from the headers at start, collections in a catalog record, the rename-over commit for a rewrite, the load-time checks.

| Vault DB                                 | In Jarvis                                                                           | Why                                                                            |
| ---------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Update in place when it fits             | Never in place: a new version, the one before kept or freed                         | A crash mid-overwrite loses the record; and the one before is the undo.        |
| One version of a record                  | Versions, kept by a rule per collection                                             | Undo, redo and history for every app.                                          |
| No transactions                          | Changes: several records whole, with who, when and why                              | Undo takes back what one action did.                                           |
| No checksum                              | CRC-32 in the header                                                                | Finds a half-written header or record (review item 7).                         |
| 128-byte JSON header                     | 48-byte binary header, with the parent, change, checksum and a magic                | Smaller, nothing to parse at start, the state is one byte at a known place.    |
| Padding per engine, per insert           | A default in the config, per collection, per write                                  | Records written once take none.                                                |
| Headers at start, bodies by LRU          | The whole file in memory, current records decoded                                   | Every search in memory; memory isn't short.                                    |
| TypedJson (dates, binary, regex, bigint) | The zod schemas' `encode`/`decode`                                                  | Jarvis's types already do it, and are checked.                                 |
| Binary blocks                            | Only for vectors                                                                    | Recordings and images stay in files; a vector is small and searched in memory. |
| Ids made by the engine, per collection   | Jarvis's ids, unique in the file                                                    | One id scheme, no reserved range below 10000.                                  |
| `_id` and `_rev` written into the record | `_id` stays in the record (Jarvis's types have it); the version stays in the header | The types don't change.                                                        |
| First, worst and best fit                | Best fit only                                                                       | The one that's used.                                                           |
| Memory storage                           | A test storage that can fail mid-write                                              | To test the crash rules.                                                       |
| The LRU cache                            | Gone                                                                                | Everything is in memory.                                                       |

And the review's open items are fixed on the way: a block's size is checked against the file at load (9), the update's rollback (2), the caller's object never changed (3), padding on a moved record (1), the dead `isCompacting` (10), the revision only from an option (13).

## Order of work

1. **The engine**, `db/vault/`: format, load, versions, changes, history rules and padding from the config, letting go, compaction, the CRC, with tests that crash it mid-write (the failing storage) and check what loads.
2. **`db.json`'s data into the vault**, and `files/` renamed `workspace/`: collections declared with their schemas, versions and migrations, the queries rewritten on it with the same signatures, who made a change passed from the routes and the tool loop, the move from `db.json`, the `db` command. `tests/db.test.ts` passes unchanged.
3. **Backups** take a snapshot.
4. **Conversations, readings and transcripts** into the vault: messages and lines as records, the move from their folders.
5. **Search**: the word index and the vectors together (the embedding model in the config, the queue, pieces per collection, the first embedding of everything), `db.search`, the `search__find` tool, the workspace's files in it (records per file and piece, kept in step with the folder); `memory__recall` and `transcript__search` moved onto it.
6. **Memories on versions**: their history array becomes versions.
7. **Undo**: its own design (the screens, the bubble, a tool), on the changes.
8. **Collections Jarvis keeps**: the Records tool (its collections searched like the rest).
9. **Contacts**: its own design, on People.
10. **The workspace's history**: Git in `workspace/`, commits by who changed the file, the change records noting them, and history on Assistant → Files.

Each step is its own release; after step 2, Jarvis runs on the vault.

## Open questions

1. **How far undo reaches.** Who can be undone: you, Jarvis, and the server (`system`)? An example of why it matters: at 3:00 you say "remind me at 3:10 to call Zoe" (a change by Jarvis). At 3:05 you mark "Buy milk" done (yours). At 3:10 the reminder fires: the server marks it done and sends the notification (a change by `system`). At 3:11 you say "undo", meaning the milk. If the server's changes can be undone, the last change is the reminder firing, so "undo" puts it back to waiting and it fires again. **Proposed:** "undo" takes back the latest change by you or Jarvis and skips the server's; the server's changes stay in the history, and a record can still be put back to a version from before one, by hand. Collections with history `none` (sessions, keys) are never undone.
2. **History rules.** Which collections keep what, as the defaults in the config: in particular to-dos and schedules, 90 days or for ever?

Decided since: the header is binary, 48 bytes; padding is a default in the config, per collection and per write, 0 for records written once; history rules are in the config, per collection; the whole database is in memory; `files/` becomes `workspace/`; search is a word index built at start and kept in step, and vectors from an embedding model kept in the database, both from the first release and used together.

## Later

- A **workspace of its own** (`apps/vault-db`), or back into the Vault DB project, once it has settled here.
- **Indexes on a field** (to-dos by list, records by date), if a scan in memory ever shows up as slow. The parent in the header covers the one case needed now.
- **An approximate vector index** (HNSW) if the pieces reach millions and one pass over them gets slow.
- **A reranker**: a small model that reorders the top matches by reading them with the question, if the merged list isn't sharp enough.
- **PDFs and images in the workspace** in search: their text, and a vision model's description.
- **The word index saved to disk**, with the change it was saved at, if building it at start gets slow; the changes after it are applied at start.
- **Stemming**, if prefixes and near spellings miss too much.
- **Unique fields** (`unique: ['email']`), kept with a `Map`, when a collection needs one (contacts).
- **Loading old versions when asked for**, if start-up reading the whole file gets slow (many GB).
- **Free list by size**, instead of a scan, if the number of empty blocks grows large (review item 14).
