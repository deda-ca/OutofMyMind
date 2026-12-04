# Telegram

> **Status: built (2026-12-01), a module since 2026-12-04.** ✈️ Telegram, a [module](modules.md) (`modules/telegram/`): a [notification](notifications.md) channel, the owner's own bot. The first module that adds a way out to a core feature rather than tools ([v3: Plugins](v3-plugins.md), step 3).

Notifications, timers, alarms and reminders reach the owner's phone through **their own Telegram bot**, with **✓ Got it**, **⏹ Stop** and **💤 Snooze** buttons under the message. The notifications themselves are core ([Notifications](notifications.md)): this module is only the channel that carries them out, so turning it off leaves the screens and the phones.

How it sends and receives (HTML messages, a repeat as a new message, long polling, owner only, the token kept out of errors, the webhook designed for) is in [Notifications → Telegram](notifications.md#telegram); none of it changed in the move.

## Setting it up

1. Make a bot with @BotFather; put its token in `.env` as `JARVIS_TELEGRAM_BOT_TOKEN`.
2. In `config.jsonc`, turn the module on with the token and your chat with the bot (below). Send the bot `/start`: Assistant → Notifications shows your chat id ("… wrote to the bot"), to copy into `chatId`.
3. **Send a test** on Assistant → Notifications.

## Settings

`modules.telegram` in `config.jsonc`. **Applied on save**: turned on, its channel joins the others; turned off, it leaves them (and stops receiving); a new token or chat id is used at once (the old bot let go, the new one checked).

```jsonc
"modules": {
    "telegram": {
        "enabled": true,
        "botToken": "${JARVIS_TELEGRAM_BOT_TOKEN}", // from @BotFather, in .env; Jarvis's alone
        "chatId": "123456789"                       // your chat with the bot
    }
}
```

| Path                        | Default | Description                                                                       |
| --------------------------- | ------- | --------------------------------------------------------------------------------- |
| `modules.telegram.enabled`  | `false` | Off by default: it needs a bot first.                                             |
| `modules.telegram.botToken` | `""`    | The bot's token. Write it as `${JARVIS_TELEGRAM_BOT_TOKEN}`, the token in `.env`. |
| `modules.telegram.chatId`   | `""`    | The owner's chat id (digits; a number works too).                                 |

On with no token or no chat id, it starts anyway: its channel shows **Off** with what is missing, on the Notifications screen and on its card on the Tools screen, and a send on it fails saying so.

**Moved from `notification.channels.telegram`** (before 2026-12-04): read once at start and moved in the file ([Configuration → Settings that moved](config.md#settings-that-moved)), the token's `${…}` kept. The old section was on whenever it was there, so it moves with `enabled: true` unless it said otherwise.

## The module

| Piece                    | Where                                                                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Its definition, settings | `modules/telegram/index.ts`, `src/types.ts` (`TelegramSettingsSchema`)                                                                                  |
| Telegram's Bot API       | `src/client.ts`: `TelegramClient` (`call`, `sendMessage`, `editMessage`, `answerCallback`, `getUpdates`), `splitMessage`, `escapeHtml`; no Jarvis in it |
| The channel              | `src/channel.ts`: `TelegramChannel`, a `NotificationChannel` (`@jarvis/module`): sending, polling, `handleUpdate`, owner only, `configure`              |
| Its card                 | `src/provider.ts`: `TelegramProvider`, **no tools** (the model sends through 🔔 Notify); its status is the channel's                                    |
| Log module               | `'Telegram'`                                                                                                                                            |
| Tests                    | `modules/telegram/tests/telegram.test.ts`: the client over a stubbed `fetch`, the channel, not set up, a new bot, the module                            |

`create` returns `{ provider, channels: [channel], reload }`; the host adds the channel to the notifications while the module runs and takes it away when it stops ([Modules → Its channels](modules.md#its-channels)).

## External

`notify__send` stays **external** whether this module is on or not: the simplest honest answer, as a notification leaves the machine on Telegram or a phone, and a tool's effects are fixed in code. So with External off on the Tools screen the model can't send one, even with only the screens on; timers, alarms and reminders still ring, as they don't go through the tool ([Notifications → The tools](notifications.md#the-tools)).
