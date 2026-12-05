# Database

How the server stores data: one [Ledger DB](ledger-db.md) file, `db.ledger`, in the data folder's `system/data/`, alone there since step 4 ([The data folder](config.md#the-data-folder)), behind one class, `Database` (`apps/server/src/db/database.ts`). The ledger is the package `@jarvis/ledger-db` (`libs/ledger-db/`): its design, its format and its calls are in [Ledger DB](ledger-db.md). This page is how Jarvis uses it.

```mermaid
flowchart LR
    M["Models"] -->|"db.auth.user.findOne(id)"| D["Database (queries)"]
    D -->|"one change per write, with who made it"| F[("db.ledger")]
```

## How it works

- **One schema per record, in `types/`.** `UserSchema`, `TodoSchema`, `AgentSchema`… are the only definitions: the types are inferred from them, and each collection is declared with its own (`db/collections.ts`). There is no separate "stored" shape and no conversion code.
- **Collections, declared once.** `defineCollection({ name: 'assistant.todo', schema: TodoSchema, … })`, each with its **history rule**: `forever` (every version kept, so a change can be undone later) or `none` (only the current one). `COLLECTIONS` lists them all for `LedgerDB.open`. The file follows the code: a collection added or changed is brought in step at open ([Ledger DB → Collections](ledger-db.md#collections)).
- **Dates convert themselves.** A date field is `IsoDate` (`types/common.ts`), a Zod codec: a `Date` in memory, an ISO 8601 string in the file.
- **A write is a change: whole or not at all.** Every write query runs in one ledger change, appended to the end of the file. A record its schema refuses throws and changes nothing. A change that touches several records (deleting a list with its to-dos) is still one change.
- **Only what changed is written**, never the whole file. A query that changes nothing writes nothing (`deleteOne` of a missing id, `deleteExpired` with none expired, a setting set to what it is).
- **Every change says who made it** and which query: [Who made a change](#who-made-a-change).
- **A damaged or invalid file stops the server and is left exactly as it is.** So does a record of a **strict** collection (the user, the keys, the sessions, the Vault's) that can't be read. A damaged record of another collection is logged and left out. Nothing is ever written over; fix or restore by hand ([Ledger DB → Reading and fixing it by hand](ledger-db.md#reading-and-fixing-it-by-hand)).
- **The file** is mode `600` (it holds the password hash, the signing keys and the Vault's key). The ledger keeps a lock file, `db.ledger.lock`, beside it while open.
- **Ids are Jarvis's own** (`generateId`), passed to the ledger as its id maker, with `checkIdTime: false`: Jarvis's ids continue after the largest stored one (`initIdGenerator`), so after a clock set back they may run ahead of it. Every record has a numeric `_id`, also those found by a string field of their own (an engine run by `id`, a preset by `engine`, a tool state or a script by `name`, a Vault account or API key by `id`): their queries find them by that field and return them without `_id`.
- **Compaction** drops what is no longer wanted (old versions of `none` collections, deleted records): at open when the package's rule says it is worth it, and each night with `db.compactIfWorthIt()` (when over a third of the file is no longer wanted).
- **Backups** copy the file into the zip as it is. It is only appended to, so a copy taken mid-write can only end in an unfinished change, which the next open cuts back. `db.ledger.lock` and `db.ledger.compact` are in the backup's `exclude`, and the manifest's `dbVersion` is the ledger's format version, from its first line. A proper snapshot is step 3 of [Ledger DB → Order of work](ledger-db.md#order-of-work).

## The queries

Grouped by area, then entity, as `db.<area>.<entity>.<query>(...)`: `db.auth.user.findOne(id)`, `db.auth.session.deleteExpired(now)`, `db.assistant.todo.replaceMany(todos)`. They are plain objects inside the class, so a new area is a new key beside `auth`, and names never clash.

- **Every query is async.**
- **Records go in and come out as the types in `types/`**, with `Date`s.
- **A query returns a copy.** Changing what you got changes nothing stored; only a write query does.
- Names: `findAll`, `findOne(id)`, `findOneBy<Field>(value)`, `insertOne`, `replaceOne` (every field except `_id` and `createdAt`; `false` when missing), `updateX` for one field, `deleteOne` (`false` when missing), `deleteAllExcept` / `deleteExpired` (return how many).
- `connect()` opens the file (creating it when there is none); `disconnect()` waits for the writes in line and closes it. `Server` calls them.

## Rules

- **Models call `db.auth.…`, never the file or the ledger.** No `fs`, no `LedgerDB`, no `db.ledger` in a model. Only `Server` creates the `Database`.
- **One query, one change.** A write that touches several records does it in one `this.write(…)`, so it is kept whole or not at all, and undone as one.
- **Dates are `Date`s in code**, always `IsoDate` in a schema. Never store a date as a string or a number by hand.
- **Don't store what changes on every request** (a "last used" time on a session would append a change on every token refresh).
- **History `none` for secrets and the server's own records**: the password hash, the signing keys and the Vault's must not stay in old versions; notifications, engine runs and script runs change too often to be worth undoing.

## Adding data

1. **The schema**, in `types/<domain>.ts`: `export const SkillSchema = z.object({ _id: IdSchema, …, createdAt: IsoDate })` and `export type Skill = z.infer<typeof SkillSchema>`. Dates are `IsoDate`. This is the record's only definition.
2. **The collection**, in `db/collections.ts`: `export const Skills = defineCollection({ name: 'assistant.skill', schema: SkillSchema })`, with its history rule (`history: 'none'` when it isn't `forever`), `strict: true` when a record that can't be read must stop the start, and a `parent` when its records belong to another's. Add it to `COLLECTIONS`.
3. **The queries**, in `database.ts`: an object for it in the class (a new key beside `auth`, or an entity inside it). Reads go through `this.ledger.collection(Skills)`; writes through `this.write('assistant.skill.insertOne', async (tx) => tx.collection(Skills).insertOne(skill))`, the action named after the query. No conversion code: the schema does it.
4. **Tests**, in `tests/db.test.ts`: round trip, copies, no write on a no-op, one change for a write of several records, survives a reopen. And its schema's snapshot: `UPDATE_SCHEMAS=1 npx vitest run tests/db-schemas.test.ts` writes `tests/schemas/<name>.1.json`.

A schema whose shape changes later raises its collection's `version`, with a migration unless the change is a field with a default ([Ledger DB → Changing a schema](ledger-db.md#changing-a-schema)). `tests/db-schemas.test.ts` fails until it does: a snapshot is written only where there is none for that version.

## By hand

`npm run db -- dump` prints the current records as JSON (`--history`: every change, in order); `npm run db -- check` reads every block and record and reports damage, an unfinished change, refused records and the space each collection takes; both only read, and are safe while the server runs. `npm run db -- compact` takes back the space of what is no longer wanted; it waits for the server to let go of the file. The server compacts on its own at open when it is worth it, and each night before the backup ([Ledger DB → Compaction](ledger-db.md#compaction)). On screen, **System → Database** ([Ledger Viewer](ledger-viewer.md)) shows the collections, records, versions and changes, read only, through `db.reader()`, with the sign-in, the Vault and secret fields masked by `src/db/ledger-viewer.mask.json`.

## Who made a change

Every change carries meta `{ by, action, conversationId? }`, so its history can read "you marked 'Buy milk' done" and undo can pass over the server's own changes:

| `by`     | When                                                                                                                                      |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `owner`  | Any API request: a middleware at the top of the API router sets it.                                                                       |
| `jarvis` | A tool Jarvis called: `Toolset` sets it around `tool.run`, with the conversation's id as `conversationId`.                                |
| `system` | Anything else: timers, schedules firing, start-up. The ledger's own changes at open are `{ by: 'system', action: 'ledger.collections' }`. |

`action` is the query that made it: `assistant.todo.replaceMany`. It lives in `db/change-meta.ts`: `changesBy(author, fn)` runs `fn` with that author (an `AsyncLocalStorage`, so everything `fn` starts carries it too), and `changeAuthor()` gives it to `Database.write`. A query never takes who made it as an argument.

## The collections

| Collection                                                                     | What                                                                                                                                                                                                                                                                                           | History                     |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `auth.user`, `auth.key`, `auth.session`                                        | The owner (with the password hash), the signing keys, the sessions (as hashes).                                                                                                                                                                                                                | none, strict                |
| `ai.engineRun`                                                                 | The engines Jarvis started, so a later Jarvis can take them back.                                                                                                                                                                                                                              | none                        |
| `ai.preset`, `ai.audioPreset`                                                  | An engine's preset, one per engine.                                                                                                                                                                                                                                                            | forever                     |
| `ai.voiceClip`, `ai.person`                                                    | Voice clips' details; the people Jarvis knows by voice.                                                                                                                                                                                                                                        | forever                     |
| `ai.device`                                                                    | The devices that listen.                                                                                                                                                                                                                                                                       | none                        |
| `assistant.agent`, `assistant.skill`, `assistant.memory`, `assistant.schedule` | Agents, skills, memories, schedules.                                                                                                                                                                                                                                                           | forever                     |
| `assistant.todoList`, `assistant.todo`                                         | To-do lists and their to-dos; a to-do's parent is its list (`listId`), deleted with it.                                                                                                                                                                                                        | forever                     |
| `assistant.toolState`                                                          | What was changed about a tool (on or off, its effect), by its name.                                                                                                                                                                                                                            | forever                     |
| `assistant.script`, `assistant.scriptRule`, `assistant.scriptFolder`           | Scripts, their rules and folders.                                                                                                                                                                                                                                                              | forever                     |
| `assistant.notification`, `assistant.scriptRun`                                | Notifications; script runs.                                                                                                                                                                                                                                                                    | none                        |
| `vault.key`, `vault.account`, `vault.apiKey`                                   | The [Vault](vault.md)'s key, accounts and API keys. A reset purges them from the file at once.                                                                                                                                                                                                 | none, strict                |
| `settings`                                                                     | One record per key, `{ key, value }`: `voiceChoice`, `toolEffects`, `toolProvidersOff`, `sharedPrompt`, `scribe`. A missing record is the default.                                                                                                                                             | forever                     |
| `state`                                                                        | What the server notes for itself: `{ key: 'lastConversation', value }`.                                                                                                                                                                                                                        | none                        |
| `plugin.value`                                                                 | A plugin's stored values, `{ plugin, key, value }`, as JSON ([Plugins](plugins.md)).                                                                                                                                                                                                           | none                        |
| `settings.section`, `settings.engine`, `settings.plugin`                       | The settings set in the app, as written: a record per section, per engine, per plugin ([Settings](settings.md)).                                                                                                                                                                               | forever                     |
| `assistant.conversation`, `assistant.message`                                  | A conversation without its messages; each message, its parent the conversation, with its place in it. Messages read when asked for.                                                                                                                                                            | forever                     |
| `assistant.transcript`, `assistant.transcriptTally`, `assistant.transcriptRow` | A transcript; its counts (lines, end, people), written with each line; its rows, written once, read when asked for.                                                                                                                                                                            | forever; none; none         |
| `app.reading`                                                                  | A text to read aloud. Read when asked for; where reading stopped isn't kept ([Read aloud](reading.md#storage)).                                                                                                                                                                                | forever                     |
| `workspace.file`, `workspace.content`                                          | A workspace file by path (`{ path, bytes, type, hash, content }`), each version a save; its bytes, stored once per distinct bytes, dropped at compaction when no kept version points to them (`keptBy`). Read when asked for ([The workspace's history](ledger-db.md#the-workspaces-history)). | 90 days (the setting); none |

## Conversations, transcripts and texts

Since step 4 (2026-12-05) they are records like the rest ([Ledger DB → Conversations and transcripts](ledger-db.md#conversations-and-transcripts)); the queries are the ones they had as files, so no model changed.

- **A message is a record of its own**, `assistant.message`, its parent the conversation (`p` in the header), so a new message writes only itself, not the conversation. Its `position` is kept, from 0: the order is the order they were added, not their ids or times (a message said while a reply was being written can be saved after it with an earlier id). A reply written again takes the place of the stopped one, in one change. Deleting a conversation deletes its messages in the same change.
- **The list reads no message.** What it shows of each conversation's messages (the count, the first from the user, when the last was added) is held in memory, read at open from the index (`childIds`) and two or three messages, and kept current by each write. A conversation's `updatedAt` is the later of its record's and its last message's.
- **A transcript's line is one change with its counts**: the row (`assistant.transcriptRow`, history `none`) and the transcript's tally (`assistant.transcriptTally`: lines, end, people; history `none`, its `_id` the transcript's). So the two always agree, and a line said changes no versioned record. The rest of the transcript (its title, minutes, history) is `assistant.transcript`, versioned.
- **Texts to read aloud** are `app.reading`, read when asked for; their summaries are held in memory. Where reading stopped is the reading model's, in memory.
- **Messages, rows and texts are read when asked for** (`load: 'demand'`): only their index is in memory, so the start doesn't grow with them.

## Memories

Since step 6 (2026-12-05) a memory's history is its versions, not an array in the record (`assistant.memory` at schema version 2). `db.assistant.memory.history(id)` reads them with each change's meta: who (`owner` shows as you), the conversation, and the query, which names what was done (`setDeleted`, `restoreOne`...). A delete is still `deletedAt` ([Memory → Undo and history](memory.md#undo-and-history)).

## Next

Step 5 is [Search](search.md): [Ledger DB → Order of work](ledger-db.md#order-of-work).
