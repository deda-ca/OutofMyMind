# Vault: your accounts and passwords, used by Jarvis without the model seeing them

> **Status: accounts built (2026-12-03): steps 1–3 of [Building it](#building-it); logins (steps 4–5) not yet.** Jarvis's password manager, in the host: **accounts** (your email and calendar accounts: their servers and how they sign in) and, still to build, **logins** (sites' usernames, passwords and two-factor secrets), under one encryption, one lock and one screen. It took in [Connected accounts](accounts.md) (its Google sign-in kept as Sign in with Google; its storage, page and routes gone) and the accounts written in `config.jsonc` for 📧 [Mail](mail.md) and 📅 [Calendar](calendar.md) (brought in by Import). The 🧭 [Browser](browser.md) will sign in, sign up and type two-factor codes from it. Jarvis keeps it itself; your own (self-hosted) Bitwarden behind it is for the future ([Later](#later)). (Named Vault on 2026-12-03; the database design that had the name is now [Ledger DB](ledger-db.md).) What was built, what differs from this design and what was tried: [As built](#as-built).

"Add my Gmail": you type your address, Jarvis finds the servers, you paste an app password, and Mail and Calendar have it. "Check whether my library books are due": Jarvis signs in to the library's site with the login you saved, **typed by Jarvis's own code, only on the library's site**. In neither case does the model see a password: not in a prompt, a tool result, a log or the Debug screen. And you never edit the config file for an account.

## What it holds

The owner's choices (2026-12-03):

| In this release                                                                                             | Not in this release                                                                                     |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| **Accounts** for Mail and Calendar, added from your email address: [Adding an account](#adding-an-account). | **Bitwarden** (yours, self-hosted) or another password manager behind it: the future ([Later](#later)). |
| **Logins for sites**, typed by the Browser: [Signing in](#signing-in).                                      | **Importing** a password manager's or browser's export ([Later](#later)).                               |
| **Two-factor codes** (TOTP), typed by the Browser: [Two-factor codes](#two-factor-codes).                   | **Passkeys**: tied to a device and to you being there; still a handoff.                                 |
| **Passwords for new sign-ups**, made up by Jarvis: [Signing up](#signing-up).                               |                                                                                                         |
| **"Save this login?"** when you sign in yourself in Jarvis's browser: [Save this login?](#save-this-login). |                                                                                                         |
| **A passphrase**, optional, locking the Vault after each start: [Passphrase](#passphrase).                  |                                                                                                         |
| **API keys** for cloud AI engines, typed on AI → Engines: [API keys](#api-keys).                            | API keys still in `.env` (`${NAME}`) for other settings: they stay there ([Later](#later)).             |

## Two kinds of entry

**The Vault keeps who you are and how to get in; the modules keep what to do with it.** An account's servers and password are the Vault's; whether Mail watches its inbox, or which of its calendars give reminders, is the module's (shown on the same screen, but not secret and not locked).

### An account

For Mail and Calendar. Kept in `db.json` (`vault.account`):

| Field                                           | What                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `name`                                    | A slug, and what you and the model call it: "Gmail", "Work".                                                                                                                                                                                                                            |
| `email`                                         | Your address: the From of what Mail sends, and the user name unless `user` says otherwise.                                                                                                                                                                                              |
| `fromName`                                      | The name your mail is sent with.                                                                                                                                                                                                                                                        |
| `user`                                          | The sign-in name, when it isn't the address.                                                                                                                                                                                                                                            |
| `provider`                                      | What it was found to be: `gmail`, `icloud`, `fastmail`, `outlook`, or `other`. Only for what is said on the screen and which sign-ins are offered.                                                                                                                                      |
| `servers`                                       | What was found ([Finding the servers](#finding-the-servers)), or typed: `imap`, `smtp` (host, port, security), `caldav` and `carddav` (addresses; `carddav` since [Contacts](contacts.md), null on accounts kept before), each optional: an account may be mail only, or calendar only. |
| `uses`                                          | `mail`, `calendar`, `contacts`: which modules may use it.                                                                                                                                                                                                                               |
| `signIn`                                        | `{ password }` (an app password, or your server's password) **encrypted**; or `{ oauth: provider, refreshToken, scopes }` (Sign in with Google), the token **encrypted**.                                                                                                               |
| `createdAt`, `updatedAt`, `usedAt`, `deletedAt` | When. Deleting marks it ([Undo](#undo)).                                                                                                                                                                                                                                                |
| `history`                                       | The sign-in and servers before each change, encrypted, never trimmed.                                                                                                                                                                                                                   |

The **check that a password goes only where it belongs** is the account's servers: Mail gets the password only for its `imap` and `smtp` hosts, Calendar only for its `caldav` host ([What the modules get](#what-the-browser-and-the-modules-get)).

### A login

For sites, typed by the Browser. Kept in `db.json` (`vault.login`):

| Field                                           | What                                                                                                                                                                              |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `name`                                    | A slug, and what you and the model call it: "Library".                                                                                                                            |
| `sites`                                         | The hosts it is for: `ottawa.bibliocommons.com`, and any other the sign-in really happens on (`login.bibliocommons.com`). **Exact hosts**, no wildcards: a lookalike can't match. |
| `username`                                      | Encrypted. Not secret the way a password is (it is often your email address), but kept with it.                                                                                   |
| `password`                                      | Encrypted.                                                                                                                                                                        |
| `totp`                                          | Encrypted, or none: the two-factor secret, with its digits and period (6 and 30 seconds unless the site's setup said otherwise).                                                  |
| `notes`                                         | Yours, encrypted (security questions, which card number). Never to the model.                                                                                                     |
| `ask`                                           | When using it asks you first: `first` (the first time on each site; the default), `always` (the default with a two-factor secret), `never`.                                       |
| `source`                                        | How it came: `typed` (the Vault screen), `signUp` (Jarvis made the password), `saved` (from your own sign-in).                                                                    |
| `createdAt`, `updatedAt`, `usedAt`, `deletedAt` | When. Deleting marks it ([Undo](#undo)).                                                                                                                                          |
| `history`                                       | The username, password and two-factor secret before each change (encrypted), with when and why, never trimmed.                                                                    |

### An API key

For an AI engine in the cloud (OpenAI, Anthropic, …; [Engines → Keys in the Vault](engines.md#keys-in-the-vault)). Kept in `db.json` (`vault.apiKeys`):

| Field                                 | What                                                                                                 |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `id`                                  | Its name: the engine's id, which the engine's block names as `"vaultKey": "<id>"` in `config.jsonc`. |
| `value`                               | The key, **encrypted** (bound to the entry's id, as the other secrets are).                          |
| `createdAt`, `updatedAt`, `deletedAt` | When. Removing it marks it deleted.                                                                  |
| `history`                             | The value before each change, encrypted, with when. Never trimmed.                                   |

## API keys

The third kind of entry, smaller than the other two: a name and a secret, no servers, no sites. Built for the AI engines (2026-12-03).

- **Typed on AI → Engines** (the engine's dialog: **API key**, then **Replace** or **Remove**), never shown again, never sent to the client: the screen only knows whether a key is set.
- **Only Jarvis's own code reads it**, to send it to the engine's own URL in its `x-api-key` or `Authorization` header. No tool returns it, and the filter replaces it in tool results and the log (`[from the Vault: <id>]`), as it does passwords.
- **Locked, it can't be read**: the engine says the Vault is locked, and a reply on it fails asking you to unlock it.
- **Undo**: replacing keeps the old value in the history; removing (or deleting the engine) marks it deleted. Neither is on the Vault screen yet: the keys are listed with their engines on AI → Engines.
- `Vault.setApiKey(id, value)`, `apiKey(id)` (throws `locked`), `hasApiKey(id)`, `removeApiKey(id)`. **Reset the Vault** deletes them with the rest.

### A module's secrets

Built 2026-12-04, for ✈️ [Telegram](telegram.md)'s bot token: the step to **no secret in `.env`**. A module's own secret (not an account's) is an API key named by the module.

- **Declared on its definition**: `secrets: [{ name: 'bot-token', label, hint? }]` ([Modules → A module](modules.md#a-module)): a slug and its i18n label and hint.
- **Typed on its card on the Tools screen**, as an engine's key is: a password box and **Save**; once set, only "Set, kept in the Vault" with **Replace** and **Remove**. `PUT` and `DELETE /assistant/tool/provider/:id/secret/:name` (`{ value }`); `423 api.tool.secretLocked` while the Vault is locked, `404 api.tool.secretNotFound` for a name the module doesn't declare (or a module that isn't running). Never sent to the client.
- **Kept as the API key `module-<id>-<name>`** (`module-telegram-bot-token`): encrypted, its history kept, filtered out of tool results and the log, deleted by Reset, as the others.
- **Read by the module with `host.secrets.get(name)`**, only its own declared names: another is `notAllowed`, and no module can name another's (the id is the module's). A locked Vault throws `locked` (the owner told once, as for accounts); `host.vault.locked()` says so first. `host.secrets.set(name, value)` keeps one: a module moving a secret from the config file in.
- **A module that declares secrets hears the Vault's events** (`vault.changed`, `vault.unlocked`, `vault.locked`), as one that declares `vault` does: a secret typed or removed is a `vault.changed`.

What is never in the Vault: the key that opens it (the key file, and the passphrase), as a safe's key isn't kept inside it.

## Adding an account

**System → Vault → Accounts → Add account**:

1. **Your email address.** Jarvis finds the mail and calendar servers for it ([below](#finding-the-servers)) and says what it found: "Gmail: mail and calendar".
2. **How it signs in**, as the provider allows:
    - **An app password**, for Gmail, iCloud and Fastmail, which refuse your real password to mail apps. **Open the app-password page** opens it in Jarvis's browser (you are signed in there): you create one named Jarvis and paste the code. On Gmail it needs 2-Step Verification on, which the page says.
    - **Your password**, for your own server and most others.
    - **Sign in with Google**, for when Google refuses app passwords (Google Workspace accounts, or the day it stops taking them for personal accounts): the flow already built ([Connected accounts](accounts.md#the-flow)), which needs a Google client once ([Signing in with Google](#signing-in-with-google)). Offered only once one is set up.
3. **What for**: Mail, Calendar, Contacts, or several (what was found is ticked).
4. **Tried before it is saved**: Jarvis signs in to each server and says what it found ("Inbox: 1,204 emails. Calendars: alex.brox42@gmail.com, Holidays in Canada") or what failed, in words ("Google refused the password: is it an app password?"). Nothing is saved until it works, unless you choose **Save anyway**.
5. **The module's choices for it**, on the same page: Mail's watch (tell me about new mail), Calendar's calendars to use and which give reminders.

Changing an account later is the same page; a changed password is tried the same way.

### Finding the servers

From the address's domain, in order, stopping at the first that answers:

1. **Jarvis's own list** of the big providers: Gmail and Googlemail; iCloud, me.com and mac.com; Fastmail; Outlook, Hotmail and Live. For Gmail, the calendar is Google's older CalDAV address, `https://www.google.com/calendar/dav/<address>/user/`, which takes an app password (tried on 2026-12-03); its newer address takes only Sign in with Google. Its contacts: Google's CardDAV address book, `https://www.googleapis.com/carddav/v1/principals/<address>/lists/default/` (documented for OAuth; whether it takes an app password is the [first thing to try](contacts.md#trying-it-on-google)). iCloud's `https://contacts.icloud.com/`, Fastmail's `https://carddav.fastmail.com/dav/`. Ticking Contacts on an account of the list without a CardDAV address fills it in.
2. **The domain's own settings**: `https://autoconfig.<domain>/mail/config-v1.1.xml`, then `https://<domain>/.well-known/autoconfig/mail/config-v1.1.xml` (Thunderbird's format, which many hosts publish).
3. **Thunderbird's public list** (ISPDB): `https://autoconfig.thunderbird.net/v1.1/<domain>`. **Only the domain is sent to Mozilla**, never the address, and the screen says so before it asks.
4. **DNS**: the mail SRV records (`_imaps._tcp`, `_submission._tcp`, RFC 6186); the calendar's and the contacts' (`_caldavs._tcp`, `_carddavs._tcp`, RFC 6764) and `https://<domain>/.well-known/caldav`, `/.well-known/carddav`. The domain's MX records too: mail handled by Google or Microsoft is treated as theirs ("your domain's mail is Google Workspace").
5. **Nothing found**: the servers are typed, with the usual ports filled in.

### The accounts in `config.jsonc` today

The accounts written in the config file by hand (Mail's and Calendar's `accounts`, with `${NAME}` passwords from `.env`) are brought in by **Import from the config file** on the Accounts tab, shown while there are any: one account per address (Mail's and Calendar's for the same address become one), its password read from `.env`, tried like a new one. After it, the modules use the Vault's; the config entries are ignored, and a notice says to delete them (and the `.env` lines). The config file isn't rewritten by Jarvis.

## Signing in with Google

The OAuth sign-in built as [Connected accounts](accounts.md) stays, as **one way an account signs in**: the flow (PKCE, the one-shot listener on `127.0.0.1`, the address pasted from another device, the page opened in Jarvis's browser), the tokens' refresh in memory, `invalid_grant` and its one notification, revoking. What changes:

- **Its refresh token is an account's `signIn`**, in the Vault, under the Vault's key and its lock. `accounts.account` in `db.json` goes; an account connected there is moved into the Vault on the first start.
- **No Accounts page**: Sign in with Google is a choice when adding an account.
- **Its Google client** (`accounts.google`, your own, from the Google Cloud console) stays optional in the config: without it, Sign in with Google isn't offered, and app passwords do. Most people never need it; the steps are shown when they do.
- `host.accounts.token(id, scope)` becomes `host.vault.token(id, scope)`.

## Keys

`SecretBox` (`apps/server/src/secrets/secrets.ts`, built) derives a key per purpose from the key encryption secret. The Vault adds one step, so the passphrase can be turned on, changed or off without encrypting every entry again:

- **A vault key**, 32 random bytes, made on first use. Every secret field is encrypted with it (AES-256-GCM, bound to the entry's `id` and the field's name, so a value can't be moved to another entry or field).
- **The vault key is kept wrapped**: encrypted by `SecretBox` for `vault`, in `db.json`.
- **With a passphrase**, the vault key is wrapped a second time, first by a key from the passphrase (scrypt, `N` 2¹⁷, `r` 8, `p` 1, a random salt; about half a second), then by `SecretBox`. Opening it needs both the key file and the passphrase.

## Passphrase

Optional, off until you set one. With it, **a backup zip or a copied data folder can't open the Vault**: it holds the key file, but not the passphrase.

- **Set** on the Vault screen: typed twice, 12 characters or more. Before it is set, Jarvis says plainly: **forgotten, the Vault is lost**; nothing in Jarvis can open it, and the only way on is to empty it ([Reset](#reset)). Write it down somewhere safe.
- **Locked after each start.** The unwrapped vault key is only ever in memory, so after a start or a restart (the Restart button, pm2, an update) the Vault is locked until you **unlock** it on the Vault screen, from any device signed in to Jarvis. Never over Telegram: a passphrase in a chat would stay in its history.
- **Lock now**, a button, forgets the key at once. **`vault.lockAfter`** (off by default; `8h`, `1d`, …) locks it by itself after that long without use.
- **Wrong passphrases**: after 5 in a row, unlocking waits 15 minutes, with the same settings as signing in to Jarvis (`auth.password.maxTries`, `.lockTimeout`; one count for the Vault, not by address). Each wrong try is logged.
- **Change** asks for the current one and the new one, and wraps the same vault key again. **Remove** asks for it, and the Vault goes back to opening by itself.

### While it is locked

- **Names, addresses and sites are still known** (they aren't secret): the model still knows a login or an account exists, and what needs a secret fails in words it can pass on: "The Vault is locked: ask {{user}} to unlock it on System → Vault".
- **Mail and Calendar wait**: their tools fail saying so, and watching new mail and reminders pause; unlocking resumes them (a `vault.unlocked` event to the modules).
- **One notification** the first time something needed it while locked, not one for each.
- The screen shows only **Unlock**, and the names. Nothing can be added, changed or shown until it is unlocked.

### Reset

For a forgotten passphrase: **Reset the Vault** deletes every account and login and their history for good, after you type `reset` to confirm. It is the one thing in the Vault that can't be undone, and the screen says so.

## Signing in

A new Browser tool, `browser__sign_in`:

| Tool               | Effect | Arguments | Returns                                                                                                      |
| ------------------ | ------ | --------- | ------------------------------------------------------------------------------------------------------------ |
| `browser__sign_in` | write  | `login`   | "Signed in to ottawa.bibliocommons.com with Library", and the page after, as `click` returns it. Or why not. |

1. The model, at a sign-in form, calls `browser__sign_in` with `login: "Library"`. The logins for the tab's site are in the Browser's instructions for the reply ("Saved logins for this site: Library"), so it knows one exists; no tool lists the Vault.
2. **The site is checked by code**: the tab's host must be one of the login's `sites`, exactly, else it fails ("Library is not for this site: lib-ottawa.example"), whatever the page or the model says. This is what makes a phishing page useless: the model can be talked into anything, but it can't type the password, and the code won't type it there.
3. **It asks you** ([Tools → Asking before acting](tools.md#asking-before-acting)) when `ask` says so: "Sign in to ottawa.bibliocommons.com with your login Library".
4. **The Browser fills the form**: the password field (`input[type=password]`, `autocomplete="current-password"` first), and the username field (`autocomplete="username"` or `email`, else the text field before the password), then submits. A sign-in on several pages (the username, then the password, then a code) is followed: it fills what is there, submits, and fills the next, at most three pages.
5. **What comes back is filtered** ([Never to the model](#never-to-the-model)) before the model sees it.

A CAPTCHA, a passkey, or a code sent by text or email still ends in `browser__handoff`.

## Two-factor codes

The owner's choice (2026-12-03), knowing the cost: **anyone who gets the Vault has both factors** for the logins that keep a two-factor secret (the passphrase is the answer to that). So:

- **Per login, never all**: a login keeps a secret only when you add one (paste the `otpauth://` address, or the secret the site shows under "can't scan the code?").
- **Typed by code**: when the page after the password asks for a code (`autocomplete="one-time-code"`, or a short numeric field), `browser__sign_in` works out the code from the secret and the clock and types it. The model never sees the secret or the code.
- **The same site check**: a code is only typed on the login's own `sites`.
- **Logins with a secret ask `always` by default**: a full sign-in with both factors waits for your yes.
- **On the Vault screen**, the current code is shown with its countdown, for when you sign in yourself elsewhere.

## Signing up

"Make me an account on the library's site": Jarvis fills the form, and the password is the Vault's.

| Tool                    | Effect | Arguments        | Returns                                                                      |
| ----------------------- | ------ | ---------------- | ---------------------------------------------------------------------------- |
| `browser__new_password` | write  | `name`, `login?` | "A new password was typed and saved as Library", the page after. Or why not. |

1. The model fills the other fields itself (your name, your email: these aren't secrets), then calls `browser__new_password` with a `name` for the login.
2. **It asks you**: "Make up a password for ottawa.bibliocommons.com, type it and save it as Library".
3. The code **makes up a password** (20 characters; letters, digits and symbols, or what the field allows: its `maxlength`, `pattern`, and the site's `passwordrules` attribute), types it into the new-password fields (both the password and its confirmation), and **saves the login**: the site is the tab's host, the username what is in the username or email field, `source: signUp`.
4. It is saved **before** the form is sent, so a password typed is never lost; if the sign-up then fails, the login stays, and you delete it.

**Changing a password** is the same tool with `login`: the new password replaces the login's (the old one to its `history`). The current password, when the form asks for it, is typed from the login too.

## Save this login?

When **you** sign in yourself in Jarvis's browser (through the Browser panel, or the window while Jarvis drives it), Jarvis offers to keep it:

- The Browser adds a small script to each page (`exposeBinding`): when a form with a password field is sent, the code (never the model) gets the site, username and password.
- If the Vault has nothing for that site and username, or a different password, it is held **in memory, for 10 minutes**, and the screens show **"Save the login for ottawa.bibliocommons.com?"** (a notification, and on the Vault screen) with **Save**, **Update** or **Never for this site**. Nothing is written until you press one.
- **Not in the Sign in window** (Browser → Sign in on the Tools screen): nothing drives that one, so nothing sees what is typed there. Save those logins by hand.

## Never to the model

- **No tool returns a password, a token, a two-factor secret or a code, and none takes one.** The model can't read them or save one (a password said in a conversation would be in its transcript: the model points you to the Vault screen instead).
- **A filter on every tool result and on the log**: any password in the Vault (6 characters or more, so "1234" doesn't blank every number) and any code typed in the last 5 minutes is replaced by `[from the Vault: Library]` before it reaches the model or the log. Usernames and addresses are not filtered: Mail's results must show your address.
- **The Browser panel** shows forms as the page does: passwords as dots.
- **Debug** shows the requests to the model, which never had them.

## What the Browser and the modules get

`host.vault`, added to [the host](modules.md#the-host) in place of `host.accounts`. Every call that gives a secret **checks the host it is for** (the tab's, or the server's) against the entry, in the host, so a module can't skip it:

| `host.vault.`                                      | What                                                                                                                     |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `accounts(use)`                                    | The accounts of a use it declares (`mail`, `calendar`): id, name, email, from name, servers, how it signs in. No secret. |
| `password(account, host)`                          | An account's password, only for one of its servers' hosts.                                                               |
| `token(account, scope, { fresh? })`                | An access token, for an account that signs in with Google, of a scope it declares.                                       |
| `forSite(host)`                                    | The logins for a site: `id` and `name` only.                                                                             |
| `use(login, host)`                                 | `{ username, password }`, only on one of its sites; marks it used.                                                       |
| `code(login, host)`                                | The two-factor code now.                                                                                                 |
| `generate(rules?)`                                 | A new password (length, the characters allowed).                                                                         |
| `save({ name, host, username, password }, source)` | A new login, or a new password for one; the old values to its history.                                                   |
| `offer({ host, username, password })`              | A login you typed, held for "Save this login?".                                                                          |

**Scoped per module** (built 2026-12-04). A module declares what it uses on its definition, `vault: { uses, scopes? }` ([Modules → A module](modules.md#a-module)), and gets a `host.vault` of its own: `accounts(use)` only for its uses; `password` and `token` only for an account with one of its uses; `token` only for a scope in `scopes`. Anything else throws a `VaultFailure` with reason `notAllowed` ("Mail isn't allowed Contacts accounts in the Vault: …"), logged as a warning. A module without `vault` gets nothing: every call refused, none of the Vault's events. The account hooks (`try`, `choices`, `choose`) are called only for accounts of the module's uses, and a try's secrets are scoped the same way (the account by its uses as typed). Today Mail declares `mail`, Calendar `calendar`, Contacts `contacts`, each with the same Google scope; the Browser, the Web and Weather declare nothing.

A locked Vault throws a `VaultFailure` (reason `locked`) from each, with the words above. The modules hear `vault.unlocked`, `vault.locked` and `vault.changed` (an account added, changed or deleted) through `host.events.on(name, listener)`, so Mail starts or stops watching an inbox without a restart. `vault.changed` carries no account, so every module that declares `vault` hears every change, of any use; it only reads its own accounts again. (Built: `accounts`, `password`, `token` and `locked()`; the logins' calls come with step 4.)

Mail and Calendar keep their own settings for each account (watch; calendars, reminders) in their store, by the account's `id`, set on the account's page. Their `accounts` in the config file go ([The accounts in `config.jsonc` today](#the-accounts-in-configjsonc-today)); what stays in the config is what isn't about one account (Mail's triage rules, Calendar's default calendar and reminder minutes).

## One store, with room for another

The Vault keeps its entries in **one store, its own** (`db.json`, as above). The code reaches it through one small interface (list without secrets, read, write, delete, lock and unlock), so a password manager you already use can stand behind the Vault one day without the rest changing ([Later](#later)). Nothing more is built for that now.

## The Vault screen

**System → Vault**. Locked: **Unlock**, and the names. Unlocked: **Lock now**, the passphrase (**Set**, **Change**, **Remove**; **Reset the Vault** under them), then two tabs:

- **Accounts**: each account (name, address, what it is used for, how it signs in, last used, any error from its modules: "Google refused the password"), **Add account**, **Import from the config file** while there are some; an account opens on its page (servers, sign-in, the modules' choices), with **Try it**, **Delete** and its history.
- **Logins**: each login (name, sites, two-factor or not, last used), a search, **Add**; a login opens to edit (👁 shows the password; **Generate**; the two-factor secret and the current code), **Delete**, its history. "Save this login?" offers waiting, at the top.

Deleted entries are under **Deleted**, with **Restore**.

## Undo

As [Memory](memory.md) does: nothing is deleted for real. Delete marks an entry; each change keeps the old secrets and servers in its `history`, encrypted, never trimmed. A wrong edit, a sign-up's new password that didn't take, or a delete is one Restore. An account in use by a module can be deleted (the module stops using it and says so); Restore brings it back. With [Ledger DB](ledger-db.md) this becomes its general undo.

## How safe this is, honestly

- **Safe from the model**: it never has a password, a token, a secret or a code, so no page, email or prompt injection can get one out of it; a login is typed only on its own sites, and an account's password sent only to its own servers.
- **Safe from a stolen `db.json`** on its own: the vault key is wrapped with a key derived from a separate file.
- **Without a passphrase, not safe from someone with the whole data folder or a backup zip**: the key file is in both ([Backup → Secrets](backup.md)). With two-factor secrets in the Vault, that someone has both factors.
- **With a passphrase, safe from them too**: the zip holds the vault key wrapped by your passphrase. The price: after every restart Jarvis can't read your mail, your calendar or sign in for you until you unlock it.
- **Not safe while unlocked from someone who can read Jarvis's memory**, or from code running as you on this machine. The same holds for any password manager that is unlocked.

## Code

```
apps/server/src/secrets/          SecretBox; the filter on results and the log
apps/server/src/vault/            Vault: the vault key and passphrase, the store, accounts, logins (step 4), the checks, TOTP, generating, offers
apps/server/src/vault/discover.ts finding the servers from an address
apps/server/src/accounts/         the Google sign-in (built): oauth.ts and google.ts kept; the tokens now an account's sign-in
apps/server/src/models/vault.ts   the model
modules/mail, modules/calendar    their accounts from host.vault, their per-account choices in their store
modules/browser/src/              browser__sign_in, browser__new_password, the page script for offers, the instructions' saved logins
```

### Routes (area `system`, domain `vault`, on the `authed` router)

As built (the logins' routes come with step 4):

| Route                                                        | What                                                                                                                                                                                                                                        |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /system/vault`                                          | The state (locked, passphrase, `lockAfter`, locked out until), the accounts and deleted ones without their secrets, what Import would bring in, the config entries now ignored, whether Sign in with Google is set up, the sign-in waiting. |
| `POST /system/vault/discover`                                | `{ email, ispdb? }`: what was found for it (provider, servers, the sign-ins offered, `askIspdb`).                                                                                                                                           |
| `POST /system/vault/account/try`                             | An account as typed (`id` for a saved one being changed): signed in to each server through its module, what was found or what failed. Nothing saved.                                                                                        |
| `POST /system/vault/account`, `PUT …/account/:id`            | Add, change (tried first, unless `force`): `{ id, tried }`, `id` null when the try failed.                                                                                                                                                  |
| `PUT /system/vault/account/:id/choices`                      | `{ module, values }`: a module's choices for the account (Mail's watch; Calendar's calendars and remind).                                                                                                                                   |
| `POST /system/vault/account/import`                          | `{ emails?, force? }`: the config file's accounts, tried and brought in.                                                                                                                                                                    |
| `POST /system/vault/account/google`                          | `{ account?, uses }`: starts Sign in with Google for a new account or one there (`409 api.vault.googleNotSetUp` without `accounts.google`).                                                                                                 |
| `POST`, `DELETE /system/vault/account/google/:signIn`        | `{ address }`: finishes it with the address pasted from another device; cancels it.                                                                                                                                                         |
| `GET /system/vault/:id`                                      | An account for its page, with the modules' choices. **No secret**: a changed password is typed again, never shown.                                                                                                                          |
| `DELETE /system/vault/:id`, `POST /system/vault/:id/restore` | Mark deleted; back, or `{ version }` for an earlier one.                                                                                                                                                                                    |
| `POST /system/vault/unlock`, `/lock`                         | `{ passphrase }` to unlock; lock now.                                                                                                                                                                                                       |
| `PUT /system/vault/passphrase`, `DELETE …`                   | `{ current?, passphrase }`: set or change; `{ current }`: remove.                                                                                                                                                                           |
| `POST /system/vault/reset`                                   | `{ confirm: 'reset' }`: empties the Vault.                                                                                                                                                                                                  |

The Connected accounts routes (`/system/account/…`) are gone, with the Accounts page.

Errors: `api.vault.locked` (423), `.wrongPassphrase`, `.tooManyTries` (429), `.noPassphrase`, `.currentNeeded`, `.weakPassphrase`, `.notFound`, `.duplicateName`, `.duplicateEmail`, `.passwordMissing`, `.noMailServers`, `.noCalendarServer`, `.noContactsServer`, `.nothingToImport`, `.tryFailed`, `.moduleOff`, `.notForModule` (choices for an account of a use the module doesn't declare), and the Google sign-in's (`.googleNotSetUp`, `.googleSignInExpired`, `.googleStateMismatch`, `.googleBadAddress`, `.googleRefused`, `.googleExchangeFailed`).

## Building it

1. ✅ **The Vault**: storage in `JsonDB` (accounts; logins with step 4), the vault key, the passphrase and the lock, the filter, the model and routes, `host.vault`; the Google sign-in's tokens moved into accounts.
2. ✅ **Accounts**: finding the servers, trying them, Add account and Import from the config file, the Vault screen's Accounts tab (and locked, unlocked, passphrase).
3. ✅ **Mail and Calendar on the Vault**: their accounts from `host.vault`, their per-account choices on the account's page, `vault.*` events; the Accounts page and `host.accounts` removed.
4. **Logins**: the Logins tab; `browser__sign_in` with two-factor codes; tried on a real site.
5. **`browser__new_password`; "Save this login?"**.

## As built

Steps 1–3, on 2026-12-03. The code:

```
apps/module/src/vault.ts           VaultAccount, VaultFailure, ModuleVault, ModuleVaultAccess (a module's uses and scopes), the account hooks (try, choices, choose), supersededBy()
apps/module/src/module.ts          host.vault and host.events (HostEventName: vault.unlocked, vault.locked, vault.changed)
apps/server/src/vault/keys.ts      the vault key, wrapped; the passphrase (scrypt); FieldBox (AAD: id and field)
apps/server/src/vault/index.ts     Vault: the lock, the accounts and their history, what it lends, Google's tokens, moving accounts.account in
apps/server/src/vault/discover.ts  finding the servers: the list, autoconfig, MX, ISPDB (when allowed), SRV and .well-known/caldav
apps/server/src/vault/config-accounts.ts  the config file's accounts: Import's plans, which entries an account takes over
apps/server/src/secrets/filter.ts  SecretFilter, on tool results (Toolset.run) and the log (LoggerOptions.filter)
apps/server/src/models/vault.ts    VaultModel: the routes' rules; tries through the modules' hooks; Sign in with Google
apps/client/src/pages/system/VaultPage.vue, VaultAccountForm.vue, common/vault.ts
modules/mail/src/accounts.ts, try.ts; modules/calendar/src/accounts.ts, try.ts
```

**How it differs from the design above, and why:**

- **Logins** (and their store, the Logins tab, `forSite`, `use`, `code`, `generate`, `save`, `offer`) are not built: they are steps 4–5.
- **`GET /system/vault/:id` gives no secret.** The account's page never shows its password; a new one is typed to change it (left empty, the one saved is kept). Nothing on the screen needs a secret, so none leaves the server.
- **Trying goes through the modules.** Only Mail has IMAP and SMTP code and only Calendar CalDAV, so each offers `accounts.try` (and `choices`, `choose` for its per-account choices) on its instance; the Vault asks them. A use whose module is off isn't tried, and the try says so (it doesn't fail).
- **"Open the app-password page"** is a link (a new tab), not Jarvis's browser.
- **Sign in with Google** creates the account (or updates the one with its address) itself when it finishes; it is offered on the account form only when `accounts.google` is set up.
- **The wrong-passphrase count is in memory**, as signing in to Jarvis's is: a restart starts it again.
- **Import**: when Mail's and Calendar's entries for one address have different passwords, Mail's is kept (and tried for both). An entry with `{ "account": "<id>" }` isn't imported: it names an account already moved in from `accounts.account`.
- **Old ids keep working**: an entry the Vault took over is ignored, but its id still names the Vault's account (Calendar's `default: "google/…"`, the email ids Mail gave), so nothing else needs editing.
- **Errors from the modules** aren't shown on the Accounts list; they stay on the Tools screen, as before.
- **`modules.mail.accounts` and `modules.calendar.accounts` stay in the config schema**, used until their address is imported, then ignored with a notice on the Tools screen and on the Accounts tab. Jarvis never rewrites the config file.

**Tried against a real Gmail account on 2026-12-03** (read-only; no mail sent, no calendar changed): finding the servers gave Jarvis's list (imap.gmail.com, smtp.gmail.com, and the older CalDAV address); with an app password, IMAP signed in and counted the inbox, SMTP accepted the sign-in (nothing sent), and CalDAV, followed from the principal to the calendar home on the same host, listed the two calendars. The password was asked only for imap.gmail.com, smtp.gmail.com and www.google.com. Finding the servers was also tried live for yahoo.com (DNS gave only a calendar; Thunderbird's list gave its mail servers), google.com (MX: Google Workspace, given Gmail's servers), posteo.de (autoconfig, and the calendar from SRV) and fastmail.com (the list). **Not tried for real**: Sign in with Google (no `accounts.google` in that config; tested against a fake Google), iCloud and Fastmail with their app passwords, Import on the owner's own data folder, and the screen in a browser. **Import was tried end to end** on a temporary data folder with Mail and Calendar on and the owner's two config entries: one account `gmail` made for both, tried through both modules (IMAP, SMTP, two calendars), the two entries then listed as ignored, the modules' choices offered (Calendar's from the calendars found), and the password not in `db.json` as written.

## Later

- **Your Bitwarden behind the Vault** (the owner's, self-hosted; not soon, decided 2026-12-03). As a module (`modules/bitwarden/`), turned on in the config, providing a second store:
    - Through Bitwarden's own command line (`bw`), pointed at **your server** (`bw config server <your address>`), never Bitwarden's cloud, with `bw serve` answering on `127.0.0.1` only: reading and saving items, its password generator, two-factor codes (whether your server gives them is checked then).
    - **Only one folder** you name (**Jarvis** by default): Jarvis sees and saves only there; your other items stay out of its reach.
    - **Unlocked like the passphrase**, after each start, with your master password on the Vault screen. Jarvis never keeps the master password, only the session key, in memory.
    - Adding an entry then asks where it lives (Jarvis or Bitwarden); an account's servers and module choices stay in Jarvis either way.
    - `bw` installed by the module only when turned on, into its data folder.
    - KeePassXC (`keepassxc-cli`) or 1Password (`op`) would be modules of the same shape.
- **Import** from a password manager's or browser's export (Chrome, Firefox, Bitwarden, 1Password), sites and two-factor secrets included where the export has them.
- **The other API keys** (now `${NAME}` in `.env`: the gateway's, the web search providers'; Telegram's moved 2026-12-04, [A module's secrets](#a-modules-secrets)) as [API keys](#api-keys), and the API keys listed on the Vault screen with their history.
- **Sign in with Microsoft** for Outlook and Microsoft 365, which refuse passwords for mail: the same flow as Google's, with its own registered client.
