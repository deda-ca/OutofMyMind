# Config editor

System → **Configuration** (`/system/config`) edits two documents with one editor, switched at the top of the page:

- **Settings** (the default): the settings set in the app, kept in the database and shown as one JSON document. Save puts it in place of them all, in one change, applied at once; **Export** and **Import** take it to and from a file. Everything about them is in [Settings → System → Configuration](settings.md#system--configuration).
- **Config file**: the server's own config file (`config.jsonc`, see [Configuration](config.md)), how Jarvis starts. It opens the file as it is on disk, shows every setting with its description and default, checks the text by the server's own rules as you type, and saves it over the file after keeping a timestamped copy of the old one. The new settings apply when the server restarts: the page has the same **Restart server** button as Maintenance (see [Restart](restart.md)).

The rest of this page is about the config file; the form, the source, the check and the links work the same for the settings.

Ported from JustWash v4's config editor (`docs/config-editor.md` there), with one big difference: JustWash never reads or writes the server's file (you open a file from your computer and download the result), while Jarvis opens the live file and saves on top of it. That fits here because there is one user, who is the admin, and the config file holds no secrets: they stay in `.env` as `${NAME}` references, and `.env` is never read or written by the editor.

## Contents

- [The page](#the-page)
- [Checking](#checking)
- [Saving](#saving)
- [Server](#server)
- [Client](#client)
- [config.example.jsonc](#configexamplejsonc)
- [Security](#security)
- [Tests](#tests)

## The page

- **Header buttons:**
    - **Reload**: reads the file from the server again (asks first when there are changes not saved).
    - **Start from example**: replaces the text with `config.example.jsonc` (every setting with its default). Nothing is written until Save.
    - **Save**: writes the text over the file (see [Saving](#saving)). Off until something changed, and while the check finds errors.
    - **Restart server**: as on Maintenance ([Restart](restart.md)).
- Under the header: the file's path on the server, a **Not saved** badge while there are changes, and the result of the last check. "No problems found" has a close button and goes by itself after 5 seconds; errors and warnings stay until fixed.
- Two tabs on the same text:
    - **Settings**: a form drawn from the schema. A **General** card for the top-level settings, then a card per section (`auth`, `rateLimit`, `client`, `log`, `backup`), each collapsible, and so is each section inside them (`auth` → `user`, `password`, `token`; `backup` → `keep`) by the caret on its title. Open or closed is remembered in this browser (`localStorage`, one set of section paths such as `auth.user`; `common/config-collapse.ts`). The first time the page is opened in a browser, everything starts collapsed. **Changed badge**: a card's or section's title shows `N changed` when settings in it are not at their default, rolled up from the sections inside it, so with everything collapsed you can see where the changes are. A setting counts when it is in the file with a value other than its default, or has no default and is set; a `${NAME}` reference always counts, and a list when it has items (`changedCount` in `common/config-editor.ts`). **Expand all** and **Collapse all** apply to every level, and clicking an issue in the list opens the sections around its setting. Each setting shows its key, description and a control: a choice for booleans and enums with **Default (x)** first, a text box for the rest with the default (or `e.g.` an example) as its placeholder. **Reset** removes the setting from the file so its default applies. A setting set to a `${NAME}` reference shows the reference, marked `.env`, read-only until reset. Settings not in the file are dimmed.
    - **Source**: the JSONC text in a monospace box. **Remove comments** drops every comment; **Remove unused** drops the commented-out settings, the settings at their default (a `${NAME}` reference never is) and the sections left empty, each with the description above it; **Undo** puts back the text from before the last cleanup, while it hasn't been edited since.
- **Layout:** the page is as tall as the window. The header, the alerts (the save's error or result, the restart), the file's path, the check and the tabs stay put; only the tab's content scrolls. In **Settings**, Expand all / Collapse all stay put and the cards scroll from **General** down (an issue's link or a `?focus=` link scrolls that list). In **Source**, the text box fills the rest of the height and has the only scroll bar. A long list of issues scrolls in its own box (at most a quarter of the window's height). On a very short window with alerts showing (a phone held sideways), the tab's content keeps a few lines (8rem) and the page scrolls as a whole, so nothing is cut off.
- A change in the form edits the text through `jsonc-parser`'s `modify`, so comments and formatting elsewhere are kept.
- Leaving the page with changes not saved asks first.

## Checking

- The page sends the text to `POST /system/config/validate` half a second after the last edit, and shows the issues: a list at the top (click a path to jump to the setting) and each one under its setting.
- The server checks it with `checkConfigText` (`apps/server/src/utility/config-editor.ts`), which uses the same schema start-up does (`checkSettings` in `config.ts`): the JSONC parses, it holds an object, every value passes `ConfigFileSchema` (types, ranges, durations, sizes, enums, and the token rule, which lives in the schema so it is reported on `auth.token.accessTokenExpiresIn`). Unknown keys are **warnings**: the server ignores them.
- A `${NAME}` reference isn't resolved, so its value isn't checked here. The restart check does resolve it, with the real `.env` ([Restart → The start check](restart.md#the-start-check)).
- No side effects: nothing is written, no secret file is created.

## Links into the page

A link can open the page at one setting: `/system/config?focus=<path>`, for example `?focus=ai.engines[1]` (the second engine, in the settings; `&source=file` for a setting of the config file). The card and sections around it are opened, it is scrolled into view, and it is outlined for about two seconds. AI → Engines uses it for each engine's **Settings** button. A list item is labelled with its `name` when it has one (an engine shows as "llama.cpp", not "Item 2").

## Saving

`PUT /system/config` with `{ text, version }`:

1. **Errors refuse it**: `422 api.config.invalid` (with the count). Warnings don't.
2. **A file changed since it was opened refuses it**: `version` is the SHA-256 of the text `GET /system/config` returned. If the file on disk no longer matches (edited by hand, or saved from another tab), the answer is `409 api.config.changed` and nothing is written. Reload, then make the changes again.
3. **The same text** writes nothing and keeps no copy (`backup: null`).
4. **The copy**: the file as it was is copied to `config-<YYYYMMDD>-<HHMMSS>.jsonc` (UTC) in the config backup folder, mode `600`, in a `700` folder. The folder is the `backup.configDir` setting; by default it is the `config` folder inside the backups folder (`<dataDir>/system/backups/config/`, or `<backup.dir>/config/` when `backup.dir` is set). A second save in the same second gets `-2`, `-3`, … The **20** newest copies are kept; older ones are deleted. Other files in the folder are left alone.
5. **The write**: the new text goes to `<file>.<pid>.tmp` with the file's own mode, which is then renamed over the file, so the file is never half written.
6. The answer is `{ version, backup, issues }`: the new version (the page keeps editing from it), the copy's name, and the warnings left. The save is logged (module `Config`) with the copy's name, never the text.

Saving changes nothing in the running server: it read its configuration at start-up. The page then shows "Saved. The config file applies when the server restarts." with **Restart now**. (The settings set in the app, the engines among them, are not in the file: they apply at once when saved, [Settings](settings.md).)

**To undo a save**, copy a file from the config backup folder over `config.jsonc` (or paste its text into the Source tab and save), then restart. The folder is inside the backups folder, which the scheduled [backup](backup.md) zips leave out, so a zip holds the current `config.jsonc` but not these older copies. The zips of `data-<date>.zip` and the pruning don't touch the `config` folder: only `data-*.zip` files are zips.

## Server

| File                           | What                                                                                                                                                                                                                                                                                                            |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/config.ts`                | `describeSettings()`: walks `ConfigFileSchema` into a tree of settings (key, path, kind, description, default as written in the file, example, options, min, max, fields) from each setting's `.meta()`. `hasReference()`. The `file` the configuration was read from (`Config.file`; null when built in code). |
| `src/utility/config-editor.ts` | `checkConfigText(text)`, `writeConfigExample()`, `MAX_CONFIG_TEXT` (100,000 characters). Pure.                                                                                                                                                                                                                  |
| `src/models/config.ts`         | `ConfigModel`: `get()`, `validate(text)`, `save({ text, version })`, the copies and their pruning. Logs as `Config`.                                                                                                                                                                                            |
| `src/types/config.ts`          | `ConfigValidateSchema`, `ConfigSaveSchema` (zod), `ConfigView`, `ConfigSaved`.                                                                                                                                                                                                                                  |
| `src/cli/config-example.ts`    | Writes `config.example.jsonc` (below).                                                                                                                                                                                                                                                                          |

Routes, all on the `authed` router (they need the access token):

| Route                                 | Body                | Answer                                                                            |
| ------------------------------------- | ------------------- | --------------------------------------------------------------------------------- |
| `GET /api/v1/system/config`           |                     | `{ file, text, version, settings, example }`                                      |
| `POST /api/v1/system/config/validate` | `{ text }`          | `{ issues: [{ path, message, level }] }`                                          |
| `PUT /api/v1/system/config`           | `{ text, version }` | `{ version, backup, issues }`; `422 api.config.invalid`, `409 api.config.changed` |

- A server with no config file (built in code, as in some tests) answers `404 api.config.noFile`.
- `/api/v1/system/config` has its own JSON body limit (512 KB) so a whole file fits; the text itself is limited to 100,000 characters.
- In `Routes` the handlers are `this.config`; the configuration itself is `this.settings` there.

## Client

| File                                                  | What                                                                                       |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `pages/system/ConfigPage.vue`                         | The page: buttons, the check, the tabs, save.                                              |
| `pages/system/ConfigFields.vue`                       | The form, recursive for sections and list items.                                           |
| `pages/system/ChangedBadge.vue`                       | The `N changed` mark on a card or section title.                                           |
| `pages/system/common/config-editor.ts`                | Pure: parse, set a setting with `modify`, inputs to values and back, the cleanups. Tested. |
| `pages/system/common/config-collapse.ts`              | Which cards and sections are collapsed, remembered in this browser.                        |
| `pages/system/common/restart.ts`, `RestartStatus.vue` | Restart server, shared with Maintenance ([Restart](restart.md)).                           |

API client: `api.config.get()`, `api.config.validate(text)`, `api.config.save(text, version)`. (`ApiClient`'s own settings are `api.options`, so that `api.config` is the config editor.)

## config.example.jsonc

`apps/server/config.example.jsonc` is **generated from the schema**: every setting with its description as a comment; a setting with a default is written with it, one without is commented out with its example. **Start from example** uses the same text.

- Regenerate it after changing a setting: `npm run config-example` from the root.
- Tests fail while the file is out of date, when a setting has no description, or when an optional one has neither a default nor an example. The generated file passes the check with no issues.

## Security

- Both the page and the routes need the signed-in user (there is one, who is the admin).
- The file never holds secrets when they're kept in `.env` as `${NAME}` references, as [Configuration](config.md) asks. `.env` is never read, shown or written by the editor, and references are not resolved by the check, so the routes can't be used to read environment variables.
- The request bodies (the file's text) are never logged.

## Tests

- `apps/server/tests/config-editor.test.ts`: `describeSettings` (descriptions, defaults, kinds), `config.example.jsonc` up to date and valid, `checkConfigText`, and the routes on a real server (401, the view, a save with its copy and mode, the same text, errors, a changed file, pruning to 20).
- `apps/client/tests/config-editor.test.ts`, `config-cleanup.test.ts` and `config-collapse.test.ts`: the page's logic, the cleanups on the real example and schema, and the collapsed keys.
- `apps/api/tests/api.test.ts`: the three calls.
