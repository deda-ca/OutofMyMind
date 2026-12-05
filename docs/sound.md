# Sound: the computer's audio, through Jarvis

> **On hold: a concept, not planned to build soon (2026-12-03).** This is a spec for thinking it through, kept for the future. Nothing here is scheduled; read it as an idea that was worked out, not as work to pick up.
>
> **Status: design (revised 2026-12-03 with the owner's answers).** Nothing built; every question is settled ([Decided](#decided)). **How it is built, and by whom: [Sound: the build plan](sound-build.md)**, in work packages that agents can take on their own. Checked on the owner's machine: PipeWire 1.6.2 with WirePlumber, `pw-dump`, `pw-record`, `wpctl` and `ffmpeg` installed; one app's sound (Chrome's) recorded on its own with `pw-record --target <node>`, and it was real sound, not silence.

Two wishes, one feature:

1. **Hear Jarvis over the music.** Today Jarvis's voice comes out at the same level as whatever is playing, and gets lost under it. While Jarvis speaks, everything else is turned down (**ducking**), so its voice stands out without being made louder.
2. **Hear the computer anywhere.** See what is playing on the computer (music, a game, a video, anything) and listen to it on the phone, away from home, by asking Jarvis ("send the music to my phone") or with a button.

Both need Jarvis to **see and touch the computer's sound system**, so they are one plugin, 🔊 **Sound** (`plugins/sound/`, id `sound`). It runs only where the server runs on a Linux machine with PipeWire, which is [where Jarvis runs](where-jarvis-runs.md). It can be turned off, and it uses only programs that are already installed.

```
"What's playing?"                    →  sound__streams                         →  "Spotify and Hades II."
"Send the music to my phone"         →  sound__listen { source: Spotify }      →  the phone's Jarvis page starts playing it
"Only on my phone"                   →  sound__listen { …, only: true }        →  the speakers at home go quiet for Spotify
"Turn the game down"                 →  sound__volume { Hades II, 0.3 }        →  done
(Jarvis answers while music plays)   →  the rest turned down while it speaks, at home and on the phone
```

## Decided

