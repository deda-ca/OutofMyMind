# Conversations

> **Status: built (text only).** The first version described here is in place; [Later](#later) lists what comes next.

Conversations is the screen where you talk to Jarvis. It replaces the **Live** tab of Jarvis v1 (the `main` branch, `apps/client/src/App.vue` and `components/SessionsPanel.vue`), rebuilt on the v2 architecture.

The first version is **text only**. It sets up the structure (storage, model, routes, API client, the screen) so that the rest can be added to it later: real replies from the model, streaming, voice, agents, tools and files.

## Scope

**In the first version**

- A list of conversations: start a new one, open, rename, pin and delete.
- One conversation on screen at a time. Its transcript shows every message, formatted as Markdown.
- A message box at the bottom with a **Send** button. Enter sends and Shift+Enter starts a new line.
- Conversations are kept on the server, [one JSON file each](#storage-one-json-file-per-conversation), and survive a restart.
- The reply is an echo of your message (see [Replies](#replies)) until the model is connected.

**Not in the first version** (see [Later](#later))

- Model replies, streaming, agents, model and voice pickers.
- The microphone, wake word, speech and speaker badges.
- Tool calls, files, drag and drop, the document viewer.
- Automatic titles, search, live updates across devices.

## Naming

The domain is **`conversation`**, used in every layer, as the [naming rules](architecture.md#naming-rules) require. v1 called these "sessions", but v2 uses "session" for sign-in sessions (`db.auth.session`), so they are **Conversations** here.

| Layer         | Name                                                                 |
| ------------- | -------------------------------------------------------------------- |
| Types         | `apps/server/src/types/conversation.ts`: `ConversationSchema`, `ConversationMessageSchema` |
| Data          | `db.assistant.conversation.*` (`JsonDB`), one file each through `JsonFile` (`db/json-file.ts`) |
| Model         | `apps/server/src/models/conversation.ts`: `ConversationModel`        |
| Log module    | `'Conversation'` in `LOG_MODULES`                                     |
| Routes        | `/api/v1/assistant/conversation…`, handlers in `this.conversation`    |
| Error keys    | `api.conversation.*`                                                  |
| API client    | `api.conversation.*`                                                  |
| Client        | `/assistant/conversation`, `pages/assistant/ConversationPage.vue`, `assistant.conversation.*` text |

### Paths follow the menu's areas

Jarvis has one user and no admin, operator or user split, so nothing is under `/admin`. Instead, a path starts with its **area**, the group it sits under in the side menu, and then names its **domain**, in the singular. The client and the API use the same paths, so a screen and its data share a name:

| Area          | Screen (client)                  | API (`/api/v1/…`)                                   |
| ------------- | -------------------------------- | --------------------------------------------------- |
| Assistant     | `/assistant/conversation`, `/assistant/conversation/:id` | `/assistant/conversation…`  |
|               | `/assistant/skill`, `/assistant/device` (placeholders)    | later                       |
| System        | `/system/overview` (today's home page: status and cards) | `/system/info`              |
|               | `/system/log`                    | `/system/log`, `/system/log/stream`                 |
|               | `/system/config`                 | `/system/config`, `/system/config/validate`         |
|               | `/system/maintenance`            | `/system/maintenance`, `…/backup`, `…/restart`      |
| Auth          | `/auth/sign-in`, `/auth/account` | `/auth/*` (unchanged)                               |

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

Each conversation is one JSON file, `<data>/conversations/<id>.json`: the whole `Conversation` record (its title, pin, times and messages), encoded with `ConversationSchema` (dates as ISO strings, as in `db.json`). **Every change rewrites that conversation's file in full.** That is simple, and a conversation stays small enough for it. Only that one conversation's file is rewritten, never the others, and never `db.json`.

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

| Method                          | What it does                                                                         |
| ------------------------------- | ------------------------------------------------------------------------------------ |
| `list()`                        | Summaries: pinned first, then by `updatedAt`, newest first.                          |
| `get(id)`                       | The conversation and its messages. Throws `api.conversation.notFound` if it is missing. |
| `create(input)`                 | A new conversation with its first message (as `send`, `replyError` included). Returns its `_id` and the messages. There are no empty conversations. |
| `update(id, input)`             | Rename or pin. Renaming sets `updatedAt`, pinning doesn't, so pinning doesn't move an item to the top of its group. |
| `delete(id)`                    | Removes it.                                                                          |
| `retry(id)`                     | Gets the reply to the last message, when it is the user's and has none. Throws `api.conversation.nothingToRetry` otherwise. |
| `send(id, input)`               | Saves the user's message first, then gets the reply (see below) and saves it. Returns both. If the reply fails, the user's message stays saved, and the answer carries `replyError` (the error's key) instead of the reply: nothing is thrown, since the message was saved. |

The database builds the summaries when it connects, and waits for the writes in progress when it disconnects. Sends and retries to one conversation run one at a time, so each reply follows its own message.

### Replies

The model asks a **responder** for the reply, so that the model itself never has to change when the real model is connected:

```typescript
/** Writes the assistant's reply to a conversation. For now: an echo. Later: the model, streamed. */
export interface ConversationResponder {
    reply(conversation: Conversation): Promise<string>;
}
```

The first version ships `EchoResponder`, which answers with the message quoted in Markdown. That is enough to check both sides of the transcript and the formatting. Swapping it for the model is a one-line change in `createModels`.

### Routes (on the `authed` router)

| Method & path                         | Body                     | Answer                                              |
| ------------------------------------- | ------------------------ | --------------------------------------------------- |
| `GET /assistant/conversation`         |                          | `ConversationSummary[]`                             |
| `POST /assistant/conversation`        | `{ text }`               | `201 { success: true, _id, messages: [user, assistant] }`: a new conversation, with its first message; `messages: [user], replyError` when the reply failed |
| `GET /assistant/conversation/:id`     |                          | `Conversation` (with messages)                      |
| `PUT /assistant/conversation/:id`     | `{ title?, pinned? }`    | `{ success: true }`                                 |
| `DELETE /assistant/conversation/:id`  |                          | `{ success: true }`                                 |
| `POST /assistant/conversation/:id/message` | `{ text }`               | `201 { success: true, messages: [user, assistant] }`; `messages: [user], replyError` when the reply failed |
| `POST /assistant/conversation/:id/reply` |                     | `201 { success: true, messages: [assistant] }`: Retry, when the last message is the user's and has no reply |

Sending a message breaks the usual `{ success, _id }` shape on purpose: the client needs the reply, and returning it saves a second request. A failed reply is part of the answer (`replyError`), not an error status, because the message was saved: for a new conversation, the client would otherwise not learn its id. Only Retry fails with an error, since then nothing was saved. When replies are streamed, this route becomes the start of the stream and the shape changes with it.

### Error keys

`api.conversation.notFound`: "That conversation no longer exists." `api.conversation.nothingToRetry`: "There is no message waiting for a reply." `api.conversation.replyFailed`: the `replyError` for a reply that failed unexpectedly (a responder that throws an `AppError` passes its own key). An empty or overlong message is caught by zod (`api.error.validation`), and the client prevents it before sending anyway.

## API client

- `apps/api/src/types.ts`: `Conversation`, `ConversationMessage`, `ConversationRole`, `ConversationSummary`, `ConversationUpdate`, `ConversationMessageCreate`, `ConversationSent`, written as plain interfaces with dates as ISO strings.
- `apps/api/src/api.ts`: `conversation = { list, get, create, update, delete, send, retry }`.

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

### The page

- **Header**: the conversation's name (cut with an ellipsis when long), rename (a prompt) and delete buttons, and the panel button.
- **Transcript**: your messages on the right in a subtle bubble, Jarvis's on the left at full width, both formatted as Markdown. A message's time shows in its `title`, and a time divider appears between messages more than 10 minutes apart (as in v1). The transcript stays scrolled to the bottom while you are there. If you scroll up, a **↓ Latest** button appears. An empty conversation shows a short prompt.
- **Message box**: a `textarea` that grows to about 8 lines and then scrolls, with **Send** beside it. Enter sends, Shift+Enter starts a new line, and Enter during IME composition doesn't send. Send is disabled while the text is blank or a message is being sent. The box keeps focus after sending.

### The panel: the conversation list

A **New** button, then the conversations, pinned first. **New** only clears the page: a conversation is saved with its first message, so starting one and walking away leaves nothing behind. Each item shows its title (or, in italics, its first message as plain text, without the Markdown marks, when it has no title) and its time ("14:30" today, "Nov 27" before) with the number of messages. Pin, rename and delete show on hover or focus. Rename edits the title in place (Enter saves, Esc cancels). Delete asks for confirmation (`window.confirm`, as the Configuration page does). Deleting the open conversation shows a new one.

### Sending

1. Your message appears at once, greyed out until the server confirms it, followed by a "Jarvis is thinking…" placeholder.
2. In a new conversation, the message goes to `POST /assistant/conversation`, which creates the conversation with it. The URL then switches to `/assistant/conversation/<id>` without adding a history entry.
3. When the answer arrives, the two saved messages replace the temporary ones. The list moves the conversation to the top.
4. **If your message wasn't saved** (the server couldn't be reached, or refused it), the temporary messages are removed, your text goes back into the box, and `errorMessage(error)` shows above it. Nothing is lost.
5. **If your message was saved but the reply failed**, your message stays in the transcript, and the error shows below it with a **Retry** button, which asks for the reply again. A conversation opened later whose last message has no reply shows "This message has no reply yet." with Retry.
6. While a message is on its way, Send is disabled and Enter does nothing; the text stays in the box.

### Markdown

Messages are formatted with **[marked](https://marked.js.org/)** (Markdown to HTML) and cleaned with **[DOMPurify](https://github.com/cure53/DOMPurify)** (removes anything dangerous from the HTML), as in v1 (`apps/client/src/markdown.ts`, `components/MarkdownText.vue`). Neither has runtime dependencies. Both are bundled from npm, so nothing loads from a CDN.

- **marked** runs with GitHub-style Markdown (`gfm: true`) and `breaks: true` (a single line break is kept, as people type in chat). Tables, strikethrough and fenced code come with it.
- **DOMPurify always runs on marked's output**, because marked passes raw HTML through and a reply can quote anything (a web page, a file). Scripts, event handlers, `javascript:` links, `style`, forms and inputs are removed.
- **Links** get `target="_blank" rel="noopener noreferrer"` from a DOMPurify hook, on its own DOMPurify instance so other uses aren't changed.
- **Nothing is loaded from elsewhere.** A Markdown image is written as a link to it (a marked renderer), and DOMPurify removes `img`, media, embeds, SVG and MathML, and `style`, `srcset`, `background` and `poster` attributes, since loading any of them would reach a remote site from a private assistant.
- Results are cached by text, as in v1, since the transcript re-renders often.
- Code blocks, tables, lists and quotes get the small stylesheet from v1, in `<style scoped>`.

The [client doc](client.md#stack) lists them as the exception to its UI stack. `tests/markdown.test.ts` checks these rules in `jsdom` (a dev dependency, for that test only).

### Files

| File                                            | Role                                                          |
| ----------------------------------------------- | ------------------------------------------------------------- |
| `pages/assistant/ConversationPage.vue`          | The page: header, transcript, message box; puts the list in `<SidePanel>`. |
| `pages/assistant/ConversationList.vue`          | The list and its item actions.                                |
| `pages/assistant/ConversationTranscript.vue`    | The messages, scroll following, ↓ Latest.                     |
| `pages/assistant/common/conversation.ts`        | The screen's state and actions (list, open, send, retry, rename, pin, delete): `createConversationStore(api.conversation)`, made by the page when it opens. No components, so it is tested with a fake API. |
| `pages/assistant/common/conversation-format.ts` | Sorting, labels (Markdown as plain text), time dividers, the short time format. Tested. |
| `components/MarkdownText.vue`, `markdown.ts`    | Markdown to safe HTML (marked, then DOMPurify), with a small cache. |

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

- **Model replies** through a real `ConversationResponder`, then **streaming** (server-sent events, as the log stream does) with a Stop button.
- **Automatic titles** from the first exchange.
- **Agents, model and voice** per conversation (v1's pickers).
- **Voice**: the microphone, transcription into the box or straight to Jarvis, replies spoken with ▶ to replay, wake word, speaker badges.
- **Tool calls** shown in a reply (v1's `ToolCallLine`), **files** (attach, drop), the document viewer.
- **Live updates** across devices and tabs, **search**, **export** as Markdown.
