# Skills

> **Status: built.** Skills with instructions and templates, the tools each needs, loaded by the model when it needs one (or always), a skills list per agent. [Later](#later) lists what comes next.

A **skill** tells the model **how** to do something: the rules to follow, the templates to fill, and the tools it needs. "Shopping list": where the list is kept, how it is grouped, never to add an item twice. "Meeting notes": the template, what goes in each part, where the file goes.

A skill is **not** a tool, and doesn't run anything. [Tools](tools.md) are what the model can do (write a file); a skill is the know-how for using them on one task (how the shopping list is written). A skill can use the Files tool and still need its rules to know how to format the list.

Skills live under **Assistant → Skills**. An agent has the skills it lists ([Agents](agents.md#tools-and-skills)).

## What a skill is

| Field          | Meaning                                                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`         | Unique (without case). What the model loads it by, and what the screens show.                                                                    |
| `icon`         | An emoji.                                                                                                                                        |
| `description`  | One line: what it is for. **The model sees this to decide when to load the skill**, so say when it applies ("Use for the shopping list").        |
| `instructions` | The rules, in Markdown: how to do the task, step by step. `{{user}}`, `{{date}}` and the other [placeholders](agents.md#the-system-prompt) work. |
| `templates`    | Named texts to fill in (`meeting.md`), each up to 20,000 characters, up to 10. Given to the model with the instructions.                         |
| `tools`        | The tools it needs (full names: `files__read`, `files__write`).                                                                                  |
| `alwaysLoad`   | Off: the model loads it when it needs it. On: its whole text is in the system prompt from the start.                                             |

```markdown
Shopping list 🛒
Use for anything about the shopping list: adding, removing, reading it out.
Tools: files__read, files__write

The list is the file `shopping.md`. Read it before changing it.
Group items under these headings, in this order: Produce, Dairy, Pantry, Other.
Never add an item twice: add to its quantity instead ("- eggs ×2").
For a new list, start from the template "shopping.md".
```

## Tools

A skill lists the tools it **needs**; its **agent** decides which it **has**. A skill never adds a tool to an agent: it works with the tools its agent has, as they are allowed then (on, their effect on, [Tools](tools.md#effects)).

When a skill needs a tool its agent doesn't have, the skill is still offered: with only `files__read`, "Shopping list" can still read the list out. When the model loads it, the text ends with the tools it can't use here, so the model says it can't rather than claiming it did:

```
You can't use these tools here: files__write. If the task needs them, tell Ada it can't be done in this conversation.
```

The Agents dialog warns about the same thing beside the skill ("Needs files__write, which this agent doesn't have").

## How the model gets a skill

Small local models have small context windows, so a skill's whole text isn't sent with every message. The system prompt lists the agent's skills, one line each, after its tools:

```
Skills: before a task one of these covers, load it with skill__load and follow it.
- 🛒 Shopping list: Use for anything about the shopping list: adding, removing, reading it out.
- 📝 Meeting notes: Use when Ada asks to write up a meeting.
```

and the model has one more tool, **`skill__load`** (`{ name }`), which answers with the skill's instructions, its templates and the tools it can't use. It is a call like any other: saved on the reply, shown in the transcript (📘 Skills · load), so the model sees it loaded the skill in the turns after. It is offered whenever the agent has skills, and isn't on the Tools screen: it reads only the agent's own skills.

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
    templates: z.array(z.object({ name: z.string().trim().min(1).max(100), content: z.string().max(20_000) })).max(10),
    tools: z.array(ToolNameSchema).max(100),
    alwaysLoad: z.boolean(),
    createdAt: IsoDate,
    updatedAt: IsoDate
});
```

- **Stored in `db.json`** (`assistant.skills`), as `db.assistant.skill.*` queries (`findAll`, `findOne`, `insertOne`, `update`, `deleteOne`), like the agents: few and small, edited on a screen.
- **Deleting a skill** takes it off every agent that has it.
- A tool a skill lists that is gone (a plugin removed) stays on its list, shown as missing.

## Server

**Model: `SkillModel`** (`models/skill.ts`, log module `'Skill'`): `list()`, `get(id)`, `create(input)`, `update(id, input)`, `delete(id)`.

- A name used by another skill is refused (`api.skill.nameTaken`), compared without case.
- `api.skill.notFound` for an id that isn't there.

**The toolset.** `ToolModel.toolset(agent)` builds a reply's `Toolset` from the agent's tools (as allowed now) and its skills (from `SkillModel`). The `Toolset` writes the system prompt's block (tools, then skills) and answers `skill__load`.

**Routes** (area `assistant`, domain `skill`, on the `authed` router):

| Method & path                 | Body                                                                            | Answer                                                              |
| ----------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `GET /assistant/skill`        |                                                                                 | `{ skills: Skill[] }`, by name                                      |
| `POST /assistant/skill`       | `{ name, icon?, description?, instructions?, templates?, tools?, alwaysLoad? }` | `201 { success, _id }`. `409 api.skill.nameTaken`.                  |
| `PUT /assistant/skill/:id`    | any of the above                                                                | `{ success }`. `404 api.skill.notFound`, `409 api.skill.nameTaken`. |
| `DELETE /assistant/skill/:id` |                                                                                 | `{ success }`                                                       |

## Client

**Assistant → Skills** (`/assistant/skill`, `pages/assistant/SkillPage.vue`): a card per skill (icon, name, description, its tools as chips, a tool that is missing or off marked, the agents that have it, **Always load**), **New** and **Edit** opening `SkillDialog.vue`: icon, name, description, the instructions (a tall textarea), the templates (name and text each, **Add template**), the tools (checkboxes by provider, with each one's effect), and **Always load**. **Delete** is in the dialog.

All text goes in `en.ts` under `assistant.skill.*`, errors under `api.skill.*`.

## What v1 did, and what changes

| v1                                                                                                                               | v2                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Markdown files that governed workspace files (the to-do format), with a guard that refused writes until the rules had been read. | A skill is know-how for a task, not tied to a file: instructions, templates and the tools it needs, given to agents.       |
| Files in a folder, read again when they changed.                                                                                 | Records in `db.json`, edited on the Skills screen, as agents are.                                                          |
| The rules were always loaded for the file they governed.                                                                         | Loaded by the model when it needs one (`skill__load`), or always; the agent's tools, not the skill, decide what it can do. |

## Decided

1. **A skill never adds tools.** The agent sets what can be done; a skill only says how.
2. **A skill whose tools the agent lacks is still offered**, with the missing tools named when it is loaded, so the agent can do the part it can and say so for the rest.
3. **Loaded on demand by default**, for small context windows; **Always load** per skill for the short ones used all the time.
4. **Kept in `db.json`**, not files, as agents are.

## Later

- **Import and export as `SKILL.md`** (frontmatter and Markdown, templates beside it), so skills can be shared and dropped in like plugins.
- **Asking before a destructive tool** comes with tools ([Tools → Later](tools.md#later)); a skill can't override it.
