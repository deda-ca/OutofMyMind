# To-do lists

> **Status: built (2026-12-01).** Lists with headings and to-dos (due, priority, pin, steps, notes, who made them), the master to-do built from them, the 📝 To-do tools, **Assistant → To-do**, and v1's to-do files brought over with **Import**. [Stages and the Now board](#stages-and-the-now-board), with dragging, built 2026-12-05. [Decided](#decided) records the choices made in review; [Later](#later) what is designed but not built.

Separate **to-do lists** (Work, Home, JustWash…), each with its own **headings** that group its **to-dos**, so no one list gets overwhelming. On top of them, one **master to-do**: built from all the lists, the important and urgent first, that nobody edits by hand. Ticking a to-do off in the master ticks it off in its list, and the other way round, because they are the same to-do.

Most to-dos are added by talking to Jarvis ("add call Orkin to Home, this week"), so the tools take everything a to-do can be. The screen is for seeing the lists, ticking things off, and quick changes by hand.

```
List (Home)                       ← a "file": separate, its own screen
 └─ Heading (Repairs)             ← groups to-dos; many per list
     └─ To-do (Order window handles · due this week · high · 📌)
```

```mermaid
flowchart LR
    C[Conversation: todo__add, todo__done…] --> M[TodoModel]
    S[To-do screen] --> M
    M --> D[(db.ledger: lists, to-dos)]
    M -->|computed, never stored| X[Master to-do]
    M -->|"event { type: 'todo' }"| E[every open screen reloads]
```

## What v1 did, and what changes

v1 kept to-dos as Markdown files (`todo.md`, `todo-justwash.md`) that the model edited by following the To-do skill, and a **master to-do** as one more Markdown file the model wrote.

