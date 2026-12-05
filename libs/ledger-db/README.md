# Ledger DB

**One file, written a change at a time, every version kept.** Ledger DB is an embedded document database for Node: an append-only log on disk, an index in memory, and MongoDB's calls on top. Every write is part of a change that is done whole or not at all, every change can be undone, and every earlier version of a record can be read back. Its one dependency is [zod](https://zod.dev), as a peer.

```ts
import { z } from 'zod';
import { defineCollection, LedgerDB } from '@jarvis/ledger-db';

const tasks = defineCollection({ name: 'app.task', schema: z.object({ _id: z.number(), title: z.string(), done: z.boolean() }) });
const db = await LedgerDB.open({ storage: 'data/app.ledger', collections: [tasks] });

const id = await db.collection(tasks).insertOne({ title: 'Buy milk', done: false });
await db.as({ by: 'owner' }).collection(tasks).updateOne(id, { done: true }); // a change, with who made it

const [latest] = await db.listChanges({ limit: 1 });
await db.undo(latest.id); // the task is not done again: a new version, written by a new change
console.log(await db.collection(tasks).history(id)); // versions 1, 2 and 3, each with its change and time
```

## Contents

- [Why it is built this way](#why-it-is-built-this-way)
- [The file](#the-file): [blocks](#blocks), [the header](#the-header), [what the order says](#what-the-order-says), [reading it](#reading-it), [values JSON can't hold](#values-json-cant-hold)
- [Collections](#collections): [the two system collections](#the-two-system-collections), [schemas](#schemas), [changing a schema](#changing-a-schema), [parents](#parents)
- [Changes](#changes): [writing](#writing), [undo and redo](#undo-and-redo), [history rules](#history-rules), [purge](#purge)
- [Crashes and damage](#crashes-and-damage)
- [Memory](#memory)
- [Compaction and snapshots](#compaction-and-snapshots)
- [Dump, load and check](#dump-load-and-check)
- [The calls](#the-calls)
- [The package](#the-package)
- [Not built yet](#not-built-yet)
- [Known problems](#known-problems)

## Why it is built this way

**An append-only log.** The file is a row of blocks, one for each version of a record. A change adds its blocks at the end, and that is the only place the file is ever written. Nothing is written over: the record as it is now is its last version in the file, and a version is old when a later one of the same record follows it. Space is taken back only by [compaction](#compaction-and-snapshots), which rewrites the file without what is no longer wanted. (Bitcask, the store behind Riak, has the same shape.)

Reusing the space of freed blocks in place (a free list, padding so the next version might fit, a "used" flag in each header) was considered and left out. Once a version never replaces the one before it, and the index is in memory, reusing holes saves only disk space between compactions. It costs the hard parts: writes in the middle of the file, a flag to flip in every header, several syncs a change, and a crash that can leave a half-written block anywhere. With a log, a crash can only damage the end.

**One file, not one per collection.** A change often spans collections: a list deleted with its tasks. In one log that is one write and one sync, whole or not at all. Across several files it needs a journal to tie them together, a sync per file, and a start that checks each file against the others, and a backup becomes a set of files that must be taken at one moment. What a file per collection would give, a compaction that doesn't rewrite data that never changes, is given instead by cutting the one log into [segments](#not-built-yet).

**The file describes itself.** The collections, their rules and their schemas (as JSON Schema) are records in the file. Moved anywhere, it can be opened, read, dumped and compacted with nothing but this package, whether or not the code that wrote it is there.

**Readable.** Each block is a JSON header line followed by its body, and a JSON body is a line of its own. `less`, `grep` and `jq` read the file as it is. `dump` prints it as plain JSON, and `load` builds a file from that JSON again.

**Built for large data sets.** Opening reads the headers and jumps over the bodies, so it costs the number of versions, not the size of the file. A body is read when it is asked for, and a body can be raw bytes as well as JSON.

**Plain and small.** A few thousand lines, meant to be read in a sitting. Node's built-ins and zod, nothing else.

## The file

### Blocks

The file starts with one line naming the format, its version, and its **base time** (seconds since 1970, when the file was made). Every block after it is **a header line, then the body, then a newline**. This is a real file with a list, a task in it, and the task marked done:

```text
{"format":"ledger-db","version":2,"base":1796378400,"k":"d893e499"}
{"c":0,"i":2,"n":268,"b":"6beba7fe","k":"b5ef172f"}
{"name":"app.list","kind":"code","history":"forever","load":"start","parent":null,"version":1,"schema":{…}}
{"c":0,"i":3,"n":377,"b":"88268760","k":"31eeebcf"}
{"name":"app.task","kind":"code","history":"forever","load":"start","parent":{"field":"listId","collection":"app.list"},"version":1,"schema":{…}}
{"c":1,"i":101,"a":0,"n":76,"b":"fd2d0dc2","k":"422be43c"}
{"records":[{"c":0,"i":2,"v":1},{"c":0,"i":3,"v":1}],"meta":{"by":"system"}}
{"c":2,"i":1,"n":20,"b":"061adbd8","k":"4ffb54c8"}
{"name":"Groceries"}
{"c":3,"i":2,"p":1,"n":44,"b":"913fdb63","k":"c881e13f"}
{"listId":1,"title":"Buy milk","done":false}
{"c":1,"i":102,"a":0,"n":75,"b":"c1bfc2b3","k":"7eab75e0"}
{"records":[{"c":2,"i":1,"v":1},{"c":3,"i":2,"v":1}],"meta":{"by":"owner"}}
{"c":3,"i":2,"v":2,"p":1,"n":43,"b":"10520df8","k":"d03293c3"}
{"listId":1,"title":"Buy milk","done":true}
{"c":1,"i":103,"a":0,"n":55,"b":"312b4223","k":"e509ebbf"}
{"records":[{"c":3,"i":2,"v":2}],"meta":{"by":"owner"}}
```

The two collections are described first (collection 0), with the change that made them (collection 1). Then the list and the task are written in one change, and the task's second version in another. **A change record is a block like any other**: its header, then a body naming the versions it wrote.

A body is the record as its collection's schema encoded it, as [typed JSON](#values-json-cant-hold), **without its `_id`** (the header's `i` carries it, so it isn't written twice). A body of bytes has `"t":"bytes"` in its header, and its bytes as they are, not base64. A deleted record's version has no body: `n` is 0, and the newline follows the header.

### The header

The header is kept **as small as it can be**, since a million records means a million headers. Its keys are one letter, a field with its usual value is left out, and what the file's order already says isn't written at all.

| Key | Meaning                                                                                         | Written                                                   |
| --- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `c` | The collection's number: 0 the collections, 1 the changes, 2 and up the data.                   | Always                                                    |
| `i` | The record's id: the document's `_id`. A collection's id is its number; a change's, its own id. | Always                                                    |
| `v` | The version: 1 when the record is made, one more on each change.                                | Left out when 1                                           |
| `p` | The parent's id ([Parents](#parents)).                                                          | When the collection has a parent and the record names one |
| `t` | The body's type: `"bytes"`. Room for more.                                                      | Left out for typed JSON                                   |
| `a` | When the change was made: seconds since the file's base time.                                   | On a change record only                                   |
| `x` | This change purged records ([Purge](#purge)).                                                   | On a purge's change record only                           |
| `d` | Reserved for drafts ([Not built yet](#not-built-yet)).                                          | Not yet                                                   |
| `m` | Reserved for fields of the caller's kept in the index ([Not built yet](#not-built-yet)).        | Not yet                                                   |
| `n` | The body's length in bytes, not counting the newline after it.                                  | Always                                                    |
| `b` | The body's CRC-32 (`zlib.crc32`), 8 hex digits.                                                 | Always                                                    |
| `k` | The header's own CRC-32, of every byte of the line before `,"k"`, so it covers `n` and `b` too. | Always, last                                              |

A header is written once and never changed. A flag (`x`) is set only on a new block, never by going back to an old one.

### What the order says

**The file's order means something, and nothing ever changes it.** A change appends; compaction, `load` and a snapshot all keep blocks in the order they were written. Three things are read from the order rather than written in every header:

- **A block's change: the next change record after it.** A change's blocks are always written together, directly before its change record, so the change is the first block of collection 1 that follows. The change record also names its versions in its body, which is used when the order can't be trusted (a damaged block among them).
- **A body's schema version: the one in force at its place.** A collection's schema changes by a new version of its record in collection 0, written before the records migrated to it. A body after schema 2's record and before schema 3's was written with schema 2.
- **A block's time: its change's `a`.**

The index works all three out once, as the headers are read at open.

### Reading it

- **Opening reads headers only.** It reads a header line, checks its CRC, parses it, and jumps `n + 1` bytes to the next. No body is read, except the records [held in memory](#memory), the last change in the file (to find its damage), and a purge's change record. A gigabyte of bytes is a few thousand headers.
- **Two CRCs, for two reasons.** The header's own (`k`) is checked before `n` is trusted: a damaged length would send the reader into the middle of a body, and everything after it would be read wrong. The body's (`b`) is checked whenever the body is read.
- **What opening needs is in the header or in the order**, never only in a body. A new field that opening must know goes in the header.
- **JSON bodies read as lines.** JSON never holds a raw newline (it writes one in a string as `\n`), so each JSON record is a line under its header, and `grep -B1` finds a record with its header.
- **Past a damaged header.** A header whose CRC fails can't give its length, and a newline can't be trusted either, since a body of bytes may hold any byte. So the reader looks forward for the next line starting `{"c":` whose header CRC matches and whose next `n` bytes match its `b`. Two CRCs agreeing by chance is not a thing to plan for. The tests damage a header at every byte and check what is found after it.
- **Room to grow.** A new key is left out until it is used. A key an older reader must not ignore raises the format's version in the first line, and a reader refuses a version newer than it knows.

### Values JSON can't hold

A record can hold more than JSON can: without a schema to convert it, a `Date` would come back a string, and a `bigint` couldn't be written at all. So **every JSON body is typed JSON**: plain JSON, with each value JSON can't hold written as an object of one tagged field, as MongoDB's Extended JSON does.

| Value                                                           | Written as                                                                 |
| --------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `Date`                                                          | `{"$date":"2026-12-04T14:03:11.000Z"}` (an invalid date: `{"$date":null}`) |
| `bigint`                                                        | `{"$bigint":"123456789012345678901234567890"}`                             |
| `Uint8Array` (or `Buffer`) inside a record                      | `{"$bytes":"<base64>"}`                                                    |
| `RegExp`                                                        | `{"$regex":["^buy","i"]}`                                                  |
| `Map`                                                           | `{"$map":[[key, value], ...]}`, keys of any kind                           |
| `Set`                                                           | `{"$set":[value, ...]}`                                                    |
| `NaN`, `Infinity`, `-Infinity`, `-0`                            | `{"$number":"NaN"}`, and so on                                             |
| `undefined` in an array                                         | `{"$undefined":true}`                                                      |
| An object of the caller's that looks like a tag (`{"$date":…}`) | `{"$literal":{...}}`, so it comes back as it was                           |

- **Nothing is lost, or nothing is written.** A value that can't be carried is refused with its field's path, never changed on the way: a function, a symbol, an object that refers to itself, an instance of the caller's own class (its prototype would be lost). A field set to `undefined` is left out, as JSON does.
- **For every collection.** A schema's `encode` runs first (a zod codec may turn a `Date` into a string); whatever is left that JSON can't hold is tagged. So a record round-trips whatever kind of collection it is in.
- **Still JSON.** The tags are ordinary JSON, so the file reads with `jq` and `dump` prints them as they are. `toTyped` and `fromTyped` are exported for a caller that wants the same encoding.

## Collections

### The two system collections

Two collections have fixed numbers, so the file can be read before anything else is known:

| Number | Collection          | A record is                                 |
| ------ | ------------------- | ------------------------------------------- |
| 0      | `system.collection` | A collection, its id its number (2 and up). |
| 1      | `system.change`     | A change ([Changes](#changes)).             |

A collection's record holds what the file needs to know about it:

```json
{
    "name": "app.task",
    "kind": "code",
    "history": "forever",
    "load": "start",
    "parent": { "field": "listId", "collection": "app.list" },
    "version": 1,
    "schema": { "type": "object", "properties": { "...": "JSON Schema" } }
}
```

- **`kind`**: where its schema comes from ([Schemas](#schemas)). **`history`**: `forever`, `none` or `{ days }` ([History rules](#history-rules)); **`keptBy`** when it has one. **`load`**: `start` or `demand` ([Memory](#memory)). **`parent`** ([Parents](#parents)). **`version`**: its schema's version, 0 with none. **`schema`**: its schema as JSON Schema, `null` with none. A collection kept in the file also has its **`migrations`**, as data.
- **A collection's records are versioned like any other's.** Renaming a collection, changing its rule or its schema is a new version of its record, so **a schema's history is the record's history**, and the number its blocks carry never changes.
- **The code declares; the file follows.** At open, each collection the code declares is compared with its record. A new collection, or one whose rule, load, parent, version or schema changed, gets a new version of its record, all in one change whose meta is the `systemMeta` option.
- **A name starting `system.` is the package's.**

### Schemas

**A collection with a schema lets no record in or out without passing it; a collection with none takes anything**, as MongoDB does. There are three kinds:

| Kind   | Its schema                                                                            | Checked                                | For                                                               |
| ------ | ------------------------------------------------------------------------------------- | -------------------------------------- | ----------------------------------------------------------------- |
| `code` | A zod schema (or codec) in the code's declaration                                     | On write and on read, with migrations  | The app's own collections                                         |
| `file` | JSON Schema in its record in collection 0, made into zod at open (`z.fromJSONSchema`) | The same, migrations as data           | Collections made while running, whose shape is chosen at run time |
| `none` | None                                                                                  | Not at all: any plain object, or bytes | Loose data; anything not worth a shape yet                        |

A collection of bytes is typed `collection<Uint8Array>(name)`: every write takes a `Uint8Array`, and `upsert` of bytes, which have no `_id`, always adds one. The `T` of `collection<T>(name)` isn't checked: a collection made at run time has no type to check it by.

```ts
const lists = defineCollection({ name: 'app.list', schema: ListSchema });
const tasks = defineCollection({
    name: 'app.task',
    schema: TaskSchema, // the record's only definition; written into collection 0 as JSON Schema
    version: 1, // the schema's version (1 when left out)
    migrations: {}, // { 2: (json) => json' }: the stored JSON of version 1 carried to version 2
    history: 'forever', // or 'none', or { days: 90 }
    load: 'start', // or 'demand': only the index in memory, bodies read when asked for
    parent: { field: 'listId', collection: 'app.list' },
    strict: false // true: a record that can't be read stops the open, rather than being left out
});
const db = await LedgerDB.open({ storage: 'data/app.ledger', collections: [lists, tasks] });

const handle = db.collection(tasks); // Collection<Task>, typed by the schema
const loose = db.collection('scratch'); // no schema: made by its first write
await loose.insertOne({ text: 'anything', at: new Date() }); // the Date comes back a Date
await db.createCollection('contacts', { schema: ContactSchema }); // kind 'file': zod or JSON Schema, kept in the file
```

- **On write: `encode`.** zod checks the record and converts it for the file (a codec turns a `Date` into an ISO string). zod's `encode` takes the schema's output type, so a write must be the whole record: defaults fill in on read, not on write. A record that fails throws, and nothing is written, in memory or on disk; in a change of several records, one that fails stops them all. The stored JSON is decoded again at once, so what is held in memory is exactly what the next open will read.
- **On read: `decode`.** zod checks again and converts back, so a read always returns the schema's type, never raw JSON.
- **With no schema** a record is stored and returned as given, values JSON can't hold included. A value that can't be carried is refused.
- **A record that fails on read** was written by a bug, damaged on disk, or no longer fits a schema tightened without a new version: it is logged, left out, listed in `damage()`, and never written over (`insertOne`, `upsert`, `replaceOne` and `updateOne` refuse it with `damaged`; `deleteOne` takes it, on purpose). `check` lists it. Only a `strict` collection stops the open for it. Any other failure of a read (the file closed, the disk failing) is thrown, never taken for "not there".
- **A schema without `_id`** still gives every document its `_id`: it is the header's, put back after decoding.
- **zod is a peer dependency**, so the app and the package share one zod, and a schema made in the app is the one the package checks with.
- **A file opened without its code** (no declarations) still works: a `code` collection's records come back as their stored JSON, and a `file` collection's are checked by their JSON Schema.

### Changing a schema

A record written years ago must still be read.

- **A change of shape raises the collection's `version` and adds a migration**: a plain function on the stored JSON, from one version to the next: `migrations: { 2: (task) => ({ ...task, due: task.dueAt ?? null }) }`. Adding a field with a `.default()` needs no migration, since the default fills it on read; raise the version anyway, so the JSON Schema in the file matches.
- **The current records are migrated at open**: each becomes a new version at the new schema version, in the same change as the collection's new record, so the schema and the records move together and the migration is in the history.
- **The collection's record is written again only when its declaration changed**, compared without the schema's `default`s: a default worked out at start (`.default(() => Date.now())`) is a different value at each open, and would otherwise write a record every time.
- **Old versions are migrated when read**, never rewritten: the order says which schema a body was written with, and the migrations from there to now run on its JSON before today's schema decodes it. So history always reads as today's type, and every migration is kept for as long as a version written before it is.
- **A schema newer than the code** (the file at version 3, the code knowing 2: an older release started on newer data) stops the open before anything is written, naming the collection. Otherwise the older schema would drop the fields it doesn't know on the next write.
- **`info`**: a collection's record may carry the caller's own words about it (a description, notes per field), a plain object given to `createCollection` or `updateCollection` (`null` removes it), kept as typed JSON, listed by `listCollections` and `collectionHistory`, and never read by the package. Changed alone, it is a new version of the collection's record only: its schema version unchanged, no document written, undone like any change.
- **A collection kept in the file** changes by `updateCollection(name, { schema, migrate })`, its migration given as data (`{ rename: [from, to] }`, `{ add: { field, value } }`, `{ drop: field }`) and kept in its record, so it is read and carried forward from the file alone. The current records are carried over in the same change and checked by the new schema; one that doesn't fit refuses the change. A schema removed (`schema: null`) keeps its migrations, and one set again goes on from the highest version used, so the versions written under the first are still carried forward.

### Parents

**A parent is an owner whose children are many, keep growing, are read by their owner, and are too many or too large to live inside its document**: a conversation and its messages, a transcript and its lines, a thread and its emails, a document and its pieces for search, a large binary and its chunks.

A collection declares it: `parent: { field: 'conversationId', collection: 'app.conversation' }`. The field stays in the document; on write its value is copied into the header as `p`. That gives:

- **Children found without reading anything.** Children like these usually [load on demand](#memory), so their bodies stay on disk. With the parent in the header, the index knows a conversation's 500 messages, and opening it reads those 500 bodies and no others (`children(parentId)`). Without `p`, finding them would mean reading every message ever written. MongoDB would use an index on `conversationId`; `p` is that index, built in, for this one case.
- **No orphans.** A record whose parent isn't there is refused (`parent`).
- **Cascades.** `deleteOne` and `purge` on a parent take its children with them in the same change, and undo brings them back together. A change that would remove a parent and leave its children is refused (`children`).

A small collection held in memory doesn't need a parent to be found (a filter on a field is a loop in memory); it declares one only for the orphan and cascade rules.

**A parent rule added later**, or changed, to a collection that has records (in its declaration, or by `updateCollection`): the records already there are written again in the same change, so their headers name their parent. One that names a parent that isn't there refuses the change (`parent`).

## Changes

### Writing

**Every write is part of a change**, and a change is **one write at the end of the file, and one sync**:

1. **Every record is checked first**: encoded by its schema, its parent checked. One that fails throws and changes nothing.
2. **The change's blocks are written together, at the end**: each new version, then the change record last. Then `fdatasync`.
3. **Memory is updated, and the call resolves.** Now the change has happened.

**The change record is what makes the change real**: it is written last and names every version in the change. Its id is its header's `i`, its time its header's `a`, and its body:

```json
{
    "records": [{ "c": 3, "i": 2, "v": 2 }],
    "meta": { "by": "owner", "action": "task.complete" },
    "undoes": 102
}
```

- **`records`**: each version the change wrote, by collection, id and version. The version before it is always one less (none, for version 1).
- **`meta`**: the caller's, any plain object, written as typed JSON and never read by the package. **Optional**: a project that doesn't care writes none. Who made a change and why, in whatever shape the project wants; `listChanges` and `latestUndoable` take a test of it.
- **`undoes`** only on an undo; **`purged`** only on a purge; **`recovered`** only on a change made by compaction for blocks whose change record was damaged.

Writes take their meta from where they are called: `db.as(meta)` gives the same database with every write through it carrying `meta`, and `db.change(meta, async (tx) => …)` makes several writes one change. **Writes queue**: one change at a time, in the order they were called. A change's callback runs inside the queue, so it reads (seeing its own writes), changes and writes with nothing in between. Every write in it is awaited: one left running when the callback returns refuses the whole change, and nothing is written. Its `tx.collection(…)` handles work only inside the callback. A write through `db` itself from inside a change (or from a change listener) would wait for that change to end, so it is refused (`invalid`) rather than left to hang. A write that changes nothing writes nothing: unchanged means the same bytes, compared, not only the same length and checksum. A change's meta is kept as it was written; changing the object after, or the one a read gives, changes nothing kept.

### Undo and redo

- **Undo** writes, for each record in the change, its version from before it, as a new version, in a new change that `undoes` the first. The old version is found by the index and read from the file. Nothing is rewritten and nothing is lost by undoing: the undo is itself a change, and **redo is undoing the undo**.
- **A delete is a version too** (one with no body), so a delete is undone like any change. A record whose latest version is a delete is gone from every query but its history, where its value is `null`.
- **Undo is refused when a record has changed since** (`conflict`), naming the change that changed it, rather than undoing over a later change. It is refused for a purge, for a change to the record of a collection the code declares, and for a change of schema (`not-undoable`). A schema migration since isn't a change of the record's: undo looks past it, and writes the version from before carried to today's shape. `latestUndoable` skips a declared collection's schema change.
- **Collections made, renamed and dropped are undone too**, with two rules: making a collection is undone only while it holds no records but those the same change wrote (`not-undoable`, naming it), and a drop or a rename is undone only while its old name is free (`exists`). A change of `info` alone is undone like any.
- **Records in a collection with history `none` are skipped**: they have no version to go back to, and they never block the undo. A change of nothing but such records can't be undone.
- **`latestUndoable(test?)`** finds the latest change still in effect whose meta passes `test`: it skips undos (so "undo" twice goes two changes back), and counts a redo as the change it brought back. A rule such as "the server's own changes are never undone" is the caller's, in one line: `latestUndoable((meta) => meta?.by !== 'system')`.
- **Going back to a version** of one record is `revert(id, v)`: that version written again as the newest.
- **A parent that is gone** (deleted or purged) isn't brought back by going back in a child's history: when an undo or a revert writes a version whose parent is gone, and the same change doesn't bring it back, the child keeps the parent it has now.

### History rules

Each collection has a **history rule**, set by its declaration and kept in its record, so a compaction run with nothing but the package keeps the right versions:

| Rule        | Old versions                                                              | For                                                                               |
| ----------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `'forever'` | All kept (the default).                                                   | Anything a user would want to see, or take back.                                  |
| `'none'`    | Not kept: gone from memory at once, from the file at the next compaction. | Sessions, keys, logs written once; data that is rewritten often and never undone. |
| `{ days }`  | Those replaced within the last `days`; each record's newest always.       | What grows fast and matters less with age: a workspace's file versions.           |

**The rule is the collection's; the age is the version's**: every version has its change's time in the index, so a rule by age is a look at the index, and costs no body read.

- **`{ days }`** (built 2026-12-05): a compaction lets go of a version replaced more than `days` ago (the version after it is older than that), so the record as it was any time within the days is still there; its newest is always kept. A record whose newest version is a delete older than the days is let go whole. A version whose change can't be named has no time, and is kept. An undo that needs a version let go is refused (`not-undoable`). `stats().wanted` counts what it will let go.
- **A declared collection's days can be set at run time**: declared with `{ days }`, `updateCollection(name, { history: { days } })` sets other days (and nothing else of it), and the file's days stand at the next open, over the declaration's. Not undone, like any change to a declared collection.
- **`keptBy: { collection, field }`**: a collection whose records are kept only while a version of another collection names them by that field (a file's content, kept while a version of the file points to it). A compaction drops the rest (after letting go by age, and after a purge), reading the bodies of the versions it keeps of that collection; if one can't be read, it drops none. Kept in the collection's record, like its rule.

### Purge

Deleting keeps every version; that is what makes undo work. **Purging forgets for real**: the record and all its versions removed from the file, for what must not be kept (a password pasted in the wrong place).

- **A change of its own**, never part of another: its change record has `x` in its header and `purged: [{ c, i }]` in its body, and no other blocks, so the history shows that something was purged, when and by whom, with no content.
- **Gone at once** from every query, its history, `children` and undo; an earlier change that touched it can't be undone, and the purge itself can't be undone.
- **Gone from the file** by a compaction that runs before the purge resolves. A crash in between is finished at the next open: `x` tells the reader to read that change's body and compact.
- **Children go with it**, in the same purge, deleted ones too: a child belongs to the parent its last version with a parent names. One moved to another parent belongs to that one, its versions from before the move too, so purging the old parent leaves it; purge the child itself to forget them. `purgeCollection(name)` purges a collection and every version of every document in it.
- **Not from backups already made**: a snapshot taken before still holds it.

## Crashes and damage

At open every header is read in order and each version is placed in its change. Then:

- **A change whose record is there** happened, with every version whose header is whole.
- **Blocks at the end with no change record after them, or a last block cut short** are a change that never finished: a crash during the write, which leaves a change's start but never its change record (written last). The file is cut back to the end of the last whole change, and **the bytes cut are kept first** in `<file>.cut-<time>` beside it, synced, logged as an error and listed by `damage()`: nothing is ever thrown away. Since changes are written one at a time, an unfinished one can only be the last. The tests cut a change at every byte and check what opens.
- **Damage with a whole change record after it** is not a crash but damage (a bad sector, a hand edit), and **nothing is cut**: the file is only ever cut at its end. That holds for the last change too: it is read in full, bodies too, so its damage is found at open, and a body that fails or a block lost in it is reported, never taken for a crash that would cut the whole change. A last change record whose header is damaged, but whose body names exactly the blocks before it and whose bodies all check, leaves its versions standing as a change that can't be named.
- **A file that isn't Ledger DB** is refused (`format`) and left as it is. Only bytes that begin the first line (a crash while the file was made) are taken for a new file.
- **A damaged first line** (it fails its own checksum) would make every block after it unreachable, though they are whole. `check` reports it and reads on. `open` and `dump` refuse it (`format`) unless given `repairFirstLine`: they read past it to the first whole block, with the base time given (`{ base }`), or guessed from the first change, whose id says when it was made, less its `a`; a guess before 2026 or in the future is refused, as from ids that don't say when. `open` then keeps the damaged line beside the file (`<file>.first-line-<time>`) and writes the file again by a compaction, with a new first line. A first line that passes its checksum but isn't Ledger DB's (another file, a newer format) is never repaired.
    - A header that fails its CRC is logged and left out with its block, and the reader finds the next block.
    - A body that fails its CRC is found when it is read (at open for records held in memory, otherwise when asked for, by `check`, or by compaction). It is logged and that version left out, like a record its schema refuses.
    - A damaged change record leaves its versions standing, as versions of a change that can't be named, and the next compaction gives them a change of their own, marked `recovered`.
    - `damage()` lists what the last open found.
- **A write that fails part-way while running** (a full disk) is cut back at once, and the call throws. If even that fails, the database refuses writes (`broken`) until it is opened again, which cuts it back.
- **One writer at a time.** Opening a file to write takes `<file>.lock`, which names the process; a second open while it is held, in the same process or another, waits for it to go, up to `lockWait` (5 seconds: a server restarting may start before the old one has closed the file), then is refused (`locked`), since both would append at the same place. A lock whose process is gone (a crash) is taken over, with a warning. `close()` lets it go, and compaction replaces the file but not the lock. Before each write the file is checked to be the one opened, at the size last written: if something else changed it, writes stop (`broken`) and nothing is cut.
- **A new file lasts a power cut.** When the open makes the file, its folder is synced (and the folders it made, each in its parent), so the file's entry is on disk with its first change.

## Memory

**The index of every version is in memory; a record's body is in memory only if its collection is queried by its fields.**

- **The index**: every version of every record, with its collection, version, parent, change, schema version, and where its body is (offset, length, type, CRC). Finding a record by id, a parent's children, a record's history, or the changes since a time is a lookup that costs no disk.
- **`load: 'start'`** (the default): the current version of each record, decoded, in a `Map`. For collections queried by their fields: a read is a lookup and a copy, a query a loop.
- **`load: 'demand'`**: only the index. For what grows without end and is fetched by id or by parent (messages, lines, bytes). A read decodes the body from the file; nothing is kept after it. The operating system's file cache keeps what was read recently.
- **Old versions are never loaded**: a version is read when its history, an undo or a revert asks for it, then migrated and decoded.
- **Every read returns a copy**: changing what a read gave changes nothing stored.

**Why not everything in memory**: a JavaScript object takes 3 to 5 times its JSON, and the garbage collector walks every object on the heap, so a gigabyte of decoded JSON would exceed Node's heap limit and pause for seconds. Memory grows with the number of versions (the index) and with the collections loaded at start, not with the size of the file.

## Compaction and snapshots

The file only grows: old versions let go, purged records and unfinished changes stay in it until **compaction**. It writes what is still wanted (current versions, the old versions their rule keeps, the change records with a version left, and purges' change records), **in the file's order**, to `<file>.compact`, syncs it, and renames it over the file, which is atomic. Blocks are copied as they are, each body's CRC checked on the way, change records' too. Only a change record that lost some of its versions is written again, naming those it kept. A damaged block stops the compaction (`damaged`); with `dropDamaged` a damaged record's block is left out, and a damaged change record's versions are kept under a change of their own (`recovered`).

- **When**: at open, when over a third of the file is unwanted and the file is over 1 MB (`compactRatio`, `compactMinSize`), or when a purge left blocks behind; after every purge; and on demand with `compact()`.
- **Reads and writes wait** while it runs: it starts once the reads already running are done, and a read that comes during it waits until the file and the index are both the new ones, so it sees the database before or after, never part way. A compaction that fails leaves the file and the index as they were. A crash during it leaves the file as it was; a leftover `.compact` is deleted at the next open.
- **Damage is never compacted away on its own.** A file with a damaged header isn't compacted at open, so the block stays for `check`. A body failing its CRC stops a compaction and leaves the file as it was, unless it is called with `compact({ dropDamaged: true })`; a purge's compaction always drops it, since the purge must finish.
- **`snapshot(path)`** writes a compacted copy to a new file, in the write queue, so it is one consistent moment: the way to back up a file that is open.

## Dump, load and check

The file is mostly text, but each block's CRCs make a hand edit a damaged block. A fix goes through JSON, with three plain functions that need nothing open:

- **`dump(file, { history?, repairFirstLine? })`**: the current records as JSON, by collection, each with its rule and schema, bodies as stored (typed JSON, bytes as `{"$bytes": base64}`). With `history: true`, every change in order with the blocks it wrote. A damaged file dumps too: a body that can't be read is `doc: null` with `damaged: reason`, a change record that can't be read is `body: null` with `damaged`, and versions whose change can't be named come under a change of their own, `{ records, recovered: true }`.
- **`load(dump, file, { collections? })`**: a new file from a dump, every record through its declared schema and migrations first; one that fails stops the load and nothing is written. Anything still marked `damaged` is refused: fix it or take it out first. To a path it writes `<file>.load` and renames it into place only once whole, so a load that fails leaves nothing behind and can be tried again. A dump with history loads back with every change and version as they were; a plain dump loads as one change, and its history is gone.
- **`check(file, { collections? })`**: reads every block, bodies included, and reports the damaged ones, an unfinished change at the end, blocks no change names, the space each collection's current records and history take, and the current records their schemas refuse.

They only read the file, without its lock, so they work on a file that is open (`load` writes a new one, and takes its lock). Fixing by hand is: dump with history, edit, load.

## The calls

Every call is async. MongoDB's names, kept small; MongoDB's equivalents are in the last column.

**The database**

| Call                                                                                                          | Does                                                                                                                                                                                                                                                                                                   | MongoDB                   |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------- |
| `LedgerDB.open({ storage, collections?, newId?, clock?, log?, systemMeta?, compactRatio?, compactMinSize? })` | Opens (creates) the file, cuts back an unfinished end, reads the headers, brings collection 0 in step with the declarations, migrates, compacts when worth it.                                                                                                                                         | `MongoClient.connect`     |
| `close()`                                                                                                     | Waits for the queued writes, and closes; again, it does nothing.                                                                                                                                                                                                                                       | `client.close()`          |
| `as(meta)`                                                                                                    | The same database, every write through it a change carrying `meta`.                                                                                                                                                                                                                                    | (none)                    |
| `change(meta, async (tx) => …)`                                                                               | Several writes, one change: whole or not at all. `tx.collection(…)` has every call below. Resolves with the change, or `null` if nothing changed.                                                                                                                                                      | `session.withTransaction` |
| `undo(changeId)`, `latestUndoable(test?)`                                                                     | Takes a change back; the latest change that can be, of those whose meta passes `test`.                                                                                                                                                                                                                 | (none)                    |
| `getChange(id)`, `listChanges({ since?, until?, collection?, id?, test?, limit?, before?, purges? })`         | A change; the changes, newest first. `before` (a change's id) pages by cursor; `purges` only purges. Time, `before` and `purges` are read from the index before any body; the bodies a listing reads aren't kept.                                                                                      | the oplog                 |
| `watch(listener)`                                                                                             | Called after each change, for each record: collection, id, versions before and after, deleted or purged. A collection's own record (made, changed, renamed, dropped, purged) is one too, `system.collection` and its number, with `names`: its names before and after. Returns the call that stops it. | `watch()`                 |
| `compact({ dropDamaged? })`, `snapshot(target)`, `stats({ collections? })`, `damage()`                        | [Compaction](#compaction-and-snapshots); a consistent copy; the file's size, how much is wanted, and whether a purge's bytes are still in it, with `collections` each collection's documents, deleted, versions, current and history bytes (from the index); the damage found.                         | `compact`, `mongodump`    |
| `memoryStats()`                                                                                               | What is held in memory, from the index (no body read): records, versions and changes in the index, an estimate of its bytes (`INDEX_ENTRY_BYTES`, measured on Node 26), and by collection the records held decoded and their bodies' size in the file (decoded, about 2–3 times that).                 | `db.serverStatus().mem`   |

**Collections**

`createCollection`, `renameCollection`, `updateCollection`, `dropCollection` and `purgeCollection` resolve with the change they wrote (`null` when nothing changed). Collection 0's records can be read as `collection('system.collection')`, by a collection's number: `versions(n)` and `version(n, v)` (a dropped collection's too); never written.

| Call                                                                                                     | Does                                                                                                           |
| -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `defineCollection({ name, schema?, version?, migrations?, history?, load?, parent?, keptBy?, strict? })` | A collection declared by the code, typed by its zod schema. Passed to `open`.                                  |
| `collection(declaration \| name)`                                                                        | Its handle. A name not declared: a collection kept in the file, or one with no schema made by its first write. |
| `listCollections()`                                                                                      | Each collection: number, name, kind, history, load, parent, version, schema, and how many documents.           |
| `createCollection(name, { schema?, history?, load?, parent?, info? })`                                   | Makes one while running; `schema` is zod or JSON Schema, kept as JSON Schema.                                  |
| `renameCollection(from, to)`                                                                             | A new version of its record; its number stays, so no block is touched. Children's parent rules follow.         |
| `updateCollection(name, { schema?, migrate?, history?, load?, parent?, info? })`                         | A new version of its record; with a schema, the current records carried over and checked in the same change.   |
| `collectionHistory(name)`                                                                                | Every version of its record in collection 0, with its change and time.                                         |
| `dropCollection(name)`                                                                                   | Every document deleted, and the collection, in one change: undone like any.                                    |
| `purgeCollection(name)`                                                                                  | The collection and every version of every document gone from the file.                                         |

The last four refuse a collection the code declares (`declared`): change its declaration instead.

**Documents**, on a collection's handle

| Call                                                              | Does                                                                                                                                                                                                               | MongoDB                           |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------- |
| `insertOne(doc)`, `insertMany(docs)`                              | Adds them; returns the `_id`s. An `_id` already there is refused (`exists`).                                                                                                                                       | the same                          |
| `get(id)`                                                         | The document, or `undefined`.                                                                                                                                                                                      | `findOne({ _id })`                |
| `find(filter?, { sort?, skip?, limit? })`, `findOne(filter?)`     | The documents that match, as copies.                                                                                                                                                                               | the same                          |
| `count(filter?)`, `ids()`                                         | How many match; the current ids.                                                                                                                                                                                   | `countDocuments`                  |
| `children(parentId)`                                              | The documents whose parent is this one, found by the index.                                                                                                                                                        | (none)                            |
| `updateOne(id, patch \| fn)`, `updateMany(filter, patch \| fn)`   | A patch's fields replace the document's (`undefined` removes one); a function returns the new document (not `null`: that is `deleteOne`). A field the schema has no place for is refused (`invalid`), not dropped. | `updateOne`, `updateMany`         |
| `replaceOne(id, doc)`                                             | The whole document replaced.                                                                                                                                                                                       | `replaceOne`                      |
| `upsert(doc)`                                                     | Replaced if its `_id` is there, added if not.                                                                                                                                                                      | `replaceOne(…, { upsert: true })` |
| `deleteOne(id)`, `deleteMany(filter?)`                            | Deleted, children with them: a version with no body, undone like any change.                                                                                                                                       | the same                          |
| `history(id)`, `version(id, v)`, `revert(id, v)`                  | Every version with its change and time; one version; that version written again as the newest.                                                                                                                     | (none)                            |
| `entries({ after?, before?, limit?, order?, deleted?, parent? })` | The headers of the current records (or the deleted, or one parent's children) from the index, by id, a page at a time: version, change, time, size, parent. No body read.                                          | (none)                            |
| `versions(id)`                                                    | Every version's header from the index, oldest first. No body read.                                                                                                                                                 | (none)                            |
| `purge(ids)`                                                      | Forgotten: every version gone from the file, children with them. None given: nothing happens. If the rewrite fails (a full disk), `purge-pending`: forgotten, but the bytes stay until `compact()` or an open.     | (none)                            |

**`LedgerReader`**, a type: the read calls only, for what must never write. A `LedgerDB` is one.

**Plain functions**: `dump`, `load`, `check` ([above](#dump-load-and-check)); `toTyped`, `fromTyped` ([typed JSON](#values-json-cant-hold)); `idMaker()`; and `FileStorage` and `MemoryStorage`, for `storage`.

- **Filters, kept small.** An object of fields that must be equal (`{ listId, done: false }`; a `Date` equal by its time, a nested object by its content), or a function of the document (`(task) => task.due < now`). `sort` is `{ field: 1 | -1 }`, in one order the same every time: missing, `null`, `NaN`, then numbers (bigints and dates with them), strings, booleans. MongoDB's operators (`$lt`, `$in`, `$inc`, …) are added one at a time, when something needs them.
- **`_id` is in the document**, a positive safe integer, and is the header's `i`. `insertOne` sets it when it is missing; one given is kept if it is no more than 12 hours ahead of the id made now (a computer whose clock is set wrong still fits), and refused with `invalid` past that, so ids stay near the time they were made and far below 2^53. The ids made after a given one are past it. `upsert` of a record that is there is a replace, not a new id, and isn't held to the 12 hours. It can't be changed.
- **The id maker** (`newId`) gives ids that sort by when they were made: milliseconds since 2020 times 1024, plus a counter, below 2^53. The package's own is used unless one is given. Ids handed out only grow, even if the id maker goes back; one that would pass 2^53 is refused before anything is written.
- **What is injected**: the storage (a path, or any `LedgerStorage`), the id maker, a clock, a logger (`info`, `warn`, `error`, each optional; with none given, warnings and errors go to the console), and `systemMeta`, the meta of the changes the package makes on its own at open.
- **Errors** it means are a `LedgerError` with a `code`: `invalid`, `parent`, `children`, `conflict`, `not-undoable`, `not-found`, `exists`, `declared`, `newer`, `format`, `damaged`, `broken`, `locked`, `purge-pending`, `closed`. Anything else thrown is a bug, or the disk's.

## The package

```text
ledger-db/
├── index.ts            what the package exports, and nothing else
├── package.json        zod a peer dependency
├── src/
│   ├── ledger-db.ts    the database: open, the index, changes, undo, purge, compaction, snapshot; the calls
│   ├── collection.ts   defineCollection, the three kinds of schema, encoding and decoding a record, migrations, filters, the id maker
│   ├── block.ts        the format: the first line, a header and its CRCs
│   ├── log.ts          reading a file into the index: the order, the last change read in full, finding the next block past damage
│   ├── storage.ts      FileStorage (mode 600, folders 700, `<file>.lock`) and MemoryStorage (which can fail part-way, as a crash would)
│   ├── tools.ts        dump, load and check
│   ├── typed-json.ts   the values JSON can't hold
│   └── errors.ts       LedgerError and its codes
└── test/               the format, crashes at every byte, changes, collections, schemas, compaction, the tools
```

- **Standalone.** Node's built-ins (`fs`, `path`, `zlib`) and zod; a test checks that nothing else is imported.
- **The storage is swappable.** `LedgerStorage` is eight calls (`open`, `size`, `readAt`, `append`, `truncate`, `rewrite`, `keep`, `close`). `MemoryStorage` can stop an append part-way, fail a truncate or a rewrite, and counts the bytes read, so the tests crash the database at every byte and check what opening reads.
- **Tests**: `npm test` in the package (vitest).

## Not built yet

Designed so that nothing in the format has to change for them, and built when something needs them:

- **Segments.** The log cut into files of a set size; only the newest is written, the rest sealed. A sealed segment is compacted only when it is worth it (or a purge touched it), beside itself, while writes go on; its index is saved beside it once, so opening reads saved indexes and only the newest segment's headers. Years of data that never change are never rewritten. The index already holds an offset that becomes a segment and an offset.
- **A cache of decoded bodies**, let go by last use, for when what is read often is more than the operating system's cache keeps.
- **Fields in the header** (`m`): fields a collection copies into the header, so the index finds records by them without reading their bodies, as it does by parent now.
- **Drafts** (`d`): a record saved as it grows (a streamed reply), with no change record, read as the newest version until the finished one is written, and dropped by compaction.
- **History rules that trim**: `{ days: 90 }`, `{ versions: 10 }`; the rule's place in a collection's record takes either.
- **MongoDB's operators**, in filters and updates, one at a time; **unique fields**; **indexes on a field**, if a scan in memory ever shows up as slow.
- **A smaller index** (typed arrays outside the heap) if millions of versions make it felt.
- **History rewritten at today's schema** by compaction, so a long chain of migrations can be deleted.

## Known problems

Found by the code review of 2026-12-04 and not fixed yet; the rest of what it found is fixed and tested. Each is the
problem, then the fix it calls for.

- **Searching past a damaged header can take blocks from inside a body of bytes** (M7), such as a Ledger DB file stored as a blob. Fix: keep a block found that way only if a change record names it.
- **Slow paths** (M8): `find`, `findOne` and `count` copy every document before filtering (over 100 ms at 50,000); every purge rewrites the whole file; `listChanges` and `latestUndoable` read every change body and cache them all, and `since` doesn't stop early. Fix: filter on the held objects and copy the matches; batch purges; bound the cache.
- **Filters compare nested objects by key order, and treat `$` operators as values** (low): `{ tags: { b: 2, a: 1 } }` doesn't match `{ a: 1, b: 2 }`; `{ $exists: true }` matches nothing. Fix: compare with `canonical()`, and refuse `$` keys until operators are built.
- **Some values don't come back exactly** (low): an array's holes come back `null`; symbol keys, properties that aren't enumerable, and objects without a prototype are dropped. Fix: refuse them (`invalid`) rather than change them.
- **`listCollections()` hands out its own `schema` and `parent` objects** (low): a caller changing them changes the database's. Fix: return copies.
- **`since` and `until` compare whole seconds** (low): a change's time is kept to the second, so bounds in milliseconds can take or miss changes of that second. Fix: say so, or round the bounds the same way.
