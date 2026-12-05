# Telegram

> **Status: built (2026-12-01), a module since 2026-12-04.** ✈️ Telegram, a [module](modules.md) (`modules/telegram/`): a [notification](notifications.md) channel, the owner's own bot. The first module that adds a way out to a core feature rather than tools ([v3: Plugins](v3-plugins.md), step 3). **Chatting built 2026-12-05**: the owner writes to the bot, by text or voice note, and Jarvis answers there ([Chatting](#chatting), [Messengers](messengers.md)); tested over a stubbed `fetch`, left for the owner to try from their phone.

Notifications, timers, alarms and reminders reach the owner's phone through **their own Telegram bot**, with **✓ Got it**, **⏹ Stop** and **💤 Snooze** buttons under the message. The notifications themselves are core ([Notifications](notifications.md)): this module is only the channel that carries them out, so turning it off leaves the screens and the phones.

How it sends and receives (HTML messages, a repeat as a new message, long polling, owner only, the token kept out of errors, the webhook designed for) is in [Notifications → Telegram](notifications.md#telegram); none of it changed in the move.

## Setting it up

All on the screen, nothing in a file (2026-12-04):

1. **Turn Telegram on** with the switch on its card, Assistant → Tools → ✈️ Telegram (off by default, as it needs a bot). It starts at once, and the card then asks for the token. The switch writes `modules.telegram.enabled` for you ([Modules → Settings](modules.md#settings)).
2. **Make a bot** with @BotFather in Telegram (`/newbot`), and **paste its token** on Assistant → Tools → ✈️ Telegram. It is kept in the [Vault](vault.md#a-modules-secrets), never shown again: the card says only that it is set, with **Replace** and **Remove**.
3. **Pair your chat**: the card shows a link (`https://t.me/<bot>?start=<code>`) and a six-digit code. Open the link on your phone and press **Start**, or send the bot the code. That chat becomes the owner's, the bot answers "✓ Connected" and says what can be sent, and the card shows no more link.
4. **Send a test** on Assistant → Notifications.

### Pairing

- **The code proves it is you**: anyone can find a bot and write to it, but only someone who sees Jarvis's screen has the code. A message without it, or from a group, is a stranger (shown on Assistant → Notifications) and ignored.
- **Five wrong codes make a new one**, so it can't be guessed.
- The code is made from the system's random source each time pairing starts (a new token, a chat forgotten, a restart while pairing), and kept only in memory.
- **Forget the chat** (a button on the card) stops sending to it and pairs again with a new code: a new phone, or a new account.
- The chat is kept in the module's store (in the database's `modules.value`), not the Vault: it isn't secret, only who to send to.

### While the Vault is locked

With a passphrase on the Vault, a locked Vault means **no Telegram**, as Mail stops watching: the token can't be read, so the bot isn't polled and a send on it fails. The card and Assistant → Notifications say "Waiting for the Vault to be unlocked". The screens and the phones still get every notification. Unlocked, it starts again by itself (a `vault.unlocked` event). The token isn't kept in memory past a lock: the owner's choice (2026-12-04), so a lock locks.

## Settings

`modules.telegram.enabled` in the settings (default `false`: it needs a bot first), set by the switch on its card on Assistant → Tools, and `modules.telegram.voiceReplies` (`voice`, the default: a voice note is answered with one too; `always`; `off`), set by the **Voice replies** button on its card, which steps through the three. The token is in the Vault and the chat in the module's store, both set up on its card.

## The module

| Piece                    | Where                                                                                                                                                                                                                                                                                                                             |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Its definition, settings | `modules/telegram/index.ts` (with `secrets`: `bot-token`), `src/types.ts` (`TelegramSettingsSchema`: `voiceReplies`)                                                                                                                                                                                                              |
| Its setup                | `src/setup.ts`: `TelegramSetup`, the token from `host.secrets`, the chat from `host.store`, `forget`; read again on the Vault's events                                                                                                                                                                                            |
| The bot                  | `src/bot.ts`: `TelegramBot`, the one receiver: the client, polling while a channel or the messenger is attached, `handleUpdate`, owner only, `configure`, pairing, the bot's menu                                                                                                                                                 |
| Telegram's Bot API       | `src/client.ts`: `TelegramClient` (`call`, `sendMessage`, `sendText`, `editMessage`, `answerCallback`, `getUpdates`, `chatAction`, `sendVoice`, `setCommands`, `download`), `splitMessage`, `escapeHtml`; no Jarvis in it                                                                                                         |
| The channel              | `src/channel.ts`: `TelegramChannel`, a `NotificationChannel` (`@jarvis/module`): sending notifications, ✓ Got it and Snooze through the bot                                                                                                                                                                                       |
| The messenger            | `src/messenger.ts`: `TelegramMessenger`, a `Messenger` (`@jarvis/module`): the owner's messages and voice notes handed over, replies, "typing…", questions with buttons; `src/format.ts`: `telegramParts`, Markdown to Telegram's HTML, split                                                                                     |
| Its card                 | `src/provider.ts`: `TelegramProvider`, **no tools** (the model sends through 🔔 Notify); its status is the channel's, the pairing link a notice, **Voice replies**, **Forget the chat**                                                                                                                                           |
| Log module               | `'Telegram'`                                                                                                                                                                                                                                                                                                                      |
| Tests                    | `modules/telegram/tests/telegram.test.ts`: the client over a stubbed `fetch`, the channel, not set up, a new bot, the Vault (locked), pairing, the module; `tests/messenger.test.ts`: the HTML, splitting, the plain fallback, typing, a question, messages and voice notes handed over, `sendVoice`, the menu, the card's button |

`create` reads the token and the chat (`setup.load()`), listens to `vault.changed`, `vault.unlocked` and `vault.locked` to read them again, and returns `{ provider, channels: [channel], messengers: [messenger], reload }`; the host adds the channel to the notifications and the messenger to the messengers while the module runs, and takes them away when it stops ([Modules → Its channels](modules.md#its-channels)).

## Chatting

> **Status: built 2026-12-05; designed and reviewed by the owner 2026-12-05 ([Messengers → Decided](messengers.md#decided)).** The general part, for every messaging app, is in [Messengers](messengers.md); this is Telegram's share of it. Kept apart because the reply, the conversation, asking first and who may talk are the same for WhatsApp, and only moving messages is Telegram's.

The owner writes to the bot and Jarvis answers in the chat, in the conversation last opened, with Allow and Deny buttons under a tool that asks first ([Messengers](messengers.md)).

What the module does, and only this:

| Piece                   | Telegram's part                                                                                                                                                                                                                                                                                                                |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **One receiver**        | `TelegramBot` (split out of `TelegramChannel`): the client, the poll, pairing, `handleUpdate`. A press of ✓ Got it or Snooze goes to the notification channel, a press of Allow, Always or Deny (`ask:<id>:<answer>`) to the messenger, a message from the owner to the messenger. One reader per bot, so one poller for both. |
| **`TelegramMessenger`** | The `Messenger` ([the contract](messengers.md#the-contract-jarvismodule)), returned from `create` as `messengers: [ … ]` beside `channels`. `abilities`: buttons, typing, voice.                                                                                                                                               |
| **Who is the owner**    | The paired chat, as now ([Pairing](#pairing)): a private chat whose chat id and sender id are both the paired one is `owner: true`. Nothing else is handed over in v1: groups and strangers are ignored and shown on the card, as now.                                                                                         |
| **Sending a reply**     | Markdown to Telegram's HTML (`parse_mode: 'HTML'`, its tags only: `b`, `i`, `s`, `code`, `pre`, `a`, `blockquote`), split at 4,096 with `splitMessage`; a part Telegram refuses (`400`, can't parse) sent again as plain text. `429` and network errors tried as a notification's are.                                         |
| **"typing…"**           | `sendChatAction` `typing`; `record_voice` while a voice reply is made.                                                                                                                                                                                                                                                         |
| **A question**          | A message with an inline keyboard: **Allow**, **Deny**, and the Always label when offered. Settled: the message edited to say how, its buttons removed.                                                                                                                                                                        |
| **Forwarded**           | A message with `forward_origin` is handed over with `forwarded: { name }`, so its text is treated as someone else's.                                                                                                                                                                                                           |
| **`ref`**               | `<chat>:<message_id>`. Where polling got to is still not saved: `received` resolves once the message is saved, the next `getUpdates` confirms it, and a message handed again after a crash between is known by its `ref` ([Messengers → A message from the owner](messengers.md#a-message-from-the-owner)).                    |
| **Voice notes**         | In: `getFile` (20 MB at most for a bot), its bytes handed over as `voice`; the core decodes and transcribes it. Out: `sendVoice` with the core's Ogg Opus, "recording a voice message…" (`sendChatAction` `record_voice`) meanwhile. `voiceReplies` (only to voice notes, always, never) on its card, a module setting.        |
| **The bot's menu**      | `/new` and `/stop` set with `setMyCommands` when the bot is checked.                                                                                                                                                                                                                                                           |

Not Telegram's: the queue, the commands, the hour-old rule, the conversation, the reply, the words sent, the timeout. Those are the core's ([Messengers → The core](messengers.md#the-core-messengermodel)).

**Later** (seams in the contract): photos and files (`getFile`, 20 MB at most for a bot); the webhook ([Notifications → Webhook](notifications.md#webhook-later)), which only changes how updates reach `handleUpdate`.

## External

`notify__send` stays **external** whether this module is on or not: the simplest honest answer, as a notification leaves the machine on Telegram or a phone, and a tool's effects are fixed in code. So with External off on the Tools screen the model can't send one, even with only the screens on; timers, alarms and reminders still ring, as they don't go through the tool ([Notifications → The tools](notifications.md#the-tools)).
