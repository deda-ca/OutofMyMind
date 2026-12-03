# Connected accounts: signing Jarvis in to Google (and others) with OAuth

> **Being folded into the [Vault](vault.md) (design, 2026-12-03).** The owner tried Gmail and Google Calendar with an app password, which both took (Calendar on Google's older CalDAV address), and wants no client ID to make and no config to edit. So accounts are added in the Vault from an email address, with app passwords; this Google sign-in stays as one way an account signs in, for when Google refuses app passwords. Its refresh tokens move into the Vault's accounts, its Accounts page and routes go, and `host.accounts` becomes `host.vault.token` ([Vault → Signing in with Google](vault.md#signing-in-with-google)). What follows is the piece as built.

> **Status: built (2026-12-03), not yet tried with a real Google account.** The host piece the 📧 [Mail](mail.md) and 📅 [Calendar](calendar.md) modules sign in with when a password won't do. Built: steps 1–5 of [Building it](#building-it), tested against a fake Google token endpoint (the code exchange with PKCE, a refresh, `invalid_grant`, the state, the pasted address, revoking) and the Browser's Sign in window with a stand-in process. Not tried: Google itself (step 6, which needs the owner's Google client).

"Connect my Google account" once, and Jarvis can read and send its mail and read and change its calendars. You allow it on Google's own page, opened in Jarvis's browser, and Jarvis keeps the permission (a refresh token) without ever seeing your password.

## Why the host, and why OAuth

- **Mail and calendar are generic**: IMAP and SMTP for mail, CalDAV for calendars, with any provider. What differs between providers is only **how Jarvis signs in**.
- **A password is enough for most**: an app password for Gmail's IMAP and SMTP, iCloud, Fastmail, your own server. That needs nothing here: the password is in `.env` and the module's settings refer to it (`${JARVIS_MAIL_WORK}`), like any secret ([Configuration](config.md)).
- **Google Calendar needs OAuth.** Its CalDAV server takes no password, app password or not. So does Microsoft's mail (Outlook.com, Microsoft 365), which turned password sign-in off.
- **One Google sign-in serves both modules.** Done in each module, you would sign in to Google twice and keep two tokens. Done once in the host, a connected account is asked for mail and calendar together and lends both modules an access token.
- **Modules can't call each other** (they import only `@jarvis/module`), so opening the sign-in page in Jarvis's browser has to go through the host too.

v1 used passwords only and left Google for later ([v1 docs/email.md](../../jarvis/docs/email.md), "Several inboxes: on hold"): the owner forwarded all mail into one inbox. Now there are several accounts, and Google Calendar must be read and written.

## What a connected account is

A Google account Jarvis has been allowed into, kept in `db.json`:

| Field                   | What                                                                                                                                                                                                                                                                                   |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                    | A slug made from the address (`charbel-gmail-com`); the modules' settings name it.                                                                                                                                                                                                     |
| `provider`              | `google`. The only one in this version.                                                                                                                                                                                                                                                |
| `email`                 | The account's address, from the sign-in (the `openid email` scopes), so the screen and the modules know which account it is.                                                                                                                                                           |
| `scopes`                | What Google granted: `mail`, `calendar`.                                                                                                                                                                                                                                               |
| `refreshToken`          | **Encrypted** (AES-256-GCM, bound to the account's `id`, with a key derived from the key encryption secret ([Authentication](auth.md)) for `accounts`: `SecretBox`, `apps/server/src/secrets/secrets.ts`, which the password manager ([Vault](vault.md)) reuses with its own purpose). |
| `connectedAt`, `usedAt` | When it was connected, and last lent a token (written at most once an hour, so the file isn't rewritten on every use).                                                                                                                                                                 |
| `error`                 | `invalidGrant` when Google refused the refresh token: the account needs connecting again.                                                                                                                                                                                              |

The **access token** (an hour long) is never stored: it is kept in memory, fetched again a minute before it expires, one fetch at a time per account. Neither token is ever logged, shown, or given to the model.

## The flow

The "installed app" flow with a **loopback redirect** and PKCE, as Google describes for desktop apps:

1. **Connect** on the Accounts screen (or "connect my Google account" to Jarvis: a tool that only starts this and says where to look; not built yet). Jarvis asks for the scopes of the modules that are on (their `need`: `https://mail.google.com/` for Mail, `https://www.googleapis.com/auth/calendar` for Calendar), those the account has when it is connected again, and `openid email`. With no such module on, it asks only `openid email`: the account is connected, allowed nothing, and connected again once Mail or Calendar is on.
2. Jarvis **listens on `http://127.0.0.1:<random port>/`**, a small listener of its own made for this one sign-in, not Jarvis's HTTPS port (Google's loopback redirect is plain `http` on `127.0.0.1`; Jarvis's own port may be HTTPS with a self-signed certificate). It takes one request, with the `state` it made, and closes; or closes after 10 minutes. One sign-in at a time.
3. Jarvis builds Google's consent address (`access_type=offline`, `prompt=consent` so a refresh token always comes back, the PKCE challenge, `state`, `login_hint` when reconnecting) and **opens it for you** ([below](#where-the-sign-in-page-opens)). A second Connect cancels the sign-in waiting and starts another.
4. You sign in and press **Allow**. Google sends the browser to `http://127.0.0.1:<port>/?code=…&state=…`. Jarvis's browser runs on the same machine, so that is Jarvis's listener. It answers with a small "Connected, you can close this" page.
5. Jarvis swaps the code for the tokens, reads the address from the ID token (only a verified one; its signature isn't checked, as it comes straight from Google's token endpoint over TLS), keeps the scopes Google granted (you may untick some), encrypts and saves the refresh token, tells the screens (an `account` event) and closes the window it opened.

Connecting an account already there (the same address) replaces its token and scopes: that is how a scope is added when Calendar is turned on after Mail.

## Where the sign-in page opens

Three ways, the first that applies:

1. **Jarvis's browser**, when the 🧭 Browser module is on and there is a screen: its **Sign in window** ([Browser](browser.md)), Chromium with nothing driving it, so Google doesn't refuse it as automated. Jarvis never reads or touches the page: it only waits for the redirect at step 4.
2. **A new tab in the browser you are in**, when the Browser module is off or there is no screen: the Connect answer carries the address and the screen opens it. This works when that browser is on Jarvis's machine (step 4's `127.0.0.1` is then Jarvis).
3. **From another device** (your phone, Jarvis on another machine): you open the address there and press Allow; the page Google then goes to won't load (`127.0.0.1` is your phone). **Copy its address into the box on the Accounts screen**, and Jarvis reads the code from it (the `state` must match). The same trick rclone and others use.

### The seam: a module opening a page for you

The host gains one optional thing a module may offer, so the host doesn't import the browser:

```ts
// what create returns, beside provider and stop: null when it can't (no screen, Chromium still downloading)
return { provider, signInPage: async (url) => (browser.canShow() ? browser.signIn({ url }) : null) };
```

It resolves to a `SignInWindow` (`close()`), closed once the sign-in ends; `signIn` closes only the window it opened. The host uses the first running module that offers it, in step 1; null or a failure, and the Connect answer has `opened: false`. The Browser's `signIn` gains a start address: the Sign in window opens **with Jarvis's own profile**, on Google's page. Where that profile is already signed in to Google, there is nothing to type: you pick the account and press Allow (the owner's choice, 2026-12-03). As with any Sign in, Jarvis's driven browser is closed while the window is open, and its tools wait until you close it (or the sign-in ends and closes it). A Sign in window already open is handed the page (Chromium started again on the same profile passes it on).

## Setting up Google, once per install

Jarvis can't ship one Google client for everyone: full Gmail access is a **restricted** scope, which needs Google's paid security review for a public app. Each install has its own client, which only you use. The steps, shown on the Accounts screen when `accounts.google` is missing:

1. In the Google Cloud console, a project (any name), and in it **enable the CalDAV API** (Google's switch for its CalDAV server). No Gmail API: Mail uses IMAP and SMTP, which need only the `https://mail.google.com/` scope on the consent screen (added by its address).
2. **OAuth consent screen**: External, your address as a test user, the scopes above.
3. **Publish it** ("In production"). Left in Testing, Google expires the refresh token after **7 days**. Unverified and in production, Google shows "Google hasn't verified this app" once at sign-in (Advanced → Go to …), and allows up to 100 users: you.
4. **Credentials → OAuth client ID → Desktop app.** Its ID and secret go in `.env` (`JARVIS_GOOGLE_CLIENT_ID`, `JARVIS_GOOGLE_CLIENT_SECRET`), and the config file refers to them ([Settings](#settings)); restart Jarvis, which reads `.env` when it starts. A change to `accounts` in the config file itself applies on save.

A desktop client's secret isn't really secret (Google says so; PKCE is what protects the flow), but it stays in `.env` with the other secrets.

## Settings

```jsonc
"accounts": {
    "google": {                                   // leave out: no Google accounts
        "clientId": "${JARVIS_GOOGLE_CLIENT_ID}",
        "clientSecret": "${JARVIS_GOOGLE_CLIENT_SECRET}"
    }
}
```

The connected accounts themselves are data, not settings: they are made by connecting, not written in the file. The modules name them (`"auth": { "account": "charbel-gmail-com" }`).

## What a module sees

`host.accounts`, added to [the host](modules.md#the-host):

| `host.accounts.`   | What                                                                                                                                                                                                                                                                                               |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get(id)`          | The account's `id`, `provider`, `email`, `scopes` and `needsReconnect`; `null` when there is none.                                                                                                                                                                                                 |
| `token(id, scope)` | An access token for that scope. Throws an `AccountFailure` (a `ToolFailure`; `reason` one of `notFound`, `scope`, `reconnect`, `notSetUp`, `unreachable`) with words the model can pass on: no such account, not allowed that scope ("connect it again with Calendar on"), needs connecting again. |
| `need`             | On the definition, not the host: the scopes the module asks for (`need: ['mail']`), so Connect asks for those of the modules that are on.                                                                                                                                                          |

The modules use the token as IMAP and SMTP's `XOAUTH2` and as CalDAV's `Authorization: Bearer`. On a `401`, a module asks for a fresh one once (`token(id, scope, { fresh: true })`) before failing.

## When Google says no

- **The refresh token is refused** (`invalid_grant`: you removed Jarvis's access in your Google account, changed your password, it went unused for 6 months, or the app was left in Testing): the account gets its `error`, **one notification** says to connect it again, the Accounts screen and the modules' cards show it, and their tools fail saying so.
- **Google unreachable**: the call fails as a network failure; the account is fine.

## The Accounts screen

**System → Accounts**: each connected account (address, what it allows, which modules use it (those that asked for it since Jarvis started), last used, any error) with **Connect again** and **Disconnect**; **Connect a Google account**, which opens the sign-in and, while it waits, shows the box for an address from another device. Without `accounts.google`, the setup steps instead.

**Disconnect** asks first, then revokes the token at Google (`https://oauth2.googleapis.com/revoke`) and deletes the account. It can't be undone, only connected again; the modules that named it fail until then. When Google can't be reached, the account is deleted all the same and the screen says to remove Jarvis in the Google account (`revoked: false`).

## Code

```
apps/module/src/account.ts          ModuleAccounts, AccountFailure, AccountScope, SignInWindow: what a module sees
apps/server/src/secrets/secrets.ts  SecretBox: AES-256-GCM with a key derived for one purpose (`accounts`)
apps/server/src/accounts/
  google.ts         the addresses, scopes, and the code, refresh and revoke exchanges
  oauth.ts          a sign-in: PKCE, state, the loopback listener, the pasted address
  index.ts          Accounts: the tokens in memory, encryption, notifying, what the host lends
apps/server/src/models/account.ts   the model: list, connect, finish, cancel, disconnect; reads `accounts` again on save
apps/server/src/types/account.ts    the record and the routes' schemas
apps/server/src/router.ts           the routes (`this.account.*`)
apps/client/src/pages/system/AccountsPage.vue
```

### Routes (area `system`, domain `account`, on the `authed` router)

| Route                                    | What                                                                                                                                        |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /system/account`                    | The accounts, whether each provider is set up, the scopes Connect asks for, and the sign-in waiting.                                        |
| `POST /system/account/connect`           | `{ provider, account? }`: starts a sign-in (`account`: connects that one again); `{ signIn, url, opened }` (`opened`: in Jarvis's browser). |
| `POST /system/account/connect/:signIn`   | `{ address }`: finishes one with the address pasted from another device.                                                                    |
| `DELETE /system/account/connect/:signIn` | Cancels a sign-in.                                                                                                                          |
| `DELETE /system/account/:id`             | Disconnects; `{ success, revoked }`.                                                                                                        |

Errors: `api.account.notSetUp`, `.notFound`, `.signInExpired` (also a sign-in already finished or cancelled), `.stateMismatch`, `.badAddress` (a pasted address with no code), `.refused` (you pressed Cancel at Google), `.exchangeFailed`.

The loopback listener is not a route: it answers only its one path and `state`, on `127.0.0.1`, and only while a sign-in waits.

## Backup and undo

The refresh tokens are in `db.json`, encrypted; a backup holds the key encryption secret beside it, so a restored install keeps its accounts. Nothing here changes your data at Google; disconnecting is the one thing that can't be undone, and it asks.

## Building it

1. `accounts.google` in the config; `accounts.account` in `JsonDB` with its queries; the encryption.
2. `oauth.ts` and `google.ts`, tested against a fake Google (the code exchange, a refresh, `invalid_grant`).
3. The model and routes; `host.accounts`; `need` on the definition.
4. The Browser's `signIn({ url })` and `signInPage`.
5. The Accounts screen, with the pasted-address box.
6. Tried for real with a Google account and the client from the steps above. **Not done yet: needs the owner.**

## Later

- **Microsoft** (Outlook.com, Microsoft 365): the same flow with its addresses and scopes (`IMAP.AccessAsUser.All`, `SMTP.Send`, `offline_access`); for its mail only, since it has no CalDAV (its calendar would be a Graph backend in [Calendar](calendar.md)).
- **Connecting from the phone through the Browser panel**: the panel shows the browser Jarvis drives, not the Sign in window, so this would need the driven browser with `webdriver` off, and Google may still refuse it. The pasted address does the job meanwhile.
- **Other tokens modules may want** (a GitHub or Spotify sign-in): another file beside `google.ts`, the same host calls.
