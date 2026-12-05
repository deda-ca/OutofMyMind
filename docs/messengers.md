# Messengers: talking to Jarvis from Telegram, WhatsApp…

> **Status: built 2026-12-05 (Telegram, text and voice notes); designed 2026-12-05, reviewed by the owner ([Decided](#decided)).** How a message sent to Jarvis on a messaging app is answered there: one contract in `@jarvis/plugin` that a plugin implements to move messages, and one core model that runs the reply. ✈️ [Telegram](telegram.md#chatting) is the first; WhatsApp and the others follow the same pattern. **Tested**: the core with a fake messenger (`tests/models/messenger.test.ts`: the queue, the commands, a message handed twice, the hour, a stranger, the failure lines, a question answered by button, by a written yes or no, on a screen, by `/stop`; voice notes in and out with a real Ogg Opus encoding and a fake transcription and speech); the Ogg Opus codec round trip (`tests/utility/ogg-opus.test.ts`, the one with real text to speech and transcription skipped unless an audio.cpp engine runs at `JARVIS_TEST_AUDIOCPP`); Telegram over a stubbed `fetch` (`plugins/telegram/tests/messenger.test.ts`). **Left for the owner**: trying it from their phone ([Order of work](#order-of-work), step 6), and the real voice-note round trip with their models.

You write to your Telegram bot from your phone, anywhere: "add milk to the shopping list", "what's on tomorrow?". Jarvis answers in the same chat, with the same agent, tools and memory as at home, in the conversation you were already in. A tool that asks first asks there, with buttons. Nobody else can talk to it.

v1 did this ([v1's Telegram](../../jarvis/docs/telegram.md), `apps/server/src/telegram/`), written into the server for Telegram alone. v2 splits it: **the core runs the reply, the plugin only moves messages**, so WhatsApp is a new plugin, not a second copy of the reply loop.

## What existed before

As it was when this was designed; what is built now is in the Status above.

| Piece                                  | Today                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ✈️ Telegram (`plugins/telegram/`)      | A [notification channel](notifications.md#telegram) only. The owner's own bot (token in the [Vault](vault.md#a-plugins-secrets)), **long polling** (`getUpdates`, 50 s), the owner's chat paired with a code on its card. It receives button presses (✓ Got it, Snooze). Before this design a message from the owner got "I can't chat here yet" once an hour (now answered: [Telegram → Chatting](telegram.md#chatting)); anyone else, or a group, is ignored and shown as `lastStranger`. |
| The plugin contract (`@jarvis/plugin`) | A plugin can return tools (`provider`), `channels` (notifications **out**, with button presses back), a `socket` for Jarvis's own screens, `accounts` hooks, `secrets`. **Nothing lets a plugin hand Jarvis a message to answer**: `ChannelHandlers` has only `acknowledge` and `snooze`. No routes of its own (so no webhook), no access to conversations.                                                                                                                                 |
| A reply the server runs itself         | Built for a paired phone ([Said on a device](conversations.md#said-on-a-device), `DeviceSession` in `models/listen-device.ts`): the message goes to the last conversation opened through `ConversationModel.send` with `device` on it, the reply is followed through `ReplyEvents`, shown live on the screens (`reply` events), and a tool that asks first is asked on the phone and answered by `approve`. **This is the pattern a messenger follows.**                                    |
| A reply with no one there              | A scheduled task's (`ConversationModel.runTask`): `fresh`, `unattended`, read-only unless allowed. Not what a messenger is: the owner is there.                                                                                                                                                                                                                                                                                                                                             |
| Others than the owner                  | Only by voice ([Hands-free → Grants](hands-free.md#grants)): a person the owner lets in asks **read-only** (`speaker` on the message, `byGuest`).                                                                                                                                                                                                                                                                                                                                           |

## The shape

```mermaid
flowchart LR
    T[Telegram] -->|getUpdates| B[TelegramBot<br/>the plugin]
    B -->|received| M[MessengerModel<br/>core]
    M -->|send, with messenger| C[ConversationModel]
    C -->|ReplyEvents| M
    M -->|reply, live| S[Jarvis screens]
    M -->|send, ask, typing| B
    B -->|sendMessage| T
```

- **The plugin moves messages**: it receives them (polling, a webhook, a socket), knows which sender is the owner (its pairing), renders Jarvis's Markdown in its own format, splits it to fit, shows "typing…", and puts buttons under a question.
- **The core answers them**: who may talk, which conversation, the queue, the commands, the reply (the same `ConversationModel.send` as a screen's), the question and its answer, the live view on the screens, what is said when it fails.

## Naming

The domain is **`messenger`**: a messaging app the owner talks to Jarvis through. Not `channel` (a [notification channel](notifications.md) is a way out only, and the word is taken), not `chat` (`ChatMessage` is a message to a model, `engine.ts`).

| Layer      | Name                                                                                                                            |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Contract   | `apps/plugin/src/messenger.ts`: `Messenger`, `MessengerMessage`, `MessengerHandlers`, `MessengerAbilities`, `MessengerQuestion` |
| A plugin   | `create` returns `messengers: [ … ]`, beside `channels`                                                                         |
| Types      | `apps/server/src/types/conversation.ts`: `MessageMessengerSchema` (`messenger` on a message)                                    |
| Model      | `apps/server/src/models/messenger.ts`: `MessengerModel`; `Model.messenger`                                                      |
| Log module | `'Messenger'` in `LOG_MODULES`                                                                                                  |
| Words sent | `MESSENGER_WORDS` in `models/messenger.ts` (below)                                                                              |
| Routes     | none in v1 (nothing on a screen but the line under a message)                                                                   |
| API client | `messenger?` on `ConversationMessage`                                                                                           |
| Client     | the line under a message, `assistant.conversation.viaMessenger`                                                                 |

## The contract (`@jarvis/plugin`)

```ts
// apps/plugin/src/messenger.ts (as built, shortened)

/** A message that came in, as the plugin hands it to Jarvis. */
export interface MessengerMessage {
    /** Its id on the messenger, unique there (`<chat>:<message_id>`): a message handed twice is answered once. */
    ref: string;
    /** Where it was written (Telegram's chat id): where the reply goes. */
    chat: string;
    /** Who wrote it. `owner` only for the account the owner paired on the plugin's card; the plugin decides, nobody else. */
    from: { id: string; name: string; owner: boolean };
    at: Date;
    text: string;
    /** Forwarded from someone else (Telegram's `forward_origin`): their words, not the owner's. */
    forwarded?: { name: string };
    /** A voice note: its bytes as sent (Ogg Opus on Telegram and WhatsApp), `text` empty. */
    voice?: { data: Uint8Array; type: string; seconds: number };
    // Later (a seam, not built): files?: …
}

/** What the plugin calls. */
export interface MessengerHandlers {
    /** A message came in. Resolves once it is saved in its conversation (not after the reply): the plugin confirms it then. */
    received(message: MessengerMessage): Promise<void>;
    /** A button under a question was pressed: Allow, Always or Deny. Resolves to whether it was still waiting. */
    answered(question: string, answer: 'allow' | 'always' | 'deny'): Promise<boolean>;
}

/** A tool call waiting for the owner, as the plugin shows it. */
export interface MessengerQuestion {
    /** Short (Telegram's button data is 64 bytes at most): the core's own id for it, given back in `answered`. */
    id: string;
    /** What the tool will do, as the screens show it ("Send the mail to Bob"). */
    summary: string;
    /** The third button's label ("Always allow ffmpeg"), when the call offers Always. */
    always?: string;
}

export interface MessengerAbilities {
    /** Buttons under a message. Without: a question is answered by writing yes or no. */
    buttons: boolean;
    /** "typing…" can be shown. */
    typing: boolean;
    /** Voice notes in and out. Without: a voice note is answered "I can only read text here." */
    voice: boolean;
}

export interface Messenger {
    readonly id: string; // 'telegram': on a message's `messenger`
    readonly name: string;
    readonly icon: string;
    readonly abilities: MessengerAbilities;
    /** Starts handing over messages. Doesn't wait for the network. */
    start(handlers: MessengerHandlers): void;
    stop(): Promise<void>;
    /** Sends a reply: Jarvis's Markdown, rendered in the messenger's format and split to fit by the plugin. Throws an `Error` in words. */
    send(chat: string, markdown: string): Promise<string[]>;
    /** Sends a voice note (Ogg Opus), after the reply's text. Throws an `Error` in words. */
    sendVoice?(chat: string, audio: Uint8Array, seconds: number): Promise<string>;
    /** Shows "typing…" (or "recording a voice message…" with `voice`) for a few seconds. Never throws. */
    typing(chat: string, voice?: boolean): Promise<void>;
    /** When a reply is also sent as a voice note: the plugin's setting (`voice`, `always`, `off`). Without: `voice`. */
    voiceReplies?(): VoiceReplies;
    /** Asks a question, with Allow, Deny (and Always) buttons where it has them. Resolves to what it sent. */
    ask(chat: string, question: MessengerQuestion): Promise<string[]>;
    /** The question was settled (here, on a screen, timed out, stopped): what it sent is changed to say so. Never throws. */
    settled(chat: string, refs: string[], outcome: 'allowed' | 'denied' | 'expired' | 'stopped'): Promise<void>;
}
```

- **The host adds a plugin's messengers to `MessengerModel` as it starts, and takes them away as it stops**, as it does its notification channels ([Plugins → Its channels](plugins.md#its-channels)). The model starts and stops them.
- **The core never sends to a chat no message came from.** There is no "to" anywhere a model can reach: a reply goes back where its message was written. Sending to the owner unasked stays a notification (`notify__send`).
- **The plugin says who the owner is.** Plugins are Jarvis's own code, in its process ([Plugins](plugins.md)); the plugin is the one that knows the platform's ids and did the pairing. Others are `owner: false`, and v1 doesn't answer them ([Who may talk to it](#who-may-talk-to-it)).
- **One poller per bot.** Telegram lets one program read a bot's updates; notifications' button presses and the owner's messages come in the same `getUpdates`. So the plugin keeps one receiver and hands each update to its notification channel or its messenger ([Telegram → Chatting](telegram.md#chatting)).

## The core (`MessengerModel`)

### A message from the owner

1. **Known already?** Its `ref` is on one of the last messages of the conversation it would go to: answered already (a restart between saving it and the plugin confirming it). Dropped.
2. **Too old?** Written more than an hour before it arrived (Jarvis was off): not acted on. Jarvis answers "I was off when you sent "Add milk…": send it again if you still need it." (v1's rule: an hour-old "turn off the oven" shouldn't run now.)
3. **A command?** Handled by the core, the same on every messenger:

    | Written                  | Does                                                                                                                |
    | ------------------------ | ------------------------------------------------------------------------------------------------------------------- |
    | `/new`                   | The next message starts a new conversation: the last opened is set to none, as the phone's New. "New conversation." |
    | `/stop`                  | Stops the reply being written (saved as it is, as Stop on a screen).                                                |
    | `/start` (after pairing) | A short greeting: what can be sent.                                                                                 |
    | `yes` / `no`             | While a question waits in this chat: its answer (`listen.phrases.yes` and `.no`, as on the phone).                  |

4. **Queued.** A chat's messages are answered one at a time, in order (v1's). One written while a reply is on its way waits for it. The commands don't wait: `/stop` ends that reply, and a yes or no answers the question it is waiting on.
5. **Sent**, through `ConversationModel` exactly as the phone's request is (`DeviceSession.run`): to the last conversation opened, or a new one (which becomes the last opened, so the screens follow), with `messenger` on the message. A conversation deleted meanwhile: a new one.
6. **Followed** with `ReplyEvents`: "typing…" every 4.5 s while it is written (Telegram's lasts 5 s); each piece published to the screens as a `reply` event, as the phone's is, so a screen showing that conversation shows it being written, with Stop and the tool's Allow / Deny.
7. **Sent back** when it is written: the whole reply, once (below).

### What the model is told

A `<messenger name="Telegram">` block before the message's text, as a phone's `<device>` block is: _"Written on Telegram, on the owner's phone, not at a Jarvis screen: your reply is sent there as a message. Keep it short; no tables, diagrams or images; nothing can be shown on a screen for them."_ `screen__open` and the page's actions aren't offered (the message has no `screen`), as for the phone. Counted with `screen` in the [context breakdown](conversations.md#context-breakdown).

A **forwarded** message's text is someone else's: it goes in as untrusted text (`wrapUntrusted('forwarded', text, { from })`, as a web page's), and the reply counts as having read from outside: no memory saved from it, no Always offered ([Tools → Asking before acting](tools.md#asking-before-acting), [Memory](memory.md)). The owner's own words around it are theirs.

### The reply

| Question                       | v1                                                                                                                                                                                                                                                                                           | Later                                                                |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Streamed?                      | **No: sent once, when written**, with "typing…" meanwhile. A message edited word by word buzzes once, can't be read until done anyway, and runs into Telegram's edit limits.                                                                                                                 | Edited in place every few seconds for a long reply, if it is missed. |
| Markdown                       | The core sends **Markdown**, as saved; the plugin renders its own format (Telegram's HTML: bold, italic, code, links, quotes; headings as bold lines; lists as `•`; a table as monospace; an image as its link; a Mermaid block as code). Refused by the platform: sent again as plain text. |                                                                      |
| Long replies                   | **Split by the plugin** at its limit (Telegram: 4,096), on a paragraph, then a line, then a word; a code block kept whole where it fits.                                                                                                                                                     | Past a few parts, the start and the rest as a `.md` file.            |
| Tool calls                     | Not shown: the reply says what it did. The transcript on a screen has them.                                                                                                                                                                                                                  | A line per call ("🔧 Weather"), if missed.                           |
| Thinking                       | Never sent.                                                                                                                                                                                                                                                                                  |                                                                      |
| Failed (engine down, no model) | A short line, as the phone says one (`sorry(error)` of `listen-device.ts`, moved to be shared): "I can't reach the model.", "No model is chosen to answer with.", "Sorry, the reply failed." Stopped part-way: what was written, then "(stopped)".                                           |                                                                      |
| Images in the workspace        | As links (the phone's `image` messages are its own).                                                                                                                                                                                                                                         | Sent as photos.                                                      |

**Words sent** ("New conversation.", the failure lines, "I was off when…") are English text on the server, `MESSENGER_WORDS`, as the phone's spoken lines are (`DEVICE_WORDS`): they leave Jarvis as text in another app, not on a Jarvis screen, so `en.ts` (the client's) can't hold them. English only, as everywhere.

### Voice notes (v1)

Decided 2026-12-05: v1 answers voice notes and replies by voice, as Jarvis v1 did ([v1's Telegram](../../jarvis/docs/telegram.md)). `voice` on `MessengerMessage`, `abilities.voice` and `sendVoice` on `Messenger`. The Ogg Opus decoding and encoding is the core's, shared by every messenger (`ogg-opus-decoder` and `libopus-wasm`, WebAssembly, as v1's `archive/oggOpus.ts`), not Telegram's.

- **A voice note in**: the plugin downloads it (Telegram: `getFile`, 20 MB at most) and hands its bytes over; the core decodes it (Ogg Opus, which Telegram and WhatsApp both use: `ogg-opus-decoder`, WebAssembly, v1's) to 16 kHz, transcribes it with the dictation model (`DictationModel.transcribe`, the live listening engine fed the audio in pieces), keeps it as a dictation recording (`dictations: [id]` on the message, the 🎙 and play button in the transcript, [Dictation](dictation.md)), and answers the words. The reply starts with what was heard (🎙 "…", v1's), so a mishearing shows. Five minutes at most.
- **A voice reply**: the reply spoken in the conversation's voice ([Voices](voices.md)), encoded as Ogg Opus, sent after the text, about 2 minutes at most (the text has the rest); "recording a voice message…" shows meanwhile. When: a setting of the messenger's plugin, `voiceReplies`, only to voice notes (`voice`, the default), always, or never (`off`), set on its card.

### Files (Later)

- **Photos and files**: kept as [files in conversations](attachments.md) (not v1's `uploads/` in the workspace), the caption as the message's text; an album as one message.

## Conversations

- **Which one: the last opened**, the one shared by every screen and device ([The last conversation opened](conversations.md#the-last-conversation-opened)). The conversation at the desk goes on from Telegram, as from the phone; `/new` starts another everywhere (decided 2026-12-05).
- **Which agent and model**: the conversation's, as any message's ([Agents → In a conversation](agents.md#in-a-conversation)). A new one: the default agent. No agent of its own.
- **In the app**: nothing new in the list. The message has a small line under it, "✈️ Telegram", as a phone's has "📱 Pixel 6" (Conversations and the bubble). The reply is an ordinary reply.
- **On the message**: `messenger: { id: 'telegram', name: 'Telegram', icon: '✈️', ref, forwarded? }` (`MessageMessengerSchema`; `assistant.message` raised to version 2 for it, optional, so no migration). Only the server sets it, as `device`: it is not in the routes' bodies.
- **The reply goes only where the message came from.** A message typed on a screen in that conversation is answered on the screen, not on Telegram; one written on Telegram is answered on Telegram (and shown live on the screens).

## Who may talk to it

### The owner (v1)

- **Tied on a screen, nothing in a file**: Telegram's pairing, unchanged ([Telegram → Pairing](telegram.md#pairing)): the code shown on its card, sent to the bot from the owner's phone. That chat is the owner's. Telegram's user ids can't be faked, so a message from it is the owner's.
- **The owner's messages are the owner's**, as typed at a screen: their agent's tools, memory saved, nothing read-only. `by: 'owner'` on the message.
- Groups, channels and any other chat: ignored, unanswered, logged, the last one shown on the card (as today).
- **Forget the chat** on the card ends it at once: a lost phone is one click.

### Asking before acting

The reply's call waits for the owner as on a screen ([Tools → Asking before acting](tools.md#asking-before-acting)); it is **not** `unattended`: the owner is there.

1. The call waits (`tool`, `status: 'waiting'`): the core gives it a short id and calls `ask` — on Telegram a message "🔐 Send the mail to Bob?" with **Allow** and **Deny** under it (and the Always label when offered).
2. **Answered by** the button (`answered`), by writing yes or no in the chat, or on a screen (the reply is shown there live, with its buttons), whichever is first: the core calls `ConversationModel.approve`.
3. **Settled**: the message is changed to say so ("✓ Allowed", "✕ Denied", "⌛ Not answered in time: nothing was done", "Allowed on a screen"), its buttons removed (`settled`).
4. A messenger without buttons asks in words ("Send the mail to Bob? Reply yes or no.").
5. The wait is the screens' 5 minutes (`APPROVAL_WAIT_MS`, decided 2026-12-05).

### Other people: not in this release

Decided 2026-12-05: **Jarvis on a messenger is private to the owner.** No one else is answered, linked or granted, and there is no guest agent: a message from anyone but the paired chat is ignored and logged, as today. The seam stays (`from.owner: false`), and the pieces it would need are in place ([Hands-free → Grants](hands-free.md#grants), AI → People), so it can be designed when wanted. If it ever is, the one thing to keep in mind: on a messenger the reply goes **to them**, so even read tools could let them read the owner's mail, calendar and memory.

## Undo and history

Nothing new: a messenger's reply is a conversation reply.

- **Tools' changes** carry `by: 'jarvis'` and the `conversationId` (`toolset.ts`), as from a screen ([Ledger DB → Changes: undo and redo](ledger-db.md#changes-undo-and-redo)); the owner's message is `by: 'owner'`.
- **"Undo that" written on Telegram** is answered like any message: the undo tools take back the latest change in that conversation ([Undo → The rules](undo.md#the-rules), rule 4).
- **Later**: an **↩ Undo** button under a reply that changed something (a messenger with buttons), as the screen's toast after a change ([Undo → After a change on a screen](undo.md#after-a-change-on-a-screen)).

## WhatsApp and the others

Each is a plugin that implements `Messenger` (and, if it can send unasked, a `NotificationChannel`); the core is unchanged. Not designed here.

| Messenger       | Receives by                                                                                                                                                                                           | Who is the owner                        | Buttons                                                       | Notes                                                                                                                                                                                                                                                                                                           |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ✈️ Telegram     | long polling (a webhook later)                                                                                                                                                                        | the chat paired with a code             | yes (inline keyboard)                                         | v1 of this design.                                                                                                                                                                                                                                                                                              |
| WhatsApp        | the **Cloud API**: a webhook, so a public HTTPS route ([v3 → What the host must grow](v3-plugins.md#what-the-host-must-grow), 3); or a linked device (WhatsApp Web's protocol, a QR code on its card) | the owner's number, confirmed by a code | Cloud API: up to 3 reply buttons; linked device: write yes/no | The Cloud API needs a Meta business account and a number of its own, and a template for a message outside 24 h of the owner's last (notifications). A linked device needs none, but isn't an official API and can break. Voice notes are Ogg Opus, as Telegram's. Format: `*bold*`, `_italic_`, ` ``` ` blocks. |
| Signal          | `signal-cli` as a linked device                                                                                                                                                                       | the owner's number                      | no                                                            | A program of its own to run: a plugin, by [where Jarvis runs](v3-plugins.md).                                                                                                                                                                                                                                   |
| Matrix, Discord | their bot APIs (a long-lived socket)                                                                                                                                                                  | the account paired with a code          | Discord yes; Matrix no                                        |                                                                                                                                                                                                                                                                                                                 |
| SMS             | the Android app as the gateway                                                                                                                                                                        | the owner's number                      | no                                                            | Caller ids can be faked: never `owner` without a code in the message. Later, if at all.                                                                                                                                                                                                                         |
| Email           | —                                                                                                                                                                                                     | —                                       | —                                                             | Not a messenger: a From can be faked. Mail stays a tool ([Mail](mail.md)).                                                                                                                                                                                                                                      |

What the contract had to have for them: `abilities` (no buttons: write yes or no), Markdown rendered by the plugin (each app's format), the plugin deciding `owner` (each pairs its own way), `ref` for a message handed twice (a webhook retries).

## Order of work

Server, then API, then client ([Adding a feature](adding-a-feature.md)); each step tested before the next.

1. **Telegram's receiver split out.** One `TelegramBot` (the client, the poll, pairing, `handleUpdate`) that hands a button press to the notification channel and a message to whoever takes it; `TelegramChannel` keeps only notifications. No change in behaviour: today's tests pass as they are.
2. **The contract and the host.** `apps/plugin/src/messenger.ts`; `messengers` on `PluginInstance`; the host adds and removes them on `MessengerModel` as the plugin starts and stops. Tested with a fake plugin.
3. **The core.** `MessageMessengerSchema` on the message and the `<messenger>` block; `MessengerModel` with the queue, the commands, the hour, a message handed twice, the reply followed and published live, the failure lines; forwarded text as untrusted. Tested with a fake messenger and `EchoResponder`, then the engine's responder.
4. **Asking.** `ask` / `answered` / `settled`, yes and no written, a screen's answer, the timeout. Tested with a fake messenger and a tool that asks.
5. **Voice notes.** The Ogg Opus decoding and encoding in the core (tested with a real voice note: text to speech, encoded, decoded, transcribed); `voice` handed over and transcribed with the dictation model, the reply starting with what was heard; the voice reply and `voiceReplies`. Tested with a fake messenger.
6. **Telegram's messenger.** Markdown to Telegram's HTML (with the plain-text fallback), splitting, "typing…", the question's buttons, voice notes in (`getFile`) and out (`sendVoice`, "recording a voice message…"), `voiceReplies` on its card, `/new` and `/stop` in the bot's menu (`setMyCommands`); "I can't chat here yet" removed. Tested over a stubbed `fetch`; then **the owner tries it from their phone**.
7. **API client and screen.** `messenger?` on `ConversationMessage`; the "✈️ Telegram" line under a message in Conversations and the bubble; its text in `en.ts`. Docs updated: this one, [Telegram](telegram.md), [Conversations](conversations.md), [Plugins](plugins.md), [Notifications](notifications.md#receiving-long-polling), [v3](v3-plugins.md#what-the-host-must-grow) (a host item: "add a messenger").

`npm run typecheck`, `npm test`, `npm run build` after each.

## Later

- Photos and files ([above](#files-later)).
- Other people, if ever wanted ([above](#other-people-not-in-this-release)).
- An **↩ Undo** button under a reply that changed something.
- Acknowledging a notification by writing "ok" in the chat ([Notifications → Later](notifications.md#later)).
- A long reply edited in place as it is written; a very long one as a file; tool calls as lines.
- The webhook for Telegram, once Jarvis is reachable from outside ([Notifications → Webhook](notifications.md#webhook-later)).
- WhatsApp, as a plugin.

## Decided

By the owner, 2026-12-05:

1. **One conversation for everything**: a message from Telegram goes into the last conversation opened, shared with the screens and the phone.
2. **Voice notes in v1**, in and out, as Jarvis v1 did ([Voice notes](#voice-notes-v1)).
3. **No "Answer my messages" switch**: pairing the chat is the yes; Forget the chat ends both.
4. **A question waits 5 minutes**, as on the screens.
5. **The owner only**: no other people and no guest agent in this release ([Other people](#other-people-not-in-this-release)).
6. **The name is `messenger`.**

None open.

## As built

Settled while building (2026-12-05), where the design left it open:

- **The code**: the contract in `apps/plugin/src/messenger.ts`; the core in `apps/server/src/models/messenger.ts` (`MessengerModel`, `MESSENGER_WORDS`), made in `models/index.ts` before the plugins and started and stopped by the server; the Ogg Opus codec in `utility/ogg-opus.ts` (`decodeOggOpus`, `encodeOggOpus`, both libraries imported only when a voice note comes); `sorry(error)` moved to `utility/sorry.ts`; log module `'Messenger'`.
- **`received` resolves when the message is saved, or at once when it waits behind another reply in its chat**, so a button press read in the same poll isn't held up by a long reply. A crash while it waits loses it (Telegram has already been told it was read); a message being answered is never lost.
- **`/new` waits its turn** in the chat's queue, so "/new" after a message applies after that message's reply. `/stop` and a written yes or no don't wait.
- **A voice reply only follows a reply that finished**: not after a stopped or failed one. It is the reply's first 1,800 characters, cut at a sentence.
- **`voiceReplies`** is a setting of the plugin (`TelegramSettingsSchema`), changed by a button on its card that steps through the three choices. To save it the host gained `saveSettings(change)` ([Plugins → The host](plugins.md#the-host)), which writes the plugin's settings record.
- **The transcription** is `DictationModel.transcribe(pcm, signal)`: the live listening engine fed the decoded audio in 100 ms pieces, two minutes at most; `DictationModel.keep(pcm)` keeps it as a recording. Neither existed: dictation only listened live before.
- **A message from the owner while no messenger takes it** (the plugin stopping) is dropped with a log line; Telegram's bot only hands messages over while a messenger is attached.
- **`assistant.message` is at version 2** for `messenger`, an optional field, so no migration.
