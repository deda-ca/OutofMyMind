# Logins: your site passwords, used by Jarvis without the model seeing them

> **Status: design (2026-12-03), not built.** A host piece beside [Connected accounts](accounts.md), sharing its encryption (`apps/server/src/secrets/`). Its first user is the 🧭 [Browser](browser.md).

"Check whether my library books are due": today Jarvis opens the library's site, finds the sign-in form and **hands over to you**, since the model is never allowed to type a password ([Browser → Asking before acting](browser.md#asking-before-acting)). With Logins, you save the library's username and password once, and Jarvis signs in by itself: **the model asks for the login by name, and Jarvis's own code types it**, only on the library's site. The password never appears in a prompt, a tool result, a log or the Debug screen.

## Logins and connected accounts

Two features on one store:

|                   | [Connected accounts](accounts.md)                                                           | Logins                                                         |
| ----------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| What is kept      | A token Google gave Jarvis when you pressed Allow                                           | A username and password you typed                              |
| Used as           | A header to an API (IMAP's `XOAUTH2`, CalDAV's `Bearer`)                                    | Typed into a site's sign-in form                               |
| Used by           | Mail, Calendar                                                                              | The Browser (Mail and Calendar passwords [later](#later))      |
| Made by           | Connecting (Google's sign-in page)                                                          | You, on the Logins screen                                      |
| The model sees    | Nothing of it                                                                               | The login's name and its sites; never the username or password |
| Shared underneath | `secrets/`: AES-256-GCM, a key per use derived from the key encryption secret, never logged | the same                                                       |

## A login

Kept in `db.json`:

| Field                                           | What                                                                                                                                                                          |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `name`                                    | A slug, and what you and the model call it: "Library".                                                                                                                        |
| `sites`                                         | The hosts it is for: `ottawa.bibliocommons.com`, and any other the sign-in really happens on (`login.bibliocommons.com`). Exact hosts, no wildcards: a lookalike can't match. |
| `username`, `password`                          | **Encrypted**, each.                                                                                                                                                          |
| `notes`                                         | Yours, encrypted (security questions, which card number). Never to the model.                                                                                                 |
| `ask`                                           | When using it asks you first: `first` (the first time on each site; the default), `always`, `never`.                                                                          |
| `createdAt`, `updatedAt`, `usedAt`, `deletedAt` | When. Deleting marks it; it is gone from use and from the model, and Restore brings it back.                                                                                  |
| `history`                                       | The username and password before each change (encrypted), with when, so a change can be undone ([Undo](#undo)).                                                               |

## How a sign-in goes

A new Browser tool, `browser__sign_in`:

| Tool               | Effect | Arguments | Returns                                                                                                      |
| ------------------ | ------ | --------- | ------------------------------------------------------------------------------------------------------------ |
| `browser__sign_in` | write  | `login`   | "Signed in to ottawa.bibliocommons.com with Library", and the page after, as `click` returns it. Or why not. |

1. The model, at a sign-in form, calls `browser__sign_in` with `login: "Library"`. The logins for the tab's site are in the Browser's instructions for the reply ("Saved logins for this site: Library"), so it knows one exists; a `login__list` tool isn't needed.
2. **The site is checked by code**: the tab's host must be one of the login's `sites`, exactly. Otherwise it fails ("Library is not for this site: lib-ottawa.example"), whatever the page or the model says. This is what makes a phishing page useless: the model can be talked into anything, but it can't type the password, and the code won't type it there.
3. **It asks you** ([Tools → Asking before acting](tools.md#asking-before-acting)) when `ask` says so: "Sign in to ottawa.bibliocommons.com with your login Library".
4. **The Browser fills the form**: the password field (`input[type=password]`), and the username field (`autocomplete="username"` or `email`, else the text field before the password), then submits. For a sign-in on two pages (the username, then the password), it fills what is there, submits, and fills the next, at most two pages.
5. **What comes back is checked**: the result and the snapshot after go through the secrets filter ([below](#never-to-the-model)) before the model sees them.

A two-factor code, a CAPTCHA or a passkey still ends in `browser__handoff`: Jarvis never holds a second factor ([Not doing](#not-doing)).

### What the Browser gets from the host

`host.logins`, added to [the host](modules.md#the-host):

| `host.logins.`  | What                                                                                                                                          |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `forSite(host)` | The logins for that host: `id` and `name` only.                                                                                               |
| `use(id, host)` | `{ username, password }`, **only when `host` is one of its `sites`**; marks it used. Throws otherwise. For the module's code, never a result. |

The Browser is in-process code that Jarvis trusts, as it trusts it with your signed-in profile. The check on `host` is in the host, not the module, so a module can't skip it.

### Never to the model

- **No tool returns a username or password**, and none takes one: the model can't read them, and can't save one either (a password said in a conversation is in its transcript: the model points you to the Logins screen instead).
- **A filter on every tool result**: before a result reaches the model, any login's username or password in it (a site that shows "Signed in as …" uses the username) is replaced by `[login Library]`. A filter on the log does the same.
- **The Browser panel** shows the form as the page shows it: the password as dots.
- **Debug** shows the requests to the model, which never had them.

## The Logins screen

**System → Logins**: the logins (name, sites, last used), a search, **Add**, and for each: edit (the password field with 👁 to show it, and **Generate** for a new one), **Delete** (marks it), the deleted ones with **Restore**, and each login's history with **Restore** for an earlier password.

## Undo

As [Memory](memory.md) does: nothing is deleted for real. Delete marks the login; each change keeps the old username and password in its `history`, encrypted, never trimmed. A wrong edit or delete is one Restore. With [Vault DB](vault-db.md) this becomes its general undo.

## How safe this is, honestly

- **Safe from the model**: it never has a password, so no page, email or prompt injection can get one out of it, and a login is typed only on its own sites.
- **Safe from a stolen `db.json`** on its own: the values are encrypted with a key that is in a separate file.
- **Not safe from someone with the whole data folder**, or a backup zip: the key file is in both ([Backup → Secrets](backup.md)). Keep backups as protected as the machine. A **master passphrase** typed when Jarvis starts would close this, at the price of Jarvis not restarting on its own ([Later](#later)).
- **Not safe from code running as you on this machine**, which can read the data folder. The same holds for any password manager that is unlocked.

## Not doing

- **Two-factor secrets** (TOTP seeds): Jarvis could then sign in entirely alone, and anyone with the store would have both factors. 2FA stays a handoff to you.
- **Passkeys**: tied to a device and a person's presence; a handoff.
- **Filling any site the model picks**: a login only ever goes to its `sites`.

## Code

```
apps/server/src/secrets/        encryption (shared with accounts) and the filter on results and the log
apps/server/src/logins/         Logins: the store, use() with the site check, the history
apps/server/src/models/login.ts the model
apps/server/src/routes/login.ts
modules/browser/src/provider.ts browser__sign_in, the instructions' saved logins
```

### Routes (area `system`, domain `login`, on the `authed` router)

| Route                                         | What                                                                                           |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `GET /system/login`                           | The logins without their values (name, sites, used, deleted).                                  |
| `GET /system/login/:id`                       | One, with its username, password and notes: for the edit form only.                            |
| `POST /system/login`, `PUT /system/login/:id` | Add, change (the old values to `history`).                                                     |
| `DELETE /system/login/:id`                    | Marks it deleted. `POST /system/login/:id/restore`: back, or `{ version }` for an earlier one. |

Errors: `api.login.notFound`, `.duplicateName`, `.badSite`.

## Building it

1. `secrets/`: built with [Connected accounts](accounts.md) (the encryption); the filter here.
2. Logins in `JsonDB`, the model and routes, `host.logins`.
3. The Logins screen.
4. `browser__sign_in`, its asking, the instructions; tried on a real site.

## Later

- **Mail and Calendar passwords from Logins** (`"auth": { "login": "work-mail" }`) instead of `.env`, so they are kept and changed on a screen.
- **Saving a login when you sign in yourself** in Jarvis's browser ("Save this login?").
- **Import** from a browser's or password manager's CSV export.
- **Another password manager behind it** (Bitwarden's or KeePassXC's command line), the store being one interface.
- **A master passphrase**, asked when Jarvis starts.
