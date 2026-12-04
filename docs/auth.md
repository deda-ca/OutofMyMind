# Authentication

Jarvis has **one user, who is also the admin**. There are no roles, permissions, tenants or registration: signed in means allowed to do everything.

- **Source:** `apps/server/src/models/auth*.ts`, `apps/server/src/db/` ([Database](database.md)), `apps/server/src/router.ts`
- **Client:** `apps/api/src/api.ts` (the `auth` group, token handling), `apps/client/src/auth.ts`, `pages/auth/SignInPage.vue`

## What is stored where

| What                         | Where                                                                  | Lifetime                                       |
| ---------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------- |
| The user's email and name    | `config.jsonc` (`auth.user`)                                           | Applied to the user at every start             |
| The user's password          | `db.ledger`: a salted PBKDF2 hash, never the password                  | Until changed                                  |
| The signing key              | `db.ledger`: RSA key pair, private key encrypted                       | Until rotation exists: forever                 |
| The key's encryption secret  | `.key-encryption.key` (a separate file)                                | Forever. **Back it up.**                       |
| Sessions                     | `db.ledger` (the hash of the session id, never the id), and memory     | Until sign-out or expiry; a restart keeps them |
| When a session was last used | Memory only (writing it would rewrite the file on every token refresh) | Until restart                                  |
| Failed-sign-in counts        | Memory only, by address and for all addresses together                 | `lockTimeout`                                  |

Everything is under the data folder (`dataDir`, `.data/` in development), and everything in it is read from paths relative to the config file. The database, the key file and the password file are mode `600`.

A restart does **not** sign anyone out: the sessions are loaded back from `db.ledger` (the expired ones are dropped), and the access tokens still verify because the key survived. Everything that could be used to sign in is out of reach of a stolen `db.ledger` alone: it holds only the SHA-256 of each session id, and the cookie also needs the signing secret in `.key-encryption.key`, a separate file, to be accepted.

## The user

On start, `AuthModel.ensureUser()`:

1. **No user yet, and `auth.user.email` set:** creates one with a random 24-character password. The email and password are written to `<dataDir>/system/secrets/.admin-password` (mode `600`) **before** the user is saved, so the password is never lost. The log says where it is.
2. **No user and no email:** logs a warning; nobody can sign in. Set the email and restart.
3. **A user exists:** the email and names in the config are applied to it, so the config is where they change. The password is only ever changed through the API.

Sign in with the generated password, change it on the Account page, then delete `.admin-password`.

## Sign-in, sessions and tokens

```mermaid
sequenceDiagram
    participant C as Client
    participant S as Server
    C->>S: POST /auth/sign-in {email, password}
    S-->>C: Set-Cookie JARVIS_SID (HttpOnly) + profile
    C->>S: GET /auth/refresh (cookie)
    S-->>C: access token (JWT, 10 min)
    C->>S: GET /system/info (Authorization: Bearer jwt)
    S-->>C: 200
```

