# Sign in with Google: the OAuth sign-in the Vault keeps

> **Status: built (2026-12-03), folded into the [Vault](vault.md).** This was Connected accounts: a host piece that kept Google accounts (`accounts.account` in `db.json`), with its own Accounts page, routes and `host.accounts`. The owner found that Gmail and Google Calendar both take an app password (Calendar on Google's older CalDAV address), so accounts are now added in the [Vault](vault.md) from an email address, and this sign-in is **one way a Vault account signs in**: for when Google refuses app passwords (some Google Workspace accounts, or the day it stops taking them). Its refresh token is the account's `signIn`, encrypted with the vault key and under its lock; the accounts connected before were moved into the Vault on the first start. The Accounts page, its routes (`/system/account/…`), `host.accounts` and the modules' `need` are gone. Tested against a fake Google token endpoint; not yet tried with a real Google client.

**Sign in with Google** is offered on the Vault's account form only when `accounts.google` is set up ([Setting up Google](#setting-up-google-once-per-install)). You allow Jarvis on Google's own page, and Jarvis keeps the permission (a refresh token) without ever seeing your password. The access token (an hour long) is kept in memory only, fetched again a minute before it expires, one fetch at a time per account; neither is logged, shown or given to the model ([Vault → Never to the model](vault.md#never-to-the-model)).

## Why OAuth at all

- **A password is enough for most**: an app password for Gmail, iCloud and Fastmail, your own server's password. The Vault keeps them.
- **Some accounts refuse passwords**: Google Workspace accounts whose admin turned app passwords off, and Microsoft's mail (Outlook.com, Microsoft 365; [Later](#later)). For them, OAuth is the only way in.
- **One sign-in serves both modules**: the account is asked for mail and calendar together and lends both an access token (`host.vault.token(id, scope)`, each module only for the scope it declares: [Vault → What the Browser and the modules get](vault.md#what-the-browser-and-the-modules-get)).

## The flow

The "installed app" flow with a **loopback redirect** and PKCE, as Google describes for desktop apps:

1. **Sign in with Google** on the Vault's account form, for a new account or one there. Jarvis asks for the scopes of what the account is ticked for (`https://mail.google.com/` for Mail, `https://www.googleapis.com/auth/calendar` for Calendar) and `openid email`.
2. Jarvis **listens on `http://127.0.0.1:<random port>/`**, a small listener of its own made for this one sign-in, not Jarvis's HTTPS port (Google's loopback redirect is plain `http` on `127.0.0.1`; Jarvis's own port may be HTTPS with a self-signed certificate). It takes one request, with the `state` it made, and closes; or closes after 10 minutes. One sign-in at a time.
3. Jarvis builds Google's consent address (`access_type=offline`, `prompt=consent` so a refresh token always comes back, the PKCE challenge, `state`, `login_hint` when reconnecting) and **opens it for you** ([below](#where-the-sign-in-page-opens)). A second Connect cancels the sign-in waiting and starts another.
4. You sign in and press **Allow**. Google sends the browser to `http://127.0.0.1:<port>/?code=…&state=…`. Jarvis's browser runs on the same machine, so that is Jarvis's listener. It answers with a small "Connected, you can close this" page.
5. Jarvis swaps the code for the tokens, reads the address from the ID token (only a verified one; its signature isn't checked, as it comes straight from Google's token endpoint over TLS), keeps the scopes Google granted (you may untick some), and keeps the refresh token as the account's sign-in in the Vault: the account it was started for, else the one with that address (its version before kept in its history), else a new account with Google's servers (Gmail's IMAP and SMTP, and the CalDAV address that takes a token). It tells the screens (a `vault` event) and closes the window it opened.

Signing in again for an account already there replaces its token and scopes: that is how Calendar is added after Mail.

## Where the sign-in page opens

Three ways, the first that applies:

1. **Jarvis's browser**, when the 🧭 Browser module is on and there is a screen: its **Sign in window** ([Browser](browser.md)), Chromium with nothing driving it, so Google doesn't refuse it as automated. Jarvis never reads or touches the page: it only waits for the redirect at step 4.
2. **A new tab in the browser you are in**, when the Browser module is off or there is no screen: the answer carries the address and the screen opens it. This works when that browser is on Jarvis's machine (step 4's `127.0.0.1` is then Jarvis).
3. **From another device** (your phone, Jarvis on another machine): you open the address there and press Allow; the page Google then goes to won't load (`127.0.0.1` is your phone). **Copy its address into the box on the Vault screen**, and Jarvis reads the code from it (the `state` must match). The same trick rclone and others use.

### The seam: a module opening a page for you

The host gains one optional thing a module may offer, so the host doesn't import the browser:

```ts
// what create returns, beside provider and stop: null when it can't (no screen, Chromium still downloading)
return { provider, signInPage: async (url) => (browser.canShow() ? browser.signIn({ url }) : null) };
```

It resolves to a `SignInWindow` (`close()`), closed once the sign-in ends; `signIn` closes only the window it opened. The host uses the first running module that offers it, in step 1; null or a failure, and the answer has `opened: false`. The Browser's `signIn` gains a start address: the Sign in window opens **with Jarvis's own profile**, on Google's page. Where that profile is already signed in to Google, there is nothing to type: you pick the account and press Allow (the owner's choice, 2026-12-03). As with any Sign in, Jarvis's driven browser is closed while the window is open, and its tools wait until you close it (or the sign-in ends and closes it). A Sign in window already open is handed the page (Chromium started again on the same profile passes it on).

## Setting up Google, once per install

Jarvis can't ship one Google client for everyone: full Gmail access is a **restricted** scope, which needs Google's paid security review for a public app. Each install has its own client, which only you use. The steps:

1. In the Google Cloud console, a project (any name), and in it **enable the CalDAV API** (Google's switch for its CalDAV server). No Gmail API: Mail uses IMAP and SMTP, which need only the `https://mail.google.com/` scope on the consent screen (added by its address).
2. **OAuth consent screen**: External, your address as a test user, the scopes above.
3. **Publish it** ("In production"). Left in Testing, Google expires the refresh token after **7 days**. Unverified and in production, Google shows "Google hasn't verified this app" once at sign-in (Advanced → Go to …), and allows up to 100 users: you.
4. **Credentials → OAuth client ID → Desktop app.** Its ID and secret go in `.env` (`JARVIS_GOOGLE_CLIENT_ID`, `JARVIS_GOOGLE_CLIENT_SECRET`), and the config file refers to them ([Settings](#settings)); restart Jarvis, which reads `.env` when it starts. A change to `accounts` in the config file itself applies on save.

A desktop client's secret isn't really secret (Google says so; PKCE is what protects the flow), but it stays in `.env` with the other secrets.

## Settings

```jsonc
"accounts": {
    "google": {                                   // leave out: no Sign in with Google
        "clientId": "${JARVIS_GOOGLE_CLIENT_ID}",
        "clientSecret": "${JARVIS_GOOGLE_CLIENT_SECRET}"
    }
}
```

## When Google says no

- **The refresh token is refused** (`invalid_grant`: you removed Jarvis's access in your Google account, changed your password, it went unused for 6 months, or the app was left in Testing): the account is marked, **one notification** says to sign in with Google again, the Vault screen shows it, and the modules' tools fail saying so (a `VaultFailure` with reason `reconnect`).
- **Google unreachable**: the call fails as a network failure; the account is fine.

Deleting the account in the Vault only marks it (Restore brings it back); Jarvis doesn't revoke its token at Google. Remove Jarvis in your Google account to do that.

## Code

```
apps/server/src/accounts/
  google.ts         the addresses, scopes, and the code, refresh and revoke exchanges
  oauth.ts          a sign-in: PKCE, state, the loopback listener, the pasted address
  index.ts          re-exports both
apps/server/src/vault/index.ts      the refresh token as an account's sign-in; the access tokens in memory; invalid_grant
apps/server/src/models/vault.ts     startGoogle, finishGoogle, cancelGoogle
```

The routes are the Vault's: `POST /system/vault/account/google` and `POST`, `DELETE /system/vault/account/google/:signIn` ([Vault → Routes](vault.md#routes-area-system-domain-vault-on-the-authed-router)). Errors: `api.vault.googleNotSetUp`, `.googleSignInExpired` (also a sign-in already finished or cancelled), `.googleStateMismatch`, `.googleBadAddress` (a pasted address with no code), `.googleRefused` (you pressed Cancel at Google), `.googleExchangeFailed`.

The loopback listener is not a route: it answers only its one path and `state`, on `127.0.0.1`, and only while a sign-in waits.

## Later

- **Tried for real** with a Google account and the client from the steps above. Needs the owner.
- **Microsoft** (Outlook.com, Microsoft 365): the same flow with its addresses and scopes (`IMAP.AccessAsUser.All`, `SMTP.Send`, `offline_access`); for its mail only, since it has no CalDAV.
- **Signing in from the phone through the Browser panel**: the panel shows the browser Jarvis drives, not the Sign in window, so this would need the driven browser with `webdriver` off, and Google may still refuse it. The pasted address does the job meanwhile.
