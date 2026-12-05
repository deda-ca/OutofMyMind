# Notifications and Telegram

> **Status: built (2026-12-01).** Jarvis sends the owner **notifications on Telegram and on every open Jarvis screen** (a pop-up; a ringing timer or alarm beeps there until stopped), and can **repeat one until the owner presses ✓ Got it**, all set up by talking to Jarvis. Timers, alarms, reminders and tasks are built on this: see [Schedules](schedules.md). **The paired Android phones** are a channel too (built 2026-12-04, [Android phones](#android-phones)): notifications on the phone, timers and alarms ringing there, and the next day's set ahead on it. **Telegram is a module** since 2026-12-04 ([Telegram](telegram.md)): the notifications are core, the channel that carries them off the machine is `modules/telegram/`, its settings `modules.telegram`. The rules between channels are designed for, not built: see [Later](#later).

A **notification** is a short message to the owner: "Take the chicken out of the oven", "The download finished". Jarvis sends it on every **channel** there is: the Jarvis screens and the Android phones (core), and Telegram (a [module](telegram.md)). A notification can ask to be **acknowledged**: until the owner presses **✓ Got it** on it, it is sent again every few minutes.

Almost every notification is set up in a conversation ("message me on Telegram when it's done, and keep at it until I answer"), so the model's tool takes everything a notification can be, and the screen is for seeing what happened and trying the bot.

```mermaid
flowchart LR
    C[Conversation: notify__send] --> N[NotificationModel]
    R[Reminder, later] --> N
    N -->|send, and repeats| T[Telegram channel]
    T -->|"✓ Got it" pressed| N
```

## What v1 did, and what changes

| v1                                                                                                                                                                                                                           | v2                                                                                                                                                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Telegram was split: **sending** was an MCP plugin (`telegram__send_message`), **chatting** was in the server. Only one program can read a bot's updates, so the two couldn't be one plugin.                                  | **One built-in module owns the bot**: it sends, and it receives (button presses, and the owner's messages: [Messengers](messengers.md)). Built in because reminders must reach it without the model, and a plugin is only reachable as a model's tool. |
| **The model chose how to reach the owner.** A reminder was a model turn told "use a messaging tool if the rules say so"; whether it worked was guessed by matching tool names against a regex (`send\|notify\|telegram\|…`). | **`NotificationModel` delivers**, in code, and records what Telegram answered. The model asks for a notification; it never has to deliver one.                                                                                                         |
| **Only the screen could be acknowledged** (dismiss, snooze). An alarm nobody stopped woke the model to "try another way".                                                                                                    | **A ✓ Got it button** on the Telegram message. Repeating until it's pressed is part of the notification (how often, how many times), not a model turn.                                                                                                 |
| The chat id was found by hand from `getUpdates`.                                                                                                                                                                             | Still copied into the config (no pairing); the Notifications screen shows who last wrote to the bot, to make that easy.                                                                                                                                |
| Kept from v1: long polling, so no public address; only the owner's chat is sent to or answered; the bot token never reaches a log or an error; long text split at Telegram's 4,096 characters.                               | Same, with a [webhook](#webhook-later) designed in for when Jarvis is reachable from outside.                                                                                                                                                          |

## The notification

```ts
interface Notification {
    _id: Id;
    createdAt: Date;
    title: string; // short, shown bold: "Reminder"
    text: string; // plain text, up to 2,000 characters
    /** Repeat until acknowledged; null: sent once. */
    repeat: { every: number; times: number } | null; // ms; how many sends in all, the first included
    source: { kind: 'conversation' | 'schedule' | 'script' | 'test' | 'system'; id?: Id; due?: Date }; // who asked: a conversation's id, a schedule's (and when that run was due)
    status: 'sending' | 'delivered' | 'failed' | 'waiting' | 'snoozed' | 'acknowledged' | 'expired' | 'cancelled';
    ring: boolean; // a timer or alarm: ⏹ Stop instead of ✓ Got it (docs/schedules.md, Ringing)
    snooze: number | null; // how long 💤 Snooze puts it off (ms); null: no Snooze button
    round: number; // where the sends of this round start: a snooze starts a new round, counted from 1
    /** Every send: the first and each repeat. */
    sends: { at: Date; channel: string; ok: boolean; error?: string; refs?: string[] }[]; // refs: Telegram's message ids
    nextAt: Date | null; // the next repeat, while waiting
    endedAt: Date | null; // acknowledged, cancelled or expired
    acknowledgedVia: string | null; // 'telegram', 'screen', 'android', 'conversation'
}
```

| Status         | Means                                                                                |
| -------------- | ------------------------------------------------------------------------------------ |
| `sending`      | Being sent now.                                                                      |
| `delivered`    | Telegram took it, and it doesn't repeat. Done.                                       |
| `waiting`      | It repeats: sent, not acknowledged yet. Sent again at `nextAt`.                      |
| `acknowledged` | **✓ Got it** was pressed (or "I got it" told to Jarvis). Done; no more repeats.      |
| `expired`      | Sent `repeat.times` times and never acknowledged. Done.                              |
| `cancelled`    | Stopped without being acknowledged (**Dismiss**, or `notify__cancel`). Done.         |
| `snoozed`      | 💤 Snoozed: quiet until `nextAt`, then sent again, a new round of repeats.           |
| `failed`       | Telegram refused it, or isn't set up, and it doesn't repeat. Done; logged at `warn`. |

- **Delivered** means Telegram accepted it, not that the owner saw it. Only **✓ Got it** says that.
- **After the last send** it still waits one more interval for **✓ Got it**, then expires: the last message isn't marked "stopped" the moment it arrives.
- **A repeat that fails** (Telegram unreachable) counts as one of its sends, and the next one is tried on time: the phone being offline for ten minutes shouldn't end it.
- **Defaults**: `notification.repeat` in the config (every 5 minutes, 12 times, so an hour). The model fills what you said ("every 2 minutes, at least 20 times") and the defaults fill the rest. Limits: every 1 minute to 1 day; 2 to 100 times.
- **Restarts**: notifications live in the database, so a waiting one keeps repeating after a restart (at `nextAt`, or at once if that passed), and one that was `sending` is sent again.
- **Size**: the 200 most recent are kept; older finished ones are removed.

## Telegram

The owner's own bot, made with @BotFather: the ✈️ [Telegram module](telegram.md) (`modules/telegram/`), turned on in `modules.telegram`, its token pasted and its chat paired on Assistant → Tools → Telegram ([Telegram → Setting it up](telegram.md#setting-it-up)). Jarvis talks to Telegram's Bot API with `fetch` (no library).

### Sending

- `sendMessage` to the owner's chat, as HTML: the title in bold, the text escaped. Text past 4,096 characters is split.
- A notification that repeats has an inline **✓ Got it** button under it (Telegram's inline keyboards: a button on the message itself; pressing it tells the bot, and nothing is typed in the chat).
- **A repeat is a new message** ("🔁 2 of 12 · Take the chicken out"), because editing a message doesn't make the phone buzz. Each repeat's button works.
- **When it's pressed**, every message the notification sent is edited: the button removed, "✓ Got it, 10:42" added. When it expires, the last one says "Stopped after 12 tries".
- Telegram's `429` (too many requests) is waited out once if it's under 30 s; a network error is tried once more after 5 s. Then the send fails.
- `401` (a bad token) or `403` (the owner blocked the bot) mark the channel **failed**, with why, until it next works.

### Receiving: long polling

Jarvis doesn't ask Telegram every few seconds. It uses **long polling**, the "held connection" v1 used: `getUpdates` with `timeout: 50` keeps one HTTPS request open for up to 50 seconds, and Telegram answers it **the moment** something arrives (a button press). Jarvis handles it and opens the next request straight away. With nothing happening, that's one quiet request every 50 seconds. A press waits only in the few milliseconds between one request ending and the next starting, and even then Telegram keeps it and gives it to the next request: nothing is lost.

Telegram has no server-sent events or WebSocket for bots; long polling and the webhook are the two ways in.

- Started with the server when the bot is set up, stopped with it.
- Only one program may receive a bot's updates (a second gets `409 Conflict`). The token is Jarvis's alone; a `409` shows on the channel as "another program is reading this bot".
- A connection error waits and retries (1 s, doubling up to 1 minute), so a network outage isn't a busy loop.
- A **✓ Got it** press (`callback_query`, data `ack:<id>`) from the owner acknowledges the notification; Telegram's spinner on the button is answered with "Got it".
- A **message** from the owner (text or a voice note) goes to the module's messenger, and Jarvis answers it in the chat ([Telegram → Chatting](telegram.md#chatting), [Messengers](messengers.md)). One bot, `TelegramBot` (`modules/telegram/src/bot.ts`), polls for both: a press of ✓ Got it or Snooze goes to the notification channel, a press of Allow or Deny and a message to the messenger. It polls while either is attached.
- Anything from **anyone else** is ignored, unanswered, and logged by its chat id. The last such chat is shown on the Notifications screen, so the owner can send the bot `/start` and copy their id.
- Where polling got to isn't saved: after a restart Telegram sends the unconfirmed updates again, and an acknowledgement applied twice is harmless, and a message handed over twice is known by its `ref` on the conversation's last messages and answered once ([Messengers → A message from the owner](messengers.md#a-message-from-the-owner)).

### Webhook (later)

With a webhook, Telegram calls Jarvis instead (`setWebhook`), so no request is held open. It needs Jarvis reachable from the internet over HTTPS (ports 443, 80, 88 or 8443) with a certificate Telegram trusts, which comes when Jarvis is reachable from outside the house. It's designed in now so it's a small change then:

- Every update, from polling or a webhook, goes through **one function**, `TelegramBot.handleUpdate(update)`. A webhook is a public route (`POST /api/v1/telegram/webhook`, beside `/health`: Telegram can't sign in) that checks Telegram's `X-Telegram-Bot-Api-Secret-Token` header against a secret from `.env`, then calls it.
- A setting `modules.telegram.receive: "poll" | "webhook"` picks one; Jarvis calls `setWebhook` or `deleteWebhook` at start to match, since Telegram allows only one of the two at a time.

### Who it talks to

- **Only the owner.** Jarvis sends only to the chat paired with the code shown on its screen ([Telegram → Pairing](telegram.md#pairing)), and nothing a model writes can change that: the tool has no "to". Telegram's user ids can't be faked, so a press from the owner's chat is the owner.
- The token is in every Bot API address, so it never goes into a log line, an error message or an API answer. Errors from `fetch` are rewritten without the URL.

## The Jarvis screen

The second channel, `screen` (`channels/screen.ts`), on unless `notification.channels.screen.enabled` is false. Every channel is sent on together, so a notification goes to Telegram **and** pops up on every open Jarvis screen.

- **The event stream.** Every signed-in Jarvis tab keeps one Server-Sent Events stream open, `GET /api/v1/system/event` (`EventModel`, at most 20 screens). It starts with `ready`, then each notification still ringing or waiting (so a tablet opened after an alarm went off shows it), then each `notification` and `schedule` change as it happens. It ends when the access token expires and the screen reconnects (after 1 s, longer after failures). The Notifications and Schedules screens reload when it says so.
- **A send** publishes the notification to the open screens; with none open it fails ("No Jarvis screen is open"), which the other channels make up for. Each repeat is published again; acknowledging, snoozing or stopping it (on any screen or channel) publishes it once more, ended, and every screen takes it down.
- **On the screen** (`AlertStack.vue`, `alerts.ts`):
    - A **ringing** one (a timer, an alarm) covers the middle of the screen, the bell shaking, with **⏹ Stop** and **💤 Snooze**, and **beeps without a break** (four short beeps, a pause) until it is stopped or snoozed here or anywhere else.
    - Any other notification pops up in the corner with a two-note chime (again at each repeat): **✓ Got it** and **Snooze** when it waits for one, **✕** to close a one-off on this screen.
    - The menu's Notifications item shows how many are waiting.
- **Sound** is made with Web Audio (no sound files, nothing from elsewhere). Browsers keep a page silent until it is clicked or typed in: until then a ringing pop-up shows "Click here to let this screen beep"; any click on the page turns sound on for as long as it stays open.
- **Read aloud.** A notification that pops up is read in Jarvis's voice (its title without the icon, then its text; the speech model and voice chosen on AI → Voices), once, when it first appears. A ringing one's beeping waits while it is read. With no speech model, or before the page is clicked, nothing is read.

### Stopping it by voice

While a timer or alarm rings, the screen **listens**: the microphone, through the same speech-to-text as dictation (the dictation socket, so each time is kept as a recording, [Dictation](dictation.md)), with the browser's echo cancellation keeping the beeps out. "Stop", "I'm up", "turn it off" stop everything ringing; "snooze", "snooze for ten minutes" snooze it (its own length when no minutes are said). Since it only listens while something rings, a word is enough: "stop" or "snooze" anywhere in what was heard (`voice-commands.ts`, from v1). What Jarvis is saying meanwhile is ignored, so a notification read aloud can't stop itself. The pop-up shows it is listening, and the words it heard.

- It starts on its own when the browser already allows the microphone for this site; otherwise the ringing pop-up has **Listen for "stop"**, a click that lets the browser ask.
- It stops when nothing rings any more, and starts again if the speech-to-text was cut off while still ringing.

### While you were away

A notification sent while **no** Jarvis screen was open is marked `away`. When a screen next opens, what was missed in the last day (and is over: what still rings is shown as it is) pops up in one card, **While you were away**, newest first; **Seen** closes it on every screen (`POST /assistant/notification/away/clear`).

### This screen's choices

On the Notifications screen, **On this screen**: read notifications aloud, and listen for "stop" while a timer or alarm rings. Both on by default, kept in this browser (each screen chooses: a bedroom tablet might listen, a desk computer not).

## Android phones

The third channel, `android` (`channels/android.ts`), on unless `notification.channels.android.enabled` is false: the phones paired on AI → Devices ([Jarvis for Android](android.md#notifications)). A phone holds its listen socket open all the time, so the channel sends on it; the messages are in [The socket, for the phone](android.md#notifications-on-the-socket).

- **Who it sends to**: every Android device whose listen socket is open and has said `hello` (its session is told to the channel after `welcome`, `DeviceAlerts` in `models/listen-device.ts`). A satellite isn't sent notifications. With none connected a send fails ("No Android phone is connected"), as the screen channel's does with no screen open, and the other channels make up for it.
- **A send** is `notify` to each phone, with an id the phone keeps it by; **each repeat** is sent again with the same id (a ringing one already ringing on the phone isn't started again). When it is acknowledged, stopped, snoozed, cancelled or expires, on any channel, every phone is sent `finished`.
- **The phone's buttons** (`alert`: ⏹ Stop, 💤 Snooze, ✓ Got it) act as the same buttons on Telegram or a screen: Stop and Got it acknowledge it (`acknowledgedVia: 'android'`), Snooze snoozes it for its own length. One already over is taken down on that phone (`finished`).
- **A phone that connects** is sent the timers and alarms coming (`upcoming`), then each notification still waiting or ringing (`notify` again). Buttons pressed on the phone while it was offline are passed on first, as it connects, so what they ended isn't sent to it again.
- **Alarms set ahead.** It sends the phones the timers and alarms due in the next day (`ScheduleModel.upcoming`: each run of a repeat in that day, and a snoozed one at its snooze's end), on connecting and whenever they change (set, changed, paused, resumed, deleted, gone off, snoozed); each phone only when its list changed. The phone sets each as an exact alarm, so it rings on time without a connection.
- **The id** a phone knows a notification by: a run of a schedule is `s:<schedule>:<due>` (the time that run was due, epoch ms, kept on the notification as `source.due`), the same in `upcoming` and in the `notify` of its ringing, so the phone rings it once; any other notification is `n:<notification>`.
- **Stopped on the phone before it rang here**: a phone's own alarm can ring before Jarvis's clock gets there, or while it is offline. Its Stop names the run (`s:…`): if that run's notification exists, it is acknowledged; if not yet, the run is remembered (in memory, a day) and, when it goes off, its notification is kept as acknowledged via `android` and sent on no channel.
- **How it differs**: it is the only channel that knows what is coming (the screens and Telegram only hear what goes off), and the only one that takes ids from outside. Its status on the Notifications screen is how many phones are connected ("2 connected").

## Settings

In the settings ([Settings](settings.md)), section `notification`, applied on save: Jarvis's own channels under `channels` (the screens, the phones), and the repeat. **A module's channel is set up in its own section**: Telegram's is `modules.telegram` ([Telegram → Settings](telegram.md#settings)).

```jsonc
"notification": {
    "channels": { "screen": { "enabled": true }, "android": { "enabled": true } },
    "repeat": { "every": "5min", "times": 12 }         // the defaults when repeating until acknowledged
}
```

| Path                                    | Default      | Description                                                                                                                                                                                  |
| --------------------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `notification.channels.android.enabled` | `true`       | Send to the paired Android phones that are connected ([above](#android-phones)). Off: the phones get no notifications, and their buttons are ignored.                                        |
| `modules.telegram`                      | off          | The Telegram channel, a module: `enabled`; its token and chat are set up on its card ([Telegram](telegram.md#settings)). With no channel on, notifications fail with "No channel is set up". |
| `notification.repeat.every`, `.times`   | `5min`, `12` | How often a notification is sent again until acknowledged, and how many sends in all, when it doesn't say.                                                                                   |

## The tools

A built-in provider, **🔔 Notify** (`notify`). This is how notifications are usually set up, so it takes everything a notification can be:

| Tool                  | Effect           | Arguments                                                           | Does                                                                                                                                                        |
| --------------------- | ---------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `notify__send`        | write · external | `text`; `title?`; `untilAcknowledged?`; `every?` ("2min"); `times?` | Sends it now, on Telegram. Answers with what happened ("Sent on Telegram; it repeats every 5 minutes, 12 times, until you press Got it.") or why it failed. |
| `notify__list`        | read             | `waiting?`                                                          | The recent notifications: id, title, when, status, sends so far.                                                                                            |
| `notify__acknowledge` | write            | `id?` (default: every waiting one)                                  | For "I got it, stop": acknowledges as if the button was pressed.                                                                                            |
| `notify__snooze`      | write            | `id?` (default: every waiting one), `minutes?`                      | "Snooze", "ten more minutes": stops it now and sends it again then (its own snooze length, else 5 minutes).                                                 |
| `notify__cancel`      | write            | `id`                                                                | Stops a waiting one without acknowledging it ("stop that, I'll deal with it later").                                                                        |

- `every` or `times` alone imply `untilAcknowledged`.
- `send` is **external** (it leaves the machine, on Telegram or a phone), whether the Telegram module is on or not: with the External switch off on the Tools screen, the model can't send. Kept simple on purpose: a tool's effects are fixed in code, and a notification may always reach a phone.
- **At most 20 sends an hour from tools** (`api.notification.tooMany`), so a model stuck in a loop can't flood the phone. Repeats, reminders and the test button don't count.
- A **reminder** ("remind me at 6 to call Sam, and keep at it") will be a schedule whose notification has the same fields, so everything here carries over. Reminders call `NotificationModel.send` directly, so they reach the owner even if the model is down.

## The Notifications screen

**Assistant → Notifications** (area `assistant`, domain `notification`). For seeing what happened and trying the bot; setting things up is done by talking to Jarvis.

```
┌────────────────────────────────────────────────────────────────────────┐
│ 🔔 Notifications                                         [Settings]    │
│────────────────────────────────────────────────────────────────────────│
│ ✈️ Telegram  @jarvis_ada_bot → chat 123456789      ● Ready    [Test]   │
│────────────────────────────────────────────────────────────────────────│
│ ⏳ Take the chicken out        10:40  waiting · 2 of 12  [Got it][Stop] │
│ ✓  The download finished       09:02  delivered                        │
│ ✗  Test                        08:55  failed · the bot is blocked      │
└────────────────────────────────────────────────────────────────────────┘
```

- **The channel**: its status and why; the bot's name (from `getMe`) and the chat. Not set up: how to (make a bot, put the token in `.env`, send it `/start`), and the last chat that wrote, with **Copy**.
- **Test**: sends a test that repeats twice a minute apart, so the button can be tried.
- **The list**, newest first. A row opens its details below it: where it came from (a link to the conversation), how it repeats, and every send. Waiting ones have **Got it** and **Stop**.
- **Settings** opens the config editor at `notification`.
- It reloads when the event stream says a notification changed (and every 10 seconds, in case the stream was down).

## Code

| Piece                                     | Where                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Types                                     | `apps/server/src/types/notification.ts`: `NotificationSchema`, `NotificationSendSchema`                                                                                                                                                                                                                      |
| The rules: send, repeat, acknowledge, cap | `apps/server/src/models/notification.ts`: `NotificationModel` (`send`, `list`, `get`, `acknowledge`, `cancel`, `test`, `channels`), one timer for the repeats                                                                                                                                                |
| The channel interface                     | `apps/module/src/notification.ts` (`@jarvis/module`, re-exported by `apps/server/src/channels/channel.ts`): `NotificationChannel { id, name, icon, start(handlers), stop(), view(), send(n, sendNo), ended(n) }`; the handlers: `acknowledge`, `snooze`, and for the phones `open`, `forRun`, `stoppedAhead` |
| Telegram's Bot API, with no Jarvis in it  | `modules/telegram/src/client.ts`: `TelegramClient` (`call`, `sendMessage`, `editMessage`, `getUpdates`), `splitMessage`, the token kept out of errors                                                                                                                                                        |
| The Telegram channel                      | `modules/telegram/src/channel.ts`: sending; `src/bot.ts`: polling, `handleUpdate`, owner-only, `configure`; the module in `modules/telegram/` ([Telegram](telegram.md))                                                                                                                                      |
| The Android channel                       | `apps/server/src/channels/android.ts`: `AndroidChannel` (a `NotificationChannel` and the devices' `DeviceAlerts`), `alertId`, `runId`, `parseAlertId`; log module `'Android'`                                                                                                                                |
| The tools                                 | `apps/server/src/tools/notify.ts`                                                                                                                                                                                                                                                                            |
| Settings                                  | `apps/server/src/config.ts`: the `notification` section; Telegram's `modules/telegram/src/types.ts`                                                                                                                                                                                                          |
| Data                                      | `db.assistant.notification.*` in `Database`                                                                                                                                                                                                                                                                  |
| Log modules                               | `'Notification'`, `'Telegram'` in `LOG_MODULES`                                                                                                                                                                                                                                                              |
| API client, screen                        | `api.notification.*`; `apps/client/src/pages/assistant/NotificationPage.vue`                                                                                                                                                                                                                                 |

The channel interface is the seam for more channels: `NotificationModel` holds a list of them and sends on all; a module's are added and removed as it starts and stops (`addChannel`, `removeChannel`, [Modules → Its channels](modules.md#its-channels)). A send's number is the most sends of its round on any one channel, so a channel coming or going between two repeats doesn't upset the count. The domain is `notification` everywhere; the tool provider is `notify`, which reads better to a model (`notify__send`).

### Routes (area `assistant`, domain `notification`, on the `authed` router)

| Route                                                 | Body                                                   | Answer                                                                                          |
| ----------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `GET /api/v1/assistant/notification`                  |                                                        | `{ notifications, waiting, channels }`: newest first, the count waiting, each channel's status. |
| `POST /api/v1/assistant/notification`                 | `{ text, title?, untilAcknowledged?, every?, times? }` | `{ success, _id }`. `409 api.notification.noChannel`.                                           |
| `POST /api/v1/assistant/notification/test`            |                                                        | `{ success, _id }`. `409 api.notification.noChannel`.                                           |
| `POST /api/v1/assistant/notification/:id/acknowledge` |                                                        | `{ success }`. `404 api.notification.notFound`.                                                 |
| `POST /api/v1/assistant/notification/:id/cancel`      |                                                        | `{ success }`. `404 api.notification.notFound`.                                                 |

## Building it

In order, each step tested before the next:

1. **Telegram's client** (now `modules/telegram/src/client.ts`), against a stubbed `fetch` in the tests (no fake server: the real bot is tried by hand): send, split, edit, long polling, errors without the token, `429`, retries.
2. **Types, data, `NotificationModel`** with a fake channel: send once, repeat on time, `times`, acknowledge, cancel, a failed repeat that goes on, restart (waiting and sending ones resume), the cap.
3. **The Telegram channel**: the button, edits on acknowledge and expiry, owner-only, the last stranger's chat, `409`, the back-off.
4. **Config, routes, error keys, the tools** (with the hourly limit).
5. **API client, the Notifications screen**.
6. With the real bot on the phone: a test, the repeats, **✓ Got it**; then from a conversation: "message me on Telegram every minute until I answer".

## Later

Designed for, built when needed:

- **More channels**: SMS, email (the phone app is [built](#android-phones)). Each is a class with the channel interface, in a module of its own as Telegram is.
- **Rules between channels**: a notification or a reminder names a **route**, a list of steps, each a list of channels sent together (`[["telegram", "screen"]]`), the next step tried when one fails (`[["push"], ["sms"]]`); **escalation** to the next step when nobody acknowledges; **quiet hours**.
- **The webhook** for Telegram, when Jarvis is reachable from outside ([above](#webhook-later)).
- ~~**Chatting over Telegram**~~: built 2026-12-05, text and voice notes into the last conversation opened, replies as text and voice ([Messengers](messengers.md)). Files are its Later.
- **Acknowledging by reply** ("ok") as well as the button, now that Telegram messages are read as chat.

## Tests

`tests/models/notification.test.ts` (the rules, with a fake channel), `tests/channels/android.test.ts` (the Android channel with the real notifications and schedules: sends, `finished`, the phone's buttons, `upcoming` and its ids, reconnecting, stopped ahead), `modules/telegram/tests/telegram.test.ts` (the Bot API client over a stubbed `fetch`, the channel, and the module; its messenger in `tests/messenger.test.ts`), `tests/notification.test.ts` (the routes and the Notify tools), `apps/client/tests/notification.test.ts` (the screen's helpers).
