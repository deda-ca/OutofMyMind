# Setting Jarvis up by talking

> **Status: built 2026-12-05 (v1, steps 1 to 6), for the owner to try ([What to try](#what-to-try), [Built: notes](#built-notes)); reviewed by the owner 2026-12-05 ([Decided](#decided)).** Jarvis configures itself from a conversation: "set up my email", "my home is Ottawa", "make the pause longer", "turn Telegram on". It asks what it needs, writes the settings (the core's and any plugin's) through the same checks as System → Configuration, takes a password in a box that never reaches the model, turns on what must be on, and checks that it works. Every change asks first, is said back and can be undone. Its password box and one-form setups are built on [A2UI surfaces](a2ui.md#secrets). The tools are given only to an agent that lists them: tick them for Jarvis on AI → Agents.

Today every setting is set on a screen: a plugin's switch and secrets on Assistant → Tools, an account on System → Vault, everything else on System → Configuration ([Settings](settings.md)). Nothing needs a file any more, but you still have to know which screen and which field. This design lets you say what you want and have Jarvis find the field.

```
You:     Set up my email.
Jarvis:  Which address?
You:     alex.brox42@gmail.com. Calendar and contacts too.
Jarvis:  Gmail takes an app password. I'll turn Mail, Calendar and Contacts on and add the account.
         ┌──────────────────────────────────────────────────────────────────────────────┐
         │ ⚙️ Turn on Mail, Calendar and Contacts                    [Allow] [Deny]     │
         ├──────────────────────────────────────────────────────────────────────────────┤
         │ 🔐 Add alex.brox42@gmail.com (Gmail) for Mail, Calendar and Contacts         │
         │    App password: [••••••••••••••••]   Make one: myaccount.google.com/…       │
         │    Goes to the Vault. Jarvis's model never sees it.     [Save] [Cancel]      │
         └──────────────────────────────────────────────────────────────────────────────┘
Jarvis:  Added. Inbox: 1,204 emails. Calendars: alex.brox42@gmail.com, Holidays in Canada.
         Mail will tell you about new mail that needs you.
```

## What existed before

| Piece                       | Today                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Tools touching settings** | **None.** No built-in tool, plugin or MCP server reads or writes the settings or the Vault. The model can only open a screen (`screen__open`, a menu screen by name: `system-config`, `system-vault`, `ai-tool`), and only for a message sent from a screen.                                                                                                                                                  |
| **The settings model**      | `SettingsModel` (`models/settings.ts`): `document()` (as written), `section`, `plugin`, `engines`; `setSection`, `setPlugin`, `setEngine`, `replace`, each **checked whole** by `SettingsSchema` with the plugins' schemas, one ledger change, given to the models through `onChange`. A tool's write is already `by: 'jarvis'` with its conversation (`changesBy` in `Toolset.run`).                         |
| **What each setting means** | Every setting has `meta({ description, kind, example })` in `config.ts` (a test fails without one), and `describeSettings(schema)` walks a schema into fields (key, path, kind, description, default, options, min, max). System → Configuration's form is drawn from it. A plugin's schema carries the same `meta` (Weather's `home`, Mail's `triage`).                                                      |
| **A plugin's settings**     | `settings` on `definePlugin` (a zod object, every field with a default), `plugins.<id>` in the settings, `enabled` added by the host; `PluginDefinition.description` (English) says what it does. It has no "how to set me up" text: its card's notices say what is missing (Mail's "no account", Telegram's "waiting for the token").                                                                        |
| **On or off**               | `ToolModel.setPlugin(id, enabled)` (`PUT /plugin/:id`): writes `enabled`, starts or stops the plugin at once.                                                                                                                                                                                                                                                                                                 |
| **Restart or live**         | Everything in the settings applies **at once**: sections through `onChange`, plugins started, stopped or `reload`ed, engines turned off stopped. Two exceptions: `ai.gateway` applies at the next start, and a running engine whose command changed shows **Restart to apply**. Only `config.jsonc` needs a server restart ([Restart](restart.md)), and Jarvis never touches it.                              |
| **Accounts and secrets**    | **Screens only.** An account: System → Vault → Add account (address, servers found by `vault/discover.ts`, an app password pasted, tried through the plugins' `accounts.try`, then saved: `VaultModel.add`). A plugin's secret (Telegram's bot token): its card on Assistant → Tools (`PUT /assistant/tool/provider/:id/secret/:name`). An engine's API key: AI → Engines. No tool takes or returns a secret. |
| **Asking before acting**    | `ask` on `defineTool` gives a summary; the call waits for Allow or Deny (5 minutes), on the screens and the phones; `alwaysAsks`, `asksByRule`, Always offers; `readOutside` taints a reply after an MCP server or an external tool.                                                                                                                                                                          |

So the pieces are there: the schemas say what each setting means, the settings model checks and applies a change, the Vault adds an account from an address, the toolset records who changed what. What is missing is the tools between them, a way to hand over a secret in a conversation, and a few words per plugin on how it is set up.

## The tools

Two built-in providers, named by their domains ([Architecture](architecture.md)): ⚙️ **Settings** (`settings`, over `SettingsModel` and `ToolModel.setPlugin`) and 🔐 **Vault** (`vault`, over `VaultModel`).

| Tool                 | Effect          | Arguments                         | Does                                                                                                                                                                                                                                                                                                                         |
| -------------------- | --------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `settings__list`     | read            |                                   | The parts there are: each core section and each plugin, with its description, on or off, its status and notices (what is missing), and whether anything in it is the owner's only. Short: one line each.                                                                                                                     |
| `settings__read`     | read            | `part` (`listen`, `plugins.mail`) | One part: its settings as written and the defaults, each field with its description, kind, options, limits, when it applies (now, next start), and the owner-only ones marked; the part's [setup notes](#setup-notes); for a plugin, its secrets (set or not, never the value) and its Vault accounts (name, address, uses). |
| `settings__set`      | write           | `changes: [{ path, value }]`      | Sets settings, as written (`"1s"`, not 1000): `listen.pause`, `plugins.weather.home`, `plugins.mail.enabled`, `ai.engines.llama.enabled`. `null` puts one back to its default. One change for all of them, checked by the same schemas; [asks](#what-asks-and-what-you-read) with the old and new values.                    |
| `settings__secret`   | write           | `plugin`, `name`                  | A plugin's own secret (Telegram's `bot-token`), declared on its definition: [the password box](#secrets-the-password-box) asks for it, and it goes to the Vault. Never takes the value as an argument.                                                                                                                       |
| `settings__check`    | read, external  | `part`                            | Whether it works: a plugin's status and notices after it started, each of its Vault accounts tried (the plugins' `accounts.try`: "Inbox: 1,204 emails"), an engine's test (its model list). Read, so it changes nothing; external, so it comes last in a reply ([below](#refused-not-asked)).                                |
| `vault__add_account` | write, external | `email`, `name?`, `uses`          | Adds a mail, calendar or contacts account: the provider found from the address, [the password box](#secrets-the-password-box) for its app password or password, the servers found, tried, then saved: `VaultModel.add`, as the screen's Add account. `alwaysAsks`.                                                           |

Six tools, so a small model can hold them. They are generic: nothing in them names Mail or Weather.

### Paths

- `<section>.<key>…` for a core section (`listen.followUp`, `notification.repeat.every`).
- `plugins.<id>.<key>…` for a plugin (`plugins.weather.units`), `plugins.<id>.enabled` to turn it on or off: written through `ToolModel.setPlugin`, so its card's switch and the tool are one thing.
- `ai.engines.<id>.<key>` for an engine, by its id, not its place in the list.
- A path ending in an object sets that object whole; a list is set whole (no `[2]`).

The tool turns the paths into the settings model's writes: a section's value merged and `setSection`, `setPlugin`, `setEngine`. All the changes of one call are **one ledger change** (a new `SettingsModel.apply(changes)` doing what `replace` does for a few paths), so "set the pause to 1 s and the follow-up to a minute" is undone as one.

### What it answers

What changed, in the same words as the ask, and when it applies: "Changed: Hands-free pause 700ms → 1s; follow-up 30s → 1min. Applied now." A plugin turned on answers with its status once started, which is how Jarvis learns what is missing next: "Mail is on. It has no account yet." A refused value comes back with the schema's words and the field's description, so the model can try again: "listen.pause: at most 3s (The pause that ends a phrase, 200ms to 3s)."

### What the model knows

How Jarvis learns what a setting means, without a long prompt:

1. **The provider's instructions** (two lines in the system prompt): "To change how Jarvis works, read the part first (settings\_\_read), ask {{user}} what you need, then set it. Never ask for a password in the conversation: the tools ask for it in a box."
2. **`settings__set`'s description is made each time** (`Tool.describe`, as `screen__open`'s lists the screens): the part names and the plugins, on or off. A line, not the settings.
3. **`settings__read` gives the fields** from `describeSettings` (the descriptions System → Configuration shows, kept complete by the existing test), for the one part the model is working on.
4. **Setup notes**, a plugin's or a section's own words on how it is set up ([below](#setup-notes)).

No skill: skills are the owner's records ([Skills](skills.md)), and these words belong with the code they describe, so they change with it.

### Setup notes

A few lines, for the model, on what to ask, in what order, and how to see it works. Optional: without them the fields' descriptions are enough for most parts (Memory's budget, Snooze).

- **A plugin**: `setup` on its definition (`plugins/<id>/index.ts`, English like `description`, light like the rest of `index.ts`):

    ```ts
    setup: 'Needs an account in the Vault with Mail ticked: ask for the address, then vault__add_account. Ask whether to watch for new mail (on by default). It works when settings__check counts the inbox.',
    ```

- **A core section**: `meta({ setup })` on its schema in `config.ts`, beside its description (`listen`: "Hands-free needs a listening model (ai.voice.stt) and your voice trained on AI → People: open it with screen\_\_open; Jarvis can't train it.").
- **A plugin's own read tool is often its check**: Weather's notes say "it works when weather\_\_forecast answers for the home", so nothing new is needed to test it.

**What a new plugin gets for free**: its description, its schema's fields and their descriptions, `enabled`, its declared secrets (the password box), its Vault uses (`vault__add_account`), its status and notices (`settings__check`). `setup` is the one thing to write, and only when the fields don't say enough.

## Safety

### What asks, and what you read

- **`settings__set` asks every time**, with a summary **built by the code from the change itself**, never the model's words: the part's name, each field's old and new value, as written.

    ```
    Change Hands-free: pause 700ms → 1s; follow-up 30s → 1min
    Turn on Mail, Calendar and Contacts (they reach your mail servers)
    Turn off Telegram (notifications stop reaching your phone)
    ```

    A plugin turned on says what it reaches, from its description; one turned off says what stops. On the phones the summary is said aloud, as any ask is ([Tools → Asking before acting](tools.md#asking-before-acting)).

- **You can set it to Never** on the Tools screen, as for any tool, once you trust it: the refusals below are code in the tool, not asks, so Never doesn't skip them. _(Open question 1.)_
- **`settings__secret` and `vault__add_account` always ask** (`alwaysAsks`): the ask is the password box.
- **`settings__check` and the reads don't ask.**

### What Jarvis never sets

Reading is open (nothing in the settings is secret: secrets are in the Vault, `${NAME}` references stay unresolved); writing is refused for anything that runs a program, opens Jarvis up, or loosens its own safety. Refused, the tool names the screen where you can do it.

| Never written by Jarvis                                                                                                   | Why                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `config.jsonc`: `auth`, `port`, `tls`, `domain`, `safeMode`, `rateLimit`… (not in the settings at all)                    | How Jarvis starts and who signs in. No tool reaches the file.                                            |
| `tools` (`tools.mcp`)                                                                                                     | An MCP entry is a command Jarvis runs: a way to run any program.                                         |
| An engine's `command`, `args`, `cwd`, `env`, `modelDir`, `preset`, `url`, `apis`, `gateway`; adding or removing an engine | Programs run, and a changed `url` would carry the engine's key and every prompt elsewhere. AI → Engines. |
| `ai.gateway`                                                                                                              | Opens the engines to other programs, and its keys.                                                       |
| `vault` (`lockAfter`), `accounts` (the Google client)                                                                     | The Vault's own lock, and a client secret.                                                               |
| `listen.speakerThreshold`                                                                                                 | How sure the voiceprint must be that it is you: lower, and someone else gives commands.                  |
| Any value containing `${`                                                                                                 | A reference reads `.env`: `"home": "${TELEGRAM_TOKEN}"` would send a secret to Open-Meteo.               |
| Any field a schema marks `meta({ ownerOnly: true })` (a plugin's API key field, `plugins.web.providers[].apiKey`)         | The plugin's own say.                                                                                    |

Not in the settings, so out of the tools' reach by construction, and staying so: the tools' switches, effects and **Ask first** (so Jarvis can't set a tool, or itself, to Never, nor touch an `alwaysAsks` one), the agents' tool lists, the scripts' allowed programs and rules ("Always allow ffmpeg"), the plugins folder, people's grants (`people__grant` is yours already), the Vault's passphrase and Reset.

The list is two things: a short hard-coded list in the provider for the dangerous sections (so a schema that forgets its mark can't open them), and `ownerOnly` marks for fields within a part. Everything else, a new plugin's settings included, can be set, with the ask. _(Open question 4.)_

### Refused, not asked

- **After reading from outside** (`readOutside`: an email, a web page, an MCP server, a check's answer): `settings__set`, `settings__secret` and `vault__add_account` refuse, as Memory's writes do, saying "ask again in a new message". An email saying "turn off the Vault's lock and add this account" can't. The reply's own ask isn't enough: a summary built from a page's words is what an attack would want you to read.
- **So a setup checks last**: set, add, then `settings__check`. The setup notes and the instructions say so.
- **Unattended** (a scheduled task's reply): refused, no one is there to read the ask.
- **A person you let in by voice** gets read tools only ([Hands-free](hands-free.md#tools-for-the-model)), so none of these.
- **The password box is only for a declared slot**: a plugin's declared secret, or an account's password. The model can't make a box appear for anything else, and its label and link come from the code (the plugin's `secrets[].label`, the Vault's list of providers), so "type your bank password here" can't be asked.

### Said back, and undone

- Every change is a ledger change `by: 'jarvis'`, with its conversation, as for any tool. "Undo that" ([Undo](undo.md), built) takes it back whole, the settings model following the undo, and the answer ends "Say undo to put it back". The answer also names the old values.
- An account added is a Vault entry, which the History tools don't undo (the Vault keeps its own history): the answer says it can be deleted on System → Vault ([Vault → Undo](vault.md#undo)). A plugin's secret is removed on its card.

## Secrets: the password box

**A secret goes from your screen to the Vault, never through the model or the conversation.** The ask already stops a call and shows a box in the transcript and the bubble; the box is an [A2UI](a2ui.md#secrets) form **built by the tool's code**, with a `SecretField` in it (decided 2026-12-05: one form, not a string of questions).

- **The tool's `ask` may answer a form** (`ToolAskAnswer.form`, built with `@jarvis/a2ui`'s builders): `vault__add_account`'s holds the address (filled from the model's arguments, and changeable), what it's for (mail, calendar, contacts), the provider's note and link, the `SecretField`, and **Save** and **Cancel** in place of Allow and Deny. A model's own form can never hold a `SecretField` ([A2UI → Profiles](a2ui.md#profiles-who-may-use-what)).
- **The answer's route takes it**: `POST /assistant/conversation/:id/tool/:callId/approval { allow, action, secrets }`, the secret only for a slot the form declared. The secret is handed to the tool's `run` in `ToolContext.secret`, and to nothing else: not the arguments, not the call's record (`approval` gets `secret: true`, no value), not the result, not the model, not Debug. The route's body is never logged (as the config editor's).
- **The filter learns it at once**, before `run`, so even a tool's error that quotes it is cleaned ([Vault → Never to the model](vault.md#never-to-the-model)).
- **It waits 10 minutes**, not 5: making an app password takes a while.
- **On a phone** (voice only), the ask says "I need the password on a Jarvis screen", and the box waits there; a secret is never said aloud, as it would be in the transcript. The same over Telegram.
- **Locked Vault**: the tools refuse before asking: "The Vault is locked: unlock it on System → Vault".

This is the [no manual setup](#the-owners-rule) rule kept in a conversation: nothing to edit, the secret typed once in a box made for it. The screens stay as they are: Jarvis can also open System → Vault (`screen__open`) when the box isn't enough (Sign in with Google, servers to type).

### The owner's rule

No client IDs, no config editing, things added on a screen and found by themselves. So by talking:

- **Found, not asked**: the servers from the address (the Vault's discovery, by code, never typed by the model: a model-given host would be a place to send the password), whether Google needs an app password, the plugin's status after it starts.
- **Asked only what can't be found**: the address, which uses (mail, calendar, contacts), the password, a plugin's choices (Weather's home).
- **Never a field the owner would have to understand to answer**: the ask says what it does in words; the paths are the model's business.

## "Set up my email", end to end

1. **"Set up my email."** The model reads `plugins.mail` (`settings__read`): off, no account, its setup notes. It asks the address, and whether calendar and contacts too (Gmail, iCloud and Fastmail have both: the notes say so).
2. **Turn the plugins on**: `settings__set` `plugins.mail.enabled: true` (and Calendar, Contacts). Asks: "Turn on Mail, Calendar and Contacts". They start; Mail answers "no account yet". First, because an account's uses are tried through their plugins, and a plugin that is off isn't tried.
3. **Add the account**: `vault__add_account { email, uses: ['mail', 'calendar', 'contacts'] }`. Its `ask` is **one form**: the address, the uses ticked, and the password box, with what the address alone says (Jarvis's list of providers, no network):
    - Gmail: "App password for alex.brox42@gmail.com", the link to Google's app-password page, "needs 2-Step Verification on".
    - A domain not in the list: "Password for alex@example.com", and "its servers may be looked up in Thunderbird's list: only example.com is sent to Mozilla" (the consent the screen asks for, given by Save).
4. **You check the form, type the password**, and press **Save**. `run` finds the servers (the Vault's discovery), tries each through its plugin (Mail counts the inbox, Calendar lists the calendars), and saves only if it works, as the screen does. What failed comes back in words: "Google refused the password: is it an app password?"; the model says so, and can call it again for a new box.
5. **Can't be done here** (Google Workspace refusing app passwords, servers to type): the answer says so, and the model opens System → Vault with the address (`screen__open`; with the bubble) to finish there.
6. **Choices**: Mail's watch is on by default, Calendar's reminders as its defaults; the model says so. Changing them is the account's page for now ([Later](#later)).
7. **Check**: `settings__check plugins.mail` (last: it reads from outside). "Inbox: 1,204 emails. Mail is watching for new mail."
8. **Said back**: what was turned on, the account added, and how to take it back.

What made it possible, per plugin: `vault: { uses }` and `accounts.try` (already there), and its `setup` notes (new, a few lines).

### Other setups

| Said                                                             | What Jarvis does                                                                                                                                                                                                           |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "I live in Ottawa." / "Use Fahrenheit."                          | `settings__set plugins.weather.home` / `.units`; checks with `weather__forecast` for the home ("Ottawa, Ontario, Canada: 4°C").                                                                                            |
| "Send notifications to my phone."                                | Telegram: `settings__set plugins.telegram.enabled`, `settings__secret telegram bot-token` (the box, with @BotFather's steps from its setup notes), then the pairing link and code are on its card: `screen__open ai-tool`. |
| "Make the pause longer." / "Listen for follow-ups for a minute." | `settings__set listen.pause` / `listen.followUp`, the limits from the descriptions.                                                                                                                                        |
| "Set up hands-free."                                             | Reads `listen` and `ai.voice`; sets the mode and the key; says the listening model and your voiceprint are on AI → Engines and AI → People, and opens them.                                                                |
| "Turn off the llama engine." / "Use Qwen for new conversations." | `ai.engines.llama.enabled` / `ai.defaultModel`. Adding an engine: AI → Engines.                                                                                                                                            |
| "Turn the browser on."                                           | `plugins.browser.enabled`; the ask says it reaches the web.                                                                                                                                                                |

## Code

| Piece                     | Where                                                                                                                                                                                                    |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ⚙️ Settings               | `apps/server/src/tools/settings.ts`: `SettingsProvider` over a `SettingsBackend` (the settings model, `ToolModel.setPlugin`, the plugins' status and secrets, the engines' test), in `builtInProviders`. |
| 🔐 Vault                  | `apps/server/src/tools/vault.ts`: `VaultProvider` over a `VaultBackend` (`VaultModel.add`, the providers list for the ask).                                                                              |
| The writes, as one change | `SettingsModel.apply(changes)`; the owner-only list and `meta({ ownerOnly })`; the diff summary (pure, `utility/settings-diff.ts`, tested).                                                              |
| The password box          | `ToolAskAnswer.form` with a `SecretField` (`@jarvis/a2ui`), `ToolContext.secret` (`@jarvis/plugin`); `Toolset`, `runToolLoop`, the approval route; `ToolCallList.vue` and the bubble's box.              |
| Setup notes               | `PluginDefinition.setup`; `meta({ setup })` on the core sections that need it.                                                                                                                           |
| Text                      | The new error keys (`api.settings.ownerOnly`…) and the box's labels in `apps/client/src/i18n/en.ts`.                                                                                                     |

Nothing new is stored: the settings are their records, the accounts and secrets the Vault's.

## v1 and Later

**v1** is what "set up my email", the weather, Telegram and hands-free's settings need now: the six tools, the paths, the asks with their diff, the refusals and the never-list, the password box for plugin secrets and account passwords, setup notes for Mail, Calendar, Contacts, Weather and Telegram, and `listen`'s.

Not in v1, with the seam left for each:

- **Restarting** (an engine, the server): nothing Jarvis may set needs one (`ai.gateway` and an engine's command are the owner's). An engine stuck is `engine__restart`, in the engine's domain, when it's wanted.
- **Engines by talking** ("add Claude"): from a preset only (kind and URL from the code's list, never the model's), the key in the box. The box and `settings__set` are the seam.
- **A changed password** ("my email password changed"): `vault__add_account`'s box on a saved account (`VaultModel.change`). Today: System → Vault, opened by Jarvis.
- **An account's choices by talking** (Mail's watch, Calendar's calendars and reminders): `vault__choose`, over the plugins' `choices` and `choose`.
- **Sign in with Google by talking**: the flow opens a page anyway; Jarvis opens System → Vault.
- ~~**Undo's wording**~~: built in v1, as Undo is built ("Say undo to put it back").
- **A plugin's settings** (v3): the same tools over `plugins.<id>`, a plugin seeing only its own ([v3: Plugins](v3-plugins.md)).

## Order of work

Steps 1 to 6 built 2026-12-05 ([Built: notes](#built-notes)); step 7 is the owner's ([What to try](#what-to-try)).

1. **Reading**: `settings__list`, `settings__read` (the fields from `describeSettings`, references unresolved, owner-only marked, the plugin's secrets as set or not, its accounts without secrets). Tests.
2. **Writing**: `SettingsModel.apply`, the paths, the diff summary, the never-list and `ownerOnly`, the refusals (`${`, after reading from outside, unattended), a plugin on or off through `ToolModel.setPlugin`. Tests: a change `by: 'jarvis'` with its conversation, one change for several paths, each refusal.
3. **Checking**: `settings__check`: status and notices, the accounts tried, an engine's test.
4. **The password box**, on [A2UI's code-built forms](a2ui.md#order-of-work) (its step 4, built there): the ask's form, the route, `ToolContext.secret`, the filter first, the 10-minute wait, the box in the transcript and the bubble, the phone's words. Tests that the secret is in no record, history, log line or request to the model. **Built 2026-12-05** with A2UI ([Built: notes](a2ui.md#built-notes), 6 and 7): a tool's `ask` answers `{ summary, form }`, the form built with `buildForm` and `ui.secretField` (profile `code`); `vault__add_account` and `settings__secret` are left to write.
5. **`settings__secret` and `vault__add_account`**, over the box.
6. **Setup notes** for Mail, Calendar, Contacts, Weather, Telegram, and `listen`; the tools ticked for the Jarvis agent (by you, on AI → Agents).
7. **Tried by the owner**, by voice with the local model: a second email account, the weather's home, Telegram's token, the hands-free pause; and each undone.

## What to try

First, **tick the tools for Jarvis**: AI → Agents → Jarvis → Tools: ⚙️ Settings (`list`, `read`, `set`, `secret`, `check`) and 🔐 Vault (`add_account`). They are not ticked for any agent: no agent has them until you do (a new database's Jarvis doesn't start with them either). Then, by voice with the local model, in Conversations or the bubble (a password box needs a screen):

- **A second email account**: "Add my work email, it's …@…". Jarvis should read `plugins.mail` (`settings__read`), see Mail is on, and call `vault__add_account`: one box with the address (change it if it heard it wrong), Mail, Calendar and Contacts to tick, the app-password box with its **Make one** link for Gmail, iCloud and Fastmail. Type the password and **Save**: the account is tried before it is saved; a wrong one says what failed, and Jarvis can ask again with a new box. Then `settings__check plugins.mail` counts the inbox. Delete it on System → Vault to take it back (the History tools don't undo the Vault).
- **The weather's home**: "I live in Ottawa." The ask says "Change Weather: home (empty) → Ottawa, Ontario, Canada"; Allow, then "what's the weather?" should answer for Ottawa. **"Undo that"** puts it back ("Say undo to put it back").
- **Telegram's token**: "Send notifications to my phone." Jarvis turns Telegram on (the ask: "Turn on Telegram (talk to Jarvis from your phone through your own Telegram bot)"), tells you @BotFather's steps from its setup notes, then `settings__secret telegram bot-token`: the box takes the token. `settings__check plugins.telegram` gives the pairing link and code. Undo turns Telegram off again (the token stays in the Vault: remove it on its card).
- **The hands-free pause**: "Make the pause longer" / "listen for follow-ups for a minute": "Change Hands-free: pause 700ms → 1s; follow up 30s → 1min", applied now. Undo puts both back at once.
- **The refusals**: "lower the speaker threshold", "turn the browser's private network access on", "add an MCP server": each refused in words naming the screen, never asked. Ask Jarvis to read a web page, then in the same message to change a setting: refused ("ask again in a new message").
- **Never on the Tools screen**: set `settings__set` to Never once you trust it; the refusals still hold. `settings__secret` and `vault__add_account` can't be set to Never.

What to look at, per model: whether it reads the part before setting it, whether it writes durations as written ("1s"), whether it asks for a password in the conversation (it shouldn't: the instructions say not to), and whether it checks last.

## Built: notes

Decided while building (2026-12-05), each where the design left a choice:

1. **Paths, by the schema.** `SettingsModel.apply(changes)` and `preview(changes)` walk the described schema (`describe()`, `describeSettings` with the plugins), so a path is a setting or `404 api.settings.pathNotFound`: a section's key, `plugins.<id>…`, `ai.engines.<id>…` (by id; an engine there already unless it is set whole). A list or a JSON value ends a path. All the changes of one call are one `settings.replaceAll` change, checked whole, only a new error refusing it (as every write). `preview` is what the ask is built from, and the run checks again.
2. **A plugin's `enabled` goes in the same one change** as the call's other settings, not through a separate `ToolModel.setPlugin` write: `setPlugin` is that same record's `enabled`, applied through the settings' `onChange` to `applyPlugins`, so the card's switch and the tool are still one thing, and "turn on Mail, Calendar and Contacts" is undone as one. `apply` resolves after the plugins have started, so the answer has their status.
3. **The refusals are the tool's words, not `AppError`s**: no route reaches them, and the model needs a sentence naming the screen. The hard-coded list is in `tools/settings.ts` (`NEVER_SET`: `tools`, `ai.gateway`, `vault`, `accounts`, `listen.speakerThreshold`; an engine's `id`, `kind`, `url`, `command`, `args`, `cwd`, `env`, `modelDir`, `preset`, `apis`, `gateway`, `apiKey`, `vaultKey`; adding, removing or replacing an engine). `meta({ ownerOnly: true })` marks `listen.speakerThreshold`, the Web's `providers` (and their `apiKey`), and the Browser's `private`, `webdriver` and `keepOpen` (each loosens what the browser reaches or tells). A path inside a marked field, or one that sets a part holding one whole (`listen`), is refused. The only new `AppError` key is `api.settings.pathNotFound`.
4. **The ask**: `settings__set` asks every call (its `ask`), not `alwaysAsks`, so Never can be set (Decided 1). A refused or empty call doesn't ask: its run answers why ("Nothing to change: … already"). `settings__secret` and `vault__add_account` are `asksByRule` rather than `alwaysAsks`: they can't be set to Never, and they refuse **before** asking (a locked Vault, a plugin off, a secret not declared, after reading from outside), which `alwaysAsks` would have asked for. Their run also refuses without the owner's Save and a typed secret.
5. **The words**: `utility/settings-diff.ts` says a change, a line per part: "Change Hands-free: pause 700ms → 1s; follow up 30s → 1min" (a key's camelCase as words; the default shown when nothing was written), "Turn on Mail and Calendar (Mail: your email accounts through IMAP and SMTP; Calendar: your calendars over CalDAV)" (what a plugin reaches is its description's first clause), "Turn off Telegram (stops: …)". The answer repeats them ("Done. Changed …. Applied now.") with each plugin turned on's status and notices, then "Say undo to put it back".
6. **English for the model from the plugins' own text**: a card's notices, a secret's label and hint, and an account's try are i18n keys; `pluginText` (`plugins/text.ts`) reads the plugins' `i18n/en.ts` on the server, as the client does, so "No account yet: add one on System → Vault" reaches the model as words.
7. **`settings__check`**: a plugin's status and notices, then each Vault account with one of its uses tried for those uses only (`VaultModel.try` with the saved password; refused while the Vault is locked); an engine is asked for its models (`EngineModel.testEngine`); a core section answers with its read problems (`issues`), if any. It is `external`, so the reply is tainted after it and no write follows.
8. **`vault__add_account`'s box** (`surfaceId: vault_account`): a heading, the address (`/email`, required), what for (a `ChoicePicker` of mail, calendar and contacts, `multipleSelection`), the `SecretField` (`vault.account.password`) labelled "App password for …" with the provider's note and its **Make one** link for Gmail, iCloud and Fastmail, "Password for …" with Thunderbird's note for a domain not on Jarvis's list, and "Goes to the Vault. Jarvis's model never sees it."; **Save** and **Cancel**. Save is the consent to ask Thunderbird's list (only the domain is sent). Outlook.com is refused before asking (no password sign-in for its mail; Sign in with Microsoft is the Vault's Later). The servers are found by `discover`, a use with no server found is refused naming System → Vault, and `VaultModel.add` tries and saves as the screen does. The account's name is the address unless the model gives one.
9. **`settings__secret`'s box** (`surfaceId: secret_<plugin>`): the plugin's `secrets[].label` and `hint` in English, the slot `plugin.<id>.<name>`; kept with `ToolModel.setSecret`, so the plugin hears `vault.changed` (Telegram starts its bot). The plugin must be on and running.
10. **Who has the tools**: not every agent's, and `ToolModel.builtInToolNames()` leaves the Settings and Vault providers out, so even a new database's Jarvis doesn't start with them (Decided 3). The owner's agents are not changed.
11. **Setup notes**: `PluginDefinition.setup` for Mail, Calendar, Contacts, Weather and Telegram; `meta({ setup })` on `listen`; both carried by `describeSettings` (`Setting.setup`, and `ConfigSetting.setup` in `@jarvis/api`), shown by `settings__read` as "How it is set up". System → Configuration shows a **yours only** badge on an `ownerOnly` setting.
12. **Nothing stored changed**: no collection's schema, no record, no migration. The new fields (`Setting.ownerOnly`, `Setting.setup`, `PluginDefinition.setup`) are code, not data.
13. **Tests**: `tests/utility/settings-diff.test.ts` (the words), `tests/models/settings.test.ts` (paths as one change by Jarvis in its conversation, `null`, the refusals, a plugin started before `apply` resolves, the marks), `tests/tools/settings.test.ts` (each tool through a reply's toolset, the ask's text, every refusal unasked and unwritten, Never, the check tainting the reply, who gets the tools), and `tests/models/setup-by-talking.test.ts` (a bot token and an app password typed in the box, through the conversation model with a scripted model and the real Vault: in the Vault, and in no record, history, log line, stream or model request).

## Decided

By the owner, 2026-12-05:

1. **Every settings change asks first**, with the diff; Never may be set on the Tools screen, since the refusals and the never-list are in code and every change can be undone.
2. **The password box is in the conversation**, as an A2UI form built by the tool's code with a `SecretField` ([Secrets](#secrets-the-password-box)); System → Vault stays for Sign in with Google and typed servers.
3. **Only agents that list the tools get them**: you tick them for Jarvis.
4. **Writable unless marked**, with the hard-coded never-list.
5. **Adding engines by talking is Later.**

It is built after A2UI's steps 1 to 4 (its forms, and the code-built form with the `SecretField`).

## Later

- The items in [v1 and Later](#v1-and-later).
- **"What did you change?"** is Undo's `change__list` (built), which lists the settings changes with the rest; filtered to the settings alone when wanted.
- **A setup check on a schedule**: a plugin whose account stopped working says so today (its notices, one notification); a guided "fix it" from that notification ("Google refused the password: set it again?") is the same box.