- **Sign-in** checks the password in constant time and always hashes, so a wrong email takes as long as a wrong password, and both get `401 api.auth.invalidCredentials`. Each address is also limited to 30 sign-in requests per 15 minutes (`rateLimit.auth`). See [The lock](#the-lock) for what too many wrong passwords do.
- **Session id** (the cookie): a random value and an expiry, signed with HMAC-SHA256 (a secret derived from the key encryption secret), so a forged or expired id is refused before any lookup. The server keeps only its SHA-256, so neither the file nor a memory dump can be replayed.
- **At most 20 sessions** (`MAX_SESSIONS`): signing in past that ends the oldest, so the file can't grow.
- **Cookie:** `JARVIS_SID`, `HttpOnly`, `SameSite=Strict`, `Secure` when the browser sees HTTPS (the server's own TLS, or a proxy in front), path `/api/v1/auth/` so it is only sent to the auth routes. With `rememberMe` it lasts until the session expires (`refreshTokenExpiresIn`, 30 days, not extended); without, until the browser closes.
- **Access token:** an RS256 JWT (`typ: access`) signed by the newest key, valid for `accessTokenExpiresIn` (10 min). Claims: `sub` (the user), `sid` (the session), `jti`, `iss`, `iat`, `exp`. The client keeps it in memory, renews it a minute before it expires, and sends it as `Authorization: Bearer <jwt>`.
- **A used session from another user agent is ended**: a stolen cookie rarely comes with the same one.
- **Sign-out** deletes the session. The token it issued is refused at once too, because `authenticate` also checks that the token's session still exists (a token otherwise lives its ten minutes).

### The lock

Jarvis is reachable from the internet, so the lock is on **the address that guessed**, not on the one user: anyone could otherwise keep the owner from signing in by sending a few wrong passwords now and then.

- **Per address:** `auth.password.maxTries` (5) wrong passwords from one address within `lockTimeout` (15 min) lock that address for `lockTimeout`: `429 api.auth.accountLocked`. Other addresses still sign in. A locked address's sign-in isn't checked at all, so guessing can't continue there. A sign-in that succeeds clears its address's count. An IPv6 address is counted by its /56, as the rate limiter does, since one machine often has many.
- **Backstop, for all addresses together:** `auth.password.maxTriesAll` (50) wrong passwords from any addresses within `lockTimeout` lock sign-in for **every** address, for `lockTimeout`. Guessing spread over many addresses is still limited to `maxTriesAll` tries per `lockTimeout`, at the cost of the owner waiting it out too during such an attack. It also bounds the memory the counts take.
- **Signed-in sessions are never affected:** a locked sign-in doesn't end a session, and the cookie's refresh and every token keep working.
- A wrong current password on `PUT /auth/password` counts as a wrong password from the caller's address, toward both.
- Each lock is logged at `warn` with the address. The counts are in memory: a restart clears them.
- **The address** is `request.ip`: with `trustProxy` (`1` behind one proxy) the visitor's address that the proxy appends to `X-Forwarded-For`, otherwise the socket's peer. With `trustProxy` off behind a proxy, every visitor would be the proxy, one address for the whole internet; set higher than the proxies there are, anyone could claim any address. The rate limiter goes by the same address. Tested both ways in `apps/server/tests/auth.test.ts`.

### Link tokens

A `<video src>` or `<audio src>` can't send `Authorization`, and the browser asks for the file in many pieces as it plays, so a fetch with the header can't stand in. For those, an authed route hands out a **link token** for one thing, and the URL carries it (`?token=`):

- An RS256 JWT of its own type, **`typ: link`**, with a **`res`** claim naming the one resource (`workspace:clips/talk.mp4`), for the caller's `sub` and `sid`, lasting **6 hours** (`LINK_TOKEN_TTL`: a film with a pause or two). `AuthModel.linkToken` makes it; `AuthModel.checkLink(token, resource)` checks it as `authenticate` checks an access token (same key, issuer and live-session checks, `verify`), plus `typ` and `res`.
- A link token is never taken as an access token, nor an access token as a link token, and it opens nothing but its resource. Signing out ends it at once, like an access token.
- The URL is logged nowhere: the error log writes `token=…` in its place.
- Used by the Workspace screen's audio and video ([Workspace → Audio and video](workspace.md#audio-and-video)): `GET /assistant/workspace/media-link` (authed) answers the token, `GET /assistant/workspace/media` (public, checks the token itself) sends the file.

### Device tokens

A phone (and later a satellite) can't sign in as you, so it is **paired** once and gets a token of its own ([Devices](devices.md)):

- **Pairing**: AI → Devices makes a six-digit code (10 minutes, once, 5 tries); the phone exchanges it on the public `POST /ai/device/pair` (rate limited by `rateLimit.pair`, apart from sign-in) for a **device token**: 32 random bytes, sent that once, kept by Jarvis only as its SHA-256, as sessions are.
- **What it opens: the listen socket, and nothing else.** On `/assistant/listen` it comes as `device.<token>` in the protocol list, checked against every device's hash in constant time, and the session knows its device. Anywhere else it is refused: on another socket a `401`, and as a bearer token it isn't a JWT, so `authenticate` refuses it like any bad token. Through that socket it can ask Jarvis anything by voice (part 2), which is why a press counts as the owner only until the owner's voice is trained on it.
- **It lasts until Remove** on AI → Devices, which ends it at once and closes its socket. It doesn't expire and isn't tied to a session: signing out or changing the password leaves it.

## Routes

Under `/api/v1`:

| Route                             | Auth                 | Action                                                                                                                                            |
| --------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /health`                     | none                 | `{ status }`; the versions, the deployed commit and the start time only to the machine itself or a signed-in caller: see [Health](#health).       |
| `POST /auth/sign-in`              | none, rate limited   | `{ email, password, rememberMe? }`: sets the cookie, returns the profile.                                                                         |
| `DELETE /auth/sign-out`           | none                 | Ends the session, clears the cookie.                                                                                                              |
| `GET /auth/profile`               | cookie               | The signed-in user. `401 api.auth.notSignedIn` without a session.                                                                                 |
| `GET /auth/refresh`               | cookie, rate limited | `{ jwt }`. `401 api.auth.invalidSession` when the session is gone.                                                                                |
| `PUT /auth/password`              | bearer               | `{ currentPassword, newPassword }`. A wrong current password counts toward the lock (`403 api.auth.wrongPassword`). Ends every **other** session. |
| `GET /assistant/workspace/media`  | link token           | An audio or video file, `?path=&token=`: see [Link tokens](#link-tokens).                                                                         |
| `POST /ai/device/pair`            | none, rate limited   | A pairing code for a device token: see [Device tokens](#device-tokens).                                                                           |
| `GET /android/app.apk`, `version` | none                 | The Android app and its version ([Devices → The APK](devices.md#the-apk)); no secret in either.                                                   |
| `GET /assistant/listen` (socket)  | device token         | A paired device's listen socket: see [Device tokens](#device-tokens).                                                                             |
| everything else                   | bearer               | Needs a valid access token.                                                                                                                       |

### Health

`GET /health` is public, but tells the internet only `{ status: "ok" }`: the version and the commit would tell an attacker which bugs to try. It answers everything (`version`, `repoVersion`, `commit`, `builtAt`, `startedAt`) when either:

- **the caller is the machine itself**: `request.ip` is loopback (`127.0.0.0/8`, `::1`, or `::ffff:127.x`). Behind the proxy with `trustProxy: 1`, `request.ip` is the visitor's address taken from `X-Forwarded-For`, **not** the proxy's own (loopback) address, so a visitor through the proxy is never taken for the machine. A program on the machine that calls the server's port directly (no proxy, so no `X-Forwarded-For` needed) is. This holds only if the proxy adds the visitor's address to `X-Forwarded-For` (HAProxy: `option forwardfor`): otherwise a visitor could send `X-Forwarded-For: 127.0.0.1` themselves.
- **or it sends a valid access token** (`Authorization: Bearer <jwt>`, checked as on every authed route). A missing or refused token isn't an error here: the answer is just `{ status }`.

The client sends its token with the health check when signed in (`api.health()`), so **Restart server** still sees `startedAt` change ([Restart](restart.md)). The deploy script asks on the host, from loopback, over SSH ([Deployment](deployment.md)).

`Routes.getRouter()` registers the public routes first, then mounts one `authed` router with `authenticate` on it. **A new route goes on `authed` unless it must be public**, so it can't forget the check. `authenticate` sets `request.ctx = { userId, sessionId }`.

## The database (`db.ledger`)

Models never touch the file: they call `Database`'s queries (`db.auth.user`, `db.auth.key`, `db.auth.session`), kept in `db.ledger` in collections with no history (old password hashes and keys don't stay), each write one change. How that works and how to add data: [Database](database.md).

- `AuthKeys` loads the keys at start and creates the first one when there are none.
- `AuthSessions` loads the sessions at start into a map, answers every request from it, and writes through on change: sign-in, sign-out, a password change (the other sessions), the cap, and the hourly clean-up of expired ones.

## Not done yet

- **⚠️ Important: a second factor at sign-in** (decided 2026-12-04, for a later release). Jarvis is on the internet (`jarvis.deda.ca`, behind a proxy), and the password opens everything. A six-digit code from an authenticator app (TOTP), asked after the password, set up on the Account page from a QR code, with recovery codes. See [Jarvis for Android → Reached from the internet](android.md#reached-from-the-internet), which lists what was hardened in this release (the lock per address with its backstop, `trustProxy`, `/health`) and what is left.
- **Key rotation.** One key signs, forever. `AuthKeys` already holds a list and tokens carry the key id (`kid`), so rotation is: create a new key, keep the old ones verifying until their tokens expire, delete them after.
- **Session list and "sign out everywhere".** Only a password change ends other sessions. (The stored sessions already have the IP address and user agent for it.)
- **A set-password flow** to replace the `.admin-password` file (needs email).
