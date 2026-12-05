# Agents

> **Status: built.** As designed here, with the choices in [Decided](#decided). [Later](#later) lists what comes next.

An **agent** is a named set of instructions Jarvis replies with: who it is in this conversation, and how it answers. A conversation uses one agent, the way it uses one model. **Jarvis** is the built-in agent, used unless another is picked. You might add a **Chef** that answers about recipes, or a **Coder** that writes code and defaults to a larger model.

Agents live under **AI → Agents**.

## What an agent is, now and later

This first version keeps only what a reply needs today:

| Field         | Now | Meaning                                                                                                      |
| ------------- | --- | ------------------------------------------------------------------------------------------------------------ |
| `name`        | ✅  | Shown in the picker, the list, and under its replies. Unique.                                                |
| `icon`        | ✅  | An emoji (one or two characters): shown with its name. Text only, so nothing is loaded from elsewhere.       |
| `description` | ✅  | One line, shown in the list and the picker's tooltip.                                                        |
| `prompt`      | ✅  | Its instructions: added to the system prompt after the [shared instructions](#the-system-prompt).            |
| `model`       | ✅  | Optional (`<engine>/<model>`): the model it replies with. Empty: `ai.defaultModel`.                          |
| `voice`       |     | Later, with [Jarvis speaks](engines.md#order-of-work): its text-to-speech model and voice.                   |
| `tools`       | ✅  | The tools it has (full names, `workspace__write`): exactly these. See [Tools and skills](#tools-and-skills). |
| `skills`      | ✅  | The skills it has (by id). See [Tools and skills](#tools-and-skills).                                        |
| `temperature` |     | Later, if needed: sampling settings. The engine's own settings apply until then.                             |

The fields marked "later" are added when the feature they belong to is built, as optional fields, so agents saved before still load.

**Compared with v1.** v1 kept each agent in a Markdown file (`agents/<id>.md` with frontmatter) and the shared text in `SYSTEM.md`, read again whenever a file changed. That made agents editable in a text editor, but meant parsing frontmatter, watching files and handling half-written edits. Here agents are ordinary records in the database, edited on the Agents screen, like every other piece of v2 data. Kept from v1: the shared text, the built-in Jarvis agent that can't be deleted, the icon, the optional model. Left out for now: voice and temperature (added later, above), HTML comments in the text, and a separate speech model.

## The system prompt

Every reply starts with one **system message**, built from two parts:

1. **Shared instructions**: one text for every agent and conversation. Who Jarvis is, that it runs locally and privately, how to answer. Edited at the top of the Agents screen.
2. **The agent's prompt**, after a blank line.

Both may use placeholders, filled in when the reply is asked for:

| Placeholder | Becomes                                                      |
| ----------- | ------------------------------------------------------------ |
| `{{user}}`  | Your first name (`auth.user.firstName` in `config.jsonc`).   |
| `{{agent}}` | The agent's name.                                            |
| `{{date}}`  | Today's date, with the weekday (`Monday, 30 November 2026`). |
| `{{time}}`  | The time the message was sent (`14:30`).                     |

An unknown `{{…}}` is left as written. Either part may be empty; both empty sends no system message.

The first start writes default shared instructions, similar to v1's (who Jarvis is, that it runs on your own computer, short and direct answers, that a ` ```mermaid ` block is shown as a diagram). Editing them takes effect on the next reply.

The system message is never stored with the conversation: it is built for each reply from the agent as it is then. So editing an agent changes the next reply of every conversation that uses it. Its tokens count in the reply's `inputTokens`, so the [context meter](conversations.md#reply-stats) includes them.

## In a conversation

- **The agent picker** sits beside the model picker under the message box: the icon and name of each agent, Jarvis first. A new conversation starts with the default agent.
- **Picking an agent** saves it to the conversation (`agent` on the conversation), as picking a model does. It applies from the next reply; earlier replies stay as they were.
- **Which model replies:** the model picked in the conversation, else the agent's model, else `ai.defaultModel`. Picking an agent **clears** a model picked earlier in that conversation, so the agent's own model applies. Picking a model after that overrides it again.
- **Effort and temperature** follow the same order, with the model's own default last; picking an agent clears the conversation's too ([Effort and sampling](effort-and-sampling.md)).
- **Each reply records its agent** (`agent` on the assistant message, as it records `model`), and the line under a reply shows the agent's icon and name before the model.
- **A deleted agent:** conversations that used it reply with the default agent from then on. Their old replies still show the name they were written under.

## Tools and skills

Three layers, each with its own screen ([Tools](tools.md), [Skills](skills.md)):

- A **tool** is something Jarvis can **do**: a function the server runs when the model asks (write a file, work out a sum, check the weather). Each has an [effect](tools.md#effects), and can be switched off for every agent.
- A **skill** says **how** to do a task: instructions (with any templates), and the tools it needs.
- An **agent** says **who** replies, and **which tools and skills** it has.

An agent has **exactly the tools it lists** (`tools`); there is no "every tool", so a new MCP server gives no agent anything until you add it. The built-in Jarvis starts with every built-in tool but ⚙️ Settings and 🔐 Vault's, which you tick for it ([Setting up by talking](setup-by-talking.md)). A tool is offered only while it is on and its effect is on ([Tools](tools.md#effects)). The one exception to "exactly the tools it lists" is the 🧠 [Memory](memory.md) tools: remembering is every agent's, so they are offered to every agent without being listed.

An agent's **skills** (`skills`) get only the agent's tools: a skill never adds one. A skill that needs a tool the agent doesn't have is still offered, and the model is told which tools it can't use ([Skills → Tools](skills.md#tools)).

The Agents dialog has both: the tools, chosen with [the tool picker](tools.md#the-tool-picker) (All tools, No tools, or Only these, by provider with each one's effect); and the skills, each with a warning when it needs a tool the agent lacks.

## Data

```typescript
// apps/server/src/types/agent.ts (sketch)
export const AgentSchema = z.object({
    _id: IdSchema,
    name: z.string().trim().min(1).max(60),
    icon: z.string().trim().max(16), // an emoji; '' for none
    description: z.string().trim().max(200),
    prompt: z.string().max(20_000),
    model: ModelRefSchema.optional(),
    /** The built-in agent: can be edited, not deleted. Exactly one. */
    builtIn: z.boolean(),
    /** The agent new conversations start with. Exactly one. */
    isDefault: z.boolean(),
    createdAt: IsoDate,
    updatedAt: IsoDate
});
```

- **Stored in the database** (`assistant.agent`), as `db.assistant.agent.*` queries (`findAll`, `findOne`, `insertOne`, `update`, `setDefault`, `deleteOne`), plus `db.assistant.sharedPrompt` (`get`, `set`) for the shared instructions. Agents are few and small, so they belong in the database, not files of their own like conversations.
- **Ids** are numbers from `generateId()`, like every record. The conversation stores the agent's `_id`.
- **The first start** (or a database without agents) seeds **Jarvis** (`builtIn` and `isDefault`, empty prompt, no model: the shared instructions already say who Jarvis is) and the default shared instructions.
- **Conversations** gain `agent?: Id` (absent: the default agent). **Assistant messages** gain `agent?: { _id, name, icon }`, a copy taken when the reply is written, so a reply still shows its agent after the agent is renamed or deleted.

## Server

**Model: `AgentModel`** (`models/agent.ts`, log module `'Agent'`): `list()`, `get(id)`, `create(input)`, `update(id, input)`, `delete(id)`, `setDefault(id)`, `setSharedPrompt(text)`, `resolve(id?)`, which returns the agent a reply uses (that one, else the default), and `systemPrompt(agent)`, which builds its system message. `start()` seeds Jarvis and the shared instructions.

- `delete` refuses the built-in agent (`api.agent.builtIn`) and the default one (`api.agent.isDefault`: make another the default first).
- A name used by another agent is refused (`api.agent.nameTaken`), compared without case.
- `api.agent.notFound` for an id that isn't there.

**The responder.** `EngineResponder` asks `AgentModel.resolve(conversation.agent)` for the agent, builds the system message (shared instructions + its prompt, placeholders filled), sends it before the conversation's messages, and yields `{ agent }` with `{ model }` so the reply records both. The model is chosen as in [In a conversation](#in-a-conversation).

**Routes** (area `assistant`, domain `agent`, on the `authed` router):

| Method & path                        | Body                                             | Answer                                                           |
| ------------------------------------ | ------------------------------------------------ | ---------------------------------------------------------------- |
| `GET /assistant/agent`               |                                                  | `{ sharedPrompt, agents: Agent[] }` (Jarvis first, then by name) |
| `POST /assistant/agent`              | `{ name, icon?, description?, prompt?, model? }` | `201 { success, _id }`                                           |
| `PUT /assistant/agent/:id`           | any of the above                                 | `{ success }`                                                    |
| `DELETE /assistant/agent/:id`        |                                                  | `{ success }`                                                    |
| `POST /assistant/agent/:id/default`  |                                                  | `{ success }`                                                    |
| `PUT /assistant/agent/shared-prompt` | `{ text }`                                       | `{ success }`                                                    |

The conversation's `PUT /assistant/conversation/:id` and `POST /assistant/conversation` accept `agent` beside `model`.

## Client

**AI → Agents** (`/ai/agent`, `pages/assistant/AgentPage.vue`):

```
┌─────────────────────────────────────────────────────────────────┐
│ 🤖 Agents                                             [+ New]    │
│─────────────────────────────────────────────────────────────────│
│ Shared instructions                                    [Save]    │
│ ┌─────────────────────────────────────────────────────────────┐ │
│ │ You are Jarvis, {{user}}'s private assistant. You run…      │ │
│ └─────────────────────────────────────────────────────────────┘ │
│ Sent first in every conversation. {{user}} {{agent}} {{date}}…  │
│─────────────────────────────────────────────────────────────────│
│ 🤖 Jarvis   Default · Built in                        [Edit]     │
│    General assistant                                             │
│ 👨‍🍳 Chef     llama/Qwen3.6-35B-A3B          [Make default][Edit] │
│    Recipes and cooking                                           │
└─────────────────────────────────────────────────────────────────┘
```

- **The list**: each agent's icon, name, description, its model (when it has one), and **Default** / **Built in** badges. **Make default** on the others.
- **New** and **Edit** open one dialog: icon, name, description, model (a select of the chat models, with "The default model" first), and the prompt (a tall textarea, with the placeholders listed under it). **Delete** is in the dialog, except for the built-in and default agents.
- **The shared instructions** are a textarea at the top with its own **Save**.
- **In Conversations**: the agent picker beside the model picker, and the agent's icon and name on the line under each reply.

All text goes in `en.ts` under `assistant.agent.*`, errors under `api.agent.*`.

## Order of work

In the order of [Adding a feature](adding-a-feature.md), each step tested before the next:

1. ✅ **Server.** Types, the `db.assistant.agent` and `sharedPrompt` queries and the seeding, `AgentModel`, routes, error keys. Then the conversation side: `agent` on conversations and replies, the system message in `EngineResponder`, the model order. Tests: the seed, the rules (built-in, default, names), placeholders, the system message the fake engine receives, the model order, a deleted agent.
2. ✅ **API client.** `api.agent.*`, and `agent` in the conversation types.
3. ✅ **Client.** The menu item, the Agents page and its dialog, the agent picker, the agent on each reply.

## Later

- **Voice per agent**: its text-to-speech voice, with [Jarvis speaks](engines.md#order-of-work).
- **Sampling settings** (temperature and the like), if the engines' own settings aren't enough.
- **A preview of the full system prompt** for an agent, with the placeholders filled in, on the Agents screen.
- **Agent per device or wake word** (a kitchen speaker that starts with Chef), with the Devices screen.

## Decided

1. **The shared instructions live in the database** (the `sharedPrompt` setting), edited on the Agents screen (not in `config.jsonc`).
2. **Any agent can be made the default** (one button); Jarvis is the default until another is chosen.
3. **Picking an agent clears a model picked in that conversation**, so the agent's own model applies; picking a model afterwards overrides it again.
4. **Icons are emoji**, typed or pasted.
