# Skills

> **Status: built.** Skills with instructions (templates in them), the tools each needs, loaded by the model when it needs one (or always), a skills list per agent, and [Jarvis can write and edit them](#editing-skills-with-jarvis) from a conversation or the bubble. [Later](#later) lists what comes next.

A **skill** tells the model **how** to do something: the rules to follow, the templates to fill, and the tools it needs. "Shopping list": where the list is kept, how it is grouped, never to add an item twice. "Meeting notes": the template, what goes in each part, where the file goes.

A skill is **not** a tool, and doesn't run anything. [Tools](tools.md) are what the model can do (write a file); a skill is the know-how for using them on one task (how the shopping list is written). A skill can use the Workspace tool and still need its rules to know how to format the list.

Skills live under **AI → Skills**. An agent has the skills it lists ([Agents](agents.md#tools-and-skills)).

## What a skill is

| Field          | Meaning                                                                                                                                                                                                     |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`         | Unique (without case). What the model loads it by, and what the screens show.                                                                                                                               |
| `icon`         | An emoji.                                                                                                                                                                                                   |
| `description`  | One line: what it is for. **The model sees this to decide when to load the skill**, so say when it applies ("Use for the shopping list").                                                                   |
| `instructions` | The rules, in Markdown: how to do the task, step by step, with any [templates](#templates). Up to 20,000 characters. `{{user}}`, `{{date}}` and the other [placeholders](agents.md#the-system-prompt) work. |
| `tools`        | The tools it needs (full names: `workspace__read`, `workspace__write`).                                                                                                                                     |
| `alwaysLoad`   | Off: the model loads it when it needs it. On: its whole text is in the system prompt from the start.                                                                                                        |

```markdown
Shopping list 🛒
Use for anything about the shopping list: adding, removing, reading it out.
Tools: workspace__read, workspace__write

The list is the file `shopping.md`. Read it before changing it.
Group items under these headings, in this order: Produce, Dairy, Pantry, Other.
Never add an item twice: add to its quantity instead ("- eggs ×2").
For a new list, start from the template "shopping.md".

Template "shopping.md":
```

# Shopping

## Produce

## Dairy

## Pantry

## Other

````
```

## Templates

A template (a text to fill in: the shopping list, the meeting notes) goes **in the instructions**: its name, then its text in a fenced block, as above. Use more backticks for the fence than any run in the text (four if the text has a code block). The dialog shows this under the instructions.

Templates were a separate list until they were merged into the instructions: the model got them as one text anyway, right after the instructions, so keeping them apart changed nothing it saw. They would be worth splitting out again for something only a separate template can do: the model loading one by name only when it needs it, or a tool writing one to a file exactly. A file from before has its templates moved to the end of each skill's instructions when it loads (`Database.connect()`), in the same form.

## Tools

A skill lists the tools it **needs**; its **agent** decides which it **has**. A skill never adds a tool to an agent: it works with the tools its agent has, as they are allowed then (on, their effect on, [Tools](tools.md#effects)).

When a skill needs a tool its agent doesn't have, the skill is still offered: with only `workspace__read`, "Shopping list" can still read the list out. When the model loads it, the text ends with the tools it can't use here, so the model says it can't rather than claiming it did:

```
You can't use these tools here: workspace__write. If the task needs them, tell Ada it can't be done in this conversation.
```

The Agents dialog warns about the same thing beside the skill ("Needs workspace__write, which this agent doesn't have").

## How the model gets a skill

Small local models have small context windows, so a skill's whole text isn't sent with every message. The system prompt lists the agent's skills, one line each, after its tools:

```
Skills: before a task one of these covers, load it with skill__load and follow it.
- 🛒 Shopping list: Use for anything about the shopping list: adding, removing, reading it out.
- 📝 Meeting notes: Use when Ada asks to write up a meeting.
```

and the model has one more tool, **`skill__load`** (`{ name }`), which answers with the skill's instructions (templates in them) and the tools it can't use. It is a call like any other: saved on the reply, shown in the transcript (📘 Skills · load), so the model sees it loaded the skill in the turns after. It is offered whenever the agent has skills, and isn't on the Tools screen: it reads only the agent's own skills.

A skill with **Always load** on is put whole in the system prompt instead, after the list: for a short skill the agent uses all the time, it saves a round.

## Data

```ts
// apps/server/src/types/skill.ts
export const SkillSchema = z.object({
    _id: IdSchema,
    name: z.string().trim().min(1).max(60),
    icon: z.string().trim().max(16),
    description: z.string().trim().max(300),
    instructions: z.string().max(20_000),
    tools: z.array(ToolNameSchema).max(100),
    alwaysLoad: z.boolean(),
    createdAt: IsoDate,
    updatedAt: IsoDate
});
```

- **Stored in the database** (`assistant.skill`), as `db.assistant.skill.*` queries (`findAll`, `findOne`, `insertOne`, `update`, `deleteOne`), like the agents: few and small, edited on a screen.
- **Deleting a skill** takes it off every agent that has it.
- A tool a skill lists that is gone (an MCP server removed) stays on its list, shown as missing.

## Server

**Model: `SkillModel`** (`models/skill.ts`, log module `'Skill'`): `list()`, `get(id)`, `create(input)`, `update(id, input)`, `delete(id)`.

- A name used by another skill is refused (`api.skill.nameTaken`), compared without case.
- `api.skill.notFound` for an id that isn't there.

**The toolset.** `ToolModel.toolset(agent)` builds a reply's `Toolset` from the agent's tools (as allowed now) and its skills (from `SkillModel`). The `Toolset` writes the system prompt's block (tools, then skills) and answers `skill__load`.

**Routes** (area `assistant`, domain `skill`, on the `authed` router):

| Method & path                 | Body                                                                            | Answer                                                              |
| ----------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `GET /assistant/skill`        |                                                                                 | `{ skills: Skill[] }`, by name                                      |
| `POST /assistant/skill`       | `{ name, icon?, description?, instructions?, tools?, alwaysLoad? }` | `201 { success, _id }`. `409 api.skill.nameTaken`.                  |
| `PUT /assistant/skill/:id`    | any of the above                                                                | `{ success }`. `404 api.skill.notFound`, `409 api.skill.nameTaken`. |
| `DELETE /assistant/skill/:id` |                                                                                 | `{ success }`                                                       |

## Client

**AI → Skills** (`/ai/skill`, `pages/assistant/SkillPage.vue`): a card per skill (icon, name, description, its tools as chips, a tool that is missing or off marked, the agents that have it, **Always load**), **New** and **Edit** opening `SkillDialog.vue`: icon, name, description, the instructions (a tall textarea, with how to write a template and an example under it), the tools ([the tool picker](tools.md#the-tool-picker)), and **Always load**. **Delete** is in the dialog.

All text goes in `en.ts` under `assistant.skill.*`, errors under `api.skill.*`.

## Editing skills with Jarvis

Jarvis helps write skills: you say what the task is, it asks what it needs to, shows a draft in the format above, and makes it; later you say "add a rule about duplicates to this skill" and it changes just that. It works from any conversation, and best from the bubble on the Skills screen, where it can see what is open.

**The tools** (provider `skills`, 🧩 Skill editor, [built in](tools.md#built-in-tools); `apps/server/src/tools/skills.ts`). They are on the Tools screen like any others, and an agent has them only when it lists them, so tick them on the Jarvis agent ([Agents](agents.md#tools-and-skills)).

| Tool                | Effect      | What it does                                                                                                                                                                                                                   |
| ------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `skills__guide`     | read        | How a skill is written (`SKILL_GUIDE`): the fields, how to word the description (when to use it, not what it holds), how to lay out the instructions and templates, and every tool a skill may list. Read before writing one. |
| `skills__list`      | read        | Every skill, a line each: id, name, what it is for, the tools it needs.                                                                                                                                                        |
| `skills__read`      | read        | One skill in full, found by its id or its name (or words of it).                                                                                                                                                               |
| `skills__create`    | write       | A new skill. Tools are checked against the tools there are; a name in use is refused.                                                                                                                                         |
| `skills__change`    | write       | Any field. For the instructions, `edits` (replace a passage that is in the text exactly once, all or nothing) and `append` are there so a small change doesn't rewrite 20,000 characters; `instructions` replaces them all.      |
| `skills__delete`    | destructive | Asks first: without `confirm: true` it only says what would go.                                                                                                                                                                |

- **The guide is a tool, not part of the system prompt**, so its text only costs context when a skill is being written. The provider's own lines in the system prompt are short: use the guide first, show a draft, read before changing, never delete without a yes.
- **A change is saved at once**, through `SkillModel`, and tells the open screens (`{ type: 'skill' }` on the [event stream](notifications.md#the-jarvis-screen)), so the Skills screen reloads as Jarvis works. There is no undo yet ([Later](#later)): `skills__change` answers with the skill as it is now, so the conversation shows what it became.
- **A skill a task needs** is still loaded with `skill__load`; these tools are for writing them, not for following them.

**On the Skills screen** the page tells the bubble what is open ([The bubble](bubble.md)): the skills with their ids, which one is **selected** (a click on its card; again or Esc clears; Edit opens it, which selects it too), and, with the dialog open, the skill being edited, and its form when it holds changes that aren't saved (a new skill's draft too), since Jarvis can't read a form any other way. "This skill" means the open one, else the selected one.

**The dialog follows Jarvis.** While it is open it watches the skills ([`syncEditor`](../apps/client/src/pages/assistant/common/skill.ts)): a skill changed meanwhile is shown as saved, unless the form has changes of its own, when it says so and offers **Load the saved version** (saving replaces them); one deleted closes the dialog; and a **new** skill's dialog turns into the skill Jarvis made when exactly one was added. The bubble works over the dialog ([Bubble → Over a dialog](bubble.md#over-a-dialog)).

## What v1 did, and what changes

| v1                                                                                                                               | v2                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Markdown files that governed workspace files (the to-do format), with a guard that refused writes until the rules had been read. | A skill is know-how for a task, not tied to a file: instructions (templates in them) and the tools it needs, given to agents. |
| Files in a folder, read again when they changed.                                                                                 | Records in the database, edited on the Skills screen, as agents are.                                                          |
| The rules were always loaded for the file they governed.                                                                         | Loaded by the model when it needs one (`skill__load`), or always; the agent's tools, not the skill, decide what it can do. |

## Decided

1. **A skill never adds tools.** The agent sets what can be done; a skill only says how.
2. **A skill whose tools the agent lacks is still offered**, with the missing tools named when it is loaded, so the agent can do the part it can and say so for the rest.
3. **Loaded on demand by default**, for small context windows; **Always load** per skill for the short ones used all the time.
4. **Kept in the database**, not files, as agents are.

## Later

- **Undo and a history of changes** to skills, for Jarvis's and your own: today a `skills__change` that replaces the instructions, or a delete, can't be taken back (the model is asked to prefer `edits`, and to ask before deleting). Planned for every app with the change history ([Bubble → Later](bubble.md#later)).
- **Testing a skill**: running a task with it and showing what the model did, to tune the wording.
- **Import and export as `SKILL.md`** (frontmatter and Markdown), so skills can be shared and dropped in like MCP servers.
- **Asking before a destructive tool** comes with tools ([Tools → Later](tools.md#later)); a skill can't override it.
````
