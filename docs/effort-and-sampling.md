# Effort and sampling

> **Status: built.** As designed here, with the choices in [Decided](#decided); what is left is in [Open questions](#open-questions) and [Later](#later).

Two settings change how a model answers without changing what it is asked:

- **Effort**: how hard it thinks before it answers: not at all, a little, or as long as it needs.
- **Temperature**: how free it is with its words. Low is steady and repeatable; high is varied and inventive.

Both are set the way the model is: a **model** has a default, an **agent** sets its own, and a **conversation** overrides both. Each reply records what it was written with, so you can look back and see what worked.

## Which setting applies

The same order as the model ([Agents → In a conversation](agents.md#in-a-conversation)), one step longer:

1. **The conversation's**, picked under the message box. It overrides everything.
2. else **the agent's**.
3. else **the model's** default.
4. else **nothing is sent**, and the engine does what it is set to do.

- **Each setting is resolved on its own**: a conversation can keep the agent's model and change only the effort, or only the temperature.
- **Picking an agent clears the conversation's model, effort and temperature**, so the agent's own apply together. Picking one after that overrides it again.
- **Retry and Go on** use what applies at that moment, as they do for the model.
- **Agents that run by themselves** (later, in the background) have no conversation, so they use the agent's settings, then the model's defaults.

## Effort

### The levels

| Level      | Meaning                                          |
| ---------- | ------------------------------------------------ |
| _Default_  | Not set here: the next one in the order applies. |
| **Off**    | Answer straight away, without thinking.          |
| **Low**    | A quick think: simple questions, chat.           |
| **Medium** | The usual.                                       |
| **High**   | Think it through: code, maths, plans.            |
| **Max**    | No limit: as long as the model wants.            |

One scale for every model; the server turns it into what each model understands. In code: `EFFORTS = ['off', 'low', 'medium', 'high', 'max']` (`EffortSchema`, `apps/server/src/types/engine.ts`).

### What is sent

Jarvis always speaks OpenAI chat completions ([Engines → The stream](engines.md#the-stream)). The effort adds fields to the request body, the same on every round of a reply that calls tools. Which fields depends on the engine and the model (`effortFields` in `apps/server/src/utility/engine.ts`).

**llama.cpp, a model with levels.** Its chat template lists levels (gpt-oss: `low`, `medium`, `high`). Jarvis sends **`reasoning_effort`**: Off as `"none"` (llama.cpp then turns thinking off), the others as that level or the nearest one the template lists (gpt-oss: Max → `"high"`). llama.cpp refuses a level the template rejects, which is why Jarvis picks the nearest.

**llama.cpp, a model that only thinks or not** (Qwen3). The template has no levels, so `reasoning_effort` would be ignored. Jarvis turns thinking on or off and caps it with a **thinking budget**, in tokens. When the budget runs out, llama.cpp closes the thinking itself (after the budget message) and the model answers:

| Level  | Sent                                                                                 |
| ------ | ------------------------------------------------------------------------------------ |
| Off    | `chat_template_kwargs: { enable_thinking: false }`                                   |
| Low    | `enable_thinking: true`, `thinking_budget_tokens: <low>`, `reasoning_budget_message` |
| Medium | the same with `<medium>`                                                             |
| High   | the same with `<high>`                                                               |
| Max    | `enable_thinking: true`, no budget                                                   |

**Other engines** (Basalt, `openai`) get the standard OpenAI field, `reasoning_effort`: Off → `"none"`, then `"low"`, `"medium"`, `"high"`, and Max → `"xhigh"`. Basalt serves standard OpenAI, so it is assumed to work like any other.

**Anthropic** (the `anthropic` kind, [Engines → The Anthropic dialect](engines.md#the-anthropic-dialect)): Off → `output_config.effort: "low"` with no thinking setting (the newest Claude models can't turn thinking off); Low, Medium, High and Max → `thinking: { type: "adaptive", display: "summarized" }` with `output_config.effort` at that level. A model that refuses them (or `temperature`) is asked again without them.

**How Jarvis tells the two llama.cpp cases apart.** llama.cpp says what a model's template supports on `GET /props?model=<name>`, in `chat_template_caps.reasoning_effort_levels`. Jarvis reads it with the context size it already reads there, and keeps it for a minute. Asking loads the model, as the reply would anyway. When the answer doesn't come (the engine doesn't say, or fails), the model is taken to have no levels, and gets the budget. There is no flag for "this model can't think"; for such a model, `enable_thinking` and the budget do nothing.

Tried on this machine (Qwen3.6-35B-A3B, whose preset says `reasoning = off`): Off answered with no thinking (10 tokens, 0.7 s); a 64-token budget thought, was cut off, and still answered correctly (78 tokens); no budget thought fully (396 tokens). The request overrides the preset.

**Being cut off can hurt the answer** on a hard question. That is the price of levels on a model that has none: Low is for easy questions.

### The budgets: `ai.thinkingBudgets`

In `config.jsonc`, editable in System → Configuration, and read again when it is saved (like the engines):

```jsonc
"ai": {
    "thinkingBudgets": {
        "low": 1024,     // tokens of thinking at Low
        "medium": 4096,  // at Medium
        "high": 16384,   // at High (Max has no budget)
        "message": "Okay, I have thought enough. Time to answer."
    }
}
```

All four are optional; the values above are the defaults. The message is put at the end of a cut-off thought, on a paragraph of its own, so the answer doesn't start mid-sentence; empty for none. The budgets only apply to models without levels on llama.cpp: a model with its own levels, and other engines, use theirs.

## Temperature

A number from 0 to 2, sent as **`temperature`** on the request; every engine reads it (OpenAI chat completions). llama.cpp's own setting (`temp` in the preset) is what the model uses when Jarvis sends none, so **the model's default temperature is that setting**: there is nothing to add for it. Tried: `temperature: 0` gave the same reply twice, `1.5` gave two different ones, both over the preset's `temp = 0.6`.

Other sampling settings (`top_p`, `top_k`, `min_p`) work the same way and can be added later if they are wanted; the preset holds them for now.

## Data

| Where                         | Field                     | Meaning                                                                                                                         |
| ----------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| A model in a llama.cpp preset | `effort?: Effort`         | The model's default effort. Jarvis's own field: kept in `db.ai.preset`, **not** written to the INI. Duplicate copies it.        |
| An agent                      | `effort?`, `temperature?` | The agent's. `null` in an update clears them, as for `model`.                                                                   |
| A conversation                | `effort?`, `temperature?` | The conversation's override. `null` in `PUT /assistant/conversation/:id` clears them; creating one accepts them beside `model`. |
| A reply (assistant message)   | `effort?`, `temperature?` | What it was written with, after the order above. Absent: nothing was sent.                                                      |
| A model in `GET /ai/engine`   | `effort: Effort \| null`  | The model's default effort, for the picker.                                                                                     |

All optional, so existing data loads unchanged. **Models without a preset** (Basalt's, an `openai` engine's) have no default effort: Jarvis doesn't own their settings.

## Server

- **`EngineModel.chat`** takes `effort` and `temperature` in its options and adds the fields above. `defaultEffort(ref)` gives a preset model's default.
- **`EngineResponder`** resolves both (conversation, agent, model default), passes them to every round, and yields them with the model (`{ model, effort?, temperature? }`), so the reply records them.
- **No new routes and no new error keys.** A value llama.cpp refuses comes back as `api.engine.replyFailed`.

## Client

- **One button for the model, effort and temperature** under the message box, beside the agent picker: it shows all three ("Qwen3 30B · High": the model, and muted the effort the next reply gets, whatever it comes from; the temperature is in the bubble and the tooltip), and its bubble, above it, has the three pickers: **Model**, **Effort** (_Default_, Off, Low, Medium, High, Max) and **Temperature** (_Default_, then 0 to 2). _Default_ says what it comes to and from where: "Effort: High (Coder)", "Effort: Medium (model)". It is `ModelButton.vue` (`apps/client/src/pages/ai/`): it takes the models and the settings and emits what was picked, knowing nothing of where they are kept, so it can go wherever a chat model is chosen.
- **The line under a reply** shows its effort and temperature after the model.
- **The agent dialog**: Effort and Temperature under Model, each with "The model's default" first.
- **The preset dialog** (AI → Engines → Models): Effort beside the model's file, marked as Jarvis's setting, not llama.cpp's.

## Decided

- **One effort scale for every model**, which the server maps, rather than each model's own words.
- **Conversation over agent over model**, for effort and temperature alike, each on its own. The agent's matter on their own because agents will later run without a conversation.
- **A model that only thinks or not gets a thinking budget** for Low, Medium and High, set in `ai.thinkingBudgets`, since its template ignores `reasoning_effort`.
- **Each reply records its effort and temperature**, to compare replies later.
- **The model's default effort is Jarvis's own field**, not in the INI; its default temperature is the INI's `temp`. llama.cpp's own settings stay the fallback for other clients of the gateway.

## Open questions

- **Are 1k, 4k and 16k right for Qwen?** Try them on real questions and change `ai.thinkingBudgets`.
- **Per-model budgets**, if one model needs other budgets than the rest.
- **A default effort for models without a preset** (Basalt's): a small per-model map in `db.ai`, if it is wanted.

## Later

- Check Basalt honours `reasoning_effort`, and map it differently if not.
- `top_p`, `top_k` and `min_p` beside temperature, if wanted.
- Per model, which effort its replies used, with their thinking time and tokens, to see what works best.
