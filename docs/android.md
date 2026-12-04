# Jarvis for Android

> **Status: spec (2026-12-04); building.** Parts 1 to 3 of the server work are built: [Devices](devices.md) (pairing, the device token, AI → Devices, the APK's routes), the last conversation opened on the server, the voice turn on the server with the socket's messages for the phone ([The socket, for the phone](#the-socket-for-the-phone)), and the `android` notification channel ([Notifications](#notifications), [Notifications on the socket](#notifications-on-the-socket)) ([Server changes](#server-changes), items 1 to 5). **The shell is built** (`apps/android/`, [The shell as built](#the-shell-as-built)): it compiles, signs and passes its unit tests, but hasn't run on the phone yet, and its socket messages follow [The socket, for the phone](#the-socket-for-the-phone), but for the notifications ([Waiting on the server](#waiting-on-the-server)). **The `/android` page is built** ([The page as built](#the-page-as-built)). No open questions left. Named for the platform: "Phone" is kept for calls over VoIP, later.

Jarvis on an Android phone, **by voice only**: press a button, talk, press it again to stop. It works with the screen off and the phone in a pocket, through a Bluetooth headset and its play button. And it **stays connected all the time**, so Jarvis's notifications reach the phone: reminders ding, and alarms and timers ring until you stop them. The screen is for glancing at, not typing: no message box.

v1 had an Android app ([v1 docs/android-client.md](../../jarvis/docs/android-client.md), [apps/android](../../jarvis/apps/android/README.md)). It was native Kotlin, listened all day with voice detection on the phone, and worked "kind of okay". This one keeps v1's lessons (the foreground service, the audio settings, the build setup) and changes four things:

- **The screen comes from the server**, so a change to how it looks or behaves needs no new APK.
- **Press to talk, press to stop** (the server's `button` mode, [Hands-free → Modes](hands-free.md#modes-wake-word-button-hold-to-talk)), in place of v1's listening all day. The microphone is closed between conversations, which saves both batteries, and the wake word isn't needed.
- **The phone only listens and plays.** Voice detection, transcription, who is speaking, the end of a turn and the reply's voice are all on the server (v2 already does them there). The APK drops ONNX Runtime and goes from 40 MB to a few MB.
- **Notifications on the phone**: a channel of its own, beside Telegram and the screens ([Notifications](#notifications)).

## Can the app update itself from the server?

**Yes, for the screen. Not for the part that keeps running with the screen off.** So the app is two parts:

| Part                                                     | Where it comes from                                         | What it does                                                                                                                             | How often it changes                                    |
| -------------------------------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| **The shell** (native Kotlin, small)                     | The APK                                                     | The microphone, the connection to Jarvis, playing the replies, the headset button, notifications and alarms, running with the screen off | Rarely: it is a pipe, and the rules live on the server  |
| **The screen** (a page of the Jarvis client, `/android`) | Loaded from the server in a WebView each time the app opens | Everything you see: the button, the state, the words heard, the reply, the conversation, the look                                        | With every Jarvis deploy, without reinstalling anything |

Why not all HTML (a web page or an installed PWA): with the screen off, Android pauses a page's JavaScript and takes away its microphone, a page can't get the headset button unless it is playing sound, and Android stops a browser tab in the background whenever it likes. v1 found the same and went native. A foreground service is the only thing Android lets keep a microphone and a connection with the screen off.

What the shell does changes little, because **the server decides**: when Jarvis is awake or asleep, when a turn ends, what to say, what to notify. The shell sends audio while awake, plays what it is sent, shows the notifications it is sent, and passes on button presses. Most changes to how it behaves are server changes.

When the shell does change, **the app updates itself**: the APK is shipped with each Jarvis release, the server says which version it has when the app connects, and the app shows **Update**. One tap, and Android's installer asks to confirm. No `adb`, no Play Store.

## Using it

- **Open the app**: the screen loads from Jarvis. One big round button in the middle, the same idea as the [bubble](bubble.md): grey and asleep, green when it listens, pulsing while Jarvis thinks and speaks.
- **Press it**: a rising chime, and Jarvis listens. Talk; when you finish a sentence it is sent (the server hears when you stop). Jarvis answers aloud, and keeps listening for the next thing: a conversation, as with `button` mode on the computer.
- **Press it again**: a falling chime, the microphone closes, Jarvis sleeps. "That's all" or "thanks, Jarvis" does the same.
- **While Jarvis speaks**: talk over it to interrupt it; "stop", "go on", "say that again" work as on the computer. A press while it speaks stops it.
- **Lock the phone** and it goes on: the conversation continues with the screen off. The ongoing notification shows the state and has a **Wake / Sleep** button, so you don't need to open the app.
- **The headset**: a **double press** of play/pause wakes Jarvis or puts it to sleep; a single press while Jarvis speaks stops it ([The headset button](#the-headset-button)).
- **On the screen**, under the button: the words as you say them, then Jarvis's reply as it is written, and above them the conversation's last messages, scrolled. Its name at the top, with a **New** button beside it. Nothing to type into.
- **Its conversation is the last one opened**, as the bubble's is: the conversation you last had open, on the computer or on the phone, so a conversation started at the desk goes on from the phone, and the other way round. **New** (or "new conversation" by voice) starts a fresh one, which becomes the last opened everywhere.
- **When a tool asks first** ("Send it?"), Jarvis asks aloud and you answer by voice; the screen shows **Yes** and **No** too.
- **Notifications** arrive whether the app is open or not ([below](#notifications)).

## Setting it up

No address or password to type:

1. On the computer, **AI → Devices → Add an Android phone** shows two QR codes.
2. The first downloads the APK from Jarvis. Install it (Android asks once to allow installing from the browser).
3. The second is a link, `jarvis://pair?host=jarvis.deda.ca&code=…`: Jarvis's address and a six-digit code, valid ten minutes and good once. Scan it with the phone's own camera and it opens in the Jarvis app. No scanner in the app.
4. The app exchanges the code for a **device token** ([Server changes](#server-changes)) and asks for what it needs, each once: the microphone, notifications, Bluetooth, alarms over the lock screen, exact alarms, and to leave Jarvis out of battery optimisation. Done.

The phone then shows on AI → Devices with its name ("Pixel 8"), online or not, its app version, and **Remove**, which ends its token at once.

## How it works

```
 Headset or phone microphone ──▶ AudioRecord 16 kHz mono (VOICE_COMMUNICATION: echo cancellation)
                                        │ only while awake, 100 ms at a time
                                        ▼
            wss://jarvis.deda.ca/api/v1/assistant/listen   (signed in with the device token; open all the time)
                                        │
                     server: voice detection, words, who is speaking, the turn,
                     the conversation, the reply, the reply spoken (24 kHz PCM), notifications
                                        │
 Headset or phone speaker ◀── AudioTrack ◀── binary audio, say begin / end, playback pause / resume / stop
 Android notifications, alarms ◀────────────── notify, finished, upcoming alarms
                                        │
                             the shell passes state, words, replies and messages to the page (a bridge)
```

### The shell

Kotlin, Android 10+ (API 29), built against API 36, as v1. Libraries: OkHttp (the socket) and AndroidX WebKit. Package `dev.jarvis.phone`, kept from v1 so it installs over it. Pieces, most of them v1's reworked:

| Piece           | What                                                                                                                                                                                                                                                                                  |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `JarvisService` | The foreground service with its ongoing notification: the state and **Wake / Sleep**. Started when the app opens, runs until **Turn off** on the screen. Declared as type `microphone` (so the microphone can open on a press with the screen off) and `mediaPlayback` (the replies). |
| `Link`          | The socket: device token, always open, reconnects ([below](#the-connection))                                                                                                                                                                                                          |
| `Microphone`    | 16 kHz mono 16-bit, `VOICE_COMMUNICATION`, routed to the headset when one is connected (`setCommunicationDevice`). Opened on wake, closed on sleep.                                                                                                                                   |
| `Player`        | The reply's audio, 24 kHz PCM, on an `AudioTrack`; pause, resume, stop; tells the server what it is doing (`playback`)                                                                                                                                                                |
| `Buttons`       | The headset button (`MediaSession`), the notification's button, chimes                                                                                                                                                                                                                |
| `Alerts`        | Jarvis's notifications as Android's, alarms ringing, exact alarms set ahead ([Notifications](#notifications))                                                                                                                                                                         |
| `MainActivity`  | The WebView, the bridge, and a plain "Can't reach Jarvis" view with Retry when the page doesn't load                                                                                                                                                                                  |

### The connection

- **Open all the time**, while the service runs, so notifications arrive. **Asleep, only the socket**: no microphone, no audio, no wake lock; a ping every few minutes keeps it open, and the server sends nothing until there is something to send. Awake, the audio flows as above.
- **Reconnects**: on a network change (Wi-Fi to mobile data) or a drop, it opens again with back-off (1 s, 2 s, 5 s, then every 30 s). While awake, a short low tone says the connection was lost and a high one that it is back; asleep, it reconnects silently.
- **One address, home and away**: `jarvis.deda.ca`, reached over the internet through a proxy with a Let's Encrypt certificate, trusted as any site's is, so nothing is pinned.
- **The proxy keeps the socket open**: it must pass WebSocket upgrades on `/api/v1/assistant/listen`, and close an idle connection only well after the shell's ping (nginx closes one after 60 s by default, `proxy_read_timeout`). So the shell pings every 25 s, under HAProxy's and nginx's common defaults, and the proxy's timeout is raised to 10 minutes for that path if its setting allows, to wake the phone's radio less often. (At home this needs the router to send the phone's request for its own public address back in, which most do; if not, a local DNS entry.)
- A press while the socket is reconnecting plays the chime at once and **keeps the audio** until it opens, then sends it, so the first words aren't lost.

### The screen and the bridge

- The page is `/android` in the Jarvis client (`apps/client`), without the side menu or the app layout: one screen, built and deployed with the rest. Bootstrap 6 and the client's `t()` as everywhere.
- **The page doesn't sign in.** Everything it shows comes from the socket, which the shell holds: the shell passes the socket's messages to the page, and the page's buttons call the shell. So the device token is the phone's one credential.
- The bridge is `WebViewCompat.addWebMessageListener`, allowed only for the paired Jarvis address, so another page can't reach it. Messages both ways are JSON: the socket's own messages one way; `press`, `new`, `answer` (Yes / No) and `turnOff` the other.
- The page is a view of the shell's state: closed and opened again, it asks the shell for the state and the last messages and shows them. With the screen off nothing depends on it.
- A **settings sheet** (a small gear): the phone's name, the voice (as on AI → Voices), the speaker or the headset, Turn off, the shell's version and Update, and the phone maker's battery setting where it can tell the phone.

#### The page as built

Built 2026-12-04 (part 4): `apps/client/src/pages/android/`. The route `/android` is beside the app's layout (no side menu, no header bar) and **public**: the router's guard never asks the server who is signed in for it, and the page never calls the API. It holds nothing until the shell sends it, so there is nothing to leak. Always dark (`showTheme('dark')`, not saved as the browser's choice), sized for a phone held upright, every button at least 3 rem.

| Part                  | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The top**           | The conversation's name (`welcome`, `conversation`, or the shell's `conversation.name`; "New conversation" when none), **New** (`new`) and a gear.                                                                                                                                                                                                                                                                                                                                                          |
| **The last messages** | Above the button, scrolled to the newest at the bottom: the user's as a bubble (with its 📱 line when a message has `device`), Jarvis's as Markdown (`MarkdownText`, as in Conversations).                                                                                                                                                                                                                                                                                                                  |
| **The button**        | Round, in the middle third, the [bubble](bubble.md)'s look, bigger: grey and still asleep (and while connecting), green with a wide ring awake, pulsing while Jarvis thinks or speaks, and a ring moving out from it while someone talks (`speech`). A tap sends `press`; while Jarvis speaks, `control` `stop`. Under it the state: "Asleep: tap or double-press your headset", "Listening…", "Thinking…", "Speaking…", "Connecting…".                                                                     |
| **The words**         | Under the button: what is being said (`hearing`), then the request heard (`heard` with use `request`), then the reply as it is written (`reply`, all the text so far each time, as Markdown). Once the reply is done, the next `conversation` has it, and the words give way to it.                                                                                                                                                                                                                         |
| **A question**        | `ask` shows its text over the words with big **Yes** and **No** (`answer` with `yes`), until `answered` with its id (or the shell's `ask: null`).                                                                                                                                                                                                                                                                                                                                                           |
| **Warnings**          | `warning` and `error` by their key through `t()`, at most three, each for 6 s or until dismissed.                                                                                                                                                                                                                                                                                                                                                                                                           |
| **The shell's state** | `connection` (`connecting`: the button grey with a spinner; `removed`: "This phone was removed from Jarvis: pair it again on AI → Devices." and the button off), `awake`, `activity`, `problem` (a key or the shell's words), `update` (a banner with **Update**, which sends `update`), `version`, and `ringing` (the alarm's title and "stop or snooze it on the alarm screen, or with a press of your headset": the page has no message for Stop or Snooze, so the shell's own alarm screen keeps them). |
| **The gear**          | A sheet from the bottom: the phone's name (from `welcome`), the app's version, **Update** when there is one, and **Turn off** (`turnOff`).                                                                                                                                                                                                                                                                                                                                                                  |
| **Not in the app**    | No `jarvis` object (a normal browser): "Open this page in the Jarvis app on your phone" in place of the screen.                                                                                                                                                                                                                                                                                                                                                                                             |

- **The bridge** is `bridge.ts`: the messages both ways as types (the socket's from `@jarvis/api`, `ListenMessage` and `DeviceMessageFromServer`; the shell's state and the page's messages as plain interfaces there, `ShellState` and `FromPage`), `shellBridge()` (the one place that posts to `jarvis` and reads its `onmessage`), and `fakeBridge()`, a stand-in for tests.
- **The state** is `android-view.ts`: one view built from each message in turn (`applyMessage`), the button's phase (`phaseOf`) and what a tap sends (`tapMessage`). On load the page sends `state?`. The shell's `shell` message sets only the fields it carries; the socket's messages move the activity too (`heard` a request: thinking; `say` `begin`: speaking; `reply` done: listening if awake), so the page is right with either.
- **The page sends**: `state?`, `press`, `control` (`stop` while Jarvis speaks), `new`, `answer` (`{ id, yes }`), `update`, `turnOff`. **It reads**: `shell`, `welcome`, `state`, `asleep`, `speech`, `hearing`, `heard`, `reply`, `say` (`begin`), `playback` (`stop`), `conversation`, `ask`, `answered`, `warning`, `error`; anything else is ignored.
- Tested in `apps/client/tests/android.test.ts` (a turn from asleep to the reply, a question, the connection states, the note without a shell, the route without sign-in). Not yet seen on a phone.

### The headset button

Play/pause on a Bluetooth headset is standard (Bluetooth's AVRCP): Android hands each press to the app holding the **active media session**. Headsets differ in what they send for a press (`PLAY_PAUSE`, or `PLAY` and `PAUSE` in turn, or `HEADSETHOOK` on a wired one), so the shell counts all of them as **a press**. Then:

|                                      | What it does                                                                          |
| ------------------------------------ | ------------------------------------------------------------------------------------- |
| **Double press** (two within 400 ms) | Asleep: wakes Jarvis (the rising chime). Awake: puts it to sleep (the falling chime). |
| **Single press**, Jarvis speaking    | Stops it, as "stop" does.                                                             |
| **Single press**, an alarm ringing   | Stops the alarm.                                                                      |
| **Single press**, otherwise          | Passed on to the music, after the 400 ms wait for a second press.                     |

- **The catch**: Android gives the press to the app that **played sound last**. The shell keeps a media session, so after Jarvis has spoken or chimed the button is Jarvis's; but **while Spotify is playing, its presses go to Spotify**, and Jarvis can't take them from it (Android allows that only to system apps). How this behaves with your music app is tried first, on the phone, in [step 5](#order-of-work).
- **The fallback** is the headset's **assistant gesture** (a long press on most headsets), which Android sends as a voice command whatever is playing. The shell answers it, so that gesture always wakes Jarvis. Making Jarvis the phone's default assistant is the stronger form of this.
- Some headsets turn a double press into "next track" themselves; then the shell sees `NEXT`, and takes it as the double press while Jarvis holds the session.
- A headset's microphone works only in "call mode" (Bluetooth HFP), which lowers the sound to call quality and drains the headset. The microphone is open only while awake, so that is only while you talk to Jarvis; then the headset goes back to music quality.

### Running with the screen off

v1's rules, which worked:

- The foreground service with its ongoing notification. Android 14+ needs it started while the app is visible, so after a reboot a notification **"Tap to start Jarvis"** appears, and one tap starts it. (Whether Android 15 and 16 let a `microphone` service, started visible, open the microphone hours later with the screen off is checked in [step 3](#order-of-work); v1 did it on 14.)
- Out of battery optimisation (asked once), or Doze cuts the network and notifications stop. Phone makers' own app-killers (Samsung, Xiaomi) need their setting; the settings sheet points to it.
- A wake lock only while awake or playing.
- During a phone call the microphone is given up, and Jarvis sleeps.

### The shell as built

Built 2026-12-04 in `apps/android/` (each file in its [README](../apps/android/README.md)). What it does, beyond the spec above:

- **Pairing**: `jarvis://pair?host=…&code=…` (an intent filter; the host must be a bare host name or address with an optional port, the code six digits) → `POST https://<host>/api/v1/ai/device/pair` with `{ code, name, app, kind: 'android' }`; `name` is the phone's model ("Pixel 6"; the maker's name added when the model doesn't say it). The host and the token are kept, the token encrypted with an Android Keystore key. A wrong, used or expired code says so. Then the permissions, each explained first, each once: the microphone, notifications, Bluetooth, full-screen alerts (Android 14+'s settings page), exact alarms (only if not already allowed: `USE_EXACT_ALARM` covers Android 13+), and leaving battery optimisation. Unpaired, the screen says "Scan the pairing code on AI → Devices".
- **The service** starts with the app (types microphone and mediaPlayback; mediaPlayback alone if Android refuses the microphone type), and runs until **Turn off**. Its notification says Asleep, Listening, Thinking, Speaking or Connecting…, with **Wake** / **Sleep**. After a reboot (or an update), "Tap to start Jarvis" if it was on, and the alarms set ahead are set again. A wake lock while awake or playing (at most 4 hours without being taken again).
- **The link** sends `Sec-WebSocket-Protocol: jarvis, device.<token>`, pings every 25 s, reconnects after 1, 2, 5, then every 30 s, and at once when the network comes back or changes. Awake, a low tone when it drops and a high one when it is back. Each open sends `hello` (then any alert actions kept while it was closed); on `welcome`, `wake` again if the phone is awake (a new session starts asleep), and only then the audio: what the microphone made meanwhile (up to a minute, a press while it reconnected) goes first, so the first words aren't lost. A close with `1000` (or any other drop) reconnects. A `401` at the handshake or a close with `4001` (removed) drops the token, turns Jarvis off and shows "This phone was removed from Jarvis: pair again". **Turn off** sends `stop` (the server ends the session) and closes it.
- **Awake and asleep**: a press (the screen's button, the page's `press`, the notification's Wake / Sleep, a double press on the headset) wakes: the rising chime, the microphone opened (the headset's when connected), `wake` sent. Again, it sleeps: the falling chime, the microphone closed, `sleep` sent. A press **on the screen** (or a single press on the headset) while Jarvis speaks stops it instead: the player holds at once and `control` `stop` is sent (it can go on with `continue`). The server's `asleep` puts it to sleep (what is being said goes on), and a `state` with `awake` from a press elsewhere is followed (not within 2 s of a press here, so an older one doesn't undo it). A phone call ringing or under way puts it to sleep (Android 12+: the audio mode; before: the call state), and it won't wake during one.
- **The player** plays the binary audio as it comes, between `say` begin and end, on a media `AudioTrack` (so Android counts Jarvis as the app that played last, and the headset's button is Jarvis's), music ducked while it speaks. It is `idle` once nothing has come for half a second after a sentence's end, so the pause between sentences of one reply isn't reported. Pause, resume and stop act at once; the server's `playback` `stop` drops everything buffered. **Thinking** (the button pulsing) is from a `heard` request until its `reply` is done, **speaking** while the player plays.
- **The headset button**: every key event is logged (`adb logcat -s Jarvis`). A **single press** acts at once when it can (stops Jarvis speaking, or a ringing alarm), so a press while Jarvis speaks is quick; a second press within 400 ms still makes it a double press. Otherwise, after 400 ms, it is **passed on**: Jarvis's media session steps aside for a second and the press is sent again (`AudioManager.dispatchMediaKeyEvent`), so Android gives it to the music app that holds the button after Jarvis, or, with none playing, starts the last one played. That is as far as an app can pass a press on; whether the music app takes it is for the phone to show. The assistant gesture (`ACTION_VOICE_COMMAND`) is answered by a windowless activity that wakes Jarvis; Android may ask once which app answers it.
- **Alerts** (fed by the socket's `notify`, `finished` and `upcoming`, [Waiting on the server](#waiting-on-the-server)): reminders and messages as notifications with a sound (✓ Got it when they ask for it). Timers and alarms ring: a full-screen notification opening the alarm screen over the lock screen, the phone's alarm sound looping on the alarm stream with vibration (the service is started in the foreground for it, even after Turn off, so the ringing isn't cut), ⏹ Stop, 💤 Snooze, and a single headset press stops it. **Set ahead**: each alarm in `upcoming` becomes an `AlarmManager.setAlarmClock` alarm; one no longer in the list is cancelled. **Once**: an alarm that is ringing, or was stopped, doesn't ring again for the same id (the server's notify, its repeats); after a snooze it may ring again when the snooze ends (the phone's own snooze is 10 minutes, set as an alarm, in case the server's doesn't arrive). Stop, Snooze and Got it are sent at once, or kept (across a restart) and sent when the socket opens.
- **The screen**: `https://<host>/android` in a WebView. Jarvis's client answers any path, so a page that loads isn't proof: if it doesn't speak on the bridge within 6 s (or fails to load, or the WebView is too old for the bridge), the **native screen** shows: the conversation's name and New, the last few messages, the big round button (grey asleep, green awake, pulsing while Jarvis thinks or speaks; it says which), the words heard and the reply, Yes / No when a tool asks, Update when there is one, Load Jarvis's page again, Turn off, and the version. Links off Jarvis open in the browser.
- **The bridge**: `WebViewCompat.addWebMessageListener` as `jarvis`, allowed only for `https://<host>` and only its main frame. The page posts `jarvis.postMessage(JSON.stringify({ type: 'press' }))` (also `new`, `answer` with `{ id, yes }` as on the socket, `control` with `{ action: 'stop' | 'continue' | 'repeat' }` passed to the socket, `turnOff`, `state?`) and reads `jarvis.onmessage = (e) => JSON.parse(e.data)`: every socket message as the server sent it, and `{ type: 'shell', connection, awake, activity, hearing, heard, reply, conversation: { name, messages }, ask, problem, update, version, ringing }` when the shell's state changes and on `state?`. The page sends `state?` when it loads; the shell then also asks the server for the conversation (`{ type: 'conversation' }`), whose `conversation` message reaches the page as every socket message does. `conversation.name` in `shell` is the conversation's `title`.
- **Update**: the newest version is `welcome`'s `appVersion` (a version name, turned into a versionCode by the formula in [Versions](#versions)), and `GET /api/v1/android/version` on each open as well; when its versionCode is higher than the app's, Update downloads `/api/v1/android/app.apk` into an installer session (`PackageInstaller`), and Android asks to confirm. The first time, Android's "Install unknown apps" page for Jarvis opens first.

#### Waiting on the server

The shell's messages are in one file, `apps/android/app/src/main/kotlin/dev/jarvis/phone/Protocol.kt`, brought in line with [The socket, for the phone](#the-socket-for-the-phone) (its tests use that section's examples). Only the notifications are still the shell's own assumption, until part 3 documents them:

| Direction      | Message                                                                                                                                       | Assumed                                                                                                                      |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| phone → Jarvis | `{ type: 'alert', id, action: 'stop' \| 'snooze' \| 'ack' }`                                                                                  | ⏹ Stop, 💤 Snooze, ✓ Got it; kept while the socket is closed and sent after `hello`                                          |
| Jarvis → phone | `{ type: 'notify', id, kind, title, text, at?, ack? }`, `{ type: 'finished', id }`, `{ type: 'upcoming', alarms: [{ id, kind, title, at }] }` | `kind`: `reminder`, `message`, `timer`, `alarm`; `at`: epoch ms or an ISO time; `ack` defaults to true for timers and alarms |

Part 3 is now built: its messages as the server sends them (`notify` also has `ring` and `snooze`; `at` is always epoch ms; ids are strings, `s:…` or `n:…`) are in [Notifications on the socket](#notifications-on-the-socket).

#### What needs the phone

Nothing here has run on a phone yet (no emulator on this computer). To try, in the [order of work](#order-of-work): pairing from the camera; the permissions' pages on Android 16; the microphone opening on Wake with the screen off hours after the app was opened (Android 14+'s while-in-use rule); the headset's microphone (call mode) and the reply's sound through it; echo with the phone's speaker; the chimes' sound; the reconnect on Wi-Fi ↔ mobile data and the tones; the media session getting the button after Jarvis has spoken, what a press sends on your headset (the log), the double press, the single press passed on to your music app, the assistant gesture; an alarm set ahead ringing in airplane mode with the phone locked (full screen, sound in silent mode), Stop sent when back online; Update; the battery over a day.

## The socket, for the phone

> **Built (2026-12-04): part 2 of the server work.** The contract the shell (part 5), the `/android` page (part 4) and the notifications (part 3) are built from. Tested in code with stand-ins for the transcription and speech engines (`apps/server/tests/models/listen-device.test.ts`); not yet with real engines or a real phone. Code: `models/listen-device.ts` (`DeviceSession`, `DeviceSpeech`), the device branch of `models/listen.ts`, the messages in `types/listen.ts` (and `DeviceClientMessage`, `DeviceMessageFromServer` in `apps/api`).

The phone holds one WebSocket, the same hands-free socket a browser opens ([Hands-free → The socket](hands-free.md#the-socket)), signed in as the device. Everything the phone says and hears goes through it; the server decides.

### Connecting

- **Address**: `wss://<host>/api/v1/assistant/listen`, `<host>` from the pairing link ([Devices → The address](devices.md#the-address)).
- **Protocols**: `['jarvis', 'device.<token>']` (the device token from pairing). The server picks `jarvis`. A token that isn't a device's is refused with `401` before the upgrade; a device token anywhere else is a `401` too ([Devices](devices.md#the-device-token-signs-in-on-the-listen-socket-and-nowhere-else)).
- **Closed by the server** with code `4001` (`removed`) when the device is removed on AI → Devices: the token is no good any more, so the shell stops reconnecting and asks to pair again. Code `1000`: the server is stopping (or the session ended); reconnect.
- **Messages to the server**: at most 64 KB each (`DICTATION_FRAME_MAX`); larger closes the socket.
- **The ping**: the shell sends a WebSocket ping every **25 s** (under HAProxy's tunnel timeout). The server's `ws` library answers every ping with a pong by itself (`autoPong`, on by default in ws 8), so nothing in Jarvis handles it. The server sends no pings and has **no idle timeout** of its own on this socket: asleep, nothing runs for the session (no timer, no audio), and it can stay open for hours. Only the proxy's timeout closes an idle socket, which the ping prevents.
- **The session is forgotten on close.** Every reconnect is a new session: the shell sends `hello` again and gets `welcome` with where things stand now. A reconnect starts **asleep**: if the phone was awake (the microphone open), the shell sends `wake` again after `welcome` to carry on. A reply being written when the socket closed is stopped and saved as it was (as when a browser closes its stream); nothing of it is sent again.

### Audio both ways

| Direction      | Format                                                                                                                               | When                                                                                                                                                                              |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| phone → Jarvis | **16 kHz mono 16-bit little-endian PCM**, **100 ms per binary message** (1,600 samples, 3,200 bytes)                                 | Only while awake (between `wake` and `asleep`). Audio sent asleep is dropped. An odd byte count is dropped.                                                                       |
| Jarvis → phone | **24 kHz mono 16-bit little-endian PCM**, **100 ms per binary message** (2,400 samples, 4,800 bytes; the last of a sentence shorter) | Only between `say` `begin` and `say` `end` (or a `playback` `stop`). The engine's speech (24 kHz from Qwen3-TTS) is mixed to mono and resampled to 24 kHz if it is anything else. |

- **Paced**: Jarvis sends speech at most **1 s ahead** of where the phone plays it (`SPEECH_LEAD_MS`), so the phone's buffer stays small, and stop and pause act on what is left at the server. The phone plays what it gets in order, gapless, on one `AudioTrack`.
- Speech is said **after the reply's text**, sentence by sentence, with the voice, speech model and speed chosen on AI → Voices ([Voices](voices.md)), the same as a browser's spoken reply.

### From the phone

Text messages are JSON. Unknown messages and fields are ignored.

| Message                                                         | When the shell sends it                                                                                                                                                                                                                           | Example                                       |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `{ type: 'hello', app?, firmware?, gated? }`                    | **First, on every connect.** `app`: the shell's version (`versionName`, up to 40 characters), noted on the device (AI → Devices). `firmware` is a satellite's instead; `gated` (a satellite sending only speech) is read but unused.              | `{"type":"hello","app":"2.1.0"}`              |
| `{ type: 'wake' }`                                              | The button pressed to wake Jarvis (asleep). Play the rising chime and open the microphone at once; don't wait for `state`.                                                                                                                        | `{"type":"wake"}`                             |
| `{ type: 'sleep' }`                                             | The button pressed to put it to sleep (awake, Jarvis not speaking). The phrase under way is dropped. Answered with `asleep` `pressed`.                                                                                                            | `{"type":"sleep"}`                            |
| `{ type: 'control', action: 'stop' \| 'continue' \| 'repeat' }` | A press **while Jarvis speaks** (`stop`), or the page's buttons. As the phrases are: `stop` holds what is being said (it can go on: `continue`), and, with nothing being said, stops the reply being written; `repeat` says the last reply again. | `{"type":"control","action":"stop"}`          |
| `{ type: 'playback', state: 'playing' \| 'paused' \| 'idle' }`  | Whenever the player changes: `playing` from the first sample played, `idle` once everything sent has been played (or dropped). Used for interrupting and the echo check.                                                                          | `{"type":"playback","state":"idle"}`          |
| `{ type: 'new' }`                                               | The page's **New**: what is being said and written stops, and the next request starts a new conversation (the last opened everywhere).                                                                                                            | `{"type":"new"}`                              |
| `{ type: 'answer', id, yes }`                                   | The page's **Yes** / **No** to `ask` (`id` from it).                                                                                                                                                                                              | `{"type":"answer","id":"call_1","yes":true}`  |
| `{ type: 'conversation' }`                                      | The page opened and wants the conversation now: answered with `conversation` (always, even unchanged).                                                                                                                                            | `{"type":"conversation"}`                     |
| `{ type: 'mode', mode: 'wake' \| 'button' \| 'hold' }`          | Not sent by the phone (it is `button`, the default for a device). A choice overrides it for the session, as the bubble's menu does.                                                                                                               | `{"type":"mode","mode":"hold"}`               |
| `{ type: 'release' }`, `{ type: 'addressed' }`                  | `hold` and `wake` modes only, as the browser's ([Modes](hands-free.md#on-the-socket)). Not used by the phone.                                                                                                                                     |                                               |
| `{ type: 'stop' }`                                              | Ends the session: the server closes the socket. Only for **Turn off**; otherwise just close it.                                                                                                                                                   | `{"type":"stop"}`                             |
| `{ type: 'alert', id, action: 'stop' \| 'snooze' \| 'ack' }`    | ⏹ Stop, 💤 Snooze or ✓ Got it pressed on the phone, for a `notify` or `upcoming` id ([Notifications on the socket](#notifications-on-the-socket)). Pressed offline: kept, and sent right after `hello`.                                           | `{"type":"alert","id":"n:42","action":"ack"}` |

A device's `activity` and `saying` (the browser's) are ignored: the server knows what it writes and says for the phone.

### From Jarvis

| Message                                                                                         | When                                                                                                                                                                                                                                               | What the shell (and the page) does                                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{ type: 'welcome', device: { id, name }, mode, awake, appVersion, conversation, messages }`    | The answer to `hello`.                                                                                                                                                                                                                             | Shows the name; `appVersion` (the newest APK on the server, null: none) against its own version: **Update** when newer; `conversation` and `messages` as below; `awake` is false on a new session (send `wake` again if the phone was awake).       |
| `{ type: 'ready', model }`                                                                      | Listening is ready, with this speech-to-text model (`engine/model`). Sent once a session, before or after `welcome`.                                                                                                                               | Nothing needed. Without a listening model it never comes: a `warning` `api.dictation.noModel` comes instead, and the socket stays open (deaf) so what is sent to the phone still arrives.                                                           |
| `{ type: 'state', state, nameOnly, followUpEndsAt, mode, awake, key }`                          | Where things stand, whenever it changes.                                                                                                                                                                                                           | `awake` true: the microphone open (green); false: closed (grey). Take the server's word after a moment, as the browser does: a press acts at once, an older `state` that disagrees is ignored until the server has caught up.                       |
| `{ type: 'asleep', why: 'pressed' \| 'dismissed' \| 'timer' }`                                  | Jarvis went to sleep: the button, "that's all", or the safety timer.                                                                                                                                                                               | The falling chime; close the microphone. What is being said goes on (a press during it sends `control` `stop`).                                                                                                                                     |
| `{ type: 'speech', on }`                                                                        | Someone started or stopped talking.                                                                                                                                                                                                                | The page's ring.                                                                                                                                                                                                                                    |
| `{ type: 'hearing', text }`                                                                     | The words of the phrase being said, so far (all of them each time).                                                                                                                                                                                | The page shows them under the button.                                                                                                                                                                                                               |
| `{ type: 'heard', text, use, recording, speaker }`                                              | A phrase ended: its words, what it was (`request`, `command`, `context`, `ignored`), its recording's id when kept, who said it.                                                                                                                    | The page may show the words as said (a request is in `conversation` once saved).                                                                                                                                                                    |
| `{ type: 'conversation', conversation: { id, title } \| null, messages: [{ id, role, text }] }` | On `conversation`; whenever the last opened changes (a screen opened another, **New** anywhere, a new one made by the phone's request); and after each of the phone's replies.                                                                     | The page shows the name and the messages. `null`: a new conversation to come (the next request makes it). `title` is the conversation's name, else its first message, cut. At most the **last 10** messages, each cut to 600 characters (Markdown). |
| `{ type: 'reply', conversation, text, done }`                                                   | The reply to the phone's request as it is written: **all the text so far** each time (at most every 150 ms), then once with `done: true` when the text has ended (saved, stopped or failed).                                                       | The page shows `text` under the messages, replacing the last; on `done` the next `conversation` has it as a message.                                                                                                                                |
| `{ type: 'say', begin: { seq, text } }`                                                         | A sentence's speech starts: binary messages follow. `seq` counts up through the session; `text` is what it says (for the page, and for the shell's log).                                                                                           | Queue it. Sentences come one at a time, in order, never overlapping.                                                                                                                                                                                |
| binary                                                                                          | The sentence's speech, 100 ms at a time.                                                                                                                                                                                                           | Write it to the player.                                                                                                                                                                                                                             |
| `{ type: 'say', end: { seq } }`                                                                 | That sentence has all been sent.                                                                                                                                                                                                                   | Nothing needed: report `playback` `idle` once the player runs dry.                                                                                                                                                                                  |
| `{ type: 'playback', action: 'pause' \| 'resume' \| 'stop' }`                                   | Interrupting ([Hands-free → Interrupting](hands-free.md#interrupting)): someone talked over Jarvis, "stop", "go on", a request over it.                                                                                                            | `pause`: fade out (80 ms) and hold what is buffered; `resume`: go on from there (fade in 0.3 s); `stop`: **drop everything buffered**. After `stop`, the sentence cut short gets no `say` `end`; what comes next starts with a new `begin`.         |
| `{ type: 'ask', id, text }`                                                                     | A tool asks first ([Tools → Asking before acting](tools.md#asking-before-acting)): `text` is what it would do ("Send the mail to Bob"). The question is also said aloud: "Send the mail to Bob? Say yes or no."                                    | The page shows the question with **Yes** and **No**, which send `answer`.                                                                                                                                                                           |
| `{ type: 'answered', id, yes }`                                                                 | The question is settled, wherever it was answered (by voice, `answer`, a screen's buttons): `true`, `false`, or `null` (not answered in 5 minutes, or the reply stopped).                                                                          | The page takes the question down.                                                                                                                                                                                                                   |
| `{ type: 'warning', key, params }`                                                              | Something went wrong and listening goes on: a phrase not heard (`api.listen.phraseFailed`), a reply that failed (its key: `api.engine.unreachable`, `api.conversation.noModel`, …, also said aloud, briefly), speech that failed (`api.engine.…`). | The page shows it by its key (the client's `t()`).                                                                                                                                                                                                  |
| `{ type: 'error', key, params }`                                                                | Listening failed (the voice detection couldn't start): the socket closes.                                                                                                                                                                          | Show it; reconnect with back-off.                                                                                                                                                                                                                   |
| `{ type: 'notify', id, kind, title, text, ring, ack, snooze, at }`                              | A notification, and each of its repeats; on connecting, each still waiting or ringing ([Notifications on the socket](#notifications-on-the-socket)).                                                                                               | Show it, or ring it (`ring`); one already ringing or stopped with that `id` isn't started again.                                                                                                                                                    |
| `{ type: 'finished', id }`                                                                      | It was acknowledged, stopped, snoozed, cancelled or expired, anywhere.                                                                                                                                                                             | Take it down; stop ringing it.                                                                                                                                                                                                                      |
| `{ type: 'upcoming', alarms: [{ id, kind, title, at }] }`                                       | After `welcome`, and whenever the timers and alarms of the next day change.                                                                                                                                                                        | Set each ahead as an exact alarm; cancel the ones no longer in the list.                                                                                                                                                                            |

Not sent to a phone: `request` and `new` (the server acts on them itself), and `say` `{ what }` (the short answers are spoken: "Yes?", "Okay.", "Meeting ended.", "Going to sleep." come as `say` `begin`, speech, `end`).

### Notifications on the socket

> **Built (2026-12-04): part 3 of the server work**, the `android` notification channel (`channels/android.ts`; [Notifications → Android phones](notifications.md#android-phones)). Tested in code with the real notification and schedule models and stand-ins for the phones' sessions (`apps/server/tests/channels/android.test.ts`, and the session's side in `tests/models/listen-device.test.ts`); not yet with a phone.

The phone is a notification channel, beside Telegram and the screens: what goes to them goes to every phone connected (after its `welcome`), and its buttons act as theirs do. Off (`notification.channels.android.enabled: false`), none of this is sent, and `alert` is ignored.

**The ids.** Every `id` is a string the phone keeps a notification by, the same for every send and repeat of it:

| Id                   | Is                                                                                                                                                                         | Example              |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| `s:<schedule>:<due>` | **One run of a schedule** (a timer, an alarm, a reminder, a task): the schedule's id and the time that run was due, epoch ms. `upcoming` and the ring's `notify` share it. | `s:12:1765000800000` |
| `n:<notification>`   | Any other notification (the model's, a script's, Jarvis's own, the test).                                                                                                  | `n:345`              |

So a timer set ahead from `upcoming` as `s:12:1765000800000` and then sent by Jarvis as `notify` `s:12:1765000800000` is the same ringing: ring it once. A snoozed one comes back under the same id. A one-off missed while Jarvis was off goes off late under its original due time, so it still matches. The phone treats ids as opaque, except to send them back.

**Jarvis → phone:**

| Message                                                            | When                                                                                                                                                                                                                                             | Fields                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{ type: 'notify', id, kind, title, text, ring, ack, snooze, at }` | A notification is sent, and **each repeat** (same `id`); and after `welcome` (after `upcoming`), each still **waiting or ringing**.                                                                                                              | `kind`: `timer`, `alarm`, `reminder` (from that schedule), `message` (anything else: a task's answer, a script's, the model's, Jarvis's own). `title` (may be empty; a timer's or alarm's starts with ⏲ or ⏰) and `text`. `ring`: a timer or alarm: ring it over the lock screen until stopped, with ⏹ Stop. `ack`: it waits for ✓ Got it (it repeats until pressed); false for a ringing one. `snooze`: 💤 Snooze's length in ms; null: no Snooze. `at`: epoch ms, when it was due (a schedule's run) or sent. |
| `{ type: 'finished', id }`                                         | It ended or was snoozed **anywhere**: acknowledged, stopped, snoozed, cancelled or expired (on Telegram, a screen, by voice, on this phone or another); and in answer to an `alert` for one already over or unknown.                             | Take it down; stop ringing. After a snooze the same `id` comes again as `notify` at the snooze's end (and is in `upcoming` till then).                                                                                                                                                                                                                                                                                                                                                                           |
| `{ type: 'upcoming', alarms: [{ id, kind, title, at }] }`          | After `welcome`, on **every connect** (before the `notify`s); and whenever the list changes: a timer or alarm set, changed, paused, resumed, snoozed, stopped, cancelled or deleted, or one gone off. Not sent again when nothing in it changed. | The timers and alarms due in the **next 24 hours**, soonest first (at most 50): each run of a repeat in that day, and a snoozed one at the end of its snooze. `kind`: `timer` or `alarm`; `title` as its `notify` will have it ("⏰ Wake up"); `at`: when it rings, epoch ms. The whole list each time: set each as an exact alarm, cancel those no longer in it.                                                                                                                                                |

**Phone → Jarvis:**

| Message                                                      | When                                                                                                                                      | What Jarvis does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{ type: 'alert', id, action: 'stop' \| 'snooze' \| 'ack' }` | ⏹ Stop, 💤 Snooze or ✓ Got it on the phone (a headset press on a ringing alarm is `stop`). Pressed offline: kept, and sent after `hello`. | As the same button on Telegram or a screen: `stop` and `ack` acknowledge it (it stops everywhere; every phone is sent `finished`); `snooze` snoozes it for its own length. An `s:` id whose run hasn't gone off on the server yet (the phone's own alarm rang first): `stop` and `ack` mark that run stopped, so when it goes off here it is kept as acknowledged and **rung nowhere**; `snooze` is ignored. One already over, or unknown: answered with `finished`. Sent before `welcome`, it is held until then, and acted on before the phone is sent what still waits. |

**Connecting**: `hello` → `welcome` → the held `alert`s acted on → `upcoming` → a `notify` for each notification still waiting or ringing (which the phone ignores for an id it already stopped).

### What the server does for the phone

- **Mode and sleep**: a device's session is in `button` mode and **asleep** when it opens: the phone sends no audio until `wake`.
- **The request goes to the last conversation opened** (`ConversationModel.lastOpened()`), through `ConversationModel` as the bubble's message would, with the phrase's recordings, its voice match, what others said nearby, and `device: { id, name }` on the message in place of 📍 the screen (shown in the transcript as "📱 Pixel 6"; the model reads it as a `<device>` block: said aloud, the reply is spoken). None opened: a new conversation, which becomes the last opened, so the computer's bubble and Conversations move to it. "New conversation" by voice and `new` set the last opened to none.
- **The computer shows it live**: each piece of the reply goes to the open screens on the event stream (`reply`: `{ conversation, text, thinking, tools, done }`); Conversations and the bubble, showing that conversation, show it being written, with Stop, and a tool's **Allow** / **Deny** buttons, which answer it as they do for a reply sent there (`ConversationStore.follow`).
- **The reply is spoken on the server**: the conversation's own spoken reply (`speak: true`), each sentence spoken as it is written ([Engines → Jarvis speaks](engines.md#jarvis-speaks-text-to-speech)), streamed as above. Jarvis's short answers and the tool's question go through the speech cache's voice (`VoiceModel.words`).
- **Interrupting** acts on that stream: `pause` holds sending (and tells the phone), `resume` goes on, `stop` drops what is queued, stops the speech for that reply and the reply being written, `repeat` says the last reply of the conversation again. The echo check by words is fed each sentence as its `begin` is sent; each reply sentence is a line of the transcript ([Scribe](scribe.md)).
- **Owner by the press**: until the owner's voice is trained on that device (`voiceTrained`, [Devices](devices.md#the-device-record)), a phrase said on it while awake in `button` (or `hold`) counts as the owner's whatever the voiceprint says, Jarvis's own voice excepted. Once trained, the voice decides, as at the computer.
- **Tools that ask first**: the question is said aloud and sent as `ask`; the owner's "yes" or "no" on that device (`listen.phrases.yes` and `.no`: "yes", "go ahead", "send it"; "no", "cancel", "don't"), `answer`, or a screen's buttons answer it; the first wins and the others are told (`answered`, the screens by the reply's tool call moving on).
- **A reply that fails** (engine down, an engine turned off, no model) is said aloud briefly ("I can't reach the model.", "No model is chosen to answer with.", "Sorry, the reply failed.") and sent as `warning` with its key. These few spoken lines are English text on the server (`DEVICE_WORDS`, `sorry` in `listen-device.ts`), since they are said, not shown: the client's `en.ts` holds the browser's.

## Notifications

> **Built on the server (2026-12-04):** the `android` channel ([Notifications → Android phones](notifications.md#android-phones)) and its messages ([Notifications on the socket](#notifications-on-the-socket)). The shell's side is its Alerts ([The shell as built](#the-shell-as-built)).

The phone is a **notification channel**, `android`, beside Telegram and the screens ([Notifications](notifications.md)): every notification goes to every channel, as now. It is sent to every phone with its socket open; with none, the send fails and the other channels make up for it.

- **Reminders and messages** ("Take your pills", "The download finished"): an Android notification with a sound, and **✓ Got it** when it asks to be acknowledged.
- **Timers and alarms ring**: over the lock screen, like the clock app's alarm (a full-screen alert), the alarm sound looping on the alarm volume (so it rings in silent mode) and vibrating, with **⏹ Stop** and **💤 Snooze**. It rings without a break until stopped; the server's repeats every minute don't start it again.
- **Stopping it anywhere stops it everywhere**: ⏹ Stop on the phone acknowledges it on the server, which takes it down on Telegram and every screen; stopped on Telegram or the computer, the phone's goes quiet too (the channel's `finished`). A single headset press stops it too.
- **Missed while offline**: on reconnecting, the server sends what is still waiting or ringing (after the alarms coming).
- **Alarms don't depend on the connection.** The server sends the phone the timers and alarms due in the next day (on connecting, and when one is set, changed, paused, resumed, snoozed, cancelled or goes off), and the shell sets each as an exact alarm on the phone (`AlarmManager.setAlarmClock`, which Doze doesn't delay). So an alarm rings on time in a lift or with no signal; ⏹ Stop is sent when the connection comes back. One that the server sends too is recognised by its id (`s:<schedule>:<due>`, the same in both) and doesn't ring twice. Stopped on the phone before the server's clock got there, it isn't rung anywhere when it does; stopped after, it is stopped everywhere.
- **Telegram stays** as it is, the backup when the phone is off or out of battery. Rules between channels ("only the phone when it is online") are the notifications' [Later](notifications.md#later).

| Setting                                 | Default | What                                                |
| --------------------------------------- | ------- | --------------------------------------------------- |
| `notification.channels.android.enabled` | `true`  | Send to paired Android phones. Off: kept, not sent. |

## Reached from the internet

Jarvis is at `jarvis.deda.ca`, open to the internet through a proxy (a forwarded port, Let's Encrypt's certificate), behind its password. What protects it today ([Authentication](auth.md)): the password checked in constant time, an address locked for 15 minutes after 5 wrong passwords from it (and every address after 50 from all of them), 30 sign-in requests per address each 15 minutes, sessions kept only as hashes, an `HttpOnly`, `SameSite=Strict` cookie, every route but sign-in and `/health` signed in. With a long password nobody else has, guessing it isn't realistic. What should change before relying on it, in this release:

1. ✅ **Lock per address, not the account.** The lock was on the one user: anyone could keep you from signing in by sending 5 wrong passwords every 15 minutes. Now `auth.password.maxTries` (5) wrong passwords lock **the address** that sent them for `lockTimeout` (15 min), and `auth.password.maxTriesAll` (50) from all addresses together lock every address for `lockTimeout`, as a backstop for guessing spread over many addresses. Sessions already signed in, and the phone's device token, keep working. Each lock is logged at `warn` with the address. ([Authentication → The lock](auth.md#the-lock))
2. ✅ **`trustProxy: 1`** on the deployed server, since one proxy is in front. With it off, every sign-in comes from the proxy's address, so the per-address limit and lock would be one for the whole internet (and the log shows only the proxy). Set higher than the proxies there are, anyone could claim any address in `X-Forwarded-For` and skip the limit. Set in the owner's config; tests check that the rate limiter, the lock and `/health` go by the forwarded address with `trustProxy: 1` and by the socket's with it off. HAProxy must add the visitor's address (`option forwardfor`).
3. ✅ **`/health` says less** to the internet: it gave the version and the commit, which tell an attacker which bugs to try. Now `{ status }` only, unless the caller sends a valid access token or is the machine itself (`request.ip` loopback: with `trustProxy: 1`, the forwarded address, never the proxy's own). The client sends its token; the deploy script asks on the host over SSH. ([Authentication → Health](auth.md#health))
4. **Only the proxy's port forwarded**: not the engine gateway (6082) or the engines.
5. **The Vault's passphrase on**, so a stolen session can't read the stored passwords.

**The device token**, being long-lived and reachable from the internet, is held to the same care: random, kept by Jarvis only as its hash, kept on the phone in the Android Keystore, good only for the listen socket, and ended by **Remove** on AI → Devices.

**Not in this release, but important: a second factor at sign-in**, a code from an authenticator app ([Later](#later), first there). The password opens everything: mail, contacts, the calendar, the Vault (unless its passphrase is set), the browser with its sign-ins, scripts on the computer, so a password that leaks (phished, reused, seen) is everything at once. With a code from the app as well, it isn't. Until then the password is long, random and used nowhere else. Through that socket it can ask Jarvis anything by voice, so once your voice is trained only your voice gives commands from it ([Hands-free](hands-free.md)), as at the computer. The pairing route is public (the phone isn't signed in yet), so a code is good once, for ten minutes, with a few tries, and the route is rate limited.

## Server changes

Most of this is **the satellite design** ([Hands-free → Satellites](hands-free.md#satellites-small-devices-around-the-house)), not yet built: the phone is the first device without a browser, so it is where that work is done. The satellites then need only their firmware.

1. ✅ **Device tokens and pairing** ([Devices](devices.md); [Pairing and signing in](hands-free.md#pairing-and-signing-in)): AI → Devices, a six-digit code exchanged for a long-lived token good only for the listen socket, kept as its hash, removed from the screen. **Add an Android phone** shows the two QR codes in place of the satellite's Wi-Fi setup. The APK's routes (`/android/app.apk`, `/android/version`) are built too, waiting for item 7 to put the file there. Built 2026-12-04.
2. ✅ **The last conversation opened, on the server** ([Conversations → The last conversation opened](conversations.md#the-last-conversation-opened)). The server keeps one: a browser tells it when a conversation is opened, and the others follow it. Still for part 2: the phone's requests go there, and `new` from the phone starts one and makes it the last opened (`ConversationModel.setLastOpened`). Built 2026-12-04.
3. ✅ **The voice turn on the server** ([Replies on the server](hands-free.md#replies-on-the-server)): a device's request goes through `ConversationModel` to the last conversation opened, and the reply is spoken on the server and streamed on the socket (24 kHz PCM with `say` begin and end). Tools that ask first ask by voice, and the answer comes back by voice or as `answer` from the page. The computer's screens show the reply live. Built 2026-12-04 ([The socket, for the phone](#the-socket-for-the-phone)).
4. ✅ **The socket for devices** ([The socket, for the phone](#the-socket-for-the-phone)): `hello` carries `app` (the shell's version) and `welcome` gives back the newest; the reply's **text** as it is written, and the conversation's **name and last messages** on connecting and when it changes, so the page can show them. Built 2026-12-04; the notifications are item 5.
5. ✅ **The `android` notification channel** (`channels/android.ts`, the `NotificationChannel` interface): `notify` and `finished` to every connected phone, ⏹ Stop, 💤 Snooze and ✓ Got it back from it (`alert`); what is waiting sent on reconnecting; the next day's timers and alarms sent ahead (`upcoming`), and again when they change; a run stopped on the phone before it went off here not rung. Built 2026-12-04 ([Notifications on the socket](#notifications-on-the-socket)).
6. **Sign-in hardened** for the internet ([above](#reached-from-the-internet)): its own piece of work, with its own doc, but before the phone relies on the address.
7. **The APK with the release**: `scripts/release.sh` builds and signs it, and the server serves it to the QR code and to Update. ✅ Built: `scripts/build-android.sh <dataDir>`, run by the release after tagging when the SDK and the key are there ([Building and running](#building-and-running)).
8. ✅ **The `/android` page** in the client ([The page as built](#the-page-as-built)). Built 2026-12-04; not yet seen in the app on the phone.

## Decided

The owner's answers (2026-12-04), which the build follows:

| Topic                            | Decision                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Your voice from the phone**    | A press of the button on a paired phone counts as the owner, until the owner's voice has been trained on that phone; from then on, the voice decides, as at the computer.                                                                                                                                                                       |
| **The last conversation opened** | Kept on the server and shared by every device: the computer's bubble and Conversations follow it too, so **New** on the phone moves the computer to the new conversation, and the other way round.                                                                                                                                              |
| **Alarms ring everywhere**       | On the computer, the phone and Telegram at once, until stopped on one. Rules between channels later.                                                                                                                                                                                                                                            |
| **Audio on the socket**          | Raw PCM both ways now; Opus [later](#later).                                                                                                                                                                                                                                                                                                    |
| **The release key**              | `system/secrets/android-release.jks`, its password in `.data/.env` (`ANDROID_KEYSTORE_PASSWORD`).                                                                                                                                                                                                                                               |
| **The phone**                    | A Pixel 6 (Google's Android, recent; no maker's app-killer to work around). v1's app is installed: the first install of this one removes it.                                                                                                                                                                                                    |
| **The proxy**                    | HAProxy in front of `jarvis.deda.ca`, with a Let's Encrypt certificate; `trustProxy: 1` set. HAProxy closes an idle WebSocket after `timeout tunnel` (or, unset, `timeout client`/`timeout server`, often 30–50 s), so the shell pings **every 25 s**. Setting `timeout tunnel 10m` on the Jarvis backend lets the ping be less frequent later. |
| **Merging**                      | Each part merged into `v2` once typecheck, tests and build pass.                                                                                                                                                                                                                                                                                |

## Order of work

Server first, then the shell, then the page:

1. **Device tokens, pairing, AI → Devices**, and the last conversation on the server (server, then the API client, then the screen). Tested in code.
2. **The voice turn on the server** and the device socket. Tested in code with a recorded phrase played into the socket.
3. **The shell: talk and hear.** The service, the microphone, the socket, the player, pairing by the QR link, the notification's Wake / Sleep. A bare native screen with one button, enough to try it with the screen off. Installed with `adb` this once.
4. **Notifications**: the `android` channel, then the shell's notifications, ringing and exact alarms. Tried with a timer set by voice and the phone locked, and in airplane mode.
5. **The headset button**: the media session, the double press, the assistant gesture, tried on your headset with and without music playing.
6. **The `/android` page** in the WebView, and the bridge (the page is built: [The page as built](#the-page-as-built)). From here, the look changes with a deploy.
7. **The APK in the release and Update.** From here, nothing is installed by hand.

Each step tried on the phone before the next.

## Building and running

The app lives in `apps/android/` ([README](../apps/android/README.md)): a Gradle project, not an npm workspace, so `npm run typecheck`, `npm test` and `npm run build` don't cover it. Its unit tests are `npm run test:android` from the root (`./gradlew test`; skipped without the SDK; not part of `npm test`, being slow): the double press, the protocol's messages, the back-off, the versionCode, the alarms ringing once, the pairing link. No Android Studio, no separate Gradle and no emulator: the project brings its own `./gradlew`, and the app is tried on the real phone.

### One-time setup of the computer (Ubuntu 26.04)

Done for v1 on 2026-11-10 on this computer and checked again on 2026-12-04 (all still there); repeat on a new one.

1. **A JDK.** JDK 25 (`javac -version` → 25). JDK 21 is the fallback if the Android build tools ever complain about 25.
    ```bash
    sudo apt install openjdk-25-jdk
    ```
2. **The Android SDK**, from Ubuntu's "installer" packages. Each downloads Google's official SDK component into `/usr/lib/android-sdk` when installed, and they pull in `google-android-licenses` (Google's SDK licence, which you're asked to accept).

    ```bash
    sudo apt install \
      google-android-cmdline-tools-19.0-installer \
      google-android-platform-tools-installer \
      google-android-build-tools-36.0.0-installer \
      google-android-platform-36-installer \
      android-udev-rules
    ```

    | Package                                       | Gives                                                                                   |
    | --------------------------------------------- | --------------------------------------------------------------------------------------- |
    | `google-android-cmdline-tools-19.0-installer` | `sdkmanager`                                                                            |
    | `google-android-platform-tools-installer`     | `adb`                                                                                   |
    | `google-android-build-tools-36.0.0-installer` | build tools 36.0.0                                                                      |
    | `google-android-platform-36-installer`        | Android 16 (API 36) to build against: the newest Ubuntu packages, so `compileSdk` is 36 |
    | `android-udev-rules`                          | `adb` reaches a phone over USB without root (you must be in the `plugdev` group)        |

    Use `android-udev-rules`, **not** `android-sdk-platform-tools-common`: that one conflicts with `google-android-platform-tools-installer` and apt refuses the whole install.

3. **The environment**, at the end of `~/.bashrc` (then open a new terminal). Gradle reads `ANDROID_HOME`:
    ```bash
    export ANDROID_HOME=/usr/lib/android-sdk
    export PATH=$PATH:$ANDROID_HOME/platform-tools
    ```
4. **Check:**
    ```bash
    adb version                    # Android Debug Bridge version 1.0.41, Version 36.0.0-…
    sdkmanager --list_installed    # build-tools;36.0.0, cmdline-tools;19.0, platform-tools, platforms;android-36
    ```

The SDK is owned by root, so Gradle can't download a missing component itself: install the matching `google-android-…-installer` package (`apt-cache search google-android` lists them), or `sudo sdkmanager "<component>"`.

### Versions

As v1, held where Ubuntu's SDK packages stop: Gradle 9.8.2 (the wrapper, its checksum pinned in `gradle/wrapper/gradle-wrapper.properties`), the Android Gradle Plugin 9.4.1 with its built-in Kotlin, `compileSdk` and `targetSdk` 36, `minSdk` 29 (Android 10), 64-bit ARM only. OkHttp 5.4.0: 5.5 needs API 37 to compile against, which Ubuntu doesn't package yet. AndroidX WebKit 1.18.0. The first build downloads Gradle, the plugin and the libraries; later builds take seconds. Gradle's configuration cache is off, so the key's password from the environment is never written to disk.

**The app's version is Jarvis's**: `versionName` is the root `package.json`'s version (the release sets it), and `versionCode` is `major * 1 000 000 + minor * 1 000 + patch` (2.1.0 → 2001000; `-PversionCode=<n>` overrides it), so each release's APK updates the last. The release APK is about 4 MB.

### The signing key

Android installs an update only when it is signed with the same key as the app already there, so the key is made once and never lost:

- **A release key**, made once with `keytool` and kept in the data folder as `system/secrets/android-release.jks` (`.data/system/secrets/android-release.jks` in development, not committed, and in [Jarvis's backups](backup.md)), its password in `.data/.env` (`ANDROID_KEYSTORE_PASSWORD`; the key's alias is `jarvis`, with the same password). The build reads them from `ANDROID_KEYSTORE` (the file's path) and `ANDROID_KEYSTORE_PASSWORD` in the environment, which `scripts/build-android.sh` sets from the data folder; without them `assembleRelease` fails and says so, and `assembleDebug` still works.
- v1's app was signed with the debug key (`~/.android/debug.keystore`), so the first install of this one **removes v1's** (`adb uninstall dev.jarvis.phone`) once. From then on every build, by hand or from the release, is signed with the release key, and Update from Jarvis just works.

### The phone, once

1. _Settings → About phone_, tap _Build number_ 7 times; then _Settings → System → Developer options_, turn on **Wireless debugging** (or _USB debugging_, with a cable).
2. Pair it: in _Wireless debugging_, _Pair device with pairing code_, then on the computer (same Wi-Fi):
    ```bash
    adb pair <phone-ip>:<pairing-port>     # the code shown on the phone
    adb connect <phone-ip>:<port>          # the port on the Wireless debugging screen itself
    adb devices                            # lists the phone
    ```
    The `connect` port changes when wireless debugging is turned off and on; pairing is kept.

### Build, install, run

```bash
scripts/build-android.sh .data                            # from the root: signed, into .data/system/android/ (jarvis.apk, jarvis.json)
cd apps/android
adb uninstall dev.jarvis.phone                            # once: v1's app was signed with the debug key
adb install -r app/build/outputs/apk/release/app-release.apk   # -r: update in place, keeping its settings
adb shell am start -n dev.jarvis.phone/.MainActivity      # open it
adb logcat -s Jarvis                                      # its log, live (the shell logs under the tag Jarvis)
```

`scripts/build-android.sh <dataDir>` reads the key from `<dataDir>/system/secrets/android-release.jks` and its password from `<dataDir>/.env`, builds the release APK (`./gradlew assembleRelease`, with no Gradle daemon left running), checks its signature (`apksigner verify`), and writes `<dataDir>/system/android/jarvis.apk` with `jarvis.json` (`{ "version", "versionCode" }`, read back from the APK) beside it, which the server's [APK routes](devices.md#the-apk) serve. It exits 3 without the SDK. **`scripts/release.sh` runs it** after tagging, into `.data`; without the SDK or the key it says so and skips it, and a failed build leaves the release as it is and prints the command to run again.

`./gradlew assembleDebug` builds faster for trying a change, signed with the debug key: installing it over the release build needs `adb uninstall` first, so stay with one or the other.

Only the shell needs this. A change to the screen (`/android` in `apps/client`) is a Jarvis deploy, and the app shows it the next time it opens.

## Battery

Asleep, the phone holds one quiet socket (a ping every few minutes) and nothing else: a messaging app's cost. Awake, the microphone and the upload (about 2 MB a minute of raw PCM; Opus [later](#later)), and the headset in call mode. Measured on your phone over a day of real use (`dumpsys batterystats`), before calling it done.

## Undo

The phone changes nothing itself: what Jarvis does from it is done by its tools, with their own history and undo, as from the computer.

## Later

- **⚠️ Important: a second factor at sign-in**: a six-digit code from an authenticator app (TOTP), asked after the password; set up on the Account page from a QR code, with recovery codes kept once. Its own doc when it is built. The phone's device token isn't affected (it is paired from a signed-in screen).
- **Calls over VoIP** ("Phone", its own doc): the app is where they would ring.
- **Always listening with the wake word** (v1's mode), for a headset with LE Audio, where an open microphone is cheap.
- **Opus** both ways instead of PCM: about a tenth of the mobile data.
- **A Quick Settings tile** to wake Jarvis from the pulled-down shade.
- **Sound** ([Sound](sound.md)): the computer's audio on the phone, ducked while Jarvis speaks.
- **Training your voice** on the phone's microphone and the headset's (voiceprints differ by microphone).
- **Rules between channels**: the phone alone when it is online, Telegram when it isn't.
- **Android Auto**, a watch.
