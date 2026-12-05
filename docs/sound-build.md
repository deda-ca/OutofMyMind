# Sound: the build plan

> **On hold: a concept, not planned to build soon (2026-12-03).** This is a spec for thinking it through, kept for the future. Nothing here is scheduled; read it as an idea that was worked out, not as work to pick up.
>
> **Status: plan (2026-12-03), nothing built.** How [🔊 Sound](sound.md) is built: what it is is in the spec, this is how and by whom. The work is split into **packages** with fixed **contracts** between them, so separate agents can build them at the same time without waiting on each other. Package 0 goes first and alone; packages 1 to 9 can then run at once; package 10 brings them together and is where the owner tries it.

## The architecture it follows

Sound is a **plugin**. Nothing here is new architecture. Where the host needs more, it grows as it did for the Browser.

| Read                                                | For                                                                                                                                    |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| [CLAUDE.md](../CLAUDE.md)                           | The conventions every package keeps: `AppError` with i18n keys, zod on the server, `.ts` imports, no enums, English only, the commands |
| [Sound](sound.md)                                   | What is built, and every decision                                                                                                      |
| [Plugins](plugins.md)                               | The contract (`definePlugin`, `create`, `PluginInstance`), the host, the socket, the screen, the text, deploying, adding a plugin      |
| [Adding a feature](adding-a-feature.md)             | The layers in order and the checklist                                                                                                  |
| [Architecture](architecture.md)                     | The apps, the request flow, one domain name through every layer                                                                        |
| [Tools](tools.md)                                   | Providers, `defineTool`, effects, `ToolContext`                                                                                        |
| [Authentication → Link tokens](auth.md#link-tokens) | How an `<audio src>` is let in without the access token                                                                                |
| [Workspace](workspace.md)                           | The one route that streams media today (`mediaLink`, `media` in `apps/server/src/router.ts`): the model for the plugin's route         |
| [Read aloud](reading.md), [Client](client.md)       | How a reading shows on the Jarvis bubble, Bootstrap 6's class names, adding a screen                                                   |

Where the code goes:

```
apps/plugin/src/            the contract         + PluginBody, PluginInstance.get, ToolContext.device          (package 0)
apps/server/src/            the host             + the plugin route and its link (package 4), the device in a tool call (package 5)
apps/api/src/               the API client       + api.plugin.link / url (package 4), device on a message (package 5)
apps/client/src/            the app              + device.ts (5), sound.ts and the speech hook (7), the listen player (8), System → Sound's page (9)
plugins/sound/              the plugin
    index.ts                definePlugin: light, imports src/ in create                                       (0, filled in by 6)
    i18n/en.ts              its text, `plugin.sound.…`                                                        (0, each package adds)
    src/types.ts            the contracts: settings, wire messages, interfaces                                (0)
    src/graph.ts            pw-dump JSON → streams and outputs (pure)                                          (1)
    src/pipewire.ts         AudioSystem: pw-dump --monitor, wpctl, pw-metadata, pw-record                      (1)
    src/outputs.ts          the virtual outputs "Jarvis voice" and "Jarvis away" (pw-loopback)                 (1)
    src/ducker.ts           Ducker                                                                             (2)
    src/listening.ts        Listening: one recorder per source, an encoder per listener, silence, "only"        (3)
    src/devices.ts          Devices: who is connected, names, "my phone"                                       (6)
    src/session.ts          one screen's socket: the protocol                                                  (6)
    src/provider.ts         the tools                                                                          (6)
    src/sound.ts            Sound: puts the parts together, start and stop, get()                              (6)
    client/SoundPanel.vue   System → Sound, the plugin's own component                                         (9)
    tests/                  vitest, one file per src file
```

## How agents work on it

- **Read first**: CLAUDE.md, [Sound](sound.md), [Plugins](plugins.md), this plan's [contracts](#package-0-contracts-and-skeleton) and your package.
- **Own your files.** Each package lists the files it owns. Don't change another package's files. The shared catalogs (`plugins/sound/i18n/en.ts`, `apps/client/src/i18n/en.ts`) are the exception: add your keys in a block of your own, in key order, so merges are trivial.
- **The contracts are fixed.** `plugins/sound/src/types.ts` and the `apps/plugin` additions are package 0's. If one seems wrong, stop and say why in your report. Don't change it on your own: other agents are building against it.
- **Build against fakes.** Every interface in the contracts has a fake in `plugins/sound/tests/fakes.ts` (package 0), so no package waits for another to be finished.
- **Done means**: `npm run typecheck`, `npm test` and `npm run build` pass from the root; your tests cover your package's rules; one Conventional Commit per package (`feat(sound): …`) on its own branch, `sound/<n>-<name>`; and a short report listing what was built, what was tried for real and what wasn't, and anything the contracts got wrong.
- **Run nothing that changes the owner's sound** in automated tests. Real PipeWire is touched only by package 1's [manual check](#package-1-pipewire) and in package 10.

## Order

```
            ┌─► 1 PipeWire ─────┐
            ├─► 2 Ducker ───────┤
            ├─► 3 Listening ────┤
  0 ────────┼─► 4 Host: route ──┼──► 10 Together, and the owner tries it
contracts   ├─► 5 Host: device ─┤
            ├─► 6 Plugin core ──┤
            ├─► 7 Client: link ─┤
            ├─► 8 Client: player┤
            └─► 9 The screen ───┘
```

Merge 4 and 5 (the host) first, then any order. Each merges on its own: the plugin is off by default until package 10 (`enabledByDefault: false`).

---

## Package 0: contracts and skeleton

**One agent, alone, first. Small.** Everything else builds against what this writes, so it is written as the final shape, not a guess.

**Owns:** `plugins/sound/` (package.json, tsconfig.json, index.ts, i18n/en.ts, src/types.ts, tests/fakes.ts), the `apps/plugin/src` additions, the plugin's lines in `apps/server/src/plugins/registry.ts`, the server's dependencies, `LOG_MODULES` (`apps/shared`), `LOCAL_PACKAGES` (`scripts/deploy/deploy.ts`), the client catalog's import, `config.example.jsonc` (`npm run config-example`).

**Builds:**

1. The package as the Web's or the Browser's (`@jarvis/plugin-sound`, exports `.`, `./i18n`, `./client`; Vue as an optional peer). `index.ts`: `definePlugin({ id: 'sound', name: 'Sound', icon: '🔊', enabledByDefault: false, settings })`, and a `create` returning a provider with no tools for now (package 6 fills it in).
2. **The host's additions in `apps/plugin`** (types only; the server's side is packages 4 and 5):

    ```ts
    /** A body a plugin serves on its route (docs/sound-build.md): a type and the bytes, as they come. */
    export interface PluginBody {
        type: string;
        body: AsyncIterable<Uint8Array>;
    }
    // PluginInstance gains:
    /**
     * Serves `GET /api/v1/plugin/<id>/get/<path>` (public, with a link token the host checked for this path). Null: a
     * 404. The signal is aborted when the request closes: stop sending.
     */
    get?(path: string, query: Record<string, string>, signal: AbortSignal): Promise<PluginBody | null>;
    // ToolContext gains:
    /** The device the message came from (the browser's id, docs/sound.md, Devices), when it said. */
    device?: string;
    ```

3. **`src/types.ts`**, the contracts:

    ```ts
    // Settings (plugins.sound), every field with a default.
    export const SoundSettingsSchema = z.object({
        voice: z.object({ volume: z.number().min(0).max(1.5).default(1) }).default({ volume: 1 }),
        duck: z.object({ on: z.boolean().default(true), level: z.number().min(0).max(1).default(0.3), hold: z.number().int().min(0).default(800), max: z.number().int().min(1000).default(60000) }).default({ … }),
        listen: z.object({ bitrate: z.number().int().min(32).max(320).default(128), grace: z.number().int().min(0).default(5000) }).default({ … })
    });

    /** An app playing sound: a PipeWire stream node. `serial` is its id in a session; `id` changes, `serial` never repeats. */
    export interface SoundStream { id: number; serial: number; app: string; title: string; binary?: string; icon?: string; sink: string | null; running: boolean; volume: number; jarvis: boolean }
    /** An output (a sink). */
    export interface SoundSink { id: number; serial: number; name: string; description: string; isDefault: boolean; volume: number; jarvis: boolean }
    /** What a recorder records: one stream, or everything going to the default output. */
    export type SourceId = `stream:${number}` | 'everything';
    /** Raw sound from a recorder: 48 kHz, stereo, s16le. */
    export const PCM = { rate: 48000, channels: 2, bytesPerFrame: 4 } as const;

    /** All the plugin does to PipeWire (package 1 is the real one; tests/fakes.ts the fake). */
    export interface AudioSystem {
        start(): Promise<void>;                       // follows the graph (pw-dump --monitor), makes the virtual outputs
        stop(): Promise<void>;                        // ends the recorders and the virtual outputs
        streams(): SoundStream[];                     // now, without the plugin's own loopback streams
        sinks(): SoundSink[];
        onChange(listener: () => void): () => void;   // the graph changed (a stream came, went, started, stopped, a volume)
        setVolume(id: number, volume: number): Promise<void>;
        move(serial: number, sink: string | null): Promise<void>;  // null: back to where WirePlumber would put it
        record(source: SourceId, signal: AbortSignal): AsyncIterable<Uint8Array>;  // PCM; ends when the source goes
    }
    export const VOICE_SINK = 'jarvis-voice';   // "Jarvis voice"
    export const AWAY_SINK = 'jarvis-away';     // "Jarvis away": plays nowhere

    export interface Ducker {
        speaking(device: string, on: boolean): void;
        gone(device: string): void;                  // disconnected: counts as quiet
        readonly active: boolean;
        onChange(listener: () => void): () => void;
        recover(): Promise<void>;                     // at start: puts back what a crash left ducked (from the store)
        stop(): Promise<void>;                        // puts everything back
    }

    export interface Listening {
        open(source: SourceId, device: string, signal: AbortSignal): PluginBody;  // throws ListenError('notFound') when the source isn't there
        only(device: string, on: boolean): Promise<void>;                          // that device's source plays only there (moved to AWAY_SINK)
        stop(device: string): void;
        now(): ReadonlyMap<string, SourceId>;          // device → what it listens to
        onChange(listener: () => void): () => void;
        recover(): Promise<void>;                      // at start: moves back what a crash left on AWAY_SINK (from the store)
        stopAll(): Promise<void>;
    }

    // The socket (docs/sound.md). Browser → plugin:
    export type SoundClientMessage =
        | { type: 'hello'; device: string; name: string; here: boolean }   // first, always; here: it sees "Jarvis voice"
        | { type: 'speaking'; on: boolean }
        | { type: 'watch'; on: boolean }                                    // System → Sound is open: send `state`
        | { type: 'volume'; target: number | 'voice'; volume: number }      // a stream's serial, or Jarvis voice
        | { type: 'duck'; level: number }
        | { type: 'only'; on: boolean }
        | { type: 'stop' }
        | { type: 'rename'; device: string; name: string };
    // Plugin → browser:
    export type SoundServerMessage =
        | { type: 'state'; state: SoundState }
        | { type: 'listen'; source: SourceId; title: string; only: boolean }   // play this (a Play card if it can't start by itself)
        | { type: 'stop' }
        | { type: 'ended'; source: SourceId };                                  // the source went away
    export interface SoundState { streams: SoundStream[]; sinks: SoundSink[]; voice: { volume: number }; duck: { on: boolean; level: number; active: boolean }; devices: SoundDevice[] }
    export interface SoundDevice { id: string; name: string; here: boolean; connected: boolean; listening: SourceId | null; only: boolean; lastSeen: string }

    // The store's keys (host.store), checked with these schemas when read:
    //   'devices'  → Record<id, { name, here, lastSeen }>           (package 6)
    //   'voice'    → { volume }    'duck' → { level }                 (package 6: the screen's choices over the config's)
    //   'ducked'   → Record<serial, { app, volume }>                 (package 2: what to put back after a crash)
    //   'moved'    → Record<serial, { app, sink: string | null }>    (package 3: likewise)
    ```

4. **`tests/fakes.ts`**: `FakeAudioSystem` (streams and sinks set by the test, every `setVolume` and `move` recorded, `record` giving a stream the test writes into), `FakeDucker`, `FakeListening`, `FakeStore`, `FakeSocket`, a `PluginHost` made of fakes.

**Done when:** the plugin is listed with Sound off; turning it on in the config starts it with no tools; the three commands pass.

---

## Package 1: PipeWire

**Owns:** `src/graph.ts`, `src/pipewire.ts`, `src/outputs.ts`, their tests, `tests/fixtures/pw-dump*.json`.
**Implements:** `AudioSystem`.

- **`graph.ts`** (pure): `pw-dump` JSON → `SoundStream[]` and `SoundSink[]`. Streams are `media.class` `Stream/Output/Audio`; the app is `application.name`, else `node.name`; the title is `media.name`; the volume is the channel volumes' mean from the node's `Props` (cubic, as `wpctl` shows); `running` is the node's `state`; the sink comes from the links. `jarvis` marks the plugin's own: the loopbacks' streams, and nodes named `VOICE_SINK` and `AWAY_SINK`. Fixtures: record `pw-dump` on the owner's machine with music and Jarvis playing, and keep only what the tests need (app names are fine; no window titles of private things).
- **`pipewire.ts`**: one `pw-dump --monitor` child, its JSON stream parsed (objects arrive as changes: merge by id; `null` info removes one), `onChange` called, debounced 100 ms. `setVolume` with `wpctl set-volume <id> <v>`, `move` with `pw-metadata <id> target.object <serial>` (and `-d` to clear), `record` with `pw-record --target <serial> --rate 48000 --channels 2 --format s16 -` (for `everything`: the default sink with `stream.capture.sink=true`), killed on abort. Commands go through one injected `run`/`spawn`, so the tests check the arguments without PipeWire. Child processes are killed on `stop`, and when Jarvis exits.
- **`outputs.ts`**: the two virtual outputs as `pw-loopback` children: `--capture-props` `media.class=Audio/Sink node.name=jarvis-voice node.description="Jarvis voice"`, playback to the default output (and following it); "Jarvis away" with its playback side going nowhere (a null sink: `support.null-audio-sink`, or a loopback whose playback is muted). Restarted if one exits on its own, at most once a minute (logged).
- **Manual check** (`tests/manual/pipewire.ts`, run by hand, never by `npm test`): lists streams, sets a volume and back, records 2 s of one stream, makes both outputs and shows them in `wpctl status`.

**Done when:** the fixtures give the right streams; the arguments are right; the manual check works on the owner's machine (say so in the report, with what `wpctl status` showed).

---

## Package 2: the ducker

**Owns:** `src/ducker.ts`, `tests/ducker.test.ts`. **Implements:** `Ducker`. **Uses:** `AudioSystem` (the fake), the store, the settings, an injected clock (vitest's fake timers).

The rules ([Ducking](sound.md#ducking-the-rest-turned-down-while-jarvis-speaks)):

- Only devices that said `here: true` duck. The plugin passes only those to `speaking` (package 6), so the ducker just counts.
- **Down** when the first device starts speaking: every stream that isn't `jarvis`, to `volume × level`, in a 150 ms fade (5 steps). A stream that appears while ducked is ducked too.
- **Up** when the count is back at 0 and `hold` has passed with none speaking: a 400 ms fade back to each stream's volume before. If the owner changed a stream's volume while it was ducked (its volume isn't the one the ducker set), the owner's is kept and that stream isn't touched.
- **Never stuck**: `max` without a fresh `speaking(…, true)` comes back up; `gone(device)` counts as quiet; `stop()` puts everything back at once.
- **Crashes**: the volumes before are written to the store's `ducked` before the first change, and cleared after the last restore. `recover()` puts back what is there (matched by serial, and by app when the serial is gone), then clears it.
- `duck.on` false: `speaking` does nothing.

**Done when:** each rule above is a test.

---

## Package 3: listening

**Owns:** `src/listening.ts`, `src/silence.ts`, their tests. **Implements:** `Listening`. **Uses:** `AudioSystem` (the fake), the store, the settings, an injected `encode(bitrate)` that starts ffmpeg (the tests give a pass-through).

- **One recorder per source**, shared: started by the first `open` for it, stopped `listen.grace` after the last listener leaves.
- **One encoder per listener**: `ffmpeg -f s16le -ar 48000 -ac 2 -i pipe:0 -c:a libopus -b:a <bitrate>k -application audio -page_duration 20000 -f ogg pipe:1` (small pages, so it starts and flows at once). `open` returns `{ type: 'audio/ogg', body }`, the encoder's output. The signal aborting ends that listener only.
- **Silence keeps it alive** (`silence.ts`): between the recorder and each encoder, a pacer that writes the recorder's PCM as it comes and, when none has come for 100 ms, writes silence in real time (20 ms frames by the clock) until sound comes back. The phone then never stalls, even with the app paused.
- **A device listens to one source**: opening another stops its first. `now()` gives the map; `onChange` fires on every change.
- **The source going away** (the recorder ends): its listeners' bodies end, and `onChange` lets the plugin send `ended`.
- **Only there** (`only(device, on)`): the device's source (a stream, not `everything`) is moved to `AWAY_SINK`, with the sink it was on written first to the store's `moved`. Put back when that device stops, when the last listener of that source leaves, at `stopAll`, and by `recover()` at start.
- `ffmpeg` missing: `open` throws `ListenError('noEncoder')`. The tool says so in words.

**Done when:** sharing, per-listener encoders, the grace, silence pacing (fake clock), one source per device, `ended`, and "only" with the crash recovery are tests; one test runs real ffmpeg when it is installed (skipped otherwise) and checks that the output starts with `OggS`.

---

## Package 4: the host serves a plugin's route

**Owns:** the plugin routes in `apps/server/src/router.ts` (beside the plugin list), what `apps/server/src/plugins/index.ts` needs to reach an instance's `get`, `api.plugin.link`/`url` in `apps/api/src/api.ts`, the error keys and their text, `apps/server/tests/plugins.test.ts` additions, and `docs/plugins.md`'s "Its route" section.

- `GET /api/v1/plugin/:id/link?path=` (the **authed** router): `{ token, expireAt }` from `auth.linkToken(ctx, 'plugin:<id>:<path>')`. `404 api.plugin.notFound` when the plugin is off or has no `get`.
- `GET /api/v1/plugin/:id/get/*path?token=&…` (public): `auth.checkLink(token, 'plugin:<id>:<path>')`, then the instance's `get(path, query without token, signal)`; null is `404 api.plugin.notFound`. The body is piped as it comes, with the type, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Cache-Control: no-store`, no length. The signal is aborted when the request closes. A client going away is not an error (as the Workspace's `media`).
- `api.plugin.link(id, path)` and `api.plugin.url(id, path, token, query?)`, as `api.workspace.mediaUrl`.
- The token isn't logged (as the Workspace's isn't).

**Done when:** with a test plugin (in the test, not `plugins/`): off is 404, a bad token is 401, a good one streams, a request closing aborts the signal.

---

## Package 5: the host knows the device

**Owns:** `apps/client/src/device.ts`; `device` on the message types (`apps/api/src/types.ts`, beside each `screen?: ScreenContext`; `apps/server/src/types/conversation.ts`, beside `screen`); passing it to `ToolContext.device` (`apps/server/src/tools/toolset.ts` and what builds a toolset for a message); the bubble's and Conversations' send adding it; the tests.

- `device.ts`: `deviceId()`, a random id kept in `localStorage` (`jarvis.device`), and `deviceName()` from the browser ("Android · Chrome", "Linux · Chrome": `navigator.userAgentData` where there is one, else the user agent).
- The message's `device` is `z.string().max(64).optional()`, kept on nothing (not saved with the message), only passed to the tools of that reply.
- A scheduled task's reply has no device.

**Done when:** a tool in a test sees the device of the message that started the reply; the three commands pass.

---

## Package 6: the plugin's core

**Owns:** `src/devices.ts`, `src/session.ts`, `src/provider.ts`, `src/sound.ts`, `index.ts`'s `create`, the tools' text, their tests. **Uses:** the fakes of `AudioSystem`, `Ducker`, `Listening` (the real ones are put in by `create`).

- **`Devices`**: who is connected (a device can have several pages open: counted), `here`, names (from `hello`, kept in the store; a `rename` wins over later `hello`s), `lastSeen`. **Finding a device by words** for the tools: an id; a name; "my phone" or "phone" is the one connected device away, else the one whose name says phone or Android; more than one is a `ToolFailure` that lists them, so the model asks.
- **`session.ts`**: one socket. The first message must be `hello` (else it closes). Then `speaking` goes to the ducker only from devices `here`; `watch` sends `state` now and on every change (debounced 100 ms, only to watching sessions); `volume`, `duck`, `only`, `stop`, `rename` act; a closing socket is `ducker.gone`. Messages are checked with zod; a bad one is logged and skipped.
- **`Sound`**: makes the parts, `start()` (the audio system, `ducker.recover()`, `listening.recover()`, the voice volume put on "Jarvis voice"), `stop()` (in reverse), `socket(s)`, and `get(path, query, signal)`: `listen/<source>?device=<id>` is `listening.open`; anything else is null.
- **The tools** (`provider.ts`, `defineTool`, effects as in [the spec](sound.md#the-tools-sound-sound)): `sound__streams` (read), `sound__volume` (write, the volume before in the result), `sound__listen` (write: `{ source, device?, only? }`. The source by app name or title, or `everything`. The device is `context.device` by default. It sends that device's sessions `listen`. If the device has no page open, it is kept and sent at its next `hello`, and the tool says to open Jarvis there), `sound__stop` (write). A tool's failure is a `ToolFailure` in words.
- `index.ts` `create`: the real parts (packages 1 to 3), behind `await import`.

**Done when:** the protocol, finding a device, each tool (on the fakes), and `start`/`stop` order are tests.

---

## Package 7: the client's link

**Owns:** `apps/client/src/sound.ts`; a static "anyone speaking" on `SpeechPlayer` (`apps/client/src/components/speech-player.ts`); picking "Jarvis voice" in `apps/client/src/components/speakers.ts`; their tests.

- **`SpeechPlayer.speaking`**: a shared `ref<boolean>`, true while any player (`speech.ts`'s, `alerts.ts`'s, `voice-playback.ts`'s) is playing, false after its queue runs dry.
- **`sound.ts`**: while `pluginsOn` has `sound`, keeps one socket (`api.plugin.open('sound')`), reconnecting as the Browser's panel does. It sends `hello` (`deviceId()`, `deviceName()`, `here`), and `speaking` when `SpeechPlayer.speaking` changes (also on reconnect, if speaking). It passes `listen`, `stop` and `ended` to the listen player (package 8, through an event on `sound.ts`) and `state` to whoever watches. `here` is true when the browser lists an output labelled "Jarvis voice".
- **Picking "Jarvis voice"**: when the list of outputs has it and the owner chose no output on this device, the speech goes to it. The owner's choice always wins.

**Done when:** with a fake socket and fake outputs: the hello, `speaking` on and off, reconnecting, and the pick (and not overriding a choice) are tests.

---

## Package 8: the listen player

**Owns:** `apps/client/src/components/listen-player.ts` and how the Jarvis bubble shows it; the Play card; Media Session; ducking on the device; their text and tests.

- **Playing**: `api.plugin.link('sound', 'listen/<source>')`, then an `<audio>` element on `api.plugin.url(…, { device })`. On an error or a `401` after a long pause, get a new link once and carry on.
- **Where it shows**: on the Jarvis bubble, as a reading does (`docs/bubble.md`, Step 4: the ring, the title chip, the arc of buttons, the panel), on every page while listening: the source's name, pause and play, **Only on this device** (a toggle: sends `only`), Stop (sends `stop`). On `ended`: "Spotify stopped playing" and the list of what is playing now, to pick another.
- **Starting from `listen`**: `play()` at once; if the browser refuses (no tap on this page yet), a **Play** card in the bubble's panel.
- **Media Session**: the title (the app and what it says), play, pause, stop, so the lock screen shows it and its buttons work.
- **Ducking here**: while `SpeechPlayer.speaking`, the `<audio>`'s volume fades to `duck.level` (from the last `state`, else 0.3) in 150 ms, and back 800 ms after the speech stops, in 400 ms. In the browser, at once, with nothing from the server.

**Done when:** with a fake `<audio>` and socket: the link and the new link, the Play card when `play()` is refused, the controls' messages, the fade, and `ended` are tests. Trying it on the phone is package 10's.

---

## Package 9: System → Sound

**Owns:** `plugins/sound/client/SoundPanel.vue` (the plugin's own component: imports nothing of the client, gets `t` and `connect` as props, as `BrowserPanel.vue` does); `apps/client/src/pages/system/SoundPage.vue`; its lines in `pages/sections.ts`, `router.ts` and `icons.ts`; the menu text; tests.

- The page as `BrowserPage.vue`: the panel while the plugin is on, else a line saying it is off.
- The panel sends `watch` on and off, and shows `state` as [the spec's screen](sound.md#system--sound): what is playing (a dot while it plays, the app's name and title, a volume slider sending `volume`, **Listen**), "Everything", Jarvis voice's slider (0 to 150 %), the ducking slider (sends `duck`), and the devices (name, renamed in place, here or away, what each listens to, Stop). Level meters are [later](sound.md#later). **Listen** starts the listen player (package 8's) on this device.
- Bootstrap 6's classes, checked in `node_modules/bootstrap/dist/css/bootstrap.css` ([Client](client.md)).

**Done when:** given a `state`, it renders it, and each control sends its message (a test with a fake socket); the three commands pass.

---

## Package 10: together, and the owner tries it

**One agent, after the others are merged.** Owns nothing new: it connects, fixes what doesn't fit, and updates the docs.

1. Turn the plugin on by default (`enabledByDefault: true`), as the owner decides after trying it.
2. On the owner's machine, the [spec's order](sound.md), each step tried before the next:
    1. **System → Sound** lists what is playing, with music and a game going.
    2. **Jarvis at 130 % over music**: "Jarvis voice" in Chrome's outputs, picked by itself, its slider working.
    3. **Ducking**: music at 30 % while Jarvis speaks, back after; a volume changed during a duck kept; Jarvis stopped mid-sentence (kill the server) and the music back at the next start.
    4. **On the Android phone over WireGuard**: Listen, the screen locked for 5 minutes, the lock screen's controls, the app paused and played again (no stall), Jarvis speaking on the phone ducking the stream there.
    5. **By voice**: "what's playing?", "send the music to my phone" from the phone and from the computer (the Play card), "only on my phone", "turn the game down", "stop".
3. `docs/sound.md`'s status: what was tried and what wasn't. `docs/index.md`'s line, `docs/plugins.md` (the route, `ToolContext.device`), `docs/config.md` (the settings).

## Risks to watch

| Risk                                                                                 | Where | If it happens                                                                                        |
| ------------------------------------------------------------------------------------ | ----- | ---------------------------------------------------------------------------------------------------- |
| Chrome doesn't list "Jarvis voice", or lists it only after the microphone is allowed | 7, 10 | The microphone is allowed already (hands-free). Otherwise "here" falls back to the owner choosing it |
| `pw-loopback`'s sink doesn't follow the default output                               | 1     | `outputs.ts` follows `onChange` and restarts the loopback on the new default                         |
| A paused app's stream disappears instead of going quiet                              | 1, 3  | Treated as the source ending (`ended`); the player offers it again when it is back                   |
| Android stops an `<audio>` stream that is paused in the background                   | 8, 10 | Media Session keeps it; the silence keeps the stream flowing while the app is quiet                  |
| The ducker and the owner fighting over a volume                                      | 2     | The rule: a volume that isn't what the ducker set is the owner's, and is left alone                  |
