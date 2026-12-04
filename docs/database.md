# Database

How the server stores data: one JSON file, `db.json`, in the data folder's `system/data/` (beside `conversations/`, `readings/` and `transcripts/`; [The data folder](config.md#the-data-folder)), behind one class, `JsonDB` (`apps/server/src/db/json-db.ts`). That's the whole database layer.

```mermaid
flowchart LR
    M["Models"] -->|"db.auth.user.findOne(id)"| J["JsonDB (memory)"]
    J -->|"on any change: the whole file"| F[("db.json")]
```

## How it works

- **One schema per record, in `types/`.** `UserSchema`, `CryptoKeySchema`, `SessionSchema` (`types/auth.ts`) are the only definitions: the types are inferred from them, and the file's schema (`DbDataSchema` in `json-db.ts`) is built from them. There is no separate "stored" shape and no conversion code.
- **Dates convert themselves.** A date field is `IsoDate` (`types/common.ts`), a Zod codec: a `Date` in memory, an ISO 8601 string in the file. `connect()` runs `DbDataSchema.decode(json)`, which validates the whole file and turns every date string into a `Date`; a write runs `DbDataSchema.encode(data)`, which turns them back.
- **Read once, from memory after.** Every query reads the in-memory copy.
- **A change is checked before it is kept.** `update()` applies the change to a copy and encodes it with the schema; an invalid value throws and changes nothing, in memory or on disk. So a bug can't write a file that would stop the next start.
- **A change writes the whole file**, to `db.json.tmp` renamed over `db.json`, so a crash mid-write can't leave half a file. The file is mode `600`: it holds the password hash and the signing key.
- **Writes queue.** Two changes made at once are written one after the other, each with the latest data, so they never overlap and none is lost.
- **A query that changes nothing doesn't write** (`deleteOne` of a missing id, `deleteExpired` with none expired).
- **A damaged or invalid file stops the server and is left exactly as it is.** It is never overwritten, so nothing in it is lost; fix or restore it by hand.
- It is meant for a few small records. A list that can grow gets a cap and a clean-up (`MAX_SESSIONS`), so the file stays small.

## The queries

Grouped by area, then entity, as `db.<area>.<entity>.<query>(...)`: `db.auth.user.findOne(id)`, `db.auth.session.deleteExpired(now)`. They are plain objects inside the class, so a new area is a new key beside `auth`, and names never clash.

- **Every query is async**, even though memory answers at once, so a slower storage could take its place without changing a caller.
- **Records go in and come out as the types in `types/`**, with `Date`s.
- **A query returns a copy** (`structuredClone`, which keeps `Date`s). Changing what you got changes nothing stored; only a write query does.
- Names: `findAll`, `findOne(id)`, `findOneBy<Field>(value)`, `insertOne`, `replaceOne` (every field except `_id` and `createdAt`; `false` when missing), `updateX` for one field, `deleteOne` (`false` when missing), `deleteAllExcept` / `deleteExpired` (return how many).
- `connect()` loads the file (creating it when there is none); `disconnect()` waits for the writes in line. `Server` calls them.

## Rules

- **Models call `db.auth.…`, never the file.** No `fs`, no JSON, no `db.json` in a model. Only `Server` creates the `JsonDB`.
- **Dates are `Date`s in code**, always `IsoDate` in a schema. Never store a date as a string or a number by hand.
- **Don't store what changes on every request** (a "last used" time on a session would rewrite the file on every token refresh).

## Adding data

All in `json-db.ts`:

1. **The schema**, in `types/<domain>.ts`: `export const SkillSchema = z.object({ …, createdAt: IsoDate })` and `export type Skill = z.infer<typeof SkillSchema>`. Dates are `IsoDate`. This is the record's only definition.
2. **The file's shape**, in `json-db.ts`: add it to `DbDataSchema` (and `emptyDb()`) with a `.default(...)`, so a file written before it existed still loads: `skills: z.array(SkillSchema).default([])`. If the change can't be backward compatible, bump `version` and migrate in `connect()`.
3. **The queries**: an object for it in the class (a new key beside `auth`, or an entity inside it). Read `this.current`, return `copy(...)`, and change data only through `this.update((data) => { … })`. No conversion code: the schema does it.
4. **Tests.** Add them to `tests/db.test.ts`: round trip, copies, no write on a no-op, survives a reopen.

## Conversations: one file each

(Transcripts are kept apart too, differently: a JSON-lines file each, appended and never rewritten, and their list in `<data>/system/data/transcripts/index.json`, written a few seconds after a line: [Scribe → Storage](scribe.md#storage).)

(Texts to read aloud are kept the same way, in `<data>/system/data/readings/`, as `db.app.reading.*`: [Read aloud](reading.md#storage). Both go through `FileCollection`, `db/file-collection.ts`, which holds the summaries in memory and one `JsonFile` per record.)

Conversations grow, so they are not in `db.json`: each is its own file, `<data>/system/data/conversations/<id>.json` (`conversationDir` in the config), behind the same kind of queries, `db.assistant.conversation.*` ([Conversations → Storage](conversations.md#storage-one-json-file-per-conversation)).

- **`JsonFile`** (`db/json-file.ts`) holds the file rules both use: read through the schema (a damaged or invalid file throws, and is never overwritten by it), write checked first, to `<file>.tmp`, renamed into place, mode `600`, writes queued; and `update`, which reads, changes and writes in the queue, so two changes to one conversation both apply. `JsonDB` writes `db.json` through one, and each conversation through another.
- **Only the summaries are in memory** (the list), built when `connect()` reads every file once. A conversation's messages are read from its file when asked for. Every change rewrites that conversation's file whole, and only that one; a file over 1 MB logs a warning.
- **A damaged conversation file doesn't stop the server**: it is logged, left out, and left as it is. Only a file named `<id>.json` whose record has that id is read.
- Ids continue after the largest stored one (`initIdGenerator`), so a clock set back can't reissue one.

## Later

This is deliberately the simplest thing that works: no interface, one class. If the data outgrows a JSON file, or a second storage is wanted, the queries are already the seam: pull their signatures out into an interface, implement it with the new storage, and construct that in `Server` instead of `JsonDB`. Nothing in `models/` or the routes changes, because they only call `db.auth.…`. JustWash's `db/` (`sqlite.ts`, one SQL file per query, a type map for dates, `DB.transaction()`) is the model for a SQL version; add a `transaction()` when a write must be all-or-nothing.
