# Conversations

> **Status: built (text, with model replies).** The first version is in place, and replies now come from the chosen model, streamed word by word, with each reply's stats and a context meter ([Replies](#replies), [Reply stats](#reply-stats)). [Later](#later) lists what comes next.

Conversations is the screen where you talk to Jarvis. It replaces the **Live** tab of Jarvis v1 (the `main` branch, `apps/client/src/App.vue` and `components/SessionsPanel.vue`), rebuilt on the v2 architecture.

The first version was **text only**, with an echo for a reply: it set up the structure (storage, model, routes, API client, the screen). Model replies, streamed, were added on top of it ([Engines → Talking to a model](engines.md#talking-to-a-model-conversations)); voice, agents, tools and files come next.

## Scope

**In the first version**

- A list of conversations: start a new one, open, rename, pin and delete.
- One conversation on screen at a time. Its transcript shows every message, formatted as Markdown.
- A message box at the bottom with a **Send** button. Enter sends and Shift+Enter starts a new line.
- Conversations are kept on the server, [one JSON file each](#storage-one-json-file-per-conversation), and survive a restart.
- The reply comes from the conversation's model, written into the transcript as it arrives, with a **Stop** button (see [Replies](#replies)).
- A **model picker** under the message box; under each reply, its model, tokens, speed and time; beside the picker, how full the model's context is ([Reply stats](#reply-stats)).

**Not yet** (see [Later](#later))

- A voice picker.
- The microphone, wake word, speech and speaker badges.
- Tool calls, the document viewer. (Files and drag and drop are built: [Files in conversations](attachments.md).)
- Automatic titles, search, live updates across devices.

## Naming

The domain is **`conversation`**, used in every layer, as the [naming rules](architecture.md#naming-rules) require. v1 called these "sessions", but v2 uses "session" for sign-in sessions (`db.auth.session`), so they are **Conversations** here.

| Layer      | Name                                                                                               |
| ---------- | -------------------------------------------------------------------------------------------------- |
| Types      | `apps/server/src/types/conversation.ts`: `ConversationSchema`, `ConversationMessageSchema`         |
| Data       | `db.assistant.conversation.*` (`JsonDB`), one file each through `JsonFile` (`db/json-file.ts`)     |
| Model      | `apps/server/src/models/conversation.ts`: `ConversationModel`                                      |
| Log module | `'Conversation'` in `LOG_MODULES`                                                                  |
| Routes     | `/api/v1/assistant/conversation…`, handlers in `this.conversation`                                 |
| Error keys | `api.conversation.*`                                                                               |
| API client | `api.conversation.*`                                                                               |
| Client     | `/assistant/conversation`, `pages/assistant/ConversationPage.vue`, `assistant.conversation.*` text |

### Paths follow the menu's areas

Jarvis has one user and no admin, operator or user split, so nothing is under `/admin`. Instead, a path starts with its **area**, the group it sits under in the side menu, and then names its **domain**, in the singular. The client and the API use the same paths, so a screen and its data share a name:

| Area      | Screen (client)                                          | API (`/api/v1/…`)                              |
| --------- | -------------------------------------------------------- | ---------------------------------------------- |
| Assistant | `/assistant/conversation`, `/assistant/conversation/:id` | `/assistant/conversation…`                     |
|           | `/assistant/skill` (placeholder)                         | later                                          |
| System    | `/system/overview` (today's home page: status and cards) | `/system/info`                                 |
|           | `/system/log`                                            | `/system/log`, `/system/log/stream`            |
|           | `/system/config`                                         | `/system/config`, `/system/config/validate`    |
|           | `/system/maintenance`                                    | `/system/maintenance`, `…/backup`, `…/restart` |
| Auth      | `/auth/sign-in`, `/auth/account`                         | `/auth/*` (unchanged)                          |

- **`/` opens `/assistant/conversation`**: talking to Jarvis is the main screen. `/health` stays at the API's top level.
- **The area is in the paths only.** Code keeps naming things by domain, which is unique across the app: `ConversationModel`, `this.conversation` in the router, `api.conversation.*` in the API client, `api.conversation.notFound`, `'Conversation'` in `LOG_MODULES`. The database already groups by area (`db.auth.user`) and does the same here (`db.assistant.conversation`).
- **The menu list says where each screen lives.** `admin-sections.ts` becomes `pages/sections.ts`. Each section has its `area` (`'assistant'`, `'system'`) and each item its `domain` (`'conversation'`, `'log'`), and the routes are built from them as `/<area>/<domain>`. Route names follow: `assistant-conversation`, `system-log`.
- **Text keys follow too.** The menu's labels and home cards move from `admin.nav.*` / `admin.card.*` to `menu.area.<area>`, `menu.item.<domain>` and `menu.card.<domain>`, and a page's text lives under `<area>.<domain>.*` (`assistant.conversation.*`, `system.log.*`). Error keys stay `api.<domain>.*`.
- **Pages move into folders by area**: `pages/assistant/`, `pages/system/`, `pages/auth/`. `AdminLayout.vue` becomes `AppLayout.vue`, and the `Admin` prefix comes off the page names (`LogPage.vue`).
- [Architecture → Naming rules](architecture.md#naming-rules), [Adding a module](adding-a-module.md) and [Client](client.md) are updated to match.

Moving the existing screens and routes is a separate change, made first (see [Order of work](#order-of-work)).

## Data

### Records

```typescript
// apps/server/src/types/conversation.ts (sketch)
export const ConversationRoleSchema = z.enum(['user', 'assistant']);

export const ConversationMessageSchema = z.object({
    _id: IdSchema,
    role: ConversationRoleSchema,
    text: z.string().max(32_000),
    createdAt: IsoDate
});

export const ConversationSchema = z.object({
    _id: IdSchema,
    title: z.string().trim().max(120), // '' until named
    pinned: z.boolean(),
    createdAt: IsoDate,
    updatedAt: IsoDate, // when its last message was added, or it was renamed
    messages: z.array(ConversationMessageSchema)
});

// What the list shows: no messages.
export interface ConversationSummary {
    _id: Id;
    title: string;
    pinned: boolean;
    createdAt: Date;
    updatedAt: Date;
    messageCount: number;
    preview: string; // the first user message, cut to 120 characters
}

export const ConversationUpdateSchema = z.object({ title: z.string().trim().max(120), pinned: z.boolean() }).partial();
// Creating a conversation and sending to one take the same body: the message.
export const ConversationMessageCreateSchema = z.object({ text: z.string().trim().min(1).max(32_000) });
```

- Roles are `user` and `assistant`, the names the model API will use. v1's other entry kinds (`context`, `earlier`, `note`, `files`) come with the features that need them, as new roles or fields.
- A message is **text, stored as written**. The client formats it as Markdown when it shows it. Nothing is stored as HTML.
- Ids come from `generateId()`, for both conversations and messages.
- No `.default()` on these fields (see [Adding a module § Types](adding-a-module.md#1-types)). The model sets the defaults: `title: ''`, `pinned: false`.

### Storage: one JSON file per conversation

Each conversation is one JSON file, `<data>/system/data/conversations/<id>.json`: the whole `Conversation` record (its title, pin, times and messages), encoded with `ConversationSchema` (dates as ISO strings, as in `db.json`). **Every change rewrites that conversation's file in full.** That is simple, and a conversation stays small enough for it. Only that one conversation's file is rewritten, never the others, and never `db.json`.

- **Deleting** a conversation deletes its file. Deleting or editing a single message later is just a change to the record, written in full like any other change.
- **Each write is safe** the way `db.json`'s is: the record is checked by its schema first (an invalid one throws and changes nothing), written to `<id>.json.tmp`, then renamed over `<id>.json`. A crash mid-write can't leave half a file. Mode `600`.
- **Writes are queued per conversation**, so two changes to one conversation (two tabs sending at once) run one after the other, each on the latest data, and none is lost.
- **A damaged or invalid file** is logged and left out of the list, and never overwritten, as `db.json` is. Unlike `db.json`, it doesn't stop the server: one bad conversation shouldn't stop Jarvis.
- **What's in memory:** the summaries (the list), built at start-up by reading each file once and kept current by every write. A conversation's messages are read from its file when it is opened or sent to.
- **No size cap.** A conversation file over 1 MB logs a warning on each write, so we know when full rewrites need revisiting.
- The backup already zips the whole data folder, so these files are included.

**Code.** The safe-write part of `JsonDB` (check with the schema, write the `.tmp`, rename, queue) moves into a small class, `JsonFile<T>` (`apps/server/src/db/json-file.ts`): `read()` (decode with the schema, or `null` when there is no file), `write(value)`, `delete()`, and `settled()` (wait for writes in line). `JsonDB` uses one for `db.json`, so its behaviour doesn't change, and the conversation queries use one per conversation file. The queries are `db.assistant.conversation.*` on `JsonDB`: `findAllSummaries()`, `findOne(id)`, `insertOne(conversation)`, `update(id, { title?, pinned? })`, `appendMessages(id, messages)`, `deleteOne(id)`. Models still never touch a file, as the rules require. Each query returns copies, as the other queries do, and `disconnect()` waits for the conversation writes too.

**Later.** If conversations grow too large for full rewrites, the format can change behind these same queries (for example to append-only [JSON Lines](https://jsonlines.org/)) with no change to the model, routes or client.

## Server

### Model (`ConversationModel`)

| Method                                 | What it does                                                                                                                                                                                                                                                               |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list()`                               | Summaries: pinned first, then by `updatedAt`, newest first.                                                                                                                                                                                                                |
| `get(id)`                              | The conversation and its messages. Throws `api.conversation.notFound` if it is missing.                                                                                                                                                                                    |
| `create(input, events, signal)`        | A new conversation with its first message (and `model`, if chosen), then the reply, as `send`. Returns its `_id` with the end. There are no empty conversations.                                                                                                           |
| `update(id, input)`                    | Rename, pin, or change the model. Renaming sets `updatedAt`; pinning and the model don't, so they don't move an item to the top of its group.                                                                                                                              |
| `delete(id)`                           | Removes it (and stops a reply being written to it).                                                                                                                                                                                                                        |
| `send(id, input, events, signal)`      | Saves the user's message (`events.saved`), then streams the reply (`events.delta`) and saves it with its stats. Resolves with `{ message?, error? }`: a failed reply is returned, not thrown, since the message was saved. Throws only `api.conversation.notFound`.        |
| `retry(id, events, signal, { goOn? })` | Streams the reply to the last message, when it is the user's and has none, or when its reply was [stopped](#retry-and-go-on) (replaced; `goOn` builds on it). Throws `api.conversation.nothingToRetry` otherwise.                                                          |
| `stopReply(id)`                        | Stops the reply being written; it is saved as it is, marked `stopped`. False when none is.                                                                                                                                                                                 |
| `lastOpened()`, `setLastOpened(id)`    | [The last conversation opened](#the-last-conversation-opened), shared by every screen and device; null is New. Setting it to a missing conversation throws `notFound`; a change tells the open screens and the devices' sessions. `delete` clears it when it was that one. |

The database builds the summaries when it connects, and waits for the writes in progress when it disconnects. Sends and retries to one conversation run one at a time, so each reply follows its own message. Aborting `signal` (the client went away) stops the reply as `stopReply` does.

### Replies

The model asks a **responder** for the reply, a piece at a time, so the model never depends on where replies come from:

```typescript
/** One piece of a reply: the model writing it (first), some text, or (at the end) the engine's counts. */
export type ReplyPiece = { model: string } | { text: string } | { stats: ChatStats };

export interface ConversationResponder {
    reply(conversation: Conversation, signal: AbortSignal): AsyncIterable<ReplyPiece>;
}
```

`createModels` gives it `EngineResponder`: the conversation's `model`, else `ai.defaultModel`, on its engine ([Engines → Talking to a model](engines.md#talking-to-a-model-conversations)); no model at all is `api.conversation.noModel`. `EchoResponder` (the message quoted back, a word at a time) stays for tests.

- **Saved once, at the end.** The reply is built up in memory while it streams and saved when it ends, with its `model` and `stats`.
- **Stopped or failed part-way:** what was written is saved, marked `stopped: true`. Stopped before the first word: nothing is saved, unless the model had begun [thinking](#thinking). A reply that ends with no text and no error is `api.conversation.emptyReply`.
- **Length.** A message you type is at most `MESSAGE_MAX` (32,000 characters); a reply may be up to `REPLY_MAX` (200,000), and a model that writes more is stopped there.
- **The model sees** every message with text, in order, as OpenAI chat messages. There is no system prompt yet.

### Thinking

A model that thinks before it answers (Qwen3, DeepSeek, gpt-oss) streams its thinking apart from its answer: llama.cpp and Basalt send it as `reasoning_content` deltas (some servers call it `reasoning`; both are read). Jarvis keeps it:

- **Streamed** as `thinking` events, beside the text's `delta`s, and **saved** on the reply as `thinking` (up to `REPLY_MAX`; past that the rest of the thinking is dropped, but the answer still comes). A reply with tools thinks once per round: each round's thinking after the first starts on a new paragraph, so `thinking` is one text.
- **Timed.** `stats.thinkingMs` adds up each stretch of thinking, from its first word to whatever comes next (text, a tool call or the round's end). The first word of thinking ends the wait (`firstTokenMs`).
- **Never spoken**, and **not sent back** with later messages: chat templates drop past thinking anyway, and it would fill the context. The one exception is **Go on** from a stopped reply ([Retry and Go on](#retry-and-go-on)). **Within a reply**, though, each round's thinking goes back with its tool calls (`reasoning_content` on the assistant message), because models that think between calls expect it.
- **Stopped while thinking**, before any text or tool call, the thinking is still saved, as a reply with no text marked `stopped`, so it isn't lost. The same when the model only thought and gave no answer, with `api.conversation.emptyReply`.
- **On screen**, above the reply's tool calls and text: a block that opens and closes (`ThinkingBlock`). While the model thinks it is open, "Thinking…", following the text; when it answers or calls a tool it closes, and a saved reply's says "Thought for 12 s". Opened, it is the thinking as plain text, scrolling inside the block.

### Retry and Go on

Under a reply that was **stopped** (by Stop, or a failure part-way), when it is the last message, there are two buttons. Both ask again for the reply to your message, and the new reply **takes the stopped one's place** once it is saved. While it is written the stopped one is hidden; if the new one is stopped before it writes anything, nothing is saved and the stopped one comes back.

- **Retry** starts over: the model sees your message as if the stopped reply had never been.
- **Go on** gives the model what the stopped reply had done, as **notes** after your message: its thinking, its finished tool calls with their results, and the text it had written (`earlierNotes`, in `<earlier-thinking>`, `<earlier-tool-call>` and `<earlier-answer>` blocks). It thinks again from the start, but can build on them, and writes its whole answer, since the stopped one is replaced. The notes go only into that request: they are not saved, and your message stays as you wrote it.

This works with every engine, because it is only text in your message. It is not a true continuation: see [Later](#later) for Continue.

Models whose engine doesn't split the thinking out (`<think>` tags in the text, llama.cpp with `--reasoning-format none`) show it as part of the answer: set the engine to split it.

### Reply stats

Each reply is saved with `stats`, so they show for old replies too:

| Field             | From                                                                                                                       |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `durationMs`      | Jarvis: from sending the request to the last word. Always there.                                                           |
| `firstTokenMs`    | Jarvis: from sending the request to the first word (loading the model, reading the prompt).                                |
| `inputTokens`     | The engine's `usage.prompt_tokens` (asked for with `stream_options.include_usage`): the whole conversation read.           |
| `outputTokens`    | The engine's `usage.completion_tokens`: this reply.                                                                        |
| `tokensPerSecond` | llama.cpp's `timings.predicted_per_second`; else `outputTokens` over the time spent writing (`durationMs - firstTokenMs`). |
| `contextSize`     | The model's context window: llama.cpp's `GET /props?model=…` (`n_ctx`), asked after the reply and kept for a minute.       |
| `thinkingMs`      | Jarvis: the time the model spent thinking ([Thinking](#thinking)); only when it thought.                                   |

All but `durationMs` are optional: an engine that doesn't report usage (Basalt, if it ignores `include_usage`) still shows the model and the time. Under each reply the transcript shows **Stopped** (when it was), the model, the tokens written, tokens per second and the time; the tooltip adds the tokens read and the wait for the first word.

**Context meter.** Beside the model picker, a ring and "12.3k / 262k": the last reply's `inputTokens + outputTokens` over its `contextSize`, which is roughly what the next message starts from. Green, amber past 70%, red past 90%. It shows only when the last reply has both numbers and came from the model now chosen (another model has another size).

### Context breakdown

Click the context meter and a bubble lists what the next reply would read, by part, biggest first, one line each: its name, a coloured bar (its share of the whole), its size and its percent, lined up in columns. `GET /assistant/conversation/:id/context` answers `{ parts: [{ key, bytes }], bytes }`, built by `EngineResponder.context` from the same pieces `reply` sends, so the two can't drift apart:

| Part (`key`)      | What it is                                                                                                                                                      |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `instructions`    | The shared instructions (Agents).                                                                                                                               |
| `agent`           | The agent's own prompt.                                                                                                                                         |
| `toolNotes`       | The system prompt's lines about the tools offered.                                                                                                              |
| `skills`          | The skills list, and the skills loaded always, whole.                                                                                                           |
| `toolDefinitions` | The tools' definitions sent with the request (names, descriptions, parameters), `skill__load` included.                                                         |
| `messages`        | Your messages' text.                                                                                                                                            |
| `files`           | The text of your files (`<file>` blocks). An image's data isn't counted.                                                                                        |
| `screen`          | The screens messages were sent from (`<screen>` blocks, [The Jarvis bubble](bubble.md#step-1-the-screen-on-a-message)): the latest in full, earlier ones short. |
| `replies`         | Jarvis's replies' text. The model's thinking isn't sent back, so isn't counted.                                                                                 |
| `toolCalls`       | The calls' names and arguments, and their results, kept in the replies.                                                                                         |

Sizes are **bytes of text**, not tokens: the engine only counts tokens for the whole request, so the bubble shows its total in tokens (the meter's) and the parts as shares. Parts with nothing in them are left out. It is measured when the bubble opens, so it reflects the agent, tools and skills as they are now.

### Routes (on the `authed` router)

| Method & path                                               | Body                               | Answer                                                                                                                                                                                                         |
| ----------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /assistant/conversation`                               |                                    | `ConversationSummary[]`                                                                                                                                                                                        |
| `GET /assistant/conversation/last`                          |                                    | `{ conversation }`: [the last conversation opened](#the-last-conversation-opened), null after New or before any                                                                                                |
| `PUT /assistant/conversation/last`                          | `{ conversation }`                 | `{ success: true }`: makes it the last opened (null: New); `404 notFound` when it doesn't exist; the open screens are told (`lastConversation`)                                                                |
| `POST /assistant/conversation`                              | `{ text, model?, agent?, speak? }` | `201` [stream](#the-stream): a new conversation with its first message, then the reply                                                                                                                         |
| `GET /assistant/conversation/:id`                           |                                    | `Conversation` (with messages)                                                                                                                                                                                 |
| `GET /assistant/conversation/:id/context`                   |                                    | `ContextBreakdown`: [what the next reply reads, by part](#context-breakdown)                                                                                                                                   |
| `PUT /assistant/conversation/:id`                           | `{ title?, pinned?, model? }`      | `{ success: true }`                                                                                                                                                                                            |
| `DELETE /assistant/conversation/:id`                        |                                    | `{ success: true }`                                                                                                                                                                                            |
| `POST /assistant/conversation/:id/message`                  | `{ text, speak? }`                 | `201` [stream](#the-stream): the message, then the reply                                                                                                                                                       |
| `POST /assistant/conversation/:id/reply`                    | `{ speak?, goOn? }`                | `201` [stream](#the-stream): Retry, when the last message is the user's and has no reply, or its reply was stopped (Retry or Go on, [replacing it](#retry-and-go-on)); `409 nothingToRetry` otherwise, as JSON |
| `POST /assistant/conversation/:id/tool/:callId/approval`    | `{ allow }`                        | `{ success: true }`: answers a call waiting for the owner ([Tools → Asking before acting](tools.md#asking-before-acting)). `404 api.conversation.approvalNotFound` when nothing waits for it.                  |
| `POST /assistant/conversation/:id/tool/:callId/action`      | `{ result } \| { error }`          | `{ success: true }`: the tab's answer to a `screen__act` call of the reply it sent ([Bubble → Step 5](bubble.md#step-5-actions-on-a-page)). `404 api.conversation.actionNotFound` when nothing waits for it.   |
| `POST /assistant/conversation/:id/stop`                     |                                    | `{ success: true, stopped }`: stops the reply being written; its stream ends with `done`                                                                                                                       |
| `POST /assistant/conversation/:id/message/:messageId/speak` |                                    | `201` [stream](#the-stream) of `audio` events, then `done` (`{ message: null }`) or `error`: says a reply again ([Voices](voices.md#saying-a-reply-again)). `404 messageNotFound` when it isn't a reply        |

### The stream

Sending, creating and retrying answer with **Server-Sent Events** (`text/event-stream`), read by the client with `fetch` (a POST with the access token):

```
event: message   data: { conversationId, message }   // the user's message, saved (not on a retry); a new conversation's id
event: delta     data: { text }                       // as many as the model writes
event: thinking  data: { text }                       // the model's thinking, as it comes (see Thinking)
event: tool      data: { call }                       // a tool call starting (`status: 'running'`) and ending (`'done'`): docs/tools.md
event: audio     data: { seq, rate, channels, pcm, text }   // with `speak: true`: a sentence's sound (base64 16-bit PCM)
event: audio-error data: { statusCode, key, params? } // speaking failed (once); the text goes on
event: done      data: { message }                    // the reply, saved; null when stopped before a word; after the last audio
event: error     data: { statusCode, key, params?, id?, message? }   // instead of done; `message`: the part saved, if any
```

- The stream opens with its first event. A failure before it (an invalid body, a bad id, no such conversation, nothing to retry) is an ordinary JSON error, so the client knows the message wasn't saved.
- A comment (`: keepalive`) every 15 s keeps a quiet stream open while a model loads.
- The client closing the connection stops the reply, as `/stop` does.

### Error keys

`api.conversation.notFound`: "That conversation no longer exists." `api.conversation.nothingToRetry`: "There is no message waiting for a reply." `api.conversation.replyFailed`: a reply that failed unexpectedly (a responder that throws an `AppError` passes its own key, such as `api.engine.notRunning`, `starting`, `unreachable`, `noAnswer` or `replyFailed`). `api.conversation.noModel`: no model chosen and no `ai.defaultModel`. `api.conversation.emptyReply`: the model wrote nothing. An empty or overlong message is caught by zod (`api.error.validation`), and the client prevents it before sending anyway.

### Said on a device

A message said on a paired phone is sent by the server itself (the voice turn on the server, [Jarvis for Android](android.md#the-socket-for-the-phone)), to the last conversation opened, with `device: { id, name }` on it (the device's name then), in place of the screen a browser's message carries:

- **In the transcript**: a small line under it, "📱 Pixel 6" (Conversations, and the bubble).
- **To the model**: a `<device name="Pixel 6">` block before the text, saying it was said aloud there and the reply is spoken, so it keeps the reply easy to listen to (counted with the screen in the context breakdown).
- **Its reply, live**: it isn't streamed to a screen's own request, so it goes to the open screens on the event stream as it is written (`reply`: `{ conversation, text, thinking, tools, done }`, all so far each time, at most every 150 ms). A screen showing that conversation shows it being written, with Stop and a tool's Allow / Deny (`ConversationStore.follow`), and loads the conversation again when it is done.
- `device` is not part of the routes' bodies (`ConversationMessageInput`): only the server says a message came from a device.

## API client

- `apps/api/src/types.ts`: `Conversation`, `ConversationMessage`, `ConversationRole`, `ConversationSummary`, `ConversationCreate`, `ConversationUpdate`, `ConversationMessageCreate`, `ReplyStats`, `ReplyHandlers`, `ReplyEnd`, written as plain interfaces with dates as ISO strings.
- `apps/api/src/api.ts`: `conversation = { list, get, create, update, delete, send, retry, stop }`. `create`, `send` and `retry` read the stream: they take `{ saved?, delta? }` and resolve with `{ message, error }` (`error` an `ApiError`). They throw only when the message wasn't saved; a stream that breaks off before its end is `error: api.error.network`.

## Client

### Where it lives

`/assistant/conversation` shows a new, empty conversation. `/assistant/conversation/:id` opens one, so a conversation has a URL, survives a reload, and works with the browser's Back button. The side menu highlights Conversations on both.

### The layout: menu left, panel right

This sets a rule for the whole app, not just this screen:

- **Left: the side menu.** Navigation only, as now.
- **Middle: the page.**
- **Right: the page's panel.** Lists, or details about what is open in the page. A page that needs one puts `<SidePanel :title="…">` in its template, and its content is moved into the layout's panel area. A page without one gets the full width.

The right panel is part of the layout (`SideNavLayout`), so every screen that uses it gets the same width, border, scrolling and narrow-screen behaviour. `PageHeader` shows the panel's button. On a wide screen it hides and shows the panel, so the page can use the full width, and the choice is remembered in the browser. Below `lg` (1024px) the panel slides over the page from the right and starts closed. See [Client → The right-hand panel](client.md#the-right-hand-panel).

```
┌──────────┬──────────────────────────────────────────────┬────────────────────┐
│ side     │ Shopping and dentist            [✎] [🗑] [☰] │ Conversations  [+] │
│ menu     │──────────────────────────────────────────────│────────────────────│
│          │                    Add milk and eggs to my   │ 📌 Shopping and…   │
│          │                    shopping list.     (you)  │    14:30 · 4 msgs  │
│          │                                              │ Trip to Lisbon     │
│          │ I've added **milk** and **eggs**:            │    Nov 27 · 12     │
│          │  - milk                                      │ What's a good…     │
│          │  - eggs                         (Jarvis)     │    Nov 21 · 2      │
│          │                              [↓ Latest]      │                    │
│          │──────────────────────────────────────────────│                    │
│          │ ┌──────────────────────────────────┐ [Send]  │                    │
│          │ │ Message Jarvis…                  │         │                    │
│          │ └──────────────────────────────────┘         │                    │
│          │ Enter sends, Shift+Enter adds a line.        │                    │
└──────────┴──────────────────────────────────────────────┴────────────────────┘
```

The page fills the space between the menu and the panel and never scrolls as a whole. Only the transcript and the list scroll.

### The last conversation opened

**One for every screen and device**, kept by the server (`db.json`, `assistant.lastConversation`; decided for [Jarvis for Android](android.md#decided)): the conversation you last had open, in Conversations, in the bubble on any computer, or on the phone. So a conversation started at the desk goes on from the phone, and **New** anywhere (the phone's too) moves the others to a new one.

- **Setting it**: opening a conversation in Conversations or the bubble (`conversations.ts`, `rememberConversation`), and a new one once its first message is saved; **New** sets it to null. A phone's requests go to it, a new conversation the phone's request made becomes it, and the phone's **New** (or "new conversation" said there) sets it to null, through `ConversationModel.setLastOpened` ([The socket, for the phone](android.md#the-socket-for-the-phone)).
- **Reading it**: Conversations opened without an id, and the bubble's first send after the app starts (`ensureConversation`), open it; null is a new conversation. A browser that remembered its own before (`jarvis.conversation` in `localStorage`) moves it to the server once, then forgets it.
- **Deleting it** clears it (null), and the screens are told.
- **When it changes elsewhere** (the event stream's `lastConversation`), the screens follow by one rule (`last-conversation.ts`):
    - **Conversations** moves to it only if it was showing **the previous last-opened conversation**, nothing is in its message box (text or files), and no reply is being written. Reading an older conversation on purpose, or typing, it stays: a conversation is never pulled away mid-message. The bubble shares its conversation while it is open.
    - **The bubble**, with Conversations not open, moves to it unless a reply is being written in the one it shows.
    - A change this screen made itself comes back as nothing new.

### The page

- **Header**: the conversation's name (cut with an ellipsis when long), rename (a prompt) and delete buttons, and the panel button.
- **Transcript**: your messages on the right in a subtle bubble, Jarvis's on the left at full width, both formatted as Markdown. A message's time shows in its `title`, and a time divider appears between messages more than 10 minutes apart (as in v1). The transcript stays scrolled to the bottom while you are there. If you scroll up, a **↓ Latest** button appears. An empty conversation shows a short prompt.
- **Transcript, replies**: while a reply is said, its sentence and word are highlighted, and a double click on a word reads it from there ([Read aloud](read-aloud.md)). Under each reply, a **▶** that says it again ([Voices](voices.md#saying-a-reply-again)), **Stopped** (when it was), the model, the tokens written, tokens per second and the time ([Reply stats](#reply-stats)). The reply being written shows as it arrives, after a "Jarvis is thinking…" placeholder until its first word.
- **The text size**, to read the transcript from further away: A− and A+ in the header (the same as [Read aloud's](reading.md), [To-do's](todos.md) and [Workspace's](workspace.md)), or the keys + and − (never while typing in the message box or any other box, or with a dialog open), step the messages, yours and Jarvis's with their Markdown, code, tool calls and thinking (not the header, the message box or the list), through 85% to 280%, remembered in this browser apart from the other pages' (`localStorage`, `jarvis.conversation.zoom`).
- **Message box**: a `textarea` that grows to about 8 lines and then scrolls, with **Send** beside it, which becomes **Stop** while a reply is written. Enter sends, Shift+Enter starts a new line, and Enter during IME composition doesn't send. The box keeps focus after sending.
- **Under the box**: the **model button**, showing the model, effort and temperature, whose bubble has their pickers ([Effort and sampling](effort-and-sampling.md#client)): the model picker (the chat models of every engine, grouped by engine, "(loaded)" on the loaded ones; a model whose engine is stopped shows as "(not running)"), the hint, and the **context meter**. Picking a model saves it to the open conversation, or keeps it for a new one until its first message. The picker is disabled while a reply is written.

### The panel: the conversation list

A **New** button, then the conversations, pinned first. **New** only clears the page: a conversation is saved with its first message, so starting one and walking away leaves nothing behind. Each item shows its title (or, in italics, its first message as plain text, without the Markdown marks, when it has no title) and its time ("14:30" today, "Nov 27" before) with the number of messages. Pin, rename and delete show on hover or focus. Rename edits the title in place (Enter saves, Esc cancels). Delete asks for confirmation (`window.confirm`, as the Configuration page does). Deleting the open conversation shows a new one.

### Sending

1. Your message appears at once, greyed out until the server confirms it, followed by a "Jarvis is thinking…" placeholder.
2. In a new conversation, the message goes to `POST /assistant/conversation`, with the model picked, which creates the conversation with it. As soon as it is saved, the URL switches to `/assistant/conversation/<id>` without adding a history entry.
3. The saved message replaces the temporary one, and the reply appears word by word. When it ends, the saved reply (with its stats) takes its place. The list moves the conversation to the top. **Stop** ends it early; what was written is kept.
4. **If your message wasn't saved** (the server couldn't be reached, or refused it), the temporary messages are removed, your text goes back into the box, and `errorMessage(error)` shows above it. Nothing is lost.
5. **If your message was saved but the reply failed**, your message stays in the transcript, and the error shows below it with a **Retry** button, which asks for the reply again. If it failed part-way, what was written stays, marked Stopped, with the error under it, and **Retry** and **Go on** ([Retry and Go on](#retry-and-go-on)), as under any stopped reply. A conversation opened later whose last message has no reply shows "This message has no reply yet." with Retry.
6. While a reply is on its way, Enter does nothing; the text stays in the box. Opening another conversation leaves the reply to finish (and be saved) on the server. **Opening another page** doesn't: the screen's store is one for the app, so the reply goes on being written and said there ([Read aloud → One reader for the app](read-aloud.md#one-reader-for-the-app)), and coming back shows it.

### Markdown

Messages are formatted with **[marked](https://marked.js.org/)** (Markdown to HTML) and cleaned with **[DOMPurify](https://github.com/cure53/DOMPurify)** (removes anything dangerous from the HTML), as in v1 (`apps/client/src/markdown.ts`, `components/MarkdownText.vue`). Neither has runtime dependencies. Both are bundled from npm, so nothing loads from a CDN.

- **marked** runs with GitHub-style Markdown (`gfm: true`) and `breaks: true` (a single line break is kept, as people type in chat). Tables, strikethrough and fenced code come with it.
- **DOMPurify always runs on marked's output**, because marked passes raw HTML through and a reply can quote anything (a web page, a file). Scripts, event handlers, `javascript:` links, `style`, forms and inputs are removed.
- **Links** get `target="_blank" rel="noopener noreferrer"` from a DOMPurify hook, on its own DOMPurify instance so other uses aren't changed.
- **Nothing is loaded from elsewhere.** A Markdown image is written as a link to it (a marked renderer), and DOMPurify removes `img`, media, embeds, SVG and MathML, and `style`, `srcset`, `background` and `poster` attributes, since loading any of them would reach a remote site from a private assistant.
- **Workspace images are shown.** On this screen an image at a path (`![Soup](recipes/images/soup.jpg)`) is a file in the workspace, from its top: it is left as a placeholder and filled with the image the page fetches itself, with the access token, once per page ([Workspace → In a conversation](workspace.md#in-a-conversation)). An image on the web is still a link. Elsewhere (the bubble, the phone's `/android` page) every image is a link.
- **Mermaid diagrams are drawn.** A fenced block with the language `mermaid` is shown as the diagram, drawn by **[Mermaid](https://mermaid.js.org/)** in the browser. `markdown.ts` writes it as a placeholder holding its code, escaped (`<div class="md-mermaid"><pre><code>…`), so until it is drawn, or without Mermaid, it reads as code; `MarkdownText` hands each placeholder to `components/mermaid-diagrams.ts`. A block is a diagram only once its closing fence is written (`isClosedFence`): a reply still writing one shows it as code, and it is drawn when the fence closes.
    - **Loaded only when a diagram shows.** Mermaid is a dynamic `import()`, its own chunks, fetched from Jarvis the first time; the app's main bundle doesn't hold it. A flowchart loads about 2.2 MB (650 kB gzipped: Mermaid's core and the ELK layout, its default); other kinds load their own smaller chunks.
    - **Nothing is fetched.** `securityLevel: 'strict'`, labels as plain SVG text (`htmlLabels: false`; journey and timeline text as `tspan`), the system fonts (Bootstrap's stack), no icon packs registered (an unknown icon is Mermaid's placeholder). A diagram's own `%%{init}%%` or front matter can't change those (Mermaid's `secure` list, plus `htmlLabels`, `textPlacement`, `fontFamily`, `themeCSS`, `dompurifyConfig`).
    - **Mermaid's SVG is cleaned again** (`sanitizeSvg`), with its own DOMPurify instance and the SVG profile: no scripts or event handlers, no `foreignObject`, `use`, `image` or `feImage`, no `href` but to `#…` in the drawing, no `@import` and no `url()` but to `#…` in its styles and attributes. SVG written in a message's text is still removed. So a diagram kind that only writes HTML labels (Venn, event modeling, KaTeX math) draws without that text.
    - **One draw per source and theme**, kept (the last 100): a reply re-rendered as it streams puts the same drawing back. Draws run one at a time, since Mermaid's settings are global.
    - **The theme** follows the app's (`theme.ts`: Mermaid's `default` in light, `dark` in dark; the `/android` page is dark), drawn again when it changes.
    - **A diagram Mermaid can't read** keeps its code, with a short note under it ("This diagram couldn't be drawn: Parse error on line 3: Expecting …"), never Mermaid's own error picture (`suppressErrorRendering`).
    - **Its size:** as wide as the message at most, scaled down, left-aligned like an image; not below 30rem (or its own width), so a wide one scrolls sideways instead of shrinking past reading.
    - **Not read aloud**, drawn or not, as the server doesn't speak a code block ([Read aloud](read-aloud.md)).
- Results are cached by text, as in v1, since the transcript re-renders often.
- Code blocks, tables, lists and quotes get the small stylesheet from v1, in `<style scoped>`.

The [client doc](client.md#stack) lists them as the exception to its UI stack. `tests/markdown.test.ts` checks these rules in `jsdom` (and `tests/message-images.test.ts` the workspace images, `tests/mermaid-diagrams.test.ts` the diagrams, with Mermaid stood in) (a dev dependency, for that test only).

### Files

| File                                            | Role                                                                                                                                                                                                                                  |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pages/assistant/ConversationPage.vue`          | The page: header, transcript, message box; puts the list in `<SidePanel>`.                                                                                                                                                            |
| `pages/assistant/ConversationList.vue`          | The list and its item actions.                                                                                                                                                                                                        |
| `pages/assistant/ConversationTranscript.vue`    | The messages and their stats, the reply being written, scroll following, ↓ Latest.                                                                                                                                                    |
| `pages/assistant/ContextMeter.vue`              | How full the context is: a ring and "used / size".                                                                                                                                                                                    |
| `pages/assistant/common/conversation.ts`        | The screen's state and actions (list, open, models, send, retry, stop, rename, pin, delete): `createConversationStore(api.conversation, api.engine)`, made by the page when it opens. No components, so it is tested with a fake API. |
| `pages/assistant/common/conversation-format.ts` | Sorting, labels (Markdown as plain text), time dividers, the short time format, model names, short durations and counts, context use. Tested.                                                                                         |
| `components/MarkdownText.vue`, `markdown.ts`    | Markdown to safe HTML (marked, then DOMPurify), with a small cache; `components/mermaid-diagrams.ts` draws Mermaid blocks.                                                                                                            |

All text goes in `en.ts` under `assistant.conversation.*`, and the error keys go under `api.conversation.*`.

## Order of work

It was built once, in the order of [Adding a module](adding-a-module.md), with no temporary code:

1. **Groundwork: areas.** The screens and API routes moved to their [areas](#paths-follow-the-menus-areas), and the layout got its right-hand panel.
2. **Storage.** `JsonFile`, `JsonDB` moved onto it, and the `db.assistant.conversation.*` queries.
3. **Server.** Types, `ConversationModel` with `EchoResponder`, routes, error keys, `LOG_MODULES`.
4. **API client.** Types and methods.
5. **Client.** Markdown, the page, the list and the transcript.

Each step has its tests: `apps/server/tests/json-file.test.ts`, `db.test.ts` (conversations), `models/conversation.test.ts`, `conversation.test.ts` (routes), `apps/api/tests/api.test.ts`, `apps/client/tests/conversation.test.ts`, `markdown.test.ts`, `side-panel.test.ts`.

## Later

Roughly in order, each one added on top of this structure:

- ✅ **Model replies**, **streamed**, with Stop, the model picker, each reply's stats and the context meter.
- ✅ **A system prompt** (who Jarvis is, [Agents](agents.md)), and ✅ the model's **thinking** (`reasoning_content`) as a collapsible block ([Thinking](#thinking)).
- **Automatic titles** from the first exchange.
- ✅ **Agents** per conversation ([Agents](agents.md)); **voice** per conversation (v1's pickers).
- **Voice**: ✅ replies spoken, with ▶ to say one again and a voice and speech model picker ([Voices](voices.md)); ✅ the microphone, typing what you say into the box as you say it ([Dictation](dictation.md)); then talking straight to Jarvis, a wake word, speaker badges.
- ✅ **Files** (drop, paste, attach), sent to the model with the message ([Files in conversations](attachments.md)). ✅ **Tool calls** shown in a reply ([Tools](tools.md)). Next: the document viewer.
- **Live updates** across devices and tabs (a reply written for a phone is already shown live: [Said on a device](#said-on-a-device)), **search**, **export** as Markdown.
- **Continue** a stopped reply for real: send the stopped reply back as the start of the answer and ask the engine to pick it up mid-sentence (an assistant prefill), instead of [Go on](#retry-and-go-on)'s notes and fresh thought. llama.cpp can continue a partial reply, but it isn't known whether it continues the thinking part, nor whether Basalt can at all: try it with the models in use first, and keep Go on for any engine where it doesn't work.
