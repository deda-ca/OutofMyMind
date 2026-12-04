# Devices

> **Built (2026-12-04): parts 1 and 2 of [Jarvis for Android](android.md)'s server work.** Devices, pairing, the device token on the listen socket, the APK's routes and AI → Devices (part 1); what a device's session does with its audio, the voice turn on the server and the socket's messages for devices (part 2: [The socket, for the phone](android.md#the-socket-for-the-phone)). The `android` notification channel (part 3) is built too ([Notifications → Android phones](notifications.md#android-phones)); the `/android` page is part 4, the app part 5.

A **device** is something other than a browser that talks to Jarvis: a phone running [Jarvis for Android](android.md), and later a [satellite](hands-free.md#satellites-small-devices-around-the-house). It can't sign in as you (your access token is short-lived and opens everything), so it is **paired** once with a six-digit code and gets a **device token** of its own, good only for the listen socket.

## Using it

1. **AI → Devices → Add an Android phone** shows two QR codes side by side: the first downloads the app from Jarvis (`https://<host>/api/v1/android/app.apk`), the second is the pairing link, `jarvis://pair?host=<host>&code=<code>`, which the phone's camera opens in the app. The code is shown as text too, with its time left, and **New code** makes another.
2. The app sends the code, its name and its version; Jarvis answers with the device token, once. The page sees the new device arrive (the event stream), says so, and closes the codes.
3. The device then shows in the list: its **name**, **kind**, **online** (its listen socket open) or offline, **last seen** (when its socket last opened), its **app** version, **Rename**, and **Remove** (asks first), which ends its token at once and closes its socket.

## The device record

In the database, `ai.device` (`DeviceSchema`, `types/device.ts`; `db.ai.device.*`):

| Field          | What                                                                                                                                                                                                                                                                   |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `_id`          | Its id.                                                                                                                                                                                                                                                                |
| `kind`         | `android`; `satellite` later.                                                                                                                                                                                                                                          |
| `name`         | What the phone said when it paired ("Pixel 6"); renamed on the screen. One line, up to 60 characters.                                                                                                                                                                  |
| `tokenHash`    | The SHA-256 of its device token. The token itself is kept nowhere on the server.                                                                                                                                                                                       |
| `app`          | The app's (or firmware's) version it last said; null until it says. Set at pairing, and from the socket's `hello` (`DeviceModel.seen(id, app)`).                                                                                                                       |
| `voiceTrained` | Whether the owner's voice has been trained on its microphone; `false` until then (nothing sets it yet: [Later](#later)). While false, a phrase said on it while woken by its button counts as the owner's ([Decided](android.md#decided)); read again at each `hello`. |
| `createdAt`    | When it was paired.                                                                                                                                                                                                                                                    |
| `lastSeenAt`   | When its listen socket last opened; null until it first does. Written once per connection, never per message.                                                                                                                                                          |

**Online** is not stored: it is whether the device has a listen socket open now (`DeviceModel.connect` marks it, the socket's close unmarks it). At most 20 devices (`MAX_DEVICES`), so the file stays small.

## Pairing

- **A pairing code** (`POST /ai/device/code`, signed in): six random digits, valid **10 minutes**, good **once**, at most **5 wrong tries** (`PAIRING_CODE_TRIES`) before it is ended. One live code at a time: a new one replaces it. Kept in memory only, so a restart ends it.
- **The exchange** (`POST /ai/device/pair`, **public**: the phone isn't signed in yet): `{ code, name, app?, kind? }`. The code is compared in constant time. A wrong one counts against the live code; a used, expired or ended one is refused; every refusal is the same `401 api.device.invalidCode`, so it tells nothing about which. On success the code is used up, the device is made, and the answer is `201 { success, token, device }`, with `Cache-Control: no-store`: **the only time the token is sent**.
- **Rate limited** per address, apart from sign-in: `rateLimit.pair` (10 requests in 15 minutes by default), then `429 api.error.tooManyRequests`. With 1 in a million per guess and 5 guesses per code, guessing is not a way in.
- **The token**: 32 random bytes, base64url (43 characters, all allowed in a WebSocket protocol entry). Jarvis keeps its SHA-256, as it does a session's ([Authentication](auth.md)); the phone keeps it in the Android Keystore.

## The address

The links carry Jarvis's **public address**, from the config (`publicAddress`, `config.ts`):

- **`domain`**, a host name without scheme or path (`jarvis.deda.ca`).
- **The port** is added unless a proxy is in front (`trustProxy` set: the proxy answers on 443) or it is the scheme's own (443, 80). So behind HAProxy the host is `jarvis.deda.ca`; a server reached directly is `192.168.1.5:6080`.
- **`https`** with `tls` or a proxy, else `http`.

So the pairing link is `jarvis://pair?host=jarvis.deda.ca&code=123456` and the download `https://jarvis.deda.ca/api/v1/android/app.apk`. With the default `domain` (`localhost`), set it first: a phone can't reach `localhost`.

## The device token signs in on the listen socket, and nowhere else

- **The listen socket** (`/api/v1/assistant/listen`) takes `['jarvis', 'device.<token>']` as its protocol list ([The socket for devices](hands-free.md#the-socket-for-devices)). The router's `upgrade` hashes the token and compares it with **every** device's hash in constant time (`DeviceModel.authenticate`); none: `401`, no socket.
- **Anything else** refuses it: a `device.` entry on the dictation socket or a module's socket is a `401`; as `Authorization: Bearer` (or `bearer.<token>` on a socket) it isn't a JWT, so every authed route and socket refuses it as it would any bad token. The browser's `bearer.<jwt>` is unchanged.
- **The session knows its device**: `ListenModel.run(ws, { device })` (`ListenClient`, `models/listen.ts`), the device as it was when the socket opened; a browser's session has `{ device: null }`. A device's session is a `DeviceSession` (`models/listen-device.ts`): `button` mode, asleep at first, `hello` and `welcome`, its requests sent to the last conversation opened with the device on the message, and the reply spoken on the socket ([The socket, for the phone](android.md#the-socket-for-the-phone)).
- **Connecting** marks the device online and notes `lastSeenAt`; closing marks it offline. Both tell AI → Devices (`device` on the event stream).
- **Remove** deletes the device, so its token is refused from then on, and closes its open sockets with code `4001` (`removed`).

## The APK

The app phones install is served by Jarvis itself, so nothing comes from a store or another site:

- **The file**: `<dataDir>/system/android/jarvis.apk` (`DATA_PATHS.android`, `config.androidDir`), and beside it `jarvis.json`, `{ "version": "2.1.0", "versionCode": 2001000 }`. The release puts them there (`scripts/build-android.sh`, [Building and running](android.md#building-and-running)).
- **`GET /api/v1/android/app.apk`** (public): the file as a download (`application/vnd.android.package-archive`, `jarvis.apk`, ranges allowed); `404 api.device.noApp` until it is there.
- **`GET /api/v1/android/version`** (public): `{ available, version, versionCode }` for the app's Update; `version` and `versionCode` are null without a valid `jarvis.json`.
- Both are public because the phone isn't paired when it downloads the app; neither holds a secret.

## Routes

Under `/api/v1`. Error keys: `api.device.notFound`, `tooMany`, `invalidCode`, `invalidToken`, `noApp`.

| Method & path           | Auth                  | Does                                                                            |
| ----------------------- | --------------------- | ------------------------------------------------------------------------------- |
| `GET /ai/device`        | bearer                | `{ devices }`: every device, oldest first, with `online`; never a token or hash |
| `POST /ai/device/code`  | bearer                | `201`: `{ code, expireAt, link, appUrl }`, a new code in place of the live one  |
| `PUT /ai/device/:id`    | bearer                | `{ name }`: renames it                                                          |
| `DELETE /ai/device/:id` | bearer                | removes it: its token ends, its sockets close                                   |
| `POST /ai/device/pair`  | none, rate limited    | `{ code, name, app?, kind? }` → `201 { success, token, device }`                |
| `GET /android/app.apk`  | none                  | the APK                                                                         |
| `GET /android/version`  | none                  | `{ available, version, versionCode }`                                           |
| `GET /assistant/listen` | `device.<token>` (WS) | the listen socket, signed in as the device                                      |

## Code

| Layer      | Where                                                                                                                                                                                                                                                  |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Types      | `types/device.ts`: `DeviceSchema`, `DeviceView`, `DeviceUpdateSchema`, `DevicePairSchema`, `PairingCode`, `AndroidAppInfoSchema`, `DEVICE_TOKEN_PREFIX`                                                                                                |
| Data       | `db.ai.device.findAll / findOne / insertOne / updateName / updateSeen / deleteOne` (`database.ts`)                                                                                                                                                      |
| Model      | `models/device.ts`: `DeviceModel` (`list`, `rename`, `remove`, `pairingCode`, `pair`, `authenticate`, `connect`, `seen`, `isOnline`, `appFile`, `appInfo`); `publicAddress` in `config.ts`                                                             |
| Routes     | `router.ts`: the handlers in `this.device`; the device branch of `upgrade`                                                                                                                                                                             |
| API client | `api.device.list / code / rename / remove / pair / appInfo`; the event stream's `device` handler                                                                                                                                                       |
| Client     | `pages/ai/DevicePage.vue` (AI → Devices), `pages/ai/common/device.ts` (the time left, and the QR codes drawn by the `qrcode` package bundled with the app: never a service elsewhere)                                                                  |
| Tests      | `apps/server/tests/device.test.ts` (pairing once, ten minutes, the tries, the rate limit; the token on the listen socket and refused elsewhere; Remove; the APK), `tests/db.test.ts`, `apps/api/tests/api.test.ts`, `apps/client/tests/device.test.ts` |

## Later

- **Satellites** pair the same way, with their own setup page in place of the QR codes ([Pairing and signing in](hands-free.md#pairing-and-signing-in)); `kind: 'satellite'` is ready for them. A room per device then.
- **Train my voice on a device**: `voiceTrained` set when the owner's clips are recorded from its microphone (the device's own training screen, with the phone's page or later). Until then a press on it counts as the owner.
