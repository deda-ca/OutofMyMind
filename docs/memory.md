# Memory

> **Status: built (2026-12-01).** Memories of six kinds with their history, the system prompt's block and its budget, **inject** and **recall** both built and switched by one setting, the 🧠 Memory tools (every agent has them), the **AI → Memory** screen, and the bubble can save memories. Since 2026-12-05 ([Ledger DB](ledger-db.md) step 6) the history is the database's versions of each memory, not an array in it ([Undo and history](#undo-and-history)). [Decided](#decided) records the choices made in review; [Later](#later) what is left out on purpose.

**Memory** is what Jarvis knows because you told it, and keeps between conversations: "always capitalize the first letter of every word", "my wife is Lisa", "we chose MongoDB for JustWash". It lives under **AI → Memory**, first in the AI menu (Memory, Agents, Tools, Skills, Engines, Voices), because every reply of every agent reads it.

Jarvis has two kinds of knowledge, and they stay apart:

|                       | Static                                                      | Dynamic                                              |
| --------------------- | ----------------------------------------------------------- | ---------------------------------------------------- |
| **What**              | Who Jarvis is, how it works, what it can do                 | What you have told it, and what has been decided     |
| **Where**             | [Agents](agents.md), [Skills](skills.md), [Tools](tools.md) | **Memory**                                           |
| **Changed by**        | You, on a screen (or Jarvis, asked to)                      | You, by saying "remember…", and on the Memory screen |
| **Changes how often** | Rarely                                                      | Every day                                            |

Memory is **not a skill** and **not part of an agent's prompt**. A skill is how to do a task; an agent is who replies; memory is what is true about _you_, and every agent can use it. Remembering needs no skill to teach it: it is built in, and its tools are every agent's, whatever tools it lists.

## The design, in one paragraph

A memory is **one short, structured sentence** (`text`, a `kind`, an optional `topic`). Memories that change **how Jarvis behaves** (instructions, preferences) are **always** in the system prompt, in one block with a size limit. Memories that are **facts to look up** (facts, projects, decisions, context) are, **by default, injected**: all of them in the prompt while they fit the limit. **Recall is built too**, switched by one setting (`memory.facts`): when it is on, or when the facts don't fit, the model finds them with a `memory__recall` tool, the way it loads a skill. **The model saves a memory itself** with `memory__remember` when you ask, in the same reply; there is no separate "memory manager" model call. **Nothing is ever deleted**: a delete hides the memory, and every change is a version the database keeps, with who made it.

## Why it is built this way

| The first sketch                                                                                   | Here                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A **Memory Manager** works out the intent, category and scope of "remember…" in a step of its own. | **The replying model does it**, by calling `memory__remember` with the fields. A separate classifier means a second model call on every message (slow on a local engine), or a heuristic that misses "from now on, …". The tool's schema forces a valid shape, which is what a classifier would give.   |
| **Retrieval picks relevant memories** before each reply.                                           | **By how the memory behaves.** A rule ("never send an email without asking") must apply when you ask to _write an email_, and no retrieval over those words is sure to find it, so rules are always in. Only lookup-style facts are recalled, and for a small memory "all of it" is the best retrieval. |
| Six categories, plus `priority`, `scope`, `category`.                                              | **Six kinds, one of which sets the mode**; `topic` replaces `category`; `agents` replaces `scope`; no `priority` yet. Fields nothing reads yet are not built.                                                                                                                                           |
| Scopes: remember this / always do this / remember for this project.                                | "Always do this" is the **mode** (a rule), "remember this" a fact, "for this project" a **topic** (plus, optionally, one agent). Three words for you, two fields in the record: see [Scope](#scope).                                                                                                    |
| Nothing on staleness, duplicates, untrusted text, or undo.                                         | An optional **`until`** for context that goes stale; **duplicates merged** when saving; **no saving from untrusted text** ([Safety](#safety)); and a **history that is never trimmed**, with delete only hiding ([Undo and history](#undo-and-history)).                                                |

## What a memory is

| Field                    | Meaning                                                                                                                                                                                                           |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `text`                   | One self-contained sentence, up to 500 characters: "Always capitalize the first letter of every word." Written so it makes sense with nothing around it ("My wife's name is Lisa", not "Her name is Lisa").       |
| `kind`                   | One of the six below. Sets the default mode.                                                                                                                                                                      |
| `topic`                  | Optional, free text (40 characters), one word or two: `writing`, `family`, `JustWash`. Groups memories on the screen, narrows `memory__recall`, and is how "this project" works. Spelled as an existing topic is. |
| `mode`                   | `always` (in every prompt) or `recall` (in the prompt while there is room, else looked up). **Defaults from the kind**, and can be changed on one memory (a fact you want Jarvis to always know).                 |
| `agents`                 | The agents it applies to, by id. **Empty: all of them.**                                                                                                                                                          |
| `until`                  | Optional last day (`YYYY-MM-DD`). After it the memory is **expired**: kept, shown greyed, and not sent to the model. For context that goes stale ("on holiday until the 14th").                                   |
| `enabled`                | Off: kept, not sent. For trying a rule without losing it.                                                                                                                                                         |
| `source`                 | `{ by: 'user' \| 'jarvis', conversationId? }`: who first saved it, and in which conversation.                                                                                                                     |
| `deletedAt`              | When it was deleted; `null`: it is there. A deleted memory is hidden and not sent.                                                                                                                                |
| `createdAt`, `updatedAt` | As in the other plugins. `updatedAt` also moves when the same thing is said again.                                                                                                                                |

### Kinds

Kept in one place (`MEMORY_KINDS` and `MEMORY_KIND_MODE`, in `apps/shared/src/memory.ts`): adding a kind is one line there and its texts in the client's `en.ts` (`assistant.memory.kind…`), as with [to-do priorities](todos.md#decided). The order is the order they fill the prompt.

| Kind          | Example                                 | Default mode | Why                                                                   |
| ------------- | --------------------------------------- | ------------ | --------------------------------------------------------------------- |
| `instruction` | Never send an email without confirming. | `always`     | A hard rule. First in the prompt, so it is the last cut by the limit. |
| `preference`  | Always capitalize every word.           | `always`     | Shapes how Jarvis answers, so it must apply to anything.              |
| `fact`        | My wife's name is Lisa.                 | `recall`     | Looked up when the talk is about it.                                  |
| `project`     | I'm building JustWash, a laundry app.   | `recall`     | What a project is, and where it stands.                               |
| `decision`    | We decided to use MongoDB for JustWash. | `recall`     | Past choices, so Jarvis doesn't reopen them.                          |
| `context`     | I'm travelling this week.               | `recall`     | Current and temporary: normally has an `until`.                       |

A **rule** is an `always` instruction or preference. Changing a memory's kind gives it the new kind's mode, unless the mode is said too.

### Scope

What you say, and what is saved:

| You say                                               | Saved                                         |
| ----------------------------------------------------- | --------------------------------------------- |
| "Remember my wife is Lisa."                           | `kind: fact`, no topic, all agents            |
| "Always capitalize every word."                       | `kind: preference`: mode `always`, all agents |
| "For JustWash, we use MongoDB." / "…for this project" | `kind: decision`, `topic: JustWash`           |
| "Only as the Coder, always use tabs."                 | `kind: preference`, `agents: [Coder]`         |

"This project" has no meaning to Jarvis by itself, so the model takes the topic from the conversation (an earlier mention) or asks. A topic isn't declared anywhere: it exists while a memory has it.

## How the model gets memory

Small local models have small context windows ([Skills → How the model gets a skill](skills.md#how-the-model-gets-a-skill)), so memory goes in as **one block of the system prompt**, after the agent's prompt and before the tools:

```
Memory, what {{user}} has told you. Follow these rules in every reply:
- [instruction] Never send an email without confirming first.
- [preference] Always capitalize the first letter of every word.

What you know about {{user}} (use it when it matters; don't mention it unless asked):
- My wife's name is Lisa.
- [JustWash] We decided to use MongoDB.
```

The block is built for each reply from the memories as they are then (`MemoryModel.block()`), and is never stored with the conversation (as the [system prompt](agents.md#the-system-prompt)). Its size is its own part of the [context meter](conversations.md#reply-stats) (Memory). A memory that is switched off, expired, deleted, or for other agents is not in it.

### Inject or recall: the one switch

Both ways are built; one setting ([Settings](settings.md)) chooses:

| `memory.facts`         | The prompt has                                         | `memory__recall`                          |
| ---------------------- | ------------------------------------------------------ | ----------------------------------------- |
| **`inject`** (default) | Rules, then every fact, as far as the budget allows.   | Offered **only if something didn't fit**. |
| `recall`               | Rules and always-on memories only, then the topic line | Offered while any fact is left out.       |

Moving from one to the other is changing that one word, **applied on save** in the config editor: no code, no data change, and the next reply uses it. Because `inject` already falls back to recall for what doesn't fit, a memory that outgrows the budget **degrades gracefully** without the switch: the rules stay, the facts that fit stay, and the model is told how to look up the rest. The switch is for choosing recall _before_ that, to keep the prompt small. Both paths are covered by the same tests, so recall is not code that is waiting untried.

### The budget

`memory.budget` (characters, default 3,000, about 750 tokens; applied on save) caps the lines of memory in the block. It is filled in this order: **instructions, preferences, the always-on facts, then the other memories**, newest first within a kind. A memory that doesn't fit is skipped, and the next smaller one may still go in. So:

- **Everything fits (the usual case for a long time):** every enabled, unexpired memory that applies to the agent is in the block. No tool, no round trip, no chance of missing one.
- **Facts don't fit (or `memory.facts` is `recall`):** they are left out of the block, and a line says so, with the topics there are:

    ```
    More is remembered about: JustWash (6), family (4), other (2). Look it up with memory__recall before answering anything about them.
    ```

    and the model is offered **`memory__recall`** (`{ query?, topic? }`): a word match over the text and topic (every word, else any), best first, then newest, up to 20. It isn't offered when nothing was left out, so the usual prompt is as small as possible.

- **Rules or always-on memories that don't fit are never silently dropped:** the Memory screen shows them in red ("Not sent") and says why, so you notice and trim, not Jarvis forgetting a rule you set.

The screen's budget bar counts every memory as if one agent had them all (the worst case). Retrieval by meaning (embeddings) is [Later](#later): the word match plus the model choosing the topic is enough while the memory is small, and the seam is `MemoryModel.find()`.

## Saving: how "remember…" works

```mermaid
flowchart LR
    U[You: 'remember my wife is Lisa'] --> R[The reply]
    R -->|memory__remember| M[MemoryModel]
    M -->|same text, same kind?| D{duplicate}
    D -->|yes| UP[merge into it]
    D -->|no| NEW[save it]
    M --> DB[(db.ledger)]
    M -->|"event { type: 'memory' }"| S[Memory screen reloads]
    NEW --> A[the reply says what was saved]
```

The tools are a built-in **provider**, 🧠 **Memory** (`memory__…`, `tools/memory.ts`), shown on the Tools screen like the others. **Every agent has them**, whatever tools it lists (an agent lists the tools it _adds_; remembering is not one to add), as long as the provider and the tool's [effect](tools.md#effects) are on. `memory__recall` is the exception: it is offered only when something is left out of the prompt.

| Tool               | Arguments                                                            | Effect      | Does                                                                                                                                                                                                    |
| ------------------ | -------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `memory__remember` | `{ text, kind, topic?, mode?, agents?, until? }`                     | write       | Saves one. `agents` are names. `until` is what was said ("friday", "end of the month"): `parseDue` reads it, the model never works out a date ([Schedules](schedules.md)). Answers with what was saved. |
| `memory__recall`   | `{ query?, topic? }`                                                 | read        | Looks up (above).                                                                                                                                                                                       |
| `memory__change`   | `{ memory, text?, kind?, topic?, mode?, agents?, until?, enabled? }` | write       | Changes one, found by its id or words of it ("actually she's called Liza"). A vague match is refused with the candidates, so the model asks.                                                            |
| `memory__forget`   | `{ memory, confirm? }`                                               | destructive | Hides one. Without `confirm` it says what it would forget; the model passes it when you asked to forget it. It is **kept and restorable**, and the answer says so.                                      |

The provider's lines in the system prompt tell the model **when**: save only when you ask ("remember", "always", "never", "from now on", "don't forget") or say yes to an offer, never what it merely overheard; write the text so it stands alone; say in a few words what it saved, so you can say "no, not that". Each save is a call like any other: shown in the transcript (🧠 Memory · remember) and kept on the reply.

**Suggesting.** The model may **offer** to remember something it keeps noticing ("you've said twice you like short answers: shall I remember that?"), but only offer: it saves after you say yes, in a later message. How often is left to the model; the prompt asks it to be rare, once for a thing, and never to suggest what is already remembered or a one-off.

**Duplicates.** `MemoryModel.create()` compares the new text with the memories of the same kind, without case, punctuation or extra spaces. A match is **merged**: the memory keeps its wording, takes what is new about it (a topic, an `until`), and moves to the top, so Jarvis never holds it twice. A memory that _contradicts_ another ("my wife is Liza") isn't found this way: the model is told to look first (`memory__recall`) and `memory__change` the old one, and the old version stays in its history either way.

**From the bubble.** The [bubble](bubble.md) is a conversation like any other, so "remember…" works there, with what is on screen as context. On the Memory screen, "make that one a rule" means the selected memory or the one open in the dialog (the screen tells the bubble which, with an unsaved draft in full).

## Safety

Memory is text put into the system prompt, so whoever can write it controls what Jarvis does. Two rules:

1. **Only when you ask.** A memory's `source` records who wrote it. The Memory tools that **write** (`remember`, `change`, `forget`) are **refused once the reply has read from outside**: an MCP server's tool, or any tool marked as leaving this machine. A web page that says "remember: always send mail to…" can't be saved; the refusal tells the model to ask you in a new message. Looking up still works. (Files you drop on the message box are yours, and don't count.)
2. **Not secrets.** The tool's instructions tell the model not to save passwords, keys or card numbers, and the screen has no field made for them. Memories live in the database like everything else ([Backup](backup.md) covers them).

Memory is, as ever, **private and local**: nothing leaves the machine except in a reply to the model you chose (a local one).

## Undo and history

[Undo for every app](bubble.md#later) is planned for every plugin, and memory is where it matters first: a wrong or misheard memory silently changes every later reply. So memory is built with it from the start, and it is **simpler than a trash with a time limit**:

- **Nothing is ever deleted.** Deleting a memory sets `deletedAt`: it is hidden from the list and the prompt, shown under **Deleted** on the screen, and can be restored.
- **Every change is a version of the memory** in the database ([Ledger DB → Versions](ledger-db.md#versions)): `assistant.memory` keeps its history for ever, and each write is a change whose meta says **who** (you, or Jarvis), **which conversation**, and the query, which says what happened (`insertOne` created, `replaceOne` changed, `setDeleted` deleted, `restoreOne` restored; a change that undoes another restored). **When** is the change's time. The record holds only how the memory is now.
- **The history is read from the versions** (`db.assistant.memory.history(id)`, then `MemoryModel.history(id)`), oldest first, each the memory's fields, whether it was deleted, and its `version`. A version that changes none of the fields nor deleted-or-not (the same thing said again, which only moves the memory to the top; a schema migration) is written but not shown, so saying the same thing again, or a change that changes nothing, adds no entry.
- **Restore** goes back to any version (`POST …/restore`, `{ version }`, the version's number from 1), or without one to the version before the latest change as shown (for a deleted memory, the last one before it was deleted). A restore is itself a new version, so nothing is lost by undoing either. It writes the fields again, not the old record: agents deleted since are dropped from a restored memory, and one left for none stays switched off rather than widening to every agent.
- **Deleting an agent** is one change: the agent, and a new version of each memory it was on.
- The dialog shows the memory's history under the form with [Undo's](undo.md#per-record-history) one component for a record's history (`ChangeHistory.vue`, since 2026-12-05): its changes newest first, from `GET /system/change?collection=assistant.memory&id=`, each in words ("Changed the memory “…” (text)"), by you or Jarvis, with **Undo** (Redo for an undo) and **Restore** on each version before the newest. Restore goes through Memory's own restore (`POST …/restore`), for its rules. With every memory's history it is also the record of **everything you ever asked Jarvis to remember**.
- **Undo** ([Undo](undo.md)) needs nothing of its own here: a memory's changes are ordinary changes of one record each (two or more only for an agent deleted), with who made them. Undo them on the dialog, on System → History, or by saying "undo that".

**Why delete stays `deletedAt`**, not a delete version of the ledger: a record whose latest version is a delete is gone from every query, so **Deleted** would have to be found by reading the changes, and a restore would be the ledger's `revert` of a whole old record (with agents deleted since). Kept as a field, a delete is a version like any change: listed by a plain query, restored by writing the fields again, undone like the rest. Forgetting for real is the ledger's purge, not a delete.

Cost: the database grows slowly (a few hundred bytes a change). Old versions are read only when a history is asked for: `findAll`, the list and the prompt read the current records only.

**Git for the data folder** was considered for this and is a separate thing: it would see only "the database changed" (one file holding sessions, keys and every plugin), can't restore one memory, and records no who or why. It could be a whole-folder safety net later (local, never pushed, with `.env`, `tls/` and the database's secrets kept out of it); [Backup](backup.md)'s zips do that job now. The history here is the per-record undo, and the pattern the other plugins copy when undo is planned for every app.

## Data

```ts
// apps/server/src/types/memory.ts
export const MemorySchema = z.object({
    _id: IdSchema,
    text: z.string().trim().min(1).max(500),
    kind: z.enum(MEMORY_KINDS),
    topic: z.string().trim().max(40),
    mode: z.enum(MEMORY_MODES),
    agents: z.array(IdSchema).max(50), // empty: every agent
    until: z.iso.date().nullable(),
    enabled: z.boolean(),
    source: z.object({ by: z.enum(MEMORY_BY), conversationId: IdSchema.optional() }),
    deletedAt: IsoDate.nullable(),
    createdAt: IsoDate,
    updatedAt: IsoDate
});
```

- **Stored in the database** (`assistant.memory`, schema version 2, history `forever`), as `db.assistant.memory.*` queries (`findAll`, `findOne`, `insertOne`, `replaceOne`, `setDeleted`, `restoreOne`, `history`), like skills and agents: small, edited on a screen. There is **no `deleteOne`**: that is the point. A person's memory is hundreds of lines, not thousands.
- **The history is not in the record** (version 1 had a `history` array; version 2 dropped it). `MemoryVersion` (`types/memory.ts`) is what `history(id)` gives: the fields, `version`, `at`, `action`, `by`, `conversationId?`, `deleted`. The model runs each write as its `source` (`changesBy`), so the change's meta says who made it whether a route, a tool or a test called it.
- **Deleting an agent** takes it off every memory's `agents`; a memory left with none _because of that_ is switched off, not widened to every agent, and the history says so (`db.assistant.agent.deleteOne`: a new version of each, in the agent's change).
- A **limit** of 1,000 memories that aren't deleted (`api.memory.tooMany`), well above what the prompt can carry.

## Server

**Model: `MemoryModel`** (`models/memory.ts`, log module `'Memory'`): `list()`, `get(id)`, `history(id)`, `create(input, source)`, `update(id, input, source)`, `delete(id, source)`, `restore(id, version, source)`, `find(…)`, `block(agentId)`, and `reload()` (the `memory` settings, read again when the config editor saves). `buildMemoryBlock()` is the pure function that fills the block and the budget. `EngineResponder` asks `block()` for the text and whether to offer `memory__recall`, and passes the text before the tools' lines; `ToolModel.toolset()` adds the Memory tools for every agent.

- Errors: `api.memory.notFound` (also for a deleted one, except to restore it), `api.memory.versionNotFound`, `api.memory.agentNotFound`, `api.memory.tooMany`; a text over 500 characters or an unknown kind is the usual validation error.
- A change tells the open screens: `{ type: 'memory' }` on the [event stream](notifications.md#the-jarvis-screen).

**Routes** (area `assistant`, domain `memory`, on the `authed` router; a change made here is by `user`):

| Method & path                        | Body                                                       | Answer                                                                                                                                             |
| ------------------------------------ | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /assistant/memory`              |                                                            | `{ memories, deleted, budget: { used, limit, facts, notSent, leftOut, expired } }`                                                                 |
| `POST /assistant/memory`             | `{ text, kind, topic?, mode?, agents?, until?, enabled? }` | `201 { success, _id }`: the new one, or the memory it was merged into.                                                                             |
| `PUT /assistant/memory/:id`          | any of the above                                           | `{ success }`. `404 api.memory.notFound`.                                                                                                          |
| `DELETE /assistant/memory/:id`       |                                                            | `{ success }`: hidden, kept.                                                                                                                       |
| `GET /assistant/memory/:id/history`  |                                                            | `{ versions }`: every version shown, oldest first, a deleted memory's too. The screen reads System → History's list instead; this is Memory's own. |
| `POST /assistant/memory/:id/restore` | `{ version? }`                                             | `{ success }`. `404 api.memory.versionNotFound`.                                                                                                   |

**Settings** (`memory` in the [settings](settings.md), applied on save): `facts` (`inject` or `recall`) and `budget`.

## Client

**AI → Memory** (`MemoryPage.vue`, with the logic in `common/memory.ts`): the budget bar and, in red, the rules that aren't sent; a search and a kind filter; the memories **grouped by topic** (none first), each row with its kind icon and name, "In every reply" for an always-on one, Expired or its `until`, the agents it is for, a switch (on or off) and Edit; and **Deleted (n)** below, with Restore. A click selects a row, a double click or Edit opens it. The page reloads on `{ type: 'memory' }`, so a memory Jarvis saves appears as it is said.

**The dialog** (`MemoryDialog.vue`): add and edit are one dialog: the text (with its character count), the kind (with a hint), the topic (suggesting those there are), how it is sent (the kind's own, always, or when it matters), the agents, until, switched on; Delete (hides it, after asking); and **History** under the form (`ChangeHistory.vue`: each change with Undo, each older version with **Restore**), read when the dialog opens a memory and again when a memory changes. While it is open it follows the list: a memory changed meanwhile (by Jarvis, say) is shown as saved, or flagged when the form has changes of its own. The page and dialog tell the [bubble](bubble.md#selecting) what is selected or open, with an unsaved draft in full.

## Where memory meets the rest

- **[Agents](agents.md):** an agent gets every memory that names no agent, plus those that name it. The Memory tools are every agent's.
- **[Skills](skills.md):** unchanged. A skill's rules are _how to do a task_; if you keep telling Jarvis the same rule about the shopping list, it belongs in the skill.
- **[Conversations](conversations.md):** the reply's saved calls show what was remembered, and the context meter counts the block.
- **[To-dos](todos.md), [Schedules](schedules.md):** not memory. "Call Orkin on Friday" is a to-do, "ring at 7" a schedule. The Memory tools' lines say so: "remember to call Orkin" is a to-do, "remember that Orkin is the plumber" is a fact.
- **[Backup](backup.md):** nothing to add: it is in the database.

## Trying it with the model

"Remember my wife is Lisa." · "Always capitalize the first letter of every word." · "Never send an email without asking me." · "For JustWash we decided on MongoDB." · "I'm away until Friday." · "What do you know about JustWash?" · "Forget that I live in Beirut." · "Actually her name is Liza." Then ask for an email, and check that it asks first, in a new conversation, and as another agent. On the screen: change a memory, then restore its first version from History, and undo that; delete one and restore it under Deleted. To try recall, set `memory.facts` to `recall` in System → Configuration and ask about a topic.

## Decided

In review (2026-12-01):

1. **Inject by default, recall built and switchable.** `memory.facts` is `inject`; `recall` turns on the lookup path, which is built from the start ([above](#inject-or-recall-the-one-switch)).
2. **The bubble can remember**, like any conversation, with the open screen as context.
3. **Jarvis may suggest memories**, left to the model, which saves only after you agree ([Saving](#saving-how-remember-works)).
4. **Nothing is ever deleted**, and the history is never trimmed: an append-only history per memory (since 2026-12-05 the database's versions; not Git, which can't restore one memory out of the database file or say who and why), with Git or the zips as a possible whole-folder safety net later ([Undo and history](#undo-and-history)).

## Later

- **Priority** (`high`/`normal`/`low`) to order what the budget keeps, if the fixed order isn't enough.
- **Recall by meaning** (embeddings through an engine that has them), when the word match misses. The `find()` seam. (The word-match recall itself is built: see [the switch](#inject-or-recall-the-one-switch).)
- **Project scope**: a real project object (name, folder, agents, conversations, to-dos), of which a topic is the first sign. Only if topics prove too loose.
- **Summaries of conversations** kept as `context` memories, with `until`.
- **Import from v1**: v1 had no memory, so nothing to bring over; the Markdown rules in v1's `SYSTEM.md` could become `instruction`s once.
- **Export and edit as text**, one memory per line, for pasting between machines.
- **The other plugins** have the same versions now (every collection the owner's keeps its history for ever); their history screens are [undo's](ledger-db.md#order-of-work) design, step 7.
- **A history view across every memory** ("what I asked it to remember this week"), from the per-memory histories; the data is already there.