| Topic                          | Decision                                                                                                                                                                                                                                                                                                  |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Jarvis over the music**      | **Ducking** is the proper way and is in the MVP. A plain volume for Jarvis's own output comes first, because ducking is built on it and it is the easiest thing to try ([Order of work](#order-of-work)).                                                                                                 |
| **Knowing Jarvis is speaking** | **The browser says so** (the speech player knows when it starts and stops). No level meter on the output.                                                                                                                                                                                                 |
| **Devices**                    | **Android (Chrome) for the MVP**, with Opus. Built for **many devices**: each open Jarvis page is a device of its own, listening and ducking on its own. Other browsers (an iPhone's) later.                                                                                                              |
| **Reaching it from away**      | **WireGuard**, from the phone into the house. Jarvis is reached at the same address as at home: nothing to open to the internet, nothing new to set up.                                                                                                                                                   |
| **The screen**                 | **System → Sound**: it is part of the computer, not the assistant.                                                                                                                                                                                                                                        |
| **By voice**                   | **Tools in the MVP**: what is playing, a volume, listen on a device, stop. Playing music on the computer and sending it to the phone is the point of the feature.                                                                                                                                         |
| **How far down**               | **30 %** of each stream's volume (`duck.level`), a slider on the screen.                                                                                                                                                                                                                                  |
| **Naming devices**             | **Named by themselves** from the browser ("Android · Chrome", "Linux · Chrome"), renamed on the screen if you like; nothing asked when one first connects. "My phone" is the one device away, else the one whose name says phone; if that is still more than one, the tool lists them and the model asks. |
| **Media controls**             | **Not in the MVP** (play, pause, next song): [Later](#later).                                                                                                                                                                                                                                             |

## What is possible

The computer's sound goes through **PipeWire**. Every app that plays sound is a **stream** (a node, `Stream/Output/Audio`) going to an **output** (a sink: the Beats Pill, the headphones, HDMI). Jarvis can:

| Want                           | How                                                                                                                   | Checked                      |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| List what is playing           | `pw-dump` (JSON): each stream's app name, program, icon, output, and whether it is running; `--monitor` for changes   | ✅ Chrome listed, `running`  |
| Change one app's volume        | `wpctl set-volume <id> 0.4` (above 1.0 boosts, up to 1.5)                                                             | ✅ installed (not yet tried) |
| Record one app's sound         | `pw-record --target <node>`: that stream only, while it goes on playing as before                                     | ✅ 2 s of Chrome, real sound |
| Record everything on an output | `pw-record --target <sink>` with `stream.capture.sink=true` (the output's monitor)                                    | Standard, not yet tried      |
| Make an output of its own      | `pw-loopback` with `media.class=Audio/Sink`: a virtual output that apps (and Chrome) can pick, passed to the speakers | Standard, not yet tried      |
| Move an app to another output  | `pw-metadata <id> target.object <serial>`                                                                             | Standard, not yet tried      |
| Encode for a browser           | `ffmpeg`: raw sound in, Opus in Ogg out, a stream with no end                                                         | ✅ installed                 |

**One catch, which shapes the design:** Chrome is **one stream for all its tabs** ("Google Chrome", "Playback"). Jarvis's voice (played in a Jarvis tab) and YouTube in another tab come out of the same stream, so PipeWire can't tell them apart. Turning "everything but Jarvis" down would turn Jarvis down too (or leave YouTube up), and recording Chrome would record Jarvis. The fix: **Jarvis's voice gets an output of its own**.

## Devices

Every open Jarvis page that connects to the plugin's socket is a **device**: an id kept in the browser, and a name ("Pixel 8 · Chrome", from the browser, which you can rename on the screen; kept in the plugin's store). The plugin keeps, per device, whether it is **here** (the computer's own browser, playing through "Jarvis voice") or **away** (anything else, the phone), whether it is speaking, and what it is listening to.

Nothing in the design assumes one phone: two devices can listen to the same source or different ones, speak at once, and duck on their own. The MVP is tried on **Android Chrome**. Another browser (an iPhone's Safari) needs only another codec ([Later](#later)).

## Part 1: Jarvis over the music

### Jarvis's own output: "Jarvis voice"

While the plugin runs, it keeps a **virtual output named "Jarvis voice"** (a `pw-loopback` child process, started with the plugin and stopped with it). It passes sound to the real speakers (the default output, and it follows the default when that changes).

On the computer's browser, the [speaker choice](../apps/client/src/components/speakers.ts) **picks "Jarvis voice" by itself** when it is in the list and you haven't picked another one. No setup. Jarvis's voice is then a **stream of its own** in PipeWire, apart from Chrome's other tabs and every other app. It gets **its own volume**, set on System → Sound and kept (100 % by default, up to 150 %).

That alone is the **first thing to try**: Jarvis at 130 % over music. It is the easier half (one child process and a slider), and ducking needs it anyway.

### Ducking: the rest turned down while Jarvis speaks

**At home.** When a device that is _here_ starts speaking, every other stream is turned down to a share of its volume (`duck.level`, 30 % by default) with a short fade. When the last speaking device stops and stays quiet for a moment (`duck.hold`, 800 ms, so the gaps between sentences don't pump the music up and down), they come back up. The volumes they had are **put back exactly**, and if you changed one while it was ducked, your change is kept.

**How it knows.** The [speech player](../apps/client/src/components/speech-player.ts) already knows when it starts playing and when its queue runs dry (`playing`). It sends `{ "type": "speaking", "on": true | false }` on the plugin's socket. The server counts the devices speaking, so two speaking at once duck once. A device that disconnects counts as quiet, and a duck never lasts longer than `duck.max` (60 s) without a fresh `speaking`, so a lost message can't leave the music down.

**Away, on the phone.** Nothing on the computer can turn the phone's own apps down, and turning the source down at home would reach the phone 1 to 3 seconds late (the stream's delay). So the phone **ducks its own Sound player**: when its speech player starts, the `<audio>` playing the computer's sound fades to the same `duck.level`, and comes back after the hold. It happens in the browser, at once, and needs nothing from the server. A device away never ducks the streams at home, so your music at home isn't turned down because Jarvis answered you on the phone.

Hands-free already drops Jarvis's voice when you talk over it ([Interrupting](hands-free.md#interrupting)). Ducking is the same idea the other way round, and the two don't conflict.

## Part 2: The computer's sound, anywhere

### System → Sound

The screen lists **what is playing now**, live (over the plugin's socket):

```
🔊 Sound                                              Output: Beats Pill ▾
──────────────────────────────────────────────────────────────────────────
 ● Spotify               Never Gonna…             ━━━━━●─   80 %   🎧 Listen
 ● Steam — Hades II      game                     ━━━●───   45 %   🎧 Listen
   Google Chrome         (quiet)                            70 %   🎧 Listen
 ─────
 🗣 Jarvis voice                                            100 %   Ducking: 30 % ▾
 🖥 Everything on Beats Pill                                        🎧 Listen
 ─────
 Devices:  This computer (here) · Pixel 8 · Chrome (away, listening to Spotify)
```

Each row has the app's name and icon (from PipeWire), a dot while it plays (level meters are [later](#later)), its volume (a slider), and **Listen**. "Everything" is all the sound going to the current output, Jarvis included. The devices line shows who is connected and what each is listening to, with Stop.

### Listening

**Listen** (or `sound__listen`) starts a **player** on the device. It goes on over other pages on the Jarvis bubble, as a [Read aloud](reading.md) reading does ([Bubble → Step 4](bubble.md#step-4-the-apps-one-voice)), and keeps playing with the phone's screen locked. How:

```
the app  ──►  pw-record --target <node>  ──►  ffmpeg (Opus)  ──►  GET /api/v1/plugin/sound/listen/<source>?token=…  ──►  <audio> on the phone
```

- **One recorder per source**, shared by every device listening to it, and **one encoder per listener** (Opus is light; each listener then gets a stream with its own start, which an Ogg file needs). The recorder starts with the first listener and stops a few seconds after the last one leaves.
- **An `<audio>` element**, not Web Audio, because that is what keeps playing in the background on Android, with the lock screen's play and pause (Media Session, showing the app's name). The cost is about **1 to 3 seconds of delay**. Fine for music and a game's sound, not for playing a game from away ([Later](#later)).
- **Opus in Ogg at 128 kbit/s** (`audio/ogg`), which Android Chrome plays; Ogg suits a stream with no end (no length, no index). Over WireGuard that is about 0.13 Mbit/s of the house's upload per listener.
- **A link token** in the URL, as the Workspace does for its videos ([Authentication → Link tokens](auth.md#link-tokens)): an `<audio src>` can't send the access token. It is for that one source, lasts 6 hours, and ends at sign-out. If refused after a long pause, the player gets a new link and carries on.
- **Silence keeps it alive**: when the app pauses, PipeWire stops sending, so the encoder is fed silence and the phone doesn't time out. It picks up when the sound comes back.
- **The source going away** (the app closed) ends the stream. The player says so and offers what is playing now.

### Starting it from a voice request

`sound__listen` plays on **the device you asked from** by default: the message carries the device's id, as the [bubble](bubble.md) already sends what is on the screen. Asked from the phone, the phone starts playing at once. Android Chrome allows it, since you have already tapped on that page (the microphone, Send).

Asked for **another device** ("send it to my phone" while you're at the computer): if that device has a Jarvis page open, it gets a `listen` event on its socket and shows a **Play** card (a browser won't start sound by itself on a page you haven't touched since it loaded); if not, the Play card waits for that device's next Jarvis page, and Jarvis tells you to open Jarvis there. The device is found by name ("my phone" is the one device that is away, or the one you named "phone").

### Only there, not here

While you listen from away, the music may still be playing out of the speakers at home. **"Only on this device"** on the player (or `only: true` on the tool) moves the app to a silent virtual output ("Jarvis away", made as "Jarvis voice" is), so it plays only to you. Stopping the last listener, the plugin stopping, or the plugin starting after a crash (from what its store recorded) **puts it back** on the output it was on.

## The tools: 🔊 Sound (`sound`)

| Tool             | Effect | What                                                                                                                                     |
| ---------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `sound__streams` | read   | What is playing: each stream's name, app, whether it is playing or quiet, its volume; the outputs; the devices and what each listens to. |
| `sound__volume`  | write  | One stream's volume (or Jarvis voice's), 0 to 1.5. The one before is in the result, so "put it back" works.                              |
| `sound__listen`  | write  | `{ source, device?, only? }`: start listening on a device (the asking one by default). `source` is a stream's name or `everything`.      |
| `sound__stop`    | write  | `{ device? }`: stop listening (and put back "only on this device").                                                                      |

None of them ask first: everything stays between your computer and your own signed-in devices, and each change can be put back. Starting the music itself (play, pause, next in Spotify) isn't here: that is [Later](#later) (media controls).

## Changes it makes, and putting them back

Everything Sound changes on the computer is recorded before it is made and put back ([undo for every app](undo-for-every-app.md)):

| Change                               | Put back                                                                             |
| ------------------------------------ | ------------------------------------------------------------------------------------ |
| An app ducked                        | Its volume restored after Jarvis speaks, after `duck.max`, and when the plugin stops |
| An app's volume set (screen or tool) | Not undone by itself (it is your choice); the volume before is kept, and shown       |
| An app moved to "Jarvis away"        | Moved back when listening stops, the plugin stops, or after a crash                  |
| The virtual outputs                  | Removed when the plugin stops (they are child processes)                             |

## Settings (`plugins.sound`)

| Setting          | Default | What                                                               |
| ---------------- | ------- | ------------------------------------------------------------------ |
| `voice.volume`   | `1.0`   | Jarvis voice's volume (up to 1.5). Also set from the screen.       |
| `duck.on`        | `true`  | Turn the rest down while Jarvis speaks.                            |
| `duck.level`     | `0.3`   | How far down, as a share of each stream's volume.                  |
| `duck.hold`      | `800`   | Milliseconds of quiet before the rest comes back up.               |
| `duck.max`       | `60000` | The longest a duck lasts without a fresh `speaking` from a device. |
| `listen.bitrate` | `128`   | Opus kbit/s for listening.                                         |

## What the plugin needs from the host

Things plugins don't have yet ([Plugins → Its screen](plugins.md#its-screen): "Not yet: routes of its own"):

1. **A route of its own** for the stream. The socket can't do it: Android's background playback needs a plain `<audio src>`. The plugin answers `get(path)` with a body; the host serves it.
2. **Link tokens** for that route, kept in the host as the Workspace has them: the screen asks for a link to one path (signed in), the route checks it. The plugin never sees a token.
3. **The asking device in a tool call's context** (`context.device`), from the message, so `sound__listen` knows where "here" is.
4. **A client hook for the speech player**: the Sound socket hears when the speech player starts and stops. The speech player is in the client, not the plugin, so the client sends `speaking` while the plugin is on.

The live list, the meters, `speaking` and the `listen` event go over the plugin's **socket**, which exists already.

## Difficulty

| Part                                                    | Difficulty   | Why                                                                                                                      |
| ------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------ |
| The "Jarvis voice" output, its volume, picked by itself | Small–medium | One child process; the speaker choice already exists. Needs trying in Chrome                                             |
| Ducking at home                                         | Medium       | Restoring volumes exactly, your changes during a duck, many devices, a lost message, crashes                             |
| Ducking on the phone                                    | Small        | A fade on the player's volume, in the browser                                                                            |
| Listing streams, volumes                                | Small        | `pw-dump` is JSON                                                                                                        |
| Listening from away                                     | Medium       | Recording is proven. The work: ffmpeg, sharing between devices, the silence, the player, the host's route and link token |
| The tools, and "send it to my phone"                    | Small–medium | The tools are thin; the device in the context and the Play card are the new parts                                        |
| "Only on this device"                                   | Small–medium | Moving and moving back, safely after a crash                                                                             |

**Overall: medium, and it makes sense.** Nothing in it is research: every piece is a standard PipeWire or ffmpeg tool, the hard part (one app's sound on its own) was tried on this machine, and WireGuard means no new way into the house. The risks are in the details: the Chrome catch (solved by "Jarvis voice") and Android's background playback (an `<audio>` element and Media Session).

## Architecture, and the build plan

Sound is a **plugin** and is built as one: [Plugins](plugins.md) (the contract, the host, its socket, its screen, its text), [Adding a feature](adding-a-feature.md) (the checklist), [Architecture](architecture.md) (the layers and the naming), [Tools](tools.md) (its provider and tools), [Client](client.md) (its screen), [Authentication → Link tokens](auth.md#link-tokens) (the stream's URL). Where it needs more of the host, the host grows, as the Browser made it grow.

**[Sound: the build plan](sound-build.md)** splits the work into packages with fixed contracts between them, so separate agents can build them at once, and says the order, the tests and where the owner tries each step.

## Later

- **Level meters** on System → Sound (a recorder per stream: too heavy for every row in the MVP).
- **Media controls** (play, pause, next, what song) through MPRIS over D-Bus: "play some music", "next song". The owner's choice: after the MVP.
- **Other browsers**: MP3 or AAC for an iPhone's Safari, chosen by `canPlayType`. The design already handles many devices.
- **Low delay** (WebRTC, or WebCodecs over the socket) for playing a game from away, with the screen.
- **Sending sound the other way**: the phone's microphone into the computer (talking in a game from away).
- **Choosing the output** an app plays on from the screen (the speakers or the headphones).
- **Satellites** ([Hands-free](hands-free.md)) playing the computer's sound in another room.