| v1                                                                                                                                                                                                                                       | v2                                                                                                                                                                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Markdown edited by the model.** The format drifted: a due date written `DUE:2026-11-30` in the text in one place and `· due …` in another, priority tags on some lines only, empty sections left behind. A tick was read, edit, write. | **Records in the database**, changed only through `TodoModel`. The tools take fields (`due`, `priority`), so the shape can't drift, and a tick is one call.                                     |
| **The master was a copy**, written by the model. It went out of step: items in the master that weren't in `todo.md`, sections in `todo.md` missing from the master, a tick in one not in the other.                                      | **The master is computed**, every time it is shown, from the lists. There is nothing to keep in step: it has no to-dos of its own, only the lists' to-dos, sorted.                              |
| **Priority meant time**: `[P1]` this week, `[P2]` this month, `[P3]` someday; deadlines a separate `due`.                                                                                                                                | **Two things**: when it's due (a day, or "this week", "this month") and how much it matters (high, normal, low). "Not important, later" is low with no date.                                    |
| **The model worked out dates** ("Friday" → 2026-11-13) by itself.                                                                                                                                                                        | **The model never works out a date** (as in [Schedules](schedules.md)): it passes what was said ("friday", "this week", "end of month"), `when.ts` reads it, and the tool answers with the day. |
| Done items kept, moved to the bottom of their section with a done stamp; never deleted.                                                                                                                                                  | Kept: done to-dos stay under their heading, folded into "Done (3)", newest first, until **Clear done**.                                                                                         |
| Added stamp on each line; sub-tasks indented; notes after a dash; reminders were cron jobs named in the line.                                                                                                                            | Created and changed times, **who** made it (you or Jarvis, and the conversation), **steps** (one level of sub-tasks), **notes**. Reminders for a to-do: [Later](#later).                        |
| No screen: the master and lists were read as files.                                                                                                                                                                                      | **Assistant → To-do**: the chosen list in the middle, the lists in the right-hand panel, the master first.                                                                                      |
| The [apps paradigm shift](../../jarvis/docs/apps-paradigm-shift.md) proposed no to-do tools at all (skills over files).                                                                                                                  | **To-do tools**, because a tool enforces what a skill only asks for, and that is exactly where v1 drifted. The model still decides _what_ to add and _where_.                                   |

## The to-do

```ts
interface TodoList {
    _id: Id;
    createdAt: Date;
    updatedAt: Date;
    name: string; // "Home", "Work", "JustWash"; unique
    icon: string; // one emoji, optional ("🏠")
    inMaster: boolean; // its to-dos go into the master (default true)
    sort: 'due' | 'priority'; // how its to-dos are ordered (pinned always first)
    headings: TodoHeading[]; // in order
}

interface TodoHeading {
    _id: Id;
    name: string; // "Repairs", "Health"; unique within its list
}

interface Todo {
    _id: Id;
    createdAt: Date;
    updatedAt: Date;
    listId: Id;
    headingId: Id | null; // null: at the top of the list, under no heading
    title: string; // short, a verb first: "Call Orkin to book an inspection"
    notes: string; // anything else: a phone number, what was decided
    steps: { title: string; done: boolean }[]; // one level of sub-tasks
    priority: 'high' | 'normal' | 'low'; // default normal
    /** When it's due: a day, and how exact it is. "friday" → { day, within: 'day' }; "this week" → its last day, 'week'. */
    due: { day: string; within: 'day' | 'week' | 'month' } | null; // day: YYYY-MM-DD
    pinned: boolean; // first in its heading, and in the master
    /** Its place in the master: auto (by its list), always, or never ("take it off the master" without ticking it). */
    master: 'auto' | 'show' | 'hide';
    done: boolean;
    doneAt: Date | null;
    /** Who made it: you on the screen, or Jarvis in a conversation (a link back to it). */
    createdBy: { kind: 'screen' } | { kind: 'conversation'; id: Id };
}
```

- **Due "this week"** is stored as the week's last day with `within: 'week'`. It shows as "this week", and becomes **overdue** only once the week is over. "This month" the same. A day ("friday", "Dec 24") is overdue the day after.
- **Order within a heading** is worked out by the list's **sort**: **by due date** (the soonest first, then priority) or **by priority** (then the soonest due). Pinned to-dos are always first; then the order they were dragged into when all else is equal ([Dragging](#dragging)). Done to-dos go under **Done (n)**, folded, newest first.
- **The priorities** are one list, `TODO_PRIORITIES` in `apps/shared/src/todo.ts`, most important first (`high`, `normal`, `low`). Adding or renaming one is that list and its text in `en.ts`: the server's checks, the order and the screen follow. The first counts as urgent (no date: the master's This week).
- **A heading is made when first used**: "add X to Home under Garden" makes _Garden_ if Home has none (v1's rule). A list is made only when asked ("make a list for the cottage"), so a typo doesn't make a new list.
- **Deleting a heading** moves its to-dos to the top of the list (no heading); deleting a list deletes its to-dos, and asks first.
- **Size**: at most 50 lists, 50 headings per list, 5,000 to-dos.

## The master to-do

The master is **not stored**: `TodoModel.master()` builds it from the lists each time. It has no to-dos of its own, so it can't go out of step; ticking, pinning or changing one there changes that to-do, in its list.

**What's in it**: every open to-do whose list has `inMaster`, except those set to `master: 'hide'`; plus those set to `master: 'show'` from lists that aren't in it.

**How it's laid out**: in parts by urgency, each to-do showing its list and heading.

```
📌 Pinned        what you pinned, wherever it is
⚠ Overdue        past its due day, week or month
Today            due today
This week        due this week, or high with no date
This month       due this month
Later            the rest: normal or low, no date or further off
```

Within a part: high before normal before low, then by due day, then the order they were dragged into.

**Hiding and showing parts**: each part folds (Later folded by default), and chips at the top show or hide each list ("hide Work at the weekend"). The chips are `inMaster` on the list, so the screen and Jarvis change the same thing.

**What "Jarvis controls the master" means here**: the master's _content_ is always the lists'; what Jarvis controls is what goes in and how it reads.

| You say                                                 | Jarvis does                                                                                |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| "Update the master with Work and Home only"             | `todo__master`: `inMaster` on for Work and Home, off for the rest                          |
| "Put the GST registration on my master"                 | `todo__change`: that to-do `master: 'show'` (its list may be out)                          |
| "Take the closet off the master, it's not for now"      | `todo__change`: `master: 'hide'`; it stays in Home, open                                   |
| "Add buy a vacuum bag to the master"                    | `todo__add`: it must live in a list, so Jarvis picks one (Home) or asks; it's then in both |
| "Done with the vacuum bag" (in the master, or anywhere) | `todo__done`: ticked in Home; gone from the master's open parts                            |
| "What's on my master?" / "What should I do today?"      | `todo__read` with `list: "master"`: the parts, in order                                    |

On the screen the master is **read-only in shape**: no adding, renaming or moving there. You can tick, pin, and **Hide from master** a to-do, since those are the to-do's own.

## The tools

A built-in provider, **📝 To-do** (`todo`):

| Tool             | Effect      | Arguments                                                                                                                                                 | Does                                                                                                                                          |
| ---------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `todo__read`     | read        | `list?` (a name, `"master"`, or `"now"` for the board; none: every list with its headings and counts); `heading?`; `stage?`; `done?`; `search?`           | The to-dos, in the screen's order: id, title, due ("this week", "Fri 4 Dec", "overdue 2 days"), priority, pinned, steps, notes.               |
| `todo__add`      | write       | `list`; `heading?`; `title`; `notes?`; `steps?`; `priority?`; `due?` (what was said: "friday", "this week", "end of month", "2026-12-24"); `pinned?`      | Adds it, making the heading if needed; answers: "Added to Home → Repairs: _Order window handles_, due this week (by Sun 6 Dec), high. Id 42." |
| `todo__change`   | write       | `id` or `title`; any of `add`'s fields; `list?`, `heading?` (moves it); `master?`; `step?`; `stage?` (null: back); `stageNote?`; `estimate?`; `position?` | Changes it; answers with what it is now.                                                                                                      |
| `todo__done`     | write       | `ids` or `titles` (several at once); `undo?`; `note?` ("paid by card", added to its notes)                                                                | Ticks them off (or back on); answers with what was ticked, and from which list.                                                               |
| `todo__delete`   | destructive | `id` or `title`; or `done: true` with a `list` (clear its done to-dos)                                                                                    | Deletes it. Ticking off is the usual way; this is for mistakes and clearing.                                                                  |
| `todo__organize` | write       | `create`, `rename`, `delete` a list or a heading; `move` a heading up or down; a list's `icon`                                                            | Shapes the lists. Deleting a list with open to-dos answers with the count and needs `confirm: true`.                                          |
| `todo__master`   | write       | `lists` (the names to include; the rest are left out), or `include`, `exclude`                                                                            | Sets which lists feed the master; answers with what it now holds.                                                                             |

- **Found by id or title**: exact, then partial, across every list ("the Orkin one"); several matches are listed back for the model to ask which. `list` and `heading` names match the same way ("work" finds _Work_).
- **Dates**: `due` goes through `when.ts` (the one [Schedules](schedules.md) uses), extended with "this week", "next week", "this month", "end of month". The answer says the real day for the model to say back.
- **Who made it**: a to-do added by a tool records the conversation; on the screen, the screen.
- The provider's instructions tell the model: never work out a date, pass what was said; add to an existing heading when one fits, and make a new one only when nothing does; titles short, a verb first; "done with", "finished", "I did" is `todo__done`; a to-do with no list said: ask, unless one list clearly fits.

## The To-do screen

**Assistant → To-do** (area `assistant`, domain `todo`), at `/assistant/todo` (the master) and `/assistant/todo/:id` (a list). The app's standard layout: the page in the middle, the lists in the right-hand panel.

```
┌──────────────────────────────────────────────────────────┬──────────────────────┐
│ ☰ Home                       [By due date ▾] [⚙] [◫]     │ To-do lists [Import] │
│ ▾ Repairs  3                                             │ ★ Master to-do       │
│   ☐ 📌 Order window handles             📅 This week     │ 💼 Work        ⚠1  8 │
│   ☐ ⌃ Call Orkin for an inspection      📅 Fri 4 Dec     │ 🏠 Home            6 │
│   ☐ Clean basement + reorganize                          │ 🧽 JustWash        3 │
│   ┆ Add to Repairs…                                      │ ┆ New list…          │
│   ▸ Done (2)                                             │                      │
│ ▾ Errands  1                                             │                      │
│   ☐ Buy bedding vacuum bag                               │                      │
│        ☑ Measure the closet                              │                      │
│        ☐ Pick a size                                     │                      │
│ ┆ Add a heading…                                         │                      │
└──────────────────────────────────────────────────────────┴──────────────────────┘
```

- **The panel**: ★ Master to-do first, then the lists, each with its open count and, in red, how many are overdue (an eye crossed out: left out of the master). **New list…** at the bottom; **Import** at the top brings a v1 to-do file over as a new list. The list (or master) open last is remembered in this browser (`jarvis.todo.list`): To-do opened from the menu or after a reload opens it again, and the master if it was deleted. On a narrow screen the panel slides over the page, as on every screen.
- **A list**: its headings, each folding (remembered in this browser), with its open to-dos and **Done (n)**; a **+** by the heading (on hover) opens its **Add to <heading>…** box, and the **+** in the header one for no heading. The boxes are hidden until then, since Jarvis adds most to-dos. A row has its box (ticks at once; a to-do ticked stays in its place, struck through, until another list or the master is opened or To-do is left, so a wrong tick is one click to undo; then it is in **Done (n)**), the title (a click selects it for the [bubble](bubble.md#selecting); a double click opens it), the pencil (opens it), the high or low priority mark, its due day (red when overdue, amber today or tomorrow), a notes mark after the title, its steps listed under it (indented further and a size smaller, the done ones struck through), and the pin (on hover; always when pinned). **+ Heading** at the end opens an **Add a heading…** box. The header has **Collapse all** and **Expand all** (for the list or master on screen; also remembered), the order (**By due date**, **By priority**) and ⚙ the list's settings: name, icon, in the master or not, the headings (rename, move up or down, delete, add), **Clear done**, **Delete list**.
- **The text size**, to read the list from further away: A− and A+ in the header (the same as [Read aloud's](reading.md)), or the keys + and − (not while typing in a box or with a dialog open), step the list, its headings and to-dos (not the header or the panel) through 85% to 280%, remembered in this browser apart from Read aloud's (`localStorage`, `jarvis.todo.zoom`).
- **The master**: a button per list to show or leave it out (the list's `inMaster`), then its parts, each folding (Later folded at first), each to-do showing `Home › Repairs`. Ticking, pinning and opening work as in a list.
- **A to-do opened** (its dialog): title, due (no date, today, tomorrow, this week, next week, this month, next month, or a day), priority, steps (tick, rename, remove, add), notes, its list and heading (to move it), its place in the master (as its list, always, never), pinned; who made it (here, Jarvis in a conversation, with a link, or v1) and when, changed and done times; **Delete**.
- **Live**: a change anywhere (Jarvis, another screen) sends `{ type: 'todo' }` on the event stream, and the screen reloads.

## Stages and the Now board

> **Status: built (2026-12-05).** The owner's answers are under [Decided → Stages](#stages-decided); what to try first is under [What to try](#stages-what-to-try), and the choices made while building under [Built: notes](#stages-built-notes).

A list grows, and some of its to-dos are being worked on: not done, so they can't be ticked, and finding them means reading the whole list. **Stages** say where a to-do is between open and done, and the **Now board** shows only those in a stage: a [Kanban](https://en.wikipedia.org/wiki/Kanban_board) board across every list, a column per stage, a card per to-do.

```
▦ Now                                   [Work] [Home] [JustWash]   (the master's chips)
┌ Doing (2) ───────────┬ Next (3) · ~3½ h ─────┬ Waiting (1) ─────────────────────┐
│ GST registration     │ 1. Call the accountant│ Passport renewal                 │
│ Work › Admin · 2 d   │    Work · ~30 min     │ Home · on Service Canada · 12 d ⚠ │
│ Window handles       │ 2. Order vacuum bags  │                                  │
│ Home › Repairs · 5 h │ 3. Fix the gate ~3 h  │                                  │
└──────────────────────┴───────────────────────┴──────────────────────────────────┘
```

### Stages, defined by the owner

- **A stage** is a step between open and done. Jarvis starts with three: **Doing** (being worked on), **Next** (to pick up after, in order) and **Waiting** (blocked on someone or something). The owner renames them, adds more ("Review", "Someday"), reorders, removes them.
- **Kept in the settings** (`todo.stages`, a record like any [setting](settings.md), so a change is undone like any other): each stage `{ id, name, icon, limit? }`, in the board's order. The `id` is made once and never changes, so renaming a stage doesn't touch a to-do. Edited on the Now board's ⚙, and by talking through [setting up by talking](setup-by-talking.md) ("add a Review stage after Doing").
- **Removing a stage** that holds to-dos asks first, and puts them back in their lists with no stage.
- **No stage is the backlog**: a to-do in no stage is an open to-do in its list, as today. **Done is not a stage**: ticking a to-do off (from any stage) is done, as today, and it leaves the board.

### On the to-do

Added to `Todo`, each optional, so existing to-dos read as they are (no stage, no estimate) and nothing is converted: the collection's version is raised with no migration step.

```ts
stage: string | null; // a stage's id; null: the backlog
stageAt: Date | null; // when it entered its stage: "Doing since Tuesday"
stageNote: string; // what it waits on, or where it got to: "on Service Canada"
stageOrder: number; // its place in its column (Next's 1, 2, 3)
estimate: number | null; // minutes: "about 2 hours" → 120
order: number; // its place among to-dos the sort can't tell apart (dragged)
```

And `order: number` on `TodoList`, its place in the right-hand panel.

- **Moving it to a stage** sets `stageAt` to now and puts it last in that column; moving it back to no stage clears the four stage fields. Ticking it done keeps them (History shows where it was), and the board leaves it out.
- **Time spent** is shown for free from `stageAt` ("Doing · 2 d"). Tracking time properly (a timer, hours logged) is [Later](#later).
- **Estimates** add up at the head of each column ("Next · ~3½ h"), to see what fits in a day.

### The Now board

- **A new tab in the panel**, ▦ **Now**, under ★ Master: `/assistant/todo/now`. A column per stage, in the settings' order; the backlog and done aren't on it.
- **A card**: the title, `List › Heading`, the estimate, how long it has been in its stage, its stage note, its due day and priority marks as in a list. A click selects it for the [bubble](bubble.md#selecting); a double click opens it.
- **Moving cards**: dragged between columns and within one (its order), or from a card's menu (**Move to…**, **Back to the list**, **Done**).
- **Filter by list**: the master's chips at the top, so "Work only" is a board for Work. There is one board for all the lists: a **Board** button in a list's header opens the Now board filtered to that list ([Decided](#stages-decided), 3).
- **In a list and the master**: a to-do in a stage shows its stage as a small badge, and the to-do's dialog gets a **Stage** picker, its note and the estimate.
- **A limit**, when a stage has one (`limit`): its column header turns amber past it ("Doing 4 / 3"). A warning only, never refused ([Decided](#stages-decided), 5).

### Dragging

Dragging works on the board and in the lists ([Decided](#stages-decided), 6):

- **To-dos** within a heading, to another heading, and onto another list in the panel;
- **headings** within a list;
- **the lists** in the right-hand panel;
- **cards** on the board, between columns and within one.

Every drag has a way without the mouse: a to-do's and a card's **Move to…** menu, the list's ⚙ for headings, so dragging is never the only way.

Built with the browser's own (HTML5) drag and drop, with no library: nothing more to load, and it works the same on every screen that has a mouse. With the keyboard, **Alt+↑ / Alt+↓** moves the focused to-do, card or list in the panel a place up or down, and **Alt+← / Alt+→** moves a card to the stage before or after.

**Manual order is the tie-breaker.** A list is still sorted by due date or by priority, and pinned is still first. Among to-dos the sort can't tell apart (the same priority, or the same due day), the order they were dragged into wins, in place of "oldest first". The master uses the same order as its last tie-breaker. The order is a field, `order`, on the to-do; headings are already in order on their list; and `order` on the list is its place in the panel.

**Dropping where the sort disagrees:**

- **By priority**: dropping a to-do among to-dos of another priority gives it that priority. That is what the drop says.
- **By due date**: dropping it among to-dos due another day does **not** change its due date (a date is too important to change by a slip of the mouse). It lands at the nearest place its own due day allows: just after the last to-do due before it, or just before the first due after it. The screen never fights the drop: the to-do stays where it lands, as near as it can be to where it was dropped.

### By voice

The 📝 To-do tools gain the stages, so Jarvis answers with the short list, not the whole one:

| You say                                     | Jarvis does                                                                  |
| ------------------------------------------- | ---------------------------------------------------------------------------- |
| "What am I working on?" / "What's next?"    | `todo__read` with `list: "now"`: the board, a column at a time, each short   |
| "Start the GST registration"                | `todo__change`: `stage: "Doing"`                                             |
| "Put the gate next" / "make it first"       | `todo__change`: `stage: "Next"`, `position: 1`                               |
| "The passport is waiting on Service Canada" | `todo__change`: `stage: "Waiting"`, `stageNote: "on Service Canada"`         |
| "That'll take about two hours"              | `todo__change`: `estimate: "2 hours"` (said, read by the code, as due dates) |
| "Back to the list" / "not now"              | `todo__change`: `stage: null`                                                |
| "Done with the window handles"              | `todo__done`, as today                                                       |

Stages are named by their names, matched as lists are ("doing" finds _Doing_); the tool's description lists the stages there are, so a stage the owner added is known at once.

### Order of work

1. **Server**: the fields, `todo.stages` in the settings with the three to start, moving and ordering (stages, headings, lists, and the manual order), the tools. Tests.
2. **API client**, then **the screen**: the ▦ Now tab, cards, dragging on the board and in the lists, the stage badge and the dialog's fields, the stages' editor.
3. **Tried by the owner**: by voice and on the board.

<a id="stages-decided"></a>

### Decided

By the owner, 2026-12-05:

1. **Stages are the owner's**: start with Doing, Next and Waiting; renamed, added and removed by the owner.
2. **The board is a new tab**, ▦ Now.
3. **One board for all the lists, filtered by list** (the master's chips). No board per list: a **Board** button in a list's header opens the Now board filtered to that list.
4. **Estimates now; time tracking Later.**
5. **No limit by default**; a limit per stage is a setting, a warning only.
6. **No nudge for now**: no daily check, no notification of its own. The Waiting nudge comes with the daily summary ([Later](#later)).
7. **Dragging on the board and in the lists**: to-dos (within a heading, to another heading, to another list), headings, the lists in the panel, and cards. Manual order is the tie-breaker after the list's sort; a drop into another priority group sets that priority; a drop among another due day never changes the due date ([Dragging](#dragging)).

<a id="stages-what-to-try"></a>

### What to try

- **On the board**: open ▦ **Now** in the panel. It is empty at first: put a to-do in **Doing** from its ⋮ **Move** menu in a list, or from its dialog's **Stage**. Drag cards between the columns and within one; give one an estimate in its dialog ("2 h") and see the column add it up. On ⚙, rename **Next**, add **Review**, give **Doing** a limit of 1 and put two cards in it (its header turns amber), then remove **Review** while it holds a card (it asks first). Click a list's chip to hide it; in a list, **Board** opens the board showing that list only.
- **Dragging in a list**: in a list sorted by priority, drag a normal to-do among the high ones (it becomes high), and two to-dos of the same priority past each other (they stay where dropped). In a list sorted by due date, drag one among to-dos due another day: it lands at the nearest place its own day allows, its day unchanged. Drag a to-do onto another heading, and onto another list in the panel; drag a heading, and a list in the panel. Then with the keyboard: focus a row and press Alt+↑.
- **In History**: each move reads as one line, "Moved _GST registration_ to Doing", "Moved _Fix the gate_ to Home › Repairs", "Reordered _Call the accountant_"; each is undone with **Undo**.
- **By voice**: "what am I working on?", "start the GST registration", "put the gate next, first", "the passport is waiting on Service Canada", "that'll take about two hours", "back to the list", "add a Review stage after Doing".

<a id="stages-built-notes"></a>

### Built: notes

Choices made while building, for the owner to check:

- **The manual order costs nothing until used.** A to-do's `order` is null until it is dragged, and its creation time stands in for it, so the old "oldest first" is the starting order and nothing was converted. A drop takes the midpoint between its two neighbours, so a drag writes one record; only when there is no room left are the neighbours numbered again (1024 apart), in the same change. `stageOrder` in a column works the same way.
- **The collections' versions were raised** with no migration step: `assistant.todo` 2, `assistant.todoList` 2, `settings.section` 3 (for the new `todo` section; 2 was the workspace's). Old records read with the new fields' defaults (no stage, no estimate, order 0 for a list: the panel stays alphabetical until a list is dragged).
- **A stage's id** is made from its name the first time (`review`, then `review-2`), never reused, and never changes on a rename. At most 12 stages, a limit from 1 to 99.
- **Entering a stage clears its note** (a note belongs to the stage it was written in) and puts the to-do last in the column. **A done to-do can't enter a stage**; ticking one done keeps its stage fields, so ticking it back puts it back on the board where it was.
- **A stage removed in Configuration**, or by `settings__set`, leaves its to-dos with an id no stage has: they read as no stage (off the board, no badge) until moved. Only the board's ⚙ clears them, in the same change as the settings, so one Undo brings both back.
- **The board's chips** hide lists on the board only (kept in the address, `?list=1,3`, so **Board** from a list is a link); they don't change which lists feed the master.
- **The master is not draggable**: its order is computed from the lists, so a drag there would have nowhere to go. Its rows get the stage menu only.
- **History**: a move names where it went ("to Doing", "to Work › Admin"); a move within the same place reads "Reordered". The moved to-do is written first in its change, so the change is named after it, not after a neighbour renumbered with it.
- **Not built**: a voice way to reorder the lists in the panel (it is a drag, or Alt+↑/↓), and opening the board from Jarvis with `screen__open` (Jarvis reads it with `todo__read`, `list: "now"`).

## Bringing v1's lists over

**Import** (in the panel) takes a v1 to-do file (`todo.md`, `todo-justwash.md`) and makes it a new list (`utility/todo-import.ts`, `TodoModel.importList`). It reads v1's format as it was written, including where it drifted:

- `# To Do - JustWash` names the list ("JustWash"; a name already taken gets " (2)"); `## …` are the headings, in order.
- `- [ ]` and `- [x]` are to-dos, open and done; indented ones under a to-do are its **steps**; other indented lines its **notes**.
- `· added …` and `· done …` become its created and done times; `· due …` and `DUE:…` in the text its due day; `[P1]`, `P1`, `[P2]`, `[P3]` high, normal, low. A note after a stamp ("done 2026-11-09 20:00 — took 45 minutes") goes to its notes.
- Each is marked as brought over from v1. Lines it doesn't know (v1's conventions paragraph) are left out.

## Code

| Piece                                                             | Where                                                                                                                                                 |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| The shared rules: priorities, sorts, the master's parts, due days | `apps/shared/src/todo.ts`: `TODO_PRIORITIES`, `TODO_SORTS`, `masterPart`, `compareTodos`, `compareMaster`, `endOfWeek`                                |
| The manual order, stages, estimates                               | `apps/shared/src/todo.ts`: `orderKey`, `orderBetween`, `orderAt`, `placeDrop`, `compareCards`, `TODO_DEFAULT_STAGES`, `parseEstimate`, `estimateText` |
| The stages' setting                                               | `todo.stages` in `SettingsSchema` (`config.ts`), `TodoSettingsSchema` (`types/todo.ts`); applied through `settings.onChange('todo', …)`               |
| History's lines for a move ("Moved … to Doing", "Reordered")      | `verbs` in `apps/server/src/db/naming.ts`; `placeOf` in `models/change.ts`                                                                            |
| Types                                                             | `apps/server/src/types/todo.ts`: `TodoListSchema`, `TodoSchema`, the create, update and import schemas                                                |
| Due days said ("this week", "end of month", "Dec 24")             | `apps/shared/src/when.ts` (`@jarvis/shared`): `parseDue`, `describeDue`                                                                               |
| v1's files                                                        | `apps/server/src/utility/todo-import.ts`: `parseV1Todo`                                                                                               |
| The rules: lists, headings, to-dos, the master, finding           | `apps/server/src/models/todo.ts`: `TodoModel`                                                                                                         |
| The tools                                                         | `apps/server/src/tools/todo.ts`: `TodoProvider`                                                                                                       |
| Data                                                              | `db.assistant.todoList.*`, `db.assistant.todo.*` in `Database`                                                                                        |
| Live updates                                                      | `{ type: 'todo' }` on the event stream (`models/event.ts`); `onScreenEvent('todo', …)` in the client                                                  |
| Log module                                                        | `'Todo'` in `LOG_MODULES`                                                                                                                             |
| API client                                                        | `api.todo.*`                                                                                                                                          |
| Screen                                                            | `apps/client/src/pages/assistant/TodoPage.vue`, `TodoRow.vue`, `TodoDialog.vue`, `TodoListDialog.vue`, `common/todo.ts`                               |
| The Now board, its ⚙, the Move menu                               | `TodoBoard.vue`, `TodoStagesDialog.vue`, `TodoMoveMenu.vue`                                                                                           |
| Dragging (HTML5, no library)                                      | `apps/client/src/pages/assistant/common/todo-drag.ts`: what is dragged, where it would land, `dropIndex`                                              |

### Routes (area `assistant`, domain `todo`, on the `authed` router)

| Route                                         | Body                                                                      | Answer                                                                                                                    |
| --------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/assistant/todo/list`             |                                                                           | `{ lists }`: each with its headings, open and overdue counts.                                                             |
| `POST /api/v1/assistant/todo/list`            | `{ name, icon? }`                                                         | `{ _id }`. `409 api.todo.listTaken`; `400 api.todo.tooMany`.                                                              |
| `POST /api/v1/assistant/todo/list/import`     | `{ name?, markdown }`                                                     | `{ list, todos }`: the new list. `400 api.todo.importEmpty`.                                                              |
| `GET /api/v1/assistant/todo/list/:id`         |                                                                           | `{ list, todos }`: open in the list's order, then done. `404 api.todo.listNotFound`.                                      |
| `PUT /api/v1/assistant/todo/list/:id`         | any of `{ name, icon, inMaster, sort, headings }`                         | `{ success }`. `headings` is all of them, in order. `409 api.todo.headingTaken`.                                          |
| `DELETE /api/v1/assistant/todo/list/:id`      |                                                                           | `{ success }`: the list and its to-dos.                                                                                   |
| `DELETE /api/v1/assistant/todo/list/:id/done` |                                                                           | `{ deleted }`: Clear done.                                                                                                |
| `POST /api/v1/assistant/todo/list/:id/move`   | `{ index }`                                                               | `{ success }`: its place in the panel.                                                                                    |
| `GET /api/v1/assistant/todo/master`           |                                                                           | `{ parts: [{ part, todos }], lists }`, each to-do with its list's and heading's names.                                    |
| `GET /api/v1/assistant/todo/now`              |                                                                           | `{ columns: [{ stage, todos, minutes }], lists }`: the Now board.                                                         |
| `GET /api/v1/assistant/todo/stages`           |                                                                           | `{ stages }`, each with `count`, the open to-dos in it.                                                                   |
| `PUT /api/v1/assistant/todo/stages`           | `{ stages: [{ id?, name, icon?, limit? }], confirm? }`                    | `{ success }`. One left out holding to-dos: `409 api.todo.stageInUse` without `confirm`. `409 api.todo.stageTaken`.       |
| `POST /api/v1/assistant/todo/item`            | `{ listId, headingId?, title, notes?, steps?, priority?, due?, pinned? }` | `{ _id }`. `due` is a day and `within`: the screen picks them, so nothing is parsed.                                      |
| `PUT /api/v1/assistant/todo/item/:id`         | any of the above, `done`, `master`, `stage`, `stageNote`, `estimate`      | `{ success }`. `404 api.todo.notFound`; `400 api.todo.stageNotFound`, `stageDone`.                                        |
| `DELETE /api/v1/assistant/todo/item/:id`      |                                                                           | `{ success }`.                                                                                                            |
| `POST /api/v1/assistant/todo/item/:id/move`   | `{ listId?, headingId?, index? }`                                         | `{ success }`: dragged in a list; `index` among the open to-dos of where it lands. A drop among another priority sets it. |
| `POST /api/v1/assistant/todo/item/:id/stage`  | `{ stage, index?, note? }`                                                | `{ success }`: moved on the board; `stage` null: back to its list.                                                        |

## Trying it with the model

"Make a Work list", "add register for GST to Work, high, by the end of the month", "add call Orkin to Home under Repairs, this week", "what's on my master?", "done with Orkin" (gone from the master, ticked in Home), "take the closet off the master", "update the master with Work and Home only".

## Decided

In review (2026-12-01):

1. **Layout**: the app's standard one: the list in the middle, the lists in the right-hand panel, the master first.
2. **Ticking in the master**: yes; it is the same to-do as in its list.
3. **Priorities**: high, normal, low, kept in one place (`TODO_PRIORITIES`) so they are easy to add to or change.
4. **Steps**: yes, one level, as in v1.
5. **v1's lists**: imported with their stamps, through **Import** on the screen.
6. **Order**: pin, and sort each list by due date or by priority. (Dragging came with [Stages](#stages-decided), 7: the dragged order breaks ties.)

## Later

- **Time tracking** for a to-do in a stage: a timer, hours logged, an estimate against what it took ([Stages](#stages-and-the-now-board)).
- **Reminders for a to-do**: "remind me about the passports on Friday" makes a [schedule](schedules.md) linked to the to-do (`source: { kind: 'todo', id }`), shown on the to-do, and **Done** on its notification ticks it off.
- **Repeating to-dos**: "pay the rent every 1st", back to open each time it's due (reusing `Repeat` from Schedules).
- **A daily summary**: a scheduled task that reads the master each morning and sends today's and the overdue on Telegram (possible already with a task once the tools exist; a ready-made one later). It also carries the Waiting nudge (below).
- **The Waiting nudge** (a stage's `nudgeDays`: to-dos in it longer, listed in the daily summary), built with the daily summary, not as a notification of its own.
- **Jarvis's own order** for the master ("what matters most this week"), if the fixed rules aren't enough: the model ranks, the rules stay the fallback.
- **The master on the timer board** or a tablet view, and to-dos over Telegram with ✓ buttons.
