# Engines and models

> **Status: being built.** Step 1 of the [order of work](#order-of-work) (engines: file, processes, routes, screen) is built; step 2 is next. It borrows from `~/Projects/llama-cpp-config-gui` (the "old GUI"), keeping its process layer and leaving out its proxy.

Jarvis starts local AI engines (**Basalt, llama.cpp and audio.cpp**, and later stable-diffusion.cpp and perhaps speech.cpp), lists the models each one serves, and lets a conversation pick **one model from one engine** to reply. The reply is **streamed word by word** and **spoken aloud**, and you can **speak your message** instead of typing it: Jarvis is meant to be talked to. Engines are defined in **one hand-edited JSON file**. There is no editor at first.

## Goals

- **Start and stop engines** from Jarvis: one child process each, with its own command, arguments, environment and port. Show the status and the console output.
- **List every model from every engine** in one catalog. Each model is named by its engine and its own id, so the same model on two engines appears twice and you can choose between them.
- **Talk to a model** from Conversations: the echo becomes the selected model's reply, written word by word as it arrives.
- **Voice both ways:** your speech becomes the message (speech-to-text), and the reply is read aloud as it is written (text-to-speech). Both run on audio.cpp with the Qwen audio models.
- **Let other projects use the engines through one entry point**, the [gateway](#the-gateway-one-entry-point-by-path): `http://<jarvis>:6081/basalt/v1` for OpenAI clients and `http://<jarvis>:6081/basalt` for Anthropic clients. Each engine's own URL works too.
- **Keep it simple.** Configuration is JSON, and there are no parameter editors or generated config files yet.

**Not in scope (for now):** choosing an engine from the request body, translating between API dialects, token counts ([later](#token-counts-later)), parameter editors, GPU monitoring. Strata is not used.

## MVP

The first release is [steps 1 to 5 of the order of work](#order-of-work), and nothing else:

1. **Engines and their config:** `engines.jsonc`, start and stop (by hand or `autoStart`), status, logs, Reload.
2. **Jarvis responds, word by word:** pick an `engine/model` in a conversation, and its reply is streamed into the transcript as it is written.
3. **Jarvis speaks:** the reply is read aloud while it streams, one sentence at a time, through audio.cpp's text-to-speech.
4. **You speak:** hold the microphone button, talk, let go. audio.cpp's speech-to-text turns it into your message.
5. **One entry point:** the gateway, routing `/<engine>/…` to each engine, with `ai.gateway.host` as the local-network switch.

Engine kinds in the MVP: `basalt`, `llamacpp`, `audiocpp` and the generic `openai`. Everything under [Later](#later) and [Token counts](#token-counts-later) waits for a later release.

## The gateway: one entry point, by path

### Why not the old proxy

In the old GUI, the proxy (`src/server/proxy/`, about 1,700 lines) put one OpenAI port in front of every backend. It **read every request body** to pick the backend from the `model` field, translated requests for sd.cpp, and parsed responses, including streams, to record usage. That parsing and translation is where most of the bugs were.

None of that is needed:

- Every engine already serves **OpenAI** (`/v1/chat/completions`, `/v1/models`), and llama.cpp and Basalt also serve **Anthropic** (`/v1/messages`). Basalt reports `openai+anthropic` when it starts. Nothing needs translating.
- **The engine can be chosen from the path instead of the body.** `/basalt/...` goes to Basalt and `/llama/...` to llama.cpp. The gateway reads the first path segment and never looks at the body.

### What it is

It is still a reverse proxy, but one that only forwards. The first path segment is an engine `id`. The gateway removes that segment and passes the rest of the request to the engine unchanged, streaming in both directions:

```
POST http://jarvis:6081/basalt/v1/chat/completions   →  POST http://127.0.0.1:5554/v1/chat/completions
POST http://jarvis:6081/basalt/v1/messages           →  POST http://127.0.0.1:5554/v1/messages
GET  http://jarvis:6081/llama/v1/models              →  GET  http://127.0.0.1:7001/v1/models
GET  http://jarvis:6081/                             →  the engines, their status and their two base URLs (JSON)
```

| Client | Base URL |
| ------ | -------- |
| OpenAI SDK, Codex, most tools | `http://jarvis:6081/<engine>/v1` |
| Anthropic SDK, Claude Code (`ANTHROPIC_BASE_URL`) | `http://jarvis:6081/<engine>` |

**What it does**, in about 100 lines and with no new dependency (`node:http`):

- Pipes the request body to the engine and the engine's answer back, with `http.request` and `.pipe()`. Nothing is buffered, so a stream arrives exactly as the engine sends it, and a swap that takes a minute just waits.
- Drops hop-by-hop headers (`connection`, `keep-alive`, `transfer-encoding`, `upgrade`, `host`).
- **Checks the client's key and replaces it with the engine's.** The client sends a gateway key (`Authorization: Bearer` or `x-api-key`). The gateway removes it and adds the engine's own `apiKey`, if it has one. So clients never learn the engines' keys, and the engines can keep listening on `127.0.0.1`.
- **Cancels the engine's work when the client disconnects.** When the client's connection closes, the request to the engine is destroyed, so a cancelled generation stops instead of running to the end.
- Answers on its own only when it can't forward: an unknown engine (`404`), a stopped engine (`503`), a bad key (`401`), or an engine that can't be reached (`502`). The error body uses the shape the client expects, chosen from the path: Anthropic's `{ type: "error", error: { type, message } }` for `/v1/messages`, OpenAI's `{ error: { message, type } }` for everything else.
- Logs one line per request: the engine, method, path, status and duration. This is a basic record of use without reading any bodies.

**What it never does:** read or rewrite bodies, rename models, route by `model`, translate between dialects, or count tokens. If one of these is ever needed, it belongs in the engine or in Jarvis's own responder, not in the gateway.

### Its own port, plain HTTP

The gateway listens on **its own port**, separate from Jarvis's app port, but in the same Node process:

- **TLS.** Jarvis's app port is HTTPS with a self-signed certificate. Most SDKs and command-line tools reject that unless they are given the certificate (`NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, …). A plain HTTP port works with every tool.
- **Authentication.** The app's routes use short-lived access tokens from signing in, while tools need a fixed key. Putting them on separate ports keeps the two schemes apart, so a gateway key can never reach `/api`.
- **Exposure.** The gateway can be opened to the local network while the app stays local, or the reverse.

**Why not just open each engine to the network?** It would work, but then every engine needs its own key set its own way (on Basalt's command line, in llama.cpp's flags), each port has to be opened in the firewall, and other projects have to know every port. With the gateway, the engines stay on `127.0.0.1` and there is one port and one key.

**Why not nginx or Caddy?** A separate program to install and keep in step with `engines.jsonc`. Here the routes are the engine ids, so they change on **Reload** with nothing else to update.

### Settings (in `config.jsonc`, new `ai.gateway` section)

| Path | Default | Description |
| ---- | ------- | ----------- |
| `ai.gateway.enabled` | `true` | Run the gateway. |
| `ai.gateway.host` | `127.0.0.1` | Where it listens. `127.0.0.1`: this machine only. `0.0.0.0`: the local network too. This is the "local network" switch. |
| `ai.gateway.port` | `6081` | Its port. |
| `ai.gateway.keys` | `[]` | Accepted keys, each from `.env` (`["${JARVIS_GATEWAY_KEY}"]`). **Required when `host` is not `127.0.0.1`**: start-up fails without one, so the gateway is never open to the network with no key. Empty and local: no key needed. |

These go in `config.jsonc` rather than `engines.jsonc` because they describe the server, like its own port, and a change applies at the next start. Each engine can opt out with `"gateway": false` in `engines.jsonc`.

Jarvis's own replies (Conversations) **don't** go through the gateway. The responder calls the engine's `url` directly, since it's in the same process.

## Concepts

```mermaid
flowchart LR
    F["engines.jsonc"] --> E1["Engine: llama<br/>llama-server :7001"]
    F --> E3["Engine: basalt<br/>run.sh :5554"]
    E1 -->|"GET /v1/models"| M1["llama/qwen3-8b<br/>llama/gemma-3-12b"]
    E3 -->|"GET /v1/models"| M3["basalt/Qwen3.8-Flash-Next<br/>basalt/Inkling-2-Mini…"]
    M1 & M3 --> C["Catalog"]
    C --> P["Conversation's model picker"]
    P -->|"POST /v1/chat/completions"| E1
```

- An **engine** is one server process (or one that is already running elsewhere), reached at one URL. It has a **kind**, which tells Jarvis what the engine can do beyond plain OpenAI.
- A **model** is whatever the engine lists on `GET /v1/models`. Jarvis never sets models up itself: llama.cpp's router preset and `basalt_config.json` are named in the engine's arguments, as you would on the command line.
- A **model reference** is `"<engine id>/<model id>"`, for example `llama/qwen3-8b`. Engine ids are slugs without `/`, so the text is split at the first `/`, and model ids that contain slashes (`unsloth/Qwen3-8B-GGUF`) still work.

## The file: `<dataDir>/engines.jsonc`

The engines get a file of their own instead of a section in `config.jsonc`, for two reasons:

1. `config.jsonc` takes effect only when the server restarts, and a restart would stop every running engine. The engines file is reloaded on demand (**Reload** on the Engines screen), with no restart.
2. It changes often and has nothing to do with the server's own settings.

It works like `config.jsonc`: JSONC, `${NAME}` replaced from `.env` (for API keys), and checked by a zod schema. If the file is invalid when reloaded, the error is reported and the previous version stays in use. A missing file means no engines.

```jsonc
{
    // The model a new conversation uses. Optional.
    "defaultModel": "llama/qwen3-8b",

    // Voice: which audio models Jarvis listens and speaks with. Optional; without it the mic and speaker are hidden.
    "voice": {
        "stt": "audio/Qwen3-ASR",
        "tts": "audio/Qwen3-TTS",
        // Extra fields for each speech request, passed as is (voice preset, reference voice, instruction, language).
        "ttsOptions": { "language": "en" }
    },

    "engines": [
        {
            "id": "llama", // slug: [a-z0-9-], unique. Starts every model reference.
            "name": "llama.cpp",
            "kind": "llamacpp",
            "command": "/home/ueiricho/Programs/AI/llama.cpp/build/bin/llama-server",
            "args": ["--models-preset", "/home/ueiricho/.../router.ini", "--host", "127.0.0.1", "--port", "7001"],
            "env": { "CUDA_VISIBLE_DEVICES": "0,1,2,3" },
            "url": "http://127.0.0.1:7001",
            "autoStart": false
        },
        {
            // Its own run.sh sets PATH (venv, CUDA) and the working folder, then execs `basalt serve --config basalt_config.json "$@"`.
            "id": "basalt",
            "name": "Basalt",
            "kind": "basalt",
            "command": "/home/ueiricho/Programs/AI/basalt/run.sh",
            "args": ["--port", "5554"],
            "url": "http://127.0.0.1:5554",
            "autoStart": true
        },
        {
            // audio.cpp: models come only from its JSON file. Run from the checkout so it finds model_specs/.
            "id": "audio",
            "name": "audio.cpp",
            "kind": "audiocpp",
            "command": "/home/ueiricho/Programs/AI/audio.cpp/build/bin/audiocpp_server",
            "args": ["--config", "/home/ueiricho/Programs/AI/audio-cpp.json", "--port", "5455"],
            "cwd": "/home/ueiricho/Programs/AI/audio.cpp",
            "env": { "CUDA_VISIBLE_DEVICES": "0" },
            "url": "http://127.0.0.1:5455",
            "autoStart": true,
            "models": [
                { "id": "Qwen3-ASR", "task": "stt" },
                { "id": "Qwen3-TTS", "task": "tts" }
            ]
        },
        {
            // No command: already running somewhere (another machine, or the old GUI). Jarvis only talks to it.
            "id": "lab",
            "name": "Lab box",
            "kind": "openai",
            "url": "http://192.168.1.50:8080"
        }
    ]
}
```

| Field        | Required | Meaning |
| ------------ | -------- | ------- |
| `id`         | yes      | Slug, unique. Used in model references and URLs. |
| `name`       | yes      | Shown in the menu and the picker. |
| `kind`       | yes      | `basalt`, `llamacpp` or `openai` (generic). Later: `audiocpp`, `sdcpp`. See [Kinds](#kinds). |
| `url`        | yes      | The engine's base URL, without `/v1`. Jarvis connects to it, and the screen builds the copyable URLs from it. |
| `command`    | no       | The executable: an absolute path, or a name found on `PATH`. With no command, the engine is **unmanaged**: Jarvis never starts or stops it, and only talks to it. |
| `args`       | no       | The argv array, passed exactly as written. There is no shell and no quoting. |
| `cwd`        | no       | Working directory. By default, the command's folder. |
| `env`        | no       | Added to Jarvis's environment. |
| `apiKey`     | no       | Sent as `Authorization: Bearer …` (and as `x-api-key` for the Anthropic URL). Use `${NAME}`. |
| `apis`       | no       | `["openai", "anthropic"]`. The kind provides the default; set it to override. Only affects which URLs the screen shows. |
| `gateway`    | no       | `false` hides the engine from the [gateway](#the-gateway-one-entry-point-by-path). Default `true`. |
| `autoStart`  | no       | `true`: start the engine whenever Jarvis starts, including after **Restart server**. By default (`false`) it waits for **Start**. |
| `startTimeout` | no     | How long to wait for `/health` before giving up (default `5min`, because large models load slowly). |
| `models`     | no       | `[{ "id", "name"?, "task"? }]`. Declares the models up front, so they appear in the picker while the engine is stopped. When the engine is running, the list it reports is used, with `name` and `task` still taken from here. `task` is `chat` (default for chat kinds), `stt` or `tts` (see [audio.cpp](#audiocpp)). |

At the top level, besides `engines`: `defaultModel` (a chat model reference) and `voice` (`stt` and `tts` model references, and `ttsOptions`, merged into every speech request). A reload reports a reference that names no engine, or a model whose `task` doesn't match its use.

The port appears twice, once in `args` and once in `url`. That is on purpose: Jarvis does not need to understand each engine's flags. A reload warns when the port in `url` does not appear anywhere in `args` and both are set.

**Security.** The command line comes **only from this file**, which only the user can edit, in the data folder. The API can start or stop an engine by `id`, but nothing it receives becomes part of a command.

## Kinds

Jarvis never builds arguments from the kind. The kind only says what to expect from the engine:

| Kind       | APIs (default)       | Extras |
| ---------- | -------------------- | ------ |
| `openai`   | openai               | None. The fallback for anything that serves OpenAI. |
| `llamacpp` | openai, anthropic    | Router mode: `/v1/models` gives each model's `status.value` (loaded or not), and a request for an unloaded model loads it. Later: **Load/Unload** (`POST /models/load`, `/models/unload`), and the old GUI's log parser for tokens per second (`engines/llama.ts`). |
| `basalt`   | openai, anthropic    | Several models per server, one loaded at a time. It swaps on request and reports `status.value` on `/v1/models`, the same shape as llama.cpp's router. See [Basalt](#basalt). Later: **Load/Unload** (`POST /v1/load`, `/v1/unload` with `{ model }`), and tokens per second from its `done` lines. |
| `audiocpp` | openai (audio)       | Speech-to-text and text-to-speech (`/v1/audio/*`), not chat. Its models are offered as Jarvis's ears and voice, not in the chat picker. See [audio.cpp](#audiocpp). |
| `sdcpp`    | openai (images)      | Images, not chat. Later. |

### Basalt

Read from `~/Programs/AI/basalt` (`run.sh`, `basalt_config.json`, `src/serve/handler.py`, `src/docs/configuration/models.md`):

- **Skipping the Python server isn't practical.** `basalt serve` is a thin launcher (`src/program/cli/serve.cpp`). It changes to `src/` and **execs** `python -m serve.server --engine-bin src/bin/basalt --config …`, using `src/.venv/bin/python` if that exists and `python3` otherwise. The native engine (`basalt --serve`) has **no HTTP and doesn't read the JSON**. It speaks a line protocol over stdin and stdout (`GEN <max_new> <token ids>` → `T <id>` … `DONE`; see `serve/engine/process.py`). The Python server (about 12,700 lines) is what reads `basalt_config.json` (`serve/config.py`), serves OpenAI, Anthropic and Responses, applies the chat template, routes and swaps models, and manages slots, the conversation cache and vision. Launching the engine directly would mean rewriting all of that in Jarvis. The Python layer only handles requests; the GPU work is in the native engine, so it costs little.
- **Starting it.** `run.sh` adds `venv/bin` and `/usr/local/cuda/bin` to `PATH`, changes to the Basalt folder, and runs `exec src/bin/basalt serve --config basalt_config.json "$@"`. Using `run.sh` as the `command` keeps that setup in one place, and because of `exec` the PID Jarvis gets is Basalt's own.
- **Its config is its own.** `basalt_config.json` (`"version": 2`) lists the models (`model` file, `alias`, `gpu`, `kv`, `max-context`, …), shared `engine` settings, and `server` (`host`, `port`). The command line overrides the file, so the engine's `args` can pin the port (`--port 5554`) to match `url`. The file currently says `5554`, and the comment in `run.sh` still says `8000`.
- **Models.** `GET /v1/models` lists **every configured model**, loaded or not: `{ id: <alias or file name>, status: { value: "loaded" | "loading" | "unloaded" | "failed" } }`. A request names its model by alias. A request for an unloaded model queues and **swaps** (stop one engine process, start the next). The client just waits, so nothing in Jarvis has to load the model first. With one model configured, `model` can be left out.
- **Health.** `GET /health` answers `200` as soon as the HTTP server is up, **before the weights load**, with `{ loaded, loading, percent, swap }`. So "the engine is running" and "the model is loaded" are separate things. The Engines screen shows the engine's status from `/health` and each model's from `/v1/models`, with `percent` while loading.
- **APIs.** `/v1/chat/completions`, `/v1/responses` and `/v1/messages` (plus `count_tokens`). There is a stats page at `/`, and `/metrics` per model. OpenAI base: `http://127.0.0.1:5554/v1`. Anthropic base: `http://127.0.0.1:5554`.
- **API key.** Only on the command line (`--api-key` or `--api-key-file`); the config file refuses it. Clients send it as `Authorization: Bearer` or `x-api-key`. With a key, the engine's `args` take `"--api-key", "${BASALT_API_KEY}"` and `apiKey` holds the same `${BASALT_API_KEY}`.
- **Stopping.** `basalt` runs a Python server, which runs the engine as a child (`stop.sh` kills both). This is why Jarvis stops a **process group**, not one PID: see `ManagedProcess` below.
- **Long waits.** A swap or a first load can take a minute or more. Jarvis's chat request to an engine has no short timeout: it allows 10 minutes, and while streaming there is no limit as long as data keeps arriving.

### audio.cpp

Read from `~/Programs/AI/audio.cpp` (`app/server/api.md`, `model_specs/qwen3_*.json`), your `~/Programs/AI/audio-cpp.json`, and the old GUI's `docs/audio.md`:

- **Starting it.** `audiocpp_server --config <file>`. The config is required, and models **can only come from it**: there is no flag that adds one. CLI flags (`--host`, `--port`, `--device`, …) override the file. It finds `model_specs/` by walking up from its working folder, so `cwd` is the checkout (or `build/bin`). `CUDA_VISIBLE_DEVICES` picks the GPU.
- **Your models.** Today `audio-cpp.json` has `Qwen3-ASR` (family `qwen3_asr`, 1.7B, `mode: "streaming"`) and `Breeze-TTS-2`. The models folder also has **Qwen3-TTS** (`Qwen3-TTS-12Hz-1.7B-Base`, 0.6B and 1.7B), not in the config yet. Both Qwen3 families support `offline` and `streaming` modes. Qwen3-TTS does `tts`, `clone` (a 3-second reference voice) and `design` (a voice described in words), in 10 languages including English.
- **Its `task`.** The config's per-model `task` is a single string; your `"task": ["tts","clon","vdes"]` array is silently ignored and the model runs as `tts` (the old GUI's `docs/audio.md` §1.6). Fix this when Qwen3-TTS is added.
- **Speech-to-text:** `POST /v1/audio/transcriptions` (multipart `file`, `model`), OpenAI-compatible. With `stream=true` and a `mode: "streaming"` model it answers in SSE: `transcript.text.delta` events, then `transcript.text.done`. Qwen3-ASR wants mono 16 kHz; the client records it that way (see [Voice](#voice)).
- **Live speech-to-text:** `POST /v1/audio/transcriptions/live` takes raw PCM as a chunked request body while it answers, for text that appears while you are still talking. A **browser can't send that** (fetch can't stream a request body over HTTP/1.1), so it needs Jarvis in the middle: browser → WebSocket → Jarvis → chunked request → audio.cpp. That is [Later](#later); the MVP sends the recording when you let go of the button.
- **Text-to-speech:** `POST /v1/audio/speech` (`model`, `input`, plus model options such as `language`, `instruction`, `voice_ref`, a voice preset). By default it returns a WAV. With a `mode: "streaming"` model and `"response_format": "pcm", "stream_format": "sse"`, it streams `speech.audio.delta` events (base64 PCM) and `speech.audio.done`, so playback starts before the sentence is finished.
- **Models.** `GET /v1/models` lists the configured ids, each with its `task` (`asr`, `tts`), `mode`, `family` and `loaded` (checked on the running server). Jarvis reads `asr` as speech-to-text and `tts` as text-to-speech; a `task` declared on `models` in `engines.jsonc` wins.
- **Health.** `GET /health` → `{ status: "ok", models, version, … }`. With `lazy_load`, models load on first use, so the first sentence spoken after a start is slower.
- **One job at a time.** Without `--parallel-jobs`, a model busy with one request answers `503` to another, after `busy_timeout_ms`. Jarvis sends speech requests one after another, never in parallel (see [Voice](#voice)).

**speech.cpp** hasn't been used yet. If it serves the same OpenAI audio routes (`/v1/audio/speech`, `/v1/audio/transcriptions`), it can be an `openai` engine with `task` on its models and needs no code. If it doesn't, it becomes its own kind later.

### Kinds in code

Inside the server, a kind is a small object (`{ apis, defaultTask, parseModels(json) }`). Adding a kind means adding an object; there is no class hierarchy. This is a much smaller version of the old GUI's `EngineDriver` (`engines/driver.ts`).

## Server

### What we take from the old GUI

| Old GUI | Jarvis | What changes |
| ------- | ------ | ------------ |
| `engines/worker.ts` `ProcessWorker` | `apps/server/src/utility/process.ts` | Keep: SIGTERM then SIGKILL. Change: the engine is spawned **detached in its own process group** with its output going **to a log file, not through Jarvis**, so it can outlive Jarvis ([Engines outlive Jarvis](#engines-outlive-jarvis)). Stopping signals the whole group (`process.kill(-pid)`), so wrapper scripts and Basalt's Python server don't leave their engine children running. It is `running` only when `/health` answers, not as soon as it spawns. |
| `engines/manager.ts` `EngineManager` | `models/engine.ts` `EngineModel` | Keep: a map from id to process, a ring of recent log lines per engine, and `stopAll()`. Drop the legacy `LlamaConfig` spec and the migration. |
| `engines/args.ts` `splitArgs` | Not needed | `args` is already an array. |
| `engines/llama.ts` log and metrics parsing | Later, in the `llamacpp` kind | |
| `engines/strata.ts`, `strataDriver.ts`, `audio.ts`, `sd.ts`, `store.ts`, `launch.ts` | Not taken | These generate config files and convert between formats for the editors. The file names the configs directly instead. |
| `proxy/*` | Not taken | See [Why not the old proxy](#why-not-the-old-proxy). |

### `EngineModel`

```ts
/** One engine's state, as the screen sees it. */
interface EngineView {
    id: string; name: string; kind: EngineKind;
    managed: boolean;                 // has a command
    status: 'stopped' | 'starting' | 'running' | 'stopping' | 'failed' | 'unreachable';
    elsewhere: boolean;               // stopped as far as Jarvis knows, but its URL answers: started outside Jarvis
    outdated: boolean;                // running with what the file no longer says
    pid: number | null; startedAt: Date | null; exitCode: number | null; error: string | null;
    urls: { openai: string; anthropic?: string };   // through the gateway when it's on: http://jarvis:6081/llama/v1, http://jarvis:6081/llama
    directUrls: { openai: string; anthropic?: string }; // the engine itself: http://127.0.0.1:7001/v1, http://127.0.0.1:7001
    models: EngineModelInfo[];        // last known: discovered, or declared
}

interface EngineModelInfo {
    ref: string;                      // "llama/qwen3-8b"
    id: string;                       // "qwen3-8b"
    name: string;
    task: 'chat' | 'stt' | 'tts' | null; // declared on `models`, else reported (audio.cpp's `task`), else the kind's (chat kinds: chat)
    state: 'loaded' | 'loading' | 'unloaded' | 'failed' | null;    // llama.cpp's router and Basalt: `status.value`; audio.cpp: `loaded`
    source: 'engine' | 'file';
}
```

| Method | Does |
| ------ | ---- |
| `start()` / `stop()` | The model's own lifecycle: read the file, take back recorded engines, start the `autoStart` ones, watch them; stop watching (and the engines, with `stopOnExit`). |
| `list()` | Every engine with its status and models. A running engine's models are asked for when older than 10 s; an engine Jarvis doesn't have running is health-checked when older than 5 s (an unmanaged one is `running` or `unreachable`; a stopped one that answers is `elsewhere`). |
| `startEngine(id)` / `stopEngine(id)` | Throws `api.engine.notFound`, `api.engine.unmanaged`, `api.engine.alreadyRunning`, `api.engine.notRunning`, `api.engine.portInUse` (something else answers on `url` already), or `api.engine.startFailed` (no such command). |
| `log(id, after)` | The engine's log file from byte `after` on (at most 256 KB at a time), as lines, and the new offset. The first call (`after` absent) gets the last 64 KB. |
| `reload()` | Reads the file again. Returns the issues. A running engine keeps running with its old command until it is restarted. Removing an engine from the file stops it. |
| `catalog()` | Asks every running engine for `GET /v1/models` (2 s timeout, results cached for 10 s) and combines them with the declared models of stopped engines. |
| `chat(ref, messages, signal)` | Sends `POST <url>/v1/chat/completions` with `stream: true` and yields the text as it arrives (an async iterator over the engine's SSE). Aborting `signal` cancels the engine's request. Throws `api.engine.modelNotFound`, `api.engine.notRunning`, `api.engine.unreachable`, or `api.engine.replyFailed`. |
| `transcribe(audio)` | Sends a WAV to the `voice.stt` model (`POST /v1/audio/transcriptions`) and returns the text. Throws `api.engine.noVoice` when no STT model is set, plus the errors above. |
| `speak(text, signal)` | Sends one sentence to the `voice.tts` model (`POST /v1/audio/speech`, PCM over SSE) and yields its audio chunks. |

**Status.** `starting`: spawned and checking `GET <url>/health` every second. `running`: `/health` answered 200. `failed`: exited without being asked to, or the start timed out (the process group is then killed). Every 2 s Jarvis checks that each running engine's process is still alive, so an engine that dies is `failed` within seconds, whether Jarvis started it in this run or an earlier one. An unmanaged engine is either `running` or `unreachable`, checked when the screen asks.

### Engines outlive Jarvis

Jarvis can stop, crash or restart (and under `npm run dev`, `node --watch` restarts it on every server file save) without taking the engines with it. A model that took a minute to load stays loaded.

- **Detached, with output to a file.** Each engine is spawned with `detached: true` (its own session and process group, so Ctrl+C in Jarvis's terminal doesn't reach it), stdin closed, and stdout and stderr opened on **`<dataDir>/logs/engines/<id>.log`**. Nothing connects it to Jarvis's process, so it doesn't die with it (an engine writing into a closed pipe would). Each start moves the previous log to `<id>.1.log`. The Engines screen reads the file, so the output is there across restarts too.
- **Jarvis records what it started**, in `db.json` (`db.ai.engine`): `{ id, pid, startTime, spec, startedAt }` per running engine. `startTime` is the process's start time from `/proc/<pid>/stat`, so a PID reused by another program after a reboot is never mistaken for the engine. `spec` is a hash of the command, arguments, working folder and environment.
- **At start-up Jarvis takes its engines back.** For each record: if the process is alive and its start time matches, the engine is **adopted**. It is `running` (or `starting` until `/health` answers), and Stop works as for one started in this run. If its `spec` no longer matches `engines.jsonc`, it is shown as **outdated** ("restart to apply"). An engine whose entry was removed from the file is stopped. A record whose process is gone is dropped. Then the `autoStart` engines that aren't running are started.
- **Port already in use.** Starting an engine whose `url` already answers, and which Jarvis didn't record, fails with `api.engine.portInUse` instead of starting a second copy. The list shows such an engine as **Running outside Jarvis** (`elsewhere`), with the models it reports, so a copy started by hand or by the old GUI is visible: stop that copy to manage it from Jarvis.
- **When Jarvis stops**, the engines are stopped only when `ai.engines.stopOnExit` is on (in `config.jsonc`). Its default is **off in `development`** (saving a file doesn't touch the engines) and **on otherwise** (a shutdown or **Restart server** stops everything, and the `autoStart` engines come back). Either way, a crash leaves them running, and the next start adopts them.
- **Linux only** for adoption (`/proc`). Elsewhere, a recorded engine that is still alive is adopted by PID alone.

| Setting (`config.jsonc`) | Default | Description |
| ------------------------ | ------- | ----------- |
| `ai.engines.file` | `<dataDir>/engines.jsonc` | The engines file. |
| `ai.engines.stopOnExit` | off in `development`, else on | Stop the engines when Jarvis stops. A crash never stops them. |

Log module: `'Engine'` in `LOG_MODULES`. Starts, stops, exits, adoptions and failed health checks are logged at `info` or `warn`. The engine's own output goes only to its log file, so it does not fill Jarvis's log.

### Routes (area `ai`, domain `engine`, on the `authed` router)

| Route | Body | Answer |
| ----- | ---- | ------ |
| `GET /api/v1/ai/engine` | | `{ file, issues, defaultModel, engines: EngineView[] }` |
| `POST /api/v1/ai/engine/reload` | | `{ success, issues }` |
| `POST /api/v1/ai/engine/:id/start` | | `{ success }`. Returns right away; the status goes from `starting` to `running`. |
| `POST /api/v1/ai/engine/:id/stop` | | `{ success }` |
| `GET /api/v1/ai/engine/:id/log?after=<offset>` | | `{ text, offset, reset }`: the log from `after` on, and where to read next. `reset` when the file was replaced (a new start) since `after`. |
| `GET /api/v1/ai/engine/model` | | `{ defaultModel, models: EngineModelInfo[] }` |

The domain is `engine`, not `model`, because the server's "model" layer would turn `model` into `ModelModel` and `Model.model`. The model catalog is a sub-resource of the engines.

## Talking to a model (Conversations)

Conversations already asks a **responder** for each reply ([Conversations → Replies](conversations.md#replies)). Today `reply()` returns the whole text. For word-by-word replies it becomes a stream, and the send route becomes the start of that stream, as the Conversations doc already planned ("When replies are streamed, this route becomes the start of the stream and the shape changes with it").

```ts
/** Writes the assistant's reply, a piece at a time. */
interface Responder {
    reply(conversation: Conversation, signal: AbortSignal): AsyncIterable<string>;
}

class EngineResponder implements Responder {
    async *reply(conversation: Conversation, signal: AbortSignal): AsyncIterable<string> {
        const ref = conversation.model ?? this.engines.defaultModel() ?? throwNoModel(); // api.engine.noModel
        const messages = conversation.messages.map(({ role, text }) => ({ role, content: text }));
        yield* this.engines.chat(ref, messages, signal);
    }
}
```

`EchoResponder` yields its echo a word at a time, which keeps the tests (and the screen without an engine) honest.

### The stream

`POST /assistant/conversation` (new) and `POST /assistant/conversation/:id/message` answer with **`text/event-stream`** instead of JSON. Retry (`/reply`) does the same.

```
event: message    data: { "_id": "…", "message": { role: "user", … } }        // saved; for a new conversation, its id
event: delta      data: { "text": "Hello" }                                    // as many as the model writes
event: audio      data: { "seq": 0, "rate": 24000, "pcm": "<base64 s16le>" }  // only when speaking is on (see Voice)
event: done       data: { "message": { role: "assistant", text, model, … } }  // saved
event: error      data: { "key": "api.engine.notRunning" }                     // instead of done
```

- **The client reads it with `fetch`**, not `EventSource`: it must send a POST with the access token, which `EventSource` can't. Reading a streamed **response** works in every browser; only streaming a request is a problem.
- **The user's message is saved before the stream starts**, as today, so a failure loses nothing. The assistant's message is saved once, at `done`.
- **Stop.** The client aborts the fetch. Jarvis sees the connection close, aborts the engine's request (`signal`), and saves what was written so far with `stopped: true`. Speaking stops with it.
- An error before the first word is an `error` event; the transcript shows it under your message with **Retry**, as now. An error part-way saves the partial reply with `stopped: true` and then sends `error`.
- `apps/api` gets `api.conversation.send(id, text, { onDelta, onAudio, signal })`, which parses the events, so screens never touch the stream format.

**What's stored.** `ConversationSchema` gains `model?: string` (optional, so existing files load; a new conversation takes `defaultModel`; `PATCH /assistant/conversation/:id` accepts `{ model }`). Assistant messages gain `model?: string` (which model wrote it) and `stopped?: boolean`. User messages gain `voice?: true` when they were spoken.

- **Jarvis always uses OpenAI chat completions.** Every chat engine supports them, so Jarvis needs only one dialect. The Anthropic URLs are for other projects.
- llama.cpp's and Basalt's reasoning (`reasoning_content` deltas) are ignored at first, and never spoken. Later they are shown as a collapsible "thinking" block.

### The picker

A `<select>` above the message box, grouped by engine (one `<optgroup>` per engine). Only `chat` models are listed; the audio models are set in `voice`:

```
Model: [ llama.cpp ▸ qwen3-8b (loaded)        ▾ ]
         llama.cpp
           qwen3-8b            (loaded)
           gemma-3-12b
         Basalt — stopped
           Qwen3.8-Flash-Next  (from the file)
```

A model on a stopped engine is still listed, marked with its engine's status. Picking one saves it to the conversation. Sending to it fails with `notRunning` until the engine is started. Starting the engine automatically on the first message (`autoStart: "onDemand"`) is in [Later](#later).

## Voice

The point of Jarvis is talking to it. The MVP does both directions in the browser, with audio.cpp doing the work, and the `voice` settings in `engines.jsonc` naming the models. Without `voice`, the microphone and speaker buttons are hidden.

```mermaid
sequenceDiagram
    participant B as Browser
    participant J as Jarvis
    participant A as audio.cpp
    participant L as Chat engine
    B->>B: hold mic: record 16 kHz mono
    B->>J: POST /assistant/voice/transcribe (WAV)
    J->>A: POST /v1/audio/transcriptions
    A-->>J: text
    J-->>B: { text }
    B->>J: POST …/message { text, voice: true, speak: true }
    J->>L: chat, stream
    L-->>J: deltas
    J-->>B: event: delta …
    J->>A: speech, sentence 1 (PCM over SSE)
    A-->>J: audio chunks
    J-->>B: event: audio …
    B->>B: play chunks in order
```

### You speak (speech-to-text)

- **Push to talk.** Hold the microphone button (or a key) to record, let go to send. No wake word and no voice detection in the MVP.
- **Recording in the browser.** `getUserMedia` and an `AudioWorklet` capture the microphone, down-sample to **16 kHz mono 16-bit**, and wrap it as a WAV. That is what Qwen3-ASR wants, so the server never converts audio (no ffmpeg). The microphone needs a secure page, which Jarvis already is (HTTPS).
- **`POST /api/v1/assistant/voice/transcribe`** (domain `voice`, on the `authed` router): the WAV as the body (`audio/wav`, up to 25 MB, about 13 minutes), returns `{ text }`. It calls `engine.transcribe`.
- **The text goes into the message box** and is sent at once, marked `voice: true`. (An option later: show it first, to edit before sending.) Empty text (silence) sends nothing and says "Didn't catch that."
- The audio isn't kept. Only the text is saved, as the message.

### Jarvis speaks (text-to-speech)

- **Speaking is a toggle** next to the microphone (on by default when `voice` is set; remembered per browser). A message sent by voice is always spoken.
- **Jarvis does the speech, inside the reply's stream.** The send request says `speak: true`. As deltas arrive, Jarvis cuts the text into **sentences** (at `.`, `!`, `?`, `:` or a line break followed by a space or the end, with a minimum length so "e.g." and "3.5" don't cut). Each finished sentence goes to `engine.speak`, and its audio comes back to the browser as `audio` events in the same stream. One connection carries words and sound, already in order, and the stop button stops both.
  - Doing it on the server, not the browser, also keeps the door open for speaking through a device that isn't the browser (the Devices screen, later).
- **One sentence at a time.** audio.cpp runs one job per model, so sentences queue and are spoken in order. The text keeps streaming at full speed; the voice follows behind. The reply's `done` event comes after the last audio.
- **What's spoken is cleaned up first.** Markdown marks are removed, code blocks are skipped ("code shown on screen"), links are read as their text, and lists are read as sentences. Reasoning is never spoken.
- **Playback.** The browser decodes each chunk (base64 s16le at the `rate` given) into an `AudioBuffer` and schedules it right after the previous one with Web Audio, so there are no gaps between chunks or sentences. Stop clears the queue.
- **If speech fails**, the text still arrives: an `audio-error` event is shown as a small warning, and the reply is saved as usual.
- **Which voice.** `voice.ttsOptions` is merged into every speech request as is: `language`, an `instruction` ("Speak calmly…"), a voice preset, or a `voice_ref` for Qwen3-TTS's cloning. No voice picker in the MVP.

### Not in the MVP

Live transcription while you speak (WebSocket → `/v1/audio/transcriptions/live`), a wake word, voice activity detection (talk without holding a button), interrupting Jarvis by speaking over it, and speaking through other devices. See [Later](#later).

## Client: AI → Engines

A new area in the side menu, `ai` (heading "AI"), with one screen for now, `ai-engine` (`pages/ai/EnginePage.vue`):

```
Engines                                  engines.jsonc  [Reload]
┌──────────────────────────────────────────────────────────────┐
│ ● llama.cpp     llamacpp   running  pid 41872  2h 13m  [Stop] │
│   OpenAI     http://jarvis:6081/llama/v1   [copy]             │
│   Anthropic  http://jarvis:6081/llama      [copy]             │
│   Models     qwen3-8b (loaded) · gemma-3-12b                  │
│   ▸ Log                                                       │
├──────────────────────────────────────────────────────────────┤
│ ○ Basalt        basalt     stopped                    [Start] │
│   ...                                                         │
└──────────────────────────────────────────────────────────────┘
```

- The status refreshes every 2 s while the screen is open, and the open log every 1 s (`?after=`). The app has no live push yet. When conversations get streaming, the same mechanism (SSE) can replace the polling here.
- Problems from the last reload appear as a warning above the list.
- All text goes through `t()` (`ai.engine.*`, `menu.item.engine`, `api.engine.*`). There are no third-party resources.

## Order of work

Each step is complete and tested before the next, from the server to the API to the client. **Steps 1 to 5 are the [MVP](#mvp).**

1. ✅ **Engines: file, processes, routes, screen.** The `engines.jsonc` schema and loader, `ManagedProcess`, `EngineModel` (start, stop, log, reload, `autoStart`, `stopAll` at shutdown), the routes, `api.engine.*`, and the Engines screen, with Basalt, llama.cpp and audio.cpp entries. Tests: the schema and its issues, process start and stop against a fake engine (a small Node script that serves `/health`, `/v1/models`, a streamed `/v1/chat/completions`, and the audio routes), the routes.
2. **Streamed replies.** `catalog()`, `chat()` streaming, the streaming `Responder`, `EngineResponder`, the SSE send and retry routes, Stop, `model` on conversations and replies, the picker, `api.conversation.send` with `onDelta`. Tests: deltas arrive in order, the reply is saved at `done`, Stop saves a partial reply and cancels the engine's request, each error key.
3. **Jarvis speaks.** `speak()`, the sentence cutter and the text clean-up (both pure functions, well tested), `audio` events in the stream, the speaker toggle, Web Audio playback. Tests: sentence cutting on tricky text, speech requests never overlap, Stop ends the speech.
4. **You speak.** The `AudioWorklet` recorder and WAV encoder, `POST /assistant/voice/transcribe`, `transcribe()`, the microphone button. Tests: the WAV header and down-sampling, the route against the fake engine, empty transcripts.
5. **Gateway.** The `ai.gateway` settings, the second listener, the pass-through (keys, headers, streaming, cancel on disconnect, error shapes), and the gateway URLs on the Engines screen. Tests against the fake engine: a streamed answer arrives as sent, a client that disconnects ends the engine's request, the key is replaced, and a stopped or unknown engine gets the right error shape.
6. **Live voice.** WebSocket from the browser to Jarvis, piped to `/v1/audio/transcriptions/live` for text while you talk; then voice activity detection, a wake word, and interrupting Jarvis by speaking.
7. **Kind extras.** Load/Unload for llama.cpp and Basalt, tokens per second (llama.cpp from the old `engines/llama.ts`, Basalt from its `done` lines), start on demand.
8. **Token counts.** See [Token counts](#token-counts-later).

## Token counts (later)

**Not in the MVP.** This is recorded here so the design is ready when it's wanted. Token counts come from **what the engines already count**, not from reading the traffic, so the gateway stays a plain pass-through.

**What the engines report:**

- **Basalt:** `GET /metrics` (Prometheus, per model with `?model=NAME`): `basalt_prompt_tokens_total`, `basalt_generation_tokens_total`, `basalt_requests_finished_total`, `basalt_prefix_cache_hit_tokens_total`, `basalt_prompt_seconds_total`, `basalt_decode_seconds_total`. It also keeps running totals on disk across its own restarts (`basalt_config.totals*.json`).
- **llama.cpp:** `GET /metrics` with metrics on (`--metrics` or `LLAMA_ARG_ENDPOINT_METRICS=1`): `llamacpp:prompt_tokens_total`, `llamacpp:tokens_predicted_total`. **To check before building:** how router mode reports these (per model, or only for the router process).

These count every request, whether it came through the gateway, straight to the engine, or from Jarvis.

**Three tiers:**

| Tier | What | How | Verdict |
| ---- | ---- | --- | ------- |
| 1 | Tokens for each of Jarvis's own replies | The reply already carries `usage: { prompt_tokens, completion_tokens }`. Store it on the assistant message (`usage?: { input, output }`) and show it under the reply. | Build first. Almost free. |
| 2 | Totals per engine and model, by day | Every 30 s, read `/metrics` from each running engine. Add the increase since the last reading to that day's total for the engine and model in `db.json` (`db.ai.usage`). A counter that went down means the engine restarted, so its new value is the increase. Keep a capped number of days (like `MAX_SESSIONS`). The Engines screen shows tokens in and out for today, the week and all time. | Build next. Small, and covers all traffic. Can't tell which client used the tokens. |
| 3 | Per request or per client, at the gateway | Read a copy of each response for its `usage`. Anthropic streams always include it (`message_start`, `message_delta`). OpenAI streams include it only when the client sets `stream_options.include_usage`, so getting it anyway would mean **rewriting request bodies**. | Leave out. This is the old proxy again. If per-client numbers are ever needed, give each client its own gateway key and attribute requests by key, without parsing them. |

## Later

- An in-app editor for `engines.jsonc`, reusing the config editor (version hash, a copy kept before saving, issues).
- The old GUI's friendlier editors (llama.cpp parameters, audio configs), if editing JSON by hand stops being enough.
- GPU and VRAM panel (the old GUI's `gpu.ts`, `nvidia-smi`).
- Token counts: see [Token counts](#token-counts-later).
- Voice extras: live transcription, a wake word, voice activity detection, interrupting by speaking, a voice picker, editing a transcript before sending, speaking through other devices (the Devices screen), speech.cpp if it isn't OpenAI-compatible.
- stable-diffusion.cpp (`sdcpp`), for images.
- **Bringing over the existing setups, at the end:** the old GUI's `.config/engines.json` (llama.cpp, audio.cpp) and its generated router and audio configs.

## Decided

- **MVP:** engines and their config, replies streamed word by word, Jarvis speaking them, you speaking to it (push to talk), and the gateway ([MVP](#mvp)). Token counts wait for a later release.
- **Engines:** Basalt and llama.cpp for chat, audio.cpp (Qwen3-ASR, Qwen3-TTS) for voice. Strata is not used. speech.cpp later, if needed.
- **Basalt** is the `basalt` kind, started through its `run.sh` (see [Basalt](#basalt)).
- **Engines outlive Jarvis.** Output goes to a log file, Jarvis records the engines it started and takes them back when it starts again (also after a crash), and `ai.engines.stopOnExit` decides whether stopping Jarvis stops them (off in development). Then the `autoStart` engines that aren't running are started.
- **Your audio.cpp config** (Qwen3-TTS, the `task` array) is sorted out later; the code is built for Qwen3-ASR and Qwen3-TTS.
- **The existing JSON setups** are dealt with at the end ([Later](#later)).
- **Basalt keeps its Python server.** The native engine has no HTTP and doesn't read the JSON ([Basalt](#basalt)).
- **One entry point, by path.** A pass-through gateway on its own port (`/<engine>/…`), with no body parsing ([The gateway](#the-gateway-one-entry-point-by-path)).
- **Local network is a setting:** `ai.gateway.host` (`127.0.0.1` or `0.0.0.0`). It requires a key when the gateway is open to the network. The engines themselves stay on `127.0.0.1`.

## Open questions

1. **A combined `/v1/models` at the gateway's root?** It would list every engine's models as `engine/model`, which some tools could use to browse them. But a request for one of those names would then have to be routed by the body's `model`, which is the old proxy again. The proposal leaves it out: each engine's base URL has its own `/v1/models`.
