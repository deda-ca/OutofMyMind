# Vault: your passwords, used by Jarvis without the model seeing them

> **Status: design (2026-12-03), not built.** Jarvis's password manager: a host piece beside [Connected accounts](accounts.md), sharing its encryption (`apps/server/src/secrets/`). Used by the 🧭 [Browser](browser.md) to sign in, sign up and fill two-factor codes, and by 📧 [Mail](mail.md) and 📅 [Calendar](calendar.md) for their passwords. (Named Vault on 2026-12-03; the database design that had the name is now [Ledger DB](ledger-db.md).)

"Check whether my library books are due": today Jarvis opens the library's site, finds the sign-in form and **hands over to you**, since the model is never allowed to type a password ([Browser → Asking before acting](browser.md#asking-before-acting)). With the Vault, you save the library's login once and Jarvis signs in by itself: **the model asks for the login by name, and Jarvis's own code types it**, only on the library's site. The password never appears in a prompt, a tool result, a log or the Debug screen.

## What it holds, and what it doesn't

The owner's choices (2026-12-03):

| In this release                                                                                                             | Not in this release                                                               |
| --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| **Logins for sites**, typed by the Browser: [Signing in](#signing-in).                                                      | **Importing** from another password manager or a browser ([Later](#later)).       |
| **Two-factor codes** (TOTP): the secret kept, the 6-digit code typed by the Browser: [Two-factor codes](#two-factor-codes). | **Using your existing password manager** in place of the Vault ([Later](#later)). |
| **Passwords for new sign-ups**, made up by Jarvis, saved and typed: [Signing up](#signing-up).                              | **Passkeys**: tied to a device and to you being there; still a handoff.           |
| **Saving a login when you sign in yourself** in Jarvis's browser: [Save this login?](#save-this-login).                     |                                                                                   |
| **Mail and Calendar passwords**, instead of `.env`: [Servers](#servers-mail-and-calendar).                                  |                                                                                   |
| **A master passphrase**, optional, locking the Vault after each start: [Passphrase](#passphrase) (added 2026-12-03).        |                                                                                   |

## Vault and connected accounts

Two features on one piece of encryption:

|                | [Connected accounts](accounts.md)                        | Vault                                                                         |
| -------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------- |
| What is kept   | A token Google gave Jarvis when you pressed Allow        | Usernames, passwords and two-factor secrets you typed, or Jarvis made up      |
| Used as        | A header to an API (IMAP's `XOAUTH2`, CalDAV's `Bearer`) | Typed into a site's form; or a password to a mail or calendar server          |
| Used by        | Mail, Calendar                                           | The Browser, Mail, Calendar                                                   |
| The model sees | Nothing of it                                            | A login's name and its sites, never a password, a two-factor secret or a code |
| Encryption     | `SecretBox` for `accounts`                               | `SecretBox` for `vault`, under a key of its own ([Keys](#keys))               |

## A login

Kept in `db.json` (`vault.login`):

| Field                                           | What                                                                                                                                                                                                                                     |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `name`                                    | A slug, and what you and the model call it: "Library".                                                                                                                                                                                   |
| `sites`                                         | The hosts it is for: `ottawa.bibliocommons.com`, any other the sign-in really happens on (`login.bibliocommons.com`), or a mail server (`imap.example.com`, `smtp.example.com`). **Exact hosts**, no wildcards: a lookalike can't match. |
| `username`                                      | Encrypted. Not secret the way a password is (it is often your email address), but kept with it.                                                                                                                                          |
| `password`                                      | Encrypted.                                                                                                                                                                                                                               |
| `totp`                                          | Encrypted, or none: the two-factor secret, with its digits and period (6 and 30 seconds unless the site's setup said otherwise).                                                                                                         |
| `notes`                                         | Yours, encrypted (security questions, which card number). Never to the model.                                                                                                                                                            |
| `ask`                                           | When using it asks you first: `first` (the first time on each site; the default), `always`, `never`.                                                                                                                                     |
| `source`                                        | How it came: `typed` (the Vault screen), `signUp` (Jarvis made the password), `saved` (from your own sign-in).                                                                                                                           |
| `createdAt`, `updatedAt`, `usedAt`, `deletedAt` | When. Deleting marks it: gone from use and from the model, and Restore brings it back.                                                                                                                                                   |
| `history`                                       | The username, password and two-factor secret before each change (encrypted), with when and why (edited, a new password from a sign-up), never trimmed: [Undo](#undo).                                                                    |

## Keys

`SecretBox` (`apps/server/src/secrets/secrets.ts`) already derives a key per purpose from the key encryption secret. The Vault adds one step, so the passphrase can be turned on, changed or off without encrypting every login again:

- **A vault key**, 32 random bytes, made on first use. Every field above is encrypted with it (AES-256-GCM, bound to the login's `id` and the field's name, so a value can't be moved to another login or field).
- **The vault key is kept wrapped**: encrypted by `SecretBox` for `vault`, in `db.json` beside the logins.
- **With a passphrase**, the vault key is wrapped a second time, first by a key from the passphrase (scrypt, `N` 2¹⁷, `r` 8, `p` 1, a random salt; about half a second), then by `SecretBox`. Opening it needs both the key file and the passphrase.

## Passphrase

Optional, off until you set one. With it, **a backup zip or a copied data folder can't open the Vault**: it holds the key file, but not the passphrase.

- **Set** on the Vault screen: typed twice, 12 characters or more. Before it is set, Jarvis says plainly: **forgotten, the Vault is lost**; nothing in Jarvis can open it, and the only way on is to empty it ([Reset](#reset)). Write it down somewhere safe.
- **Locked after each start.** The unwrapped vault key is only ever in memory, so after a start or a restart (the Restart button, pm2, an update) the Vault is locked until you **unlock** it on the Vault screen, from any device signed in to Jarvis. Never over Telegram: a passphrase in a chat would stay in its history.
- **Lock now**, a button, forgets the key at once. **`vault.lockAfter`** (off by default; `8h`, `1d`, …) locks it by itself after that long without use.
- **Wrong passphrases**: after 5 in a row, unlocking waits 15 minutes, as signing in to Jarvis does (`auth.password.maxTries`, `.lockTimeout`). Each wrong try is logged.
- **Change** asks for the current one and the new one, and wraps the same vault key again: no login is encrypted again. **Remove** asks for it, and the Vault goes back to opening by itself.

### While it is locked

- **The names and sites are still known** (they aren't secret), so the model still knows a login exists, and `browser__sign_in` fails in words it can pass on: "The Vault is locked: ask {{user}} to unlock it on System → Vault". It doesn't hand over the sign-in to you by itself: you may prefer to unlock.
- **Mail and Calendar accounts that use the Vault wait**: their tools fail saying so, and watching and reminders pause; unlocking resumes them (an event to the modules).
- **One notification** the first time something needed it while locked ("Jarvis needs the Vault: unlock it on System → Vault"), not one for each.
- The screen shows only **Unlock** (and the names, without values). Nothing can be added, changed or shown until it is unlocked.

### Reset

For a forgotten passphrase: **Reset the Vault** on the Vault screen deletes every login and its history for good, after you type `reset` to confirm. It is the one thing in the Vault that can't be undone, and the screen says so.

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

The owner's choice (2026-12-03), knowing the cost: **anyone who gets the Vault has both factors** for the logins that keep a two-factor secret. So:

- **Per login, never all**: a login keeps a secret only when you add one (on the Vault screen: paste the `otpauth://` address, or the secret the site shows under "can't scan the code?").
- **Typed by code**: when the page after the password asks for a code (`autocomplete="one-time-code"`, or a short numeric field), `browser__sign_in` works out the code from the secret and the clock and types it. The model never sees the secret or the code.
- **The same site check**: a code is only typed on the login's own `sites`.
- **Logins with a secret ask `always` by default** (you can change it): a full sign-in with both factors waits for your yes.
- **On the Vault screen**, the current code is shown with its countdown, for when you sign in yourself elsewhere.

## Signing up

"Make me an account on the library's site": Jarvis fills the form, and the password is the Vault's.

| Tool                    | Effect | Arguments        | Returns                                                                      |
| ----------------------- | ------ | ---------------- | ---------------------------------------------------------------------------- |
| `browser__new_password` | write  | `name`, `login?` | "A new password was typed and saved as Library", the page after. Or why not. |

1. The model fills the other fields itself (your name, your email: these aren't secrets), then calls `browser__new_password` with a `name` for the login.
2. **It asks you**: "Make up a password for ottawa.bibliocommons.com, type it and save it as Library".
3. The code **makes up a password** (20 characters; letters, digits and symbols, or what the field allows: its `maxlength`, `pattern`, and the site's `passwordrules` attribute when it has one), types it into the new-password fields (`autocomplete="new-password"`, or the password fields on the page: both the password and its confirmation), and **saves the login**: the site is the tab's host, the username what is in the username or email field, `source: signUp`.
4. It is saved **before** the form is sent, so a password typed is never lost; if the sign-up then fails, the login stays, and you delete it.

**Changing a password** is the same tool with `login`: the new password replaces the login's (the old one to its `history`) on a site's "change password" form. The current password, when the form asks for it, is typed from the login too.

## Save this login?

When **you** sign in yourself in Jarvis's browser (through the Browser panel, or the window while Jarvis drives it), Jarvis offers to keep it, as a browser's password manager does:

- The Browser adds a small script to each page (`exposeBinding`): when a form with a password field is sent, the code (never the model) gets the site, username and password.
- If the Vault has nothing for that site and username, or a different password, it is held **in memory, for 10 minutes**, and the screens show **"Save the login for ottawa.bibliocommons.com?"** (a notification, and on the Vault screen) with **Save**, **Update** (a new password for a login it has) or **Never for this site**. Nothing is written until you press one.
- **Not in the Sign in window** (Browser → Sign in on the Tools screen): nothing drives that one, so nothing sees what is typed there. That is the window for Google and other sites that refuse a driven browser; save those logins by hand.

## Servers: Mail and Calendar

Mail and Calendar accounts take a third kind of sign-in beside a password from `.env` and a connected account:

```jsonc
"auth": { "vault": "work-mail" }   // a login in the Vault
```

The module asks the host for the login **with the server's host** (`imap.example.com`), and gets it only if that host is one of the login's `sites`: the same rule as for sites, so a login can't be sent to another server. The username is the login's username. The Vault screen shows which accounts use a login, and a login in use can't be deleted until they don't.

## Never to the model

- **No tool returns a password, a two-factor secret or a code, and none takes one.** The model can't read them or save one (a password said in a conversation would be in its transcript: the model points you to the Vault screen instead).
- **A filter on every tool result and on the log**: any password in the Vault (6 characters or more, so "1234" doesn't blank every number) and any code typed in the last 5 minutes is replaced by `[from the Vault: Library]` before it reaches the model or the log. Usernames are not filtered: they are often your email address, which Mail's results must show.
- **The Browser panel** shows forms as the page does: passwords as dots.
- **Debug** shows the requests to the model, which never had them.

## What the Browser and the modules get

`host.vault`, added to [the host](modules.md#the-host). Every call that gives a value **checks the host** (the tab's, or the server's) against the login's `sites`, in the host, so a module can't skip it:

| `host.vault.`                                      | What                                                                             |
| -------------------------------------------------- | -------------------------------------------------------------------------------- |
| `forSite(host)`                                    | The logins for that host: `id` and `name` only.                                  |
| `use(id, host)`                                    | `{ username, password }`; marks it used.                                         |
| `code(id, host)`                                   | The two-factor code now.                                                         |
| `generate(rules?)`                                 | A new password (length, the characters allowed).                                 |
| `save({ name, host, username, password }, source)` | A new login, or a new password for one (`login`); the old values to its history. |
| `offer({ host, username, password })`              | A login you typed, held for "Save this login?".                                  |

The Browser is in-process code Jarvis trusts, as it trusts it with your signed-in profile; the values go from these calls into the page, never into a result.

## The Vault screen

**System → Vault**: when locked, **Unlock** and the logins' names only. Unlocked: **Lock now**, the passphrase (**Set**, **Change**, **Remove**; **Reset the Vault** under them), the logins (name, sites, two-factor or not, which accounts use it, last used), a search, **Add**, and for each: edit (👁 shows the password; **Generate** makes one; the two-factor secret, and the current code with its countdown), **Delete** (marks it), the deleted ones with **Restore**, and each login's history with **Restore** for an earlier password. "Save this login?" offers waiting, at the top.

## Undo

As [Memory](memory.md) does: nothing is deleted for real. Delete marks the login; each change keeps the old username, password and two-factor secret in its `history`, encrypted, never trimmed. A wrong edit, a sign-up's new password that didn't take, or a delete is one Restore. With [Ledger DB](ledger-db.md) this becomes its general undo.

## How safe this is, honestly

- **Safe from the model**: it never has a password, a secret or a code, so no page, email or prompt injection can get one out of it, and a login is typed only on its own sites or sent only to its own servers.
- **Safe from a stolen `db.json`** on its own: the vault key is wrapped with a key derived from a separate file.
- **Without a passphrase, not safe from someone with the whole data folder or a backup zip**: the key file is in both ([Backup → Secrets](backup.md)). With two-factor secrets in the Vault, that someone has both factors.
- **With a passphrase, safe from them too**: the zip holds the vault key wrapped by your passphrase. Guessing it is slow by design (scrypt), so a long one holds. The price: after every restart Jarvis can't sign in for you until you unlock it.
- **Not safe while unlocked from someone who can read Jarvis's memory**, or from code running as you on this machine, which can read the data folder and watch you type. The same holds for any password manager that is unlocked.

## Code

```
apps/server/src/secrets/        SecretBox (built with Connected accounts); the filter on results and the log
apps/server/src/vault/          Vault: the vault key, the logins, the site check, TOTP, generating, offers
apps/server/src/models/vault.ts the model
apps/server/src/routes/…        on the router, as `this.vault.*`
modules/browser/src/            browser__sign_in, browser__new_password, the page script for offers, the instructions' saved logins
modules/mail, modules/calendar  `"auth": { "vault": … }`
```

### Routes (area `system`, domain `vault`, on the `authed` router)

| Route                                         | What                                                                                                        |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `GET /system/vault`                           | The logins without their values (name, sites, two-factor or not, used by, deleted), and the offers waiting. |
| `GET /system/vault/:id`                       | One, with its values: for the edit form only. Logged (that it was opened, not what).                        |
| `GET /system/vault/:id/code`                  | Its two-factor code now, and the seconds left.                                                              |
| `POST /system/vault`, `PUT /system/vault/:id` | Add, change (the old values to `history`).                                                                  |
| `DELETE /system/vault/:id`                    | Marks it deleted. `POST /system/vault/:id/restore`: back, or `{ version }` for an earlier one.              |
| `POST /system/vault/offer/:offer`             | `{ action: 'save' \| 'update' \| 'never' }` for a "Save this login?".                                       |
| `POST /system/vault/unlock`, `/lock`          | `{ passphrase }` to unlock; lock now.                                                                       |
| `PUT /system/vault/passphrase`                | `{ current?, passphrase }`: set or change.                                                                  |
| `DELETE /system/vault/passphrase`             | `{ current }`: remove.                                                                                      |
| `POST /system/vault/reset`                    | `{ confirm: 'reset' }`: empties the Vault.                                                                  |

Errors: `api.vault.notFound`, `.duplicateName`, `.badSite`, `.badTotp`, `.inUse`, `.offerExpired`, `.locked`, `.wrongPassphrase`, `.tooManyTries`, `.weakPassphrase`.

## Building it

1. The Vault in `JsonDB`, the vault key, the model and routes, `host.vault`, the filter.
2. The passphrase: set, unlock, lock, `lockAfter`, change, remove, reset, the tries; what waits while locked.
3. The Vault screen (with two-factor codes shown, and locked and unlocked).
4. `browser__sign_in` (with two-factor codes), its asking, the instructions; tried on a real site.
5. `browser__new_password`; "Save this login?".
6. `"auth": { "vault": … }` in Mail and Calendar.

## Later

- **Import** from a browser's or password manager's CSV export (Chrome, Firefox, Bitwarden, 1Password), sites and two-factor secrets included where the export has them.
- **Your password manager behind it** (Bitwarden's or KeePassXC's command line), the Vault being one interface.
- **Other secrets** (API keys now in `.env`) in the Vault, edited on its screen.
