# Jarvis Documentation

Design notes for the Jarvis monorepo: how it is laid out, and how to add to it. Start with the architecture, then follow [Adding a module](adding-a-module.md), which walks one feature through every layer from the data to the client screen.

## Contents

- [Architecture](architecture.md): the apps, how a request travels, and the naming rules that tie the layers together.
- [Adding a module](adding-a-module.md): the step-by-step guide. Types, data, model, routes, error keys, the API client, then the client screen. **Read this before adding a feature.**
- [Authentication](auth.md): the single user, the sessions, tokens and signing key.
- [Database](database.md): `JsonDB`, the one class that keeps `db.json`.
- [Ledger DB](ledger-db.md) (design): one file for all of Jarvis's records, written a record at a time, in place of `db.json` and the conversation, reading and transcript files: every change a version, undo and redo by change, history kept by a rule per collection, collections Jarvis keeps through a Records tool, and what lives where in the data folder (settings, database, workspace, cache).
- [Search](search.md) (design): finding things by words and by meaning across records, messages, transcripts and the workspace's files: the word index, embeddings, and one `db.search`, built on Ledger DB's change events.
- [Server](server.md): the server's files, start-up and shutdown order, and the entry points.
- [Configuration](config.md): the JSONC config file, `.env`, validation, and how to add a setting.
- [Config editor](config-editor.md): System → Configuration, which opens the server's own config file, checks it by the server's rules, and saves it after keeping a timestamped copy.
- [Restart](restart.md): the Restart server button, and how the server comes back under `npm run dev`, pm2 or plain `node` (the relaunch helper).
- [Machine monitor](monitor.md): the mini monitor in the side menu: CPU, memory, disk, and NVIDIA and AMD cards.
- [Conversations](conversations.md): Assistant → Conversations (v1's Live tab): the list, the transcript, the message box, the files they are kept in, and the routes, with model replies streamed word by word.
- [Files in conversations](attachments.md): files dropped on the message box (or pasted, or chosen): kept on the server, a folder each, and sent to the model with the message: text and PDFs as text, images to a vision model.
- [Memory](memory.md): AI → Memory: what you tell Jarvis to remember, as short structured memories of six kinds. Instructions and preferences are always in the system prompt, facts and projects are injected within a budget (or looked up with `memory__recall`, one setting switches); the model saves them itself ("remember…", also from the bubble), duplicates are merged, nothing is ever deleted and every change is kept in a history with Restore, and a reply that has read from outside can't save.
- [Agents](agents.md): AI → Agents: named instructions a conversation replies with (Jarvis built in), the shared system prompt, and the tools and skills each has, and a voice later.
- [Tools and tool calling](tools.md): AI → Tools: what Jarvis can do while it replies. Built-in tools (Files, Calculator, Clock) and plugins (MCP servers, dropped into the plugins folder); each tool's effect (read, write, destructive, external) and the global switches; the tool loop in Conversations, with each call saved on its reply.
- [Web](web.md): searching and reading the web: 🌐 Web's `search` (search APIs taking turns within their free searches, DuckDuckGo's page as the fallback) and `fetch` (reader view and PDFs, public addresses only, an optional question), web text marked as untrusted; research that runs on its own, pages kept in the cache, designed for later.
- [Modules](modules.md): features in folders of their own (`modules/<id>/`), turned on or off in the config, that import only `@jarvis/module`: the contract, the host (logger, settings, a store, the model, a data folder, notifications, actions on the Tools screen, backups, a socket, events to the screens, a screen of its own), their text, deploying, and adding one. 🌐 Web and 🧭 Browser.
- [Browser](browser.md): 🧭 Jarvis's own downloaded Chromium with its own profile, driven with `playwright-core` through eight tools of its own, asking before it sends or buys, a window on your machine, its sign-ins backed up, and a panel to watch it and take over from any Jarvis screen; the first new module.
- [Weather](weather.md): 🌤️ the weather now and for up to 16 days, for your home or any place, from Open-Meteo (free, no key); one tool, `weather__forecast`, ported from v1's plugin as a module.
- [Connected accounts](accounts.md) (design): signing Jarvis in to Google with OAuth, once for mail and calendar: the sign-in page opened in Jarvis's browser (or pasted back from another device), the refresh token kept encrypted, and `host.accounts` lending the modules an access token.
- [Vault](vault.md) (design): Jarvis's password manager: your mail and calendar **accounts**, added from an email address (servers found, an app password pasted, Sign in with Google as the fallback), and **logins** for sites, two-factor codes, passwords made up for sign-ups and "Save this login?", typed by Jarvis's code only on their own sites or servers; never seen by the model; an optional passphrase. Replaces Connected accounts; your Bitwarden behind it is for later.
- [Mail](mail.md): 📧 any number of email accounts through IMAP and SMTP, each with a password or a connected account: search, read (it stays unread), mark, draft, and send on your yes every time; new mail watched with IDLE and triaged into notifications. Ported from v1's plugin as a module; not yet tried against a real account.
- [Calendar](calendar.md): 📅 any number of CalDAV accounts and their calendars (Google's through a connected account, iCloud, Fastmail, any server), read and written: agenda, find, free time, add, move, delete on your yes, reminders. Ported from v1's plugin as a module; not yet tried against a real account.
- [Skills](skills.md): AI → Skills: how to do a task: instructions (templates in them) and the tools it needs, loaded by the model when it needs one. An agent has the tools and skills it lists.
- [Effort and sampling](effort-and-sampling.md): how hard a model thinks (Off, Low, Medium, High, Max) and its temperature: a model's default, an agent's, a conversation's override, recorded on each reply. Effort is sent as `reasoning_effort`, or for models like Qwen3 as thinking on or off with a token budget set in `ai.thinkingBudgets`.
- [Engines and models](engines.md): starting local AI engines (Basalt, llama.cpp, audio.cpp) from a JSON file, picking one of their models to reply word by word in a conversation, voice both ways through audio.cpp, and the gateway that routes `/<engine>/…` to them.
- [Read aloud](read-aloud.md): the sentence and word being read highlighted as Jarvis speaks, and a double click to read from a word: one component, used by Conversations and the Read aloud screen.
- [Read aloud](reading.md): Assistant → Read aloud: paste a text, have it read with play, pause, previous and next sentence, the voice button and a text size, going on in a floating player on other pages; the texts are kept, one file each, and reopen where reading stopped.
- [Files](files.md): Assistant → Files: the files Jarvis keeps (the data folder's `files/`) as a tree that remembers its open folders, the last file opened again, read aloud as on Read aloud and edited in place, with a check that a save doesn't overwrite a change Jarvis made meanwhile.
- [Dictation](dictation.md): the microphone in the message box: speech typed at the cursor as you say it, streamed through Jarvis to audio.cpp's or llama.cpp's live transcription, and every dictation kept as a recording.
- [Hands-free](hands-free.md) (design): talking with Jarvis without a tap: voice detection on the server, the wake word and follow-ups, interrupting it by speaking, and knowing who is speaking by voiceprint (you train yours on AI → People, others are named from what they said), so only you give commands unless you grant it.
- [Scribe](scribe.md) (design): Jarvis takes the minutes: a transcript of everything heard, one a day and one per meeting, with who said it; every voice becomes a numbered speaker under People, named when you like; minutes, and the model searching what was said.
- [Voices](voices.md): AI → Voices: the voice library in the data folder, sent with every sentence so llama.cpp and audio.cpp both clone it; the speech model chosen; and saying a reply again with ▶.
- [Notifications and Telegram](notifications.md): notifications to the owner on Telegram, repeated until they press ✓ Got it, set up by talking to Jarvis; channels and the rules between them designed for later.
- [Timers, alarms, reminders and tasks](schedules.md): named timers and alarms that ring until stopped or snoozed, reminders and scheduled tasks, set up by talking to Jarvis, delivered on Telegram.
- [To-do lists](todos.md): Assistant → To-do: separate lists with headings and to-dos (due, priority, pin, steps, who made them), and a master to-do built from them, the urgent first, kept in step because it is the same to-dos; kept by talking to Jarvis, and v1's to-do files brought over with Import.
- [The Jarvis bubble](bubble.md): one bubble on every screen to talk to Jarvis, dragged anywhere, with the microphone and the spoken reply; each message carries what is on the screen and what is selected, so "mark it done" means the to-do picked.
- [Error handling](error-handler.md): `AppError`, status codes, the response format, and the error handlers.
- [Logger](logger.md): usage, levels, modules, rotation.
- [Debug](debug.md): System → Debug: each request to a model and its answer, exactly as sent and received, live while the page is open with Capture on; nothing kept.
- [v3: Jarvis as modules you add](v3-plugins.md) (notes): each feature a plugin to add or leave out; what the host gives a module, learned from the Web, and how to build v2 features so they lift out.
- [Backup](backup.md): the scheduled zips of the data folder, retention, the command line, the Maintenance page, and restoring.
- [API client](api-client.md): `@jarvis/api`, the typed client the web client uses.
- [Deployment](deployment.md): `scripts/release.sh` (version, changelog, tag) and `scripts/deploy.sh` (uat and prod targets over SSH).
- [Client](client.md): the Vue app, its layout, Bootstrap 6 conventions, i18n, and adding a screen.

## Where these came from

The structure follows the JustWash v4 server and client, simplified: **one user** (who is also the admin) instead of tenants, roles and permissions, and **one JSON file** (`db.json`) instead of a SQL database.
