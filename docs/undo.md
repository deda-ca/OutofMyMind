# Undo: every change, taken back

> **Status: design (2026-12-05), not built; reviewed by the owner, the open questions answered 2026-12-05.** Step 7 of [Ledger DB's order of work](ledger-db.md#order-of-work). The database already keeps every change with who made it, and undoes and redoes them ([Ledger DB → Changes: undo and redo](ledger-db.md#changes-undo-and-redo)); this is what you see and say: a History screen, "undo that" by voice, an Undo button after a change on a screen, and a tool. The owner's answers are under [Decided](#decided).

An agent that acts for you will sometimes act wrongly: it ticks the wrong to-do, deletes the wrong list, mishears a memory. Today each app has its own answer or none ([Bubble → Later](bubble.md#later)): Memory keeps a history array, Scripts a snapshot per run, Contacts the card before, the to-dos nothing. Since step 2 every record Jarvis keeps is versioned in one place, so one undo can serve every app.

## What it covers

| What                                                                                                       | Undone how                                                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Records in the ledger**: to-dos, schedules, memories, agents, skills, people, settings, conversations... | **This design.** Any change by you or Jarvis, whole, with redo.                                                                                                                                                  |
| The workspace's files                                                                                      | Not yet. [Git in `workspace/`](ledger-db.md#the-workspaces-history-git) is step 10; a change record will note its commits, and undo will take both back. Until then a file save is not undone.                   |
| A script run's files                                                                                       | The run's own Undo ([Scripts → Undo](scripts.md#undo-and-history)), unchanged. The History screen lists a run's change and links to it.                                                                         |
| Contacts (CardDAV), mail, the browser                                                                      | Outside Jarvis. Contacts keep the card before for their own undo ([Contacts → Undo](contacts.md#undo)); a sent email or a click on a website can't be undone, which is why those ask first.                   |
| Collections with history `none` (sessions, keys, notifications, transcript rows...)                        | Never: the ledger skips them ([Ledger DB](ledger-db.md#changes-undo-and-redo)).                                                                                                                                  |

## The rules

1. **Undo takes back one change, whole.** Deleting a list and its to-dos was one change, so it comes back as one. An undo is itself a change: **redo** undoes the undo. Nothing is lost by undoing.
2. **"Undo" with nothing named means the latest change by you or Jarvis**, never the server's (decided 2026-12-04, [the 3:10 reminder example](ledger-db.md#changes-undo-and-redo)). Saying it twice goes two changes back.
3. **Not everything you do is something to undo.** Sending a message is a change by you (a new `assistant.message`), and so is the message "undo that" itself. So "the latest change" passes over the changes made only of **conversation records**: messages, a conversation's title or pin, a transcript's lines. These stay undoable by name on the History screen; they are only not what "undo" means. The list is a flag on the collection's declaration (`undoLatest: false`), so a new collection says which it is.
4. **In a conversation, "undo that" means the latest change in that conversation** (its `conversationId`), falling back to rule 2 when there is none. You ask Jarvis to tick three to-dos, then you rename a list on the screen, then you say "no, undo that" in the conversation: Jarvis undoes its own last change, the one you were talking about.
5. **Refused when a record has changed since** (the ledger's rule): the answer names the later change ("'Buy milk' was changed since, by you at 3:12"), and offers **Undo both**: the later change first, then this one, as two undos. Never one undo on top of a later change.
6. **Undo doesn't ask.** It can be redone, so a mistaken undo is one more word or click. It always says what it did ("Undid: ticked 'Buy milk'"), with **Redo** beside it on the screen.

## What a change is called

A change's `action` today is the query that made it (`assistant.todo.replaceMany`): right for the logs, wrong for a person. The History screen and Jarvis's answers say what happened to what, built from the change's records rather than its query:

- **Each collection declares how a record is named**: its noun (an i18n key, `undo.noun.todo`: "to-do") and its title (`(todo) => todo.title`). Declared in Jarvis's layer, beside the schema, not in the package.
- **A record's verb comes from its versions**: no version before is **added**, a version with no body is **deleted**, else **changed**, with the fields that changed (`done`, `title`), so a to-do's `done` going to `true` reads **ticked**. Field verbs are few and named per collection where they help (`done: ticked / unticked`, `enabled: turned on / off`); any other field is "changed title".
- **A change reads as its first record**, then "and 3 more": "Jarvis deleted the list 'Groceries' and 12 to-dos", "You changed the snooze to 15 minutes".
- **Who**: you, Jarvis (with a link to the conversation), or the server. The text goes through `t()` like everything else.

This replaces the per-app wording each history has today (Memory's `created / changed / deleted / restored`, a person's `used`, a transcript's `created`); see [Per-record history](#per-record-history).

## Where you see it

### System → History

A new screen (`system-change`, domain `change`): every change, newest first, a page at a time, grouped by day.

```
Today
 15:12  you      Ticked 'Buy milk'                                          [Undo]
 15:10  Jarvis   Added the schedule 'Call Zoe' (3:10 pm)      › Conversation [Undo]
 15:04  Jarvis   Deleted the list 'Groceries' and 12 to-dos   › Conversation   Undone at 15:05 by you [Redo]
 14:58  server   Fired the schedule 'Water plants'                        (hidden by default)
```

- **Filters**: who (you, Jarvis, the server: off by default), the app (by collection group: to-dos, schedules, memory, settings...), and a day.
- **A change opens** to show each record before and after, field by field (a to-do's title struck through and the new one, a setting's old and new value), with a link to the record's screen where it has one.
- **Undo / Redo** on each change by you or Jarvis; refused ones say why ([rule 5](#the-rules)). The server's changes are shown, not offered (their undo is by hand, by going back to a version of the record).
- **A purge** reads "You purged 2 records" with nothing of what they held, and has no Undo.

### After a change on a screen

Each change you make on a screen shows a small toast for 6 seconds: "Ticked 'Buy milk' · **Undo**". The route that made the change returns its change id (a response header, `Jarvis-Change`, so no route's body changes), and the client's API wrapper raises the toast. A screen can turn it off for a change too small to want it (the text size, folding a list: none of these are records anyway).

### By voice, and the bubble

"Undo that", "no, wait, undo", "put it back", "redo" are ordinary requests: Jarvis calls the tools below. Jarvis answers with what it undid, so a wrong guess is heard at once ("Undid: you renamed the list 'Shop'. Say redo to put it back"). In the bubble, the selection narrows it ([Bubble → Selecting](bubble.md#selecting)): with a to-do selected, "undo that" means the latest change to that to-do.

### Per-record history

A record's own history (Memory's dialog today, a person's on AI → People, a transcript's) is the same list filtered to one record: `GET /system/change?collection=&id=`, one client component (`ChangeHistory.vue`, given the collection and the id) with Undo on each change and **Restore** on each version (going back to one version of one record: the ledger's `revert`). As each app moves its history array onto versions (Memory at step 6; people and transcripts keep one too, `ai.person.history` and `assistant.transcript.history`, moved the same way later), its dialog uses this component and its own history code goes.

## The tools

A built-in provider, 🕘 **History** (`change`), for every agent:

| Tool             | Effect | Arguments                                         | Does                                                                                                                                               |
| ---------------- | ------ | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `change__list`   | read   | `collection?`, `id?`, `by?`, `since?`, `limit?`   | Recent changes as they read on the screen, each with its id: "what did you change today?", "who deleted the milk?".                                |
| `change__undo`   | write  | `id?`                                             | Undoes a change by its id, or with none the latest by [rules 2 to 4](#the-rules). Returns what it undid, or why it can't, naming the later change. |
| `change__redo`   | write  | `id?`                                             | Redoes an undo by its id, or with none the latest undo in this conversation, then anywhere.                                                       |
| `change__revert` | write  | `collection`, `id`, `version` or `at`             | Puts one record back as it was ("the shopping list as it was this morning"): its version, written as a new one.                                    |

`write`, not `destructive`: each can be taken back by the next. The toolset sets `by: 'jarvis'` and the conversation, as for any tool, so an undo by Jarvis is itself in the history, by Jarvis.

## When an undo changes what a model holds

The ledger puts the records back, but some models hold state of their own that a record's change must reach: a schedule's timer, the settings each model was told, an engine started, a module turned on, the conversation list's summaries. Today they learn of a change because they made it. An undo is a change no model made.

- **The database tells its listeners** (the ledger's `onChange`, one event per record, after the change is written).
- **A model that holds state for a collection listens to it** and brings itself in step: `ScheduleModel` re-arms or clears the timer, `SettingsModel` tells the part that changed (it already does this for its own writes), the conversation summaries re-read the conversation. Most models hold nothing (they read the database each time) and need nothing.
- **The client hears it on the socket** (`change` events: collection and ids), so an open screen re-reads what changed: undo from the History screen or by voice updates the to-do list already open.
- **A test per such model**: change its collection through `db.undo`, not the model, and check the model followed. This is the risky part of the build, and the reason it is one step on its own.

## Data and routes

Nothing new is stored: changes, their meta and the versions are the ledger's. Jarvis's layer adds the reading of them:

- `apps/server/src/db/`: `db.change.list(filter)`, `db.change.get(id)` (each record before and after), `db.change.undo(id)`, `db.change.latestUndoable(conversationId?)`, `db.change.revert(collection, id, v)`, over the ledger's `listChanges`, `history`, `undo`, `latestUndoable` and `revert`.
- `ChangeModel` (`models/change.ts`): the rules above, the naming, the refusals as `AppError`s (`api.change.changedSince`, `api.change.notUndoable`, `api.change.notFound`, `api.change.purged`).
- Routes, on the `authed` router:

| Route                                  | Body                             | Returns                                                                                        |
| -------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------- |
| `GET /api/v1/system/change`            | `?collection&id&by&since&limit` | `{ changes: ChangeSummary[], next }`                                                           |
| `GET /api/v1/system/change/:id`        |                                  | `ChangeDetail`: each record before and after                                                   |
| `POST /api/v1/system/change/:id/undo`  |                                  | `ChangeSummary` of the undo. `409 api.change.changedSince` with the later change's summary.    |
| `POST /api/v1/system/change/revert`    | `{ collection, id, version }`    | `ChangeSummary`                                                                                |

Redo is `POST …/:undoId/undo`. `ChangeSummary` is `{ id, at, by, conversationId?, text, records: n, undoes?, undoneBy?, undoable }`; `text` is the line the screen shows, built on the server so the tool and the screen say the same thing.

## Order of work

1. **Naming** each collection's records, and `ChangeModel.describe` with its tests (a to-do ticked, a list deleted with its to-dos, a setting, a purge).
2. **The models follow undos**: the listeners and a test per model that holds state; the socket's `change` events.
3. **Routes, the API client and the tools** (`change__list`, `undo`, `redo`, `revert`), with the conversation rule.
4. **System → History**, the toast on screens, and `ChangeHistory.vue` in Memory's dialog.
5. Tried by the owner: by voice with the local model, and on the screens.

## Decided

By the owner, 2026-12-05:

1. **"Undo that" in a conversation** means the latest change in that conversation, then the latest anywhere ([rule 4](#the-rules)).
2. **The toast** follows every change on a screen ([After a change on a screen](#after-a-change-on-a-screen)).
3. **The screen** is System → History.
4. **Ctrl+Z / Ctrl+Shift+Z** are [Later](#later).

None open.

## Later

- **The workspace's files** in the same undo, once [Git](ledger-db.md#the-workspaces-history-git) is in (step 10).
- **Undo for script runs and contacts** read from the History screen through the same buttons, each calling its own undo.
- **Highlighting what an undo put back** on the open screen for a moment ([Bubble → Later](bubble.md#later)).
- **Ctrl+Z and Ctrl+Shift+Z** on screens, for undo and redo of your own last change.
- **People's and transcripts' history arrays** onto versions, as Memory's at step 6.
