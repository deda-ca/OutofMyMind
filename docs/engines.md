# Engines and models

> **Status: being built.** Steps 1 to 4 of the [order of work](#order-of-work) are built (engines: file, processes, routes, screen; streamed replies in Conversations, with each reply's stats; Jarvis speaking them; you speaking, live, through [Dictation](dictation.md)), and so are [llama.cpp's models](#llamacpp-models-the-router-preset), [audio.cpp's models](#audiocpp-models-the-config-file), [adding and editing engines on the screen](#adding-and-editing-engines-on-the-screen) and [cloud engines](#cloud-engines-openai-and-anthropic) (OpenAI, Anthropic and OpenAI-compatible services). It borrows from `~/Projects/llama-cpp-config-gui` (the "old GUI"), keeping its process layer and leaving out its proxy.

Jarvis starts local AI engines (**Basalt, llama.cpp and audio.cpp**, and later stable-diffusion.cpp and perhaps speech.cpp), lists the models each one serves, and lets a conversation pick **one model from one engine** to reply. The reply is **streamed word by word** and **spoken aloud**, and you can **speak your message** instead of typing it: Jarvis is meant to be talked to. Engines are **settings records** in the database ([Settings](settings.md)), set on AI → Engines (**Add engine**, **Edit**, **Delete**) or on System → Configuration, each change kept with its history. Beside the local engines, a **cloud engine** (OpenAI, Anthropic, or any OpenAI-compatible service) can answer too, clearly marked as sending your messages off the machine.

## Goals

- **Start and stop engines** from Jarvis: one child process each, with its own command, arguments, environment and port. Show the status and the console output.
- **List every model from every engine** in one catalog. Each model is named by its engine and its own id, so the same model on two engines appears twice and you can choose between them.
- **Talk to a model** from Conversations: the echo becomes the selected model's reply, written word by word as it arrives.
- **Voice both ways:** your speech is typed into the message as you say it (live speech-to-text, [Dictation](dictation.md)), and the reply is read aloud as it is written (text-to-speech). Both run on audio.cpp or llama.cpp, with the model chosen in a picker.
- **Let other projects use the engines through one entry point**, the [gateway](#the-gateway-one-entry-point-by-path): `http://<jarvis>:6082/basalt/v1` for OpenAI clients and `http://<jarvis>:6082/basalt` for Anthropic clients. Each engine's own URL works too.
- **Keep it simple.** An engine's settings are JSON, set on the Engines screen; llama.cpp's and audio.cpp's models have their own dialogs.

**Not in scope (for now):** choosing an engine from the request body, translating between API dialects at the gateway, token totals across all traffic ([later](#token-counts-later); each of Jarvis's own replies shows its counts already), parameter editors, GPU monitoring. Strata is not used.

## MVP

The first release is [steps 1 to 5 of the order of work](#order-of-work), and nothing else:

1. **Engines and their settings:** the `ai` settings, start and stop (by hand or `autoStart`), status, logs, Reload.
2. ✅ **Jarvis responds, word by word:** pick an `engine/model` in a conversation, and its reply is streamed into the transcript as it is written. Under each reply: the model, the tokens it wrote, tokens per second and how long it took; by the message box, how full the model's context is.
3. ✅ **Jarvis speaks:** the reply is read aloud while it streams, one sentence at a time, through audio.cpp's text-to-speech.
4. ✅ **You speak:** press the microphone, talk, and the words are typed at the cursor as you say them; Enter sends. See [Dictation](dictation.md).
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
POST http://jarvis:6082/basalt/v1/chat/completions   →  POST http://127.0.0.1:5554/v1/chat/completions
POST http://jarvis:6082/basalt/v1/messages           →  POST http://127.0.0.1:5554/v1/messages
GET  http://jarvis:6082/llama/v1/models              →  GET  http://127.0.0.1:7001/v1/models
GET  http://jarvis:6082/                             →  the engines, their status and their two base URLs (JSON)
```

| Client                                            | Base URL                         |
| ------------------------------------------------- | -------------------------------- |
| OpenAI SDK, Codex, most tools                     | `http://jarvis:6082/<engine>/v1` |
| Anthropic SDK, Claude Code (`ANTHROPIC_BASE_URL`) | `http://jarvis:6082/<engine>`    |

**What it does** (`apps/server/src/models/gateway.ts`, `GatewayModel`; `node:http`, no new dependency):

- Pipes the request body to the engine and the engine's answer back. Nothing is buffered, so a stream arrives exactly as the engine sends it, and a swap that takes a minute just waits (there is no time limit on an answer).
- Drops hop-by-hop headers (`connection`, `keep-alive`, `transfer-encoding`, `upgrade`, `te`, `trailer`, `host`) both ways.
- **Checks the client's key and replaces it with the engine's.** The client sends a gateway key (`Authorization: Bearer` or `x-api-key`), compared in constant time. The gateway always removes it, and adds the engine's own `apiKey` (as both headers), if it has one. So clients never learn the engines' keys, an engine never sees a gateway key, and the engines can keep listening on `127.0.0.1`. With no keys set (only allowed on `127.0.0.1`), nothing is checked.
- **Cancels the engine's work when the client disconnects.** When the client's connection closes before the answer ends, the request to the engine is destroyed, so a cancelled generation stops instead of running to the end. Tried on llama.cpp: the reply stops.
- Answers on its own only when it can't forward: a missing or wrong key (`401`, `authentication_error`), an unknown engine, one with `"gateway": false`, or one [turned off](#turning-an-engine-off) (`404`, `not_found_error`), an engine that isn't running (`503`, `api_error`: a managed engine whose URL refuses the connection, with "still starting" while it starts), or one that can't be reached (`502`, `api_error`). The error body uses the shape the client expects, chosen from the path: Anthropic's `{ type: "error", error: { type, message } }` for `/v1/messages`, OpenAI's `{ error: { message, type, code } }` for everything else. These messages are in English and are not i18n keys: they are read by SDKs and tools, not shown by the client.
- The status Jarvis has for an engine never blocks a request: it is always tried, and the status only explains a refused connection. So a copy of an engine started outside Jarvis is reached too.
- `GET /` (with the key) lists the engines it offers: `{ engines: [{ id, name, kind, status, urls: { openai, anthropic } }] }`.
- Logs one line per request (log module `Gateway`): the engine, method, path, status, duration and the client's address. `499` means the client went away before the answer ended. This is a basic record of use without reading any bodies.
- **Its port can be taken.** Then the error is logged and the gateway stays off: Jarvis still starts, and the Engines screen says the gateway is off and shows the engines' own URLs.

**What it never does:** read or rewrite bodies, rename models, route by `model`, translate between dialects, or count tokens. If one of these is ever needed, it belongs in the engine or in Jarvis's own responder, not in the gateway.

### Its own port, plain HTTP

The gateway listens on **its own port**, separate from Jarvis's app port, but in the same Node process:

- **TLS.** Jarvis's app port is HTTPS with a self-signed certificate. Most SDKs and command-line tools reject that unless they are given the certificate (`NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, …). A plain HTTP port works with every tool.
- **Authentication.** The app's routes use short-lived access tokens from signing in, while tools need a fixed key. Putting them on separate ports keeps the two schemes apart, so a gateway key can never reach `/api`.
- **Exposure.** The gateway can be opened to the local network while the app stays local, or the reverse.

**Why not just open each engine to the network?** It would work, but then every engine needs its own key set its own way (on Basalt's command line, in llama.cpp's flags), each port has to be opened in the firewall, and other projects have to know every port. With the gateway, the engines stay on `127.0.0.1` and there is one port and one key.

**Why not nginx or Caddy?** A separate program to install and keep in step with the engine settings. Here the routes are the engine ids, so they change when the settings do, with nothing else to update.

### Settings (`ai.gateway`)

| Path                 | Default     | Description                                                                                                                                                                                                                                                                                 |
| -------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ai.gateway.enabled` | `true`      | Run the gateway.                                                                                                                                                                                                                                                                            |
| `ai.gateway.host`    | `127.0.0.1` | Where it listens. `127.0.0.1`: this machine only. `0.0.0.0`: the local network too. This is the "local network" switch.                                                                                                                                                                     |
| `ai.gateway.port`    | `6082`      | Its port (6080 is the app, 6081 the client's dev server).                                                                                                                                                                                                                                   |
| `ai.gateway.keys`    | `[]`        | Accepted keys, each from `.env` (`["${JARVIS_GATEWAY_KEY}"]`), at least 16 characters. **Required when `host` is not `127.0.0.1`, `localhost` or `::1`**: the config doesn't validate without one, so the gateway is never open to the network with no key. Empty and local: no key needed. |

These are settings next to the engines (`ai.gateway`), and a change applies at the next start, since they describe the server, like its own port. Each engine can opt out with `"gateway": false` in its settings.

Jarvis's own replies (Conversations) **don't** go through the gateway. The responder calls the engine's `url` directly, since it's in the same process.

## Concepts

```mermaid
flowchart LR
    F["settings: ai.engines"] --> E1["Engine: llama<br/>llama-server :7001"]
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

## The settings: `ai`

The engines, the default model and the voice models are the **`ai` settings**, kept in the database: a record per engine (`settings.engine`) and one for the rest of the section (`settings.section`), each change with its history ([Settings](settings.md)). (They started in a file of their own, `engines.jsonc`, then moved into `config.jsonc`'s `ai` section; since 2026-12-04 they are settings, which apply at once and can be undone.) Secrets stay in `.env`, referred to as `${NAME}`, or in the Vault; the llama.cpp models, which are edited in a dialog, are data in the database.

- **Edit it** on AI → Engines (**Add engine**, and **Edit** and **Delete** on each engine: see [Adding and editing engines on the screen](#adding-and-editing-engines-on-the-screen)), or on System → Configuration (a form with a block per engine, or the JSON). Each engine's ⋯ menu still has **Open in Configuration**, which opens the Configuration page at that engine, outlined.
- **It applies at once.** A change is given to the engines as it is saved ([Settings → The settings model](settings.md#the-settings-model)): a new engine appears, a changed one shows **Restart to apply** while it runs, and an engine removed or turned off is stopped. **Reload** on AI → Engines applies them again. A change that would make the section invalid is refused, saying why. An engine that can't be read at start is left out, and System → Configuration lists why.
- It is JSON with `${NAME}` replaced from `.env`, checked by the schema in `apps/server/src/config.ts` and `types/engine.ts`, which also gives the form its descriptions.

```jsonc
// The ai settings, as System → Configuration shows them
{
    "ai": {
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
                "args": ["--host", "127.0.0.1", "--port", "7001"],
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
                "autoStart": true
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
    }
}
```

| Field          | Required | Meaning                                                                                                                                                                                                                                                                                                                     |
| -------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`           | yes      | Slug, unique. Used in model references and URLs.                                                                                                                                                                                                                                                                            |
| `name`         | yes      | Shown in the menu and the picker.                                                                                                                                                                                                                                                                                           |
| `kind`         | yes      | `llamacpp`, `audiocpp`, `openai` (anything that serves OpenAI's API, a cloud service included) or `anthropic` (Anthropic's Messages API), or a plugin's (`basalt`). Later: `sdcpp`. See [Kinds](#kinds).                                                                                                                    |
| `url`          | yes      | The engine's base URL, without `/v1`. Jarvis connects to it, and the screen builds the copyable URLs from it.                                                                                                                                                                                                               |
| `command`      | no       | The executable: an absolute path, or a name found on `PATH`. With no command, the engine is **unmanaged**: Jarvis never starts or stops it, and only talks to it.                                                                                                                                                           |
| `args`         | no       | The argv array, passed exactly as written. There is no shell and no quoting.                                                                                                                                                                                                                                                |
| `cwd`          | no       | Working directory. By default, the command's folder.                                                                                                                                                                                                                                                                        |
| `env`          | no       | Added to Jarvis's environment.                                                                                                                                                                                                                                                                                              |
| `apiKey`       | no       | Sent as `Authorization: Bearer …` (and as `x-api-key` for the Anthropic URL). Use `${NAME}`. A key typed on AI → Engines goes in the Vault instead (`vaultKey`).                                                                                                                                                            |
| `vaultKey`     | no       | Written by AI → Engines: the name of the engine's API key in the [Vault](vault.md#api-keys) (the engine's `id`). The key itself is never in the file. With it, `apiKey` is ignored.                                                                                                                                         |
| `apis`         | no       | `["openai", "anthropic"]`. The kind provides the default; set it to override. Only affects which URLs the screen shows.                                                                                                                                                                                                     |
| `modelDir`     | no       | llama.cpp preset: the folder relative model paths start from (see [Paths](#llamacpp-models-the-router-preset)). Absolute. Default: the folder it runs in.                                                                                                                                                                   |
| `preset`       | no       | llama.cpp and audio.cpp: its models are set up on AI → Engines → **Models**, and Jarvis writes the file it reads and adds `--models-preset` (llama.cpp; see [llama.cpp models](#llamacpp-models-the-router-preset)) or `--config` (audio.cpp; see [audio.cpp models](#audiocpp-models-the-config-file)). Needs a `command`. |
| `enabled`      | no       | `false` [turns the engine off](#turning-an-engine-off) without deleting it: never started, its models can't be chosen, not on the gateway. Default `true` (left out of the file when on).                                                                                                                                   |
| `gateway`      | no       | `false` hides the engine from the [gateway](#the-gateway-one-entry-point-by-path). Default `true`.                                                                                                                                                                                                                          |
| `autoStart`    | no       | `true`: start the engine whenever Jarvis starts, including after **Restart server**. By default (`false`) it waits for **Start**.                                                                                                                                                                                           |
| `startTimeout` | no       | How long to wait for `/health` before giving up (default `5min`, because large models load slowly).                                                                                                                                                                                                                         |

Beside `engines` in `ai`: `defaultModel` (a chat model reference), `voice` (`stt` and `tts` model references, and `ttsOptions`, merged into every speech request) and `stopOnExit`. A reload reports a reference that names no engine or an engine that is turned off, or a model whose `task` doesn't match its use.

### Turning an engine off

An engine can be **turned off** without deleting it: `"enabled": false` in its block, set by the **On/Off** switch on its card or the **Enabled** switch in its dialog. It stays in the list with all its settings (its preset and its key too), but nothing uses it:

- **It is never started.** Not by `autoStart`, not by **Start** (the card offers none; the route answers `409 api.engine.disabled`), and not on demand. Turned off while it runs (Jarvis started it, or took it back), it is **stopped**, as an engine removed from the settings is: the save reads the settings again (`reload()`), which stops it. At start-up, a recorded engine still running from before whose engine is now off is **stopped, not adopted**, and the log says so (`A running engine is disabled …: stopping it, not taking it back.`). A copy started outside Jarvis is left alone: Jarvis never started it. It isn't health-checked or asked for its models while off, so a cloud engine is not called.
- **Its models can't be chosen.** They are left out of every model list: the picker under the message box, the agent's model (Agents), the speech and listening models on AI → Voices and in the voice button's bubble. All of them are built from one function (`modelGroups`, `apps/client/src/pages/assistant/common/conversation.ts`), which leaves out the engines that are off. A llama.cpp or audio.cpp engine's card still lists its preset's models.
- **What already points at one is kept, not changed:** a conversation's model, `ai.defaultModel`, `ai.voice.stt`/`tts`, the voice choice, an agent's model. Sending to it fails with `409 api.engine.disabled` ("… is disabled. Turn it on on AI → Engines to use it."), in the reply's `error` event as `notRunning` is, and so does speaking or dictating with one. The picker, the agent dialog and the voice pickers show such a choice as "<model> (engine disabled)" (the model button with a ⊘ in place of its icon), and a reload reports a default or voice model on an engine that is off as a warning.
- **The gateway doesn't offer it:** `/<id>/…` answers `404 not_found_error` as for an unknown engine or one with `"gateway": false`, and the gateway's root leaves it out.
- **Turning it back on doesn't start it**, `autoStart` or not: `autoStart` means "start when Jarvis starts", and a switch that set a model loading for minutes would surprise. Press **Start** (or restart Jarvis, for an `autoStart` one). Its models are offered again at once, and a choice that pointed at one works again.

The port appears twice, once in `args` and once in `url`. That is on purpose: Jarvis does not need to understand each engine's flags. A reload warns when the port in `url` does not appear anywhere in `args` and both are set.

**Security.** The command line comes **only from the settings**, which only the signed-in user can change: on System → Configuration, or on AI → Engines. The routes that write it are on the `authed` router like every other; the model has no tool that reaches them. Starting and stopping go by `id`.

## Kinds

Jarvis never builds arguments from the kind, except the file its models are written to (`--models-preset`, `--config`) when they are set up here. The kind says what to expect from the engine. `openai`, `anthropic`, `llamacpp` and `audiocpp` are the core's; a **plugin can bring a kind** ([Engine plugins](engine-plugins.md)), as Basalt's does:

| Kind        | APIs (default)    | Extras                                                                                                                                                                                                                                                                                 |
| ----------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openai`    | openai            | None. The fallback for anything that serves OpenAI: a server on this machine or the network, or a [cloud service](#cloud-engines-openai-and-anthropic) (OpenAI, OpenRouter, Groq, …).                                                                                                  |
| `anthropic` | anthropic         | Anthropic's Messages API (`/v1/messages`), for Claude: Jarvis's replies go through [the Anthropic dialect](#the-anthropic-dialect). Health and models: `GET /v1/models`. Normally a [cloud engine](#cloud-engines-openai-and-anthropic).                                               |
| `llamacpp`  | openai, anthropic | Router mode: `/v1/models` gives each model's `status.value` (loaded or not), and a request for an unloaded model loads it. Later: **Load/Unload** (`POST /models/load`, `/models/unload`), and the old GUI's log parser for tokens per second (`engines/llama.ts`).                    |
| `basalt`    | openai, anthropic | **The Basalt plugin's.** Several models per server, one loaded at a time. It swaps on request and reports `status.value` on `/v1/models`, the same shape as llama.cpp's router. Its models can be set up here, in llama.cpp's dialog. See [Basalt](basalt.md). Later: **Load/Unload**. |
| `audiocpp`  | openai (audio)    | Speech-to-text and text-to-speech (`/v1/audio/*`), not chat. Its models are offered as Jarvis's ears and voice, not in the chat picker. See [audio.cpp](#audiocpp).                                                                                                                    |
| `sdcpp`     | openai (images)   | Images, not chat. Later.                                                                                                                                                                                                                                                               |

### Basalt

Basalt is a kind a plugin brings: the 🪨 [Basalt plugin](basalt.md), on by default. What Basalt is (its Python server, `run.sh`, `/health` before the weights load, its swaps, its API key only on the command line) and how its models are set up here are in [Basalt](basalt.md).

### audio.cpp

Read from `~/Programs/AI/audio.cpp` (`app/server/api.md`, `model_specs/qwen3_*.json`), your `~/Programs/AI/audio-cpp.json`, and the old GUI's `docs/audio.md`:

- **Starting it.** `audiocpp_server --config <file>`. The config is required, and models **can only come from it**: there is no flag that adds one. CLI flags (`--host`, `--port`, `--device`, …) override the file. It finds `model_specs/` by walking up from its working folder, so `cwd` is the checkout (or `build/bin`). `CUDA_VISIBLE_DEVICES` picks the GPU.
- **Your models.** The old GUI's file (`~/Programs/AI/ui/.config/audio-audio-cpp.json`) has `Qwen3-ASR` (family `qwen3_asr`, 1.7B, `mode: "streaming"`) and `Qwen3-TTS` (family `qwen3_tts`, 1.7B base): [import them](#audiocpp-models-the-config-file) from it. Both Qwen3 families support `offline` and `streaming` modes. Qwen3-TTS does `tts`, `clone` (a 3-second reference voice) and `design` (a voice described in words), in 10 languages including English.
- **Its `task`.** The config's per-model `task` is a single string; your `"task": ["tts","clon","vdes"]` array is silently ignored and the model runs as `tts` (the old GUI's `docs/audio.md` §1.6). The models dialog has one `task` box, and reads a list as its first item (with a warning).
- **Speech-to-text:** `POST /v1/audio/transcriptions` (multipart `file`, `model`), OpenAI-compatible. With `stream=true` and a `mode: "streaming"` model it answers in SSE: `transcript.text.delta` events, then `transcript.text.done`. Qwen3-ASR wants mono 16 kHz; the client records it that way (see [Voice](#voice)).
- **Live speech-to-text:** `POST /v1/audio/transcriptions/live` takes raw PCM as a chunked request body while it answers, for text that appears while you are still talking. A **browser can't send that** (fetch can't stream a request body over HTTP/1.1), so Jarvis is in the middle: browser → WebSocket → Jarvis → chunked request → audio.cpp ([Dictation](dictation.md)).
- **Text-to-speech:** `POST /v1/audio/speech` (`model`, `input`, plus model options such as `language`, `instruction`, `voice_ref`, a voice preset). By default it returns a WAV. With a `mode: "streaming"` model and `"response_format": "pcm", "stream_format": "sse"`, it streams `speech.audio.delta` events (base64 PCM) and `speech.audio.done`, so playback starts before the sentence is finished.
- **Models.** `GET /v1/models` lists the configured ids, each with its `task` (`asr`, `tts`), `mode`, `family` and `loaded` (checked on the running server). Jarvis reads `asr` as speech-to-text and `tts` as text-to-speech; an engine that reports no task is taken as chat (or, for an `openai` engine, whatever its kind says).
- **Health.** `GET /health` → `{ status: "ok", models, version, … }`. With `lazy_load`, models load on first use, so the first sentence spoken after a start is slower.
- **One job at a time.** Without `--parallel-jobs`, a model busy with one request answers `503` to another, after `busy_timeout_ms`. Jarvis sends speech requests one after another, never in parallel (see [Voice](#voice)).

**speech.cpp** hasn't been used yet. If it serves the same OpenAI audio routes (`/v1/audio/speech`, `/v1/audio/transcriptions`), it can be an `openai` engine with `task` on its models and needs no code. If it doesn't, it becomes its own kind later.

### audio.cpp models: the config file

audio.cpp reads its models from one JSON file (`--config`), so it gets the same dialog as llama.cpp's preset (**AI → Engines → Models**), and writes JSON where llama.cpp's writes an INI. With `"preset": true` on an `audiocpp` engine, Jarvis writes `<dataDir>/system/engines/<id>.json` and starts the engine with its `command` and `args` followed by `--config <that file>`. Take `--config` out of `args` (a warning says so).

- **The dialog**: the models on the left (and **Server settings**, the top level of the file), the one picked on the right. Each model has an **On/Off** button (Off: kept, left out of the file), its **name** (the `id` clients ask for), **model file** (`path`), **family**, **task** and **mode**, notes (kept in Jarvis only: JSON has no comments), and its other settings as **rows** (key, value, On/Off, delete). The second view, **JSON**, shows what the settings make in the file (read only). Duplicate, remove, and Save work as in llama.cpp's dialog.
- **Rows** are JSON keys: `lazy`, `slots`, `busy_timeout_ms`, and an option of a map as `map.option` (`load_options.…`, `session_options.attention`, `default_request_options.language`), written inside that map as text. Numbers and flags are written as such for the keys that are (`threads`, `lazy`, …); a flag with no value is `true`. Keys with no row (`voice_presets`, `default_voice_preset`, `live_ingest`, `frontend_options`) go in each **Other keys** box, as a JSON object.
- **Import from a file…** reads an audio.cpp config (a path on the machine Jarvis runs on) into the dialog, to look at: nothing is saved until Save. Its models are added under free names; its server settings are added where there is no row of that key; `host` and `port` come in Off (the engine's arguments and URL say where it listens, and a command-line value beats the file's); a `task` list is read as its first item.
- **Paths** are kept as typed and written **absolute** (audio.cpp would read a relative one from the folder of its config file, which is not where the models are): the model file and `voice_dir` / `model_spec_override` from the engine's `modelDir` (else the folder it runs in), and each `voice_ref` of the voice presets. `~/` is the home folder.
- **Saving** checks: names unique (whatever the case); file, family required; the model's own fields are not rows; whole numbers where the key is one; the other keys are a JSON object. Missing files are warnings; **starting** the engine refuses a missing file of a model that is On (`api.engine.missingFiles`). A running engine keeps the file it started with: the dialog says to restart, and the engine is marked outdated, when the saved JSON differs (a note does not change it).
- **Where it lives**: the models are in the database (`ai.audioPreset`), the types in `apps/server/src/types/audio.ts`, the JSON writer and reader in `@jarvis/shared` (`audioConfigText`, `parseAudioConfig`), and the routes are `GET`/`PUT /api/v1/ai/engine/:id/audio` and `POST …/audio/import` (`{ file }`). The On/Off button on the engine card uses `POST …/preset/enabled`, as llama.cpp's does.

### llama.cpp models: the router preset

> The same dialog, routes and rules set up the models of any kind that says how to write them ([Engine plugins](engine-plugins.md#its-models-the-same-dialog-its-own-file)): Basalt's are written as its JSON ([Basalt](basalt.md#its-models-set-up-here)). What follows is llama.cpp's; the **Loads** column is llama.cpp's only.

llama.cpp's router (`llama-server` with no model) serves several models, loading each when it is asked for. Their settings come from a preset file, an INI (`--models-preset`). With `"preset": true` on a `llamacpp` engine, **Jarvis owns that file**: the models are set up in a dialog, kept in the database (`db.ai.preset`), and written to `<dataDir>/system/engines/<id>.ini`. The INI is written and read by `@jarvis/shared` (`apps/shared/src/preset.ts`), the one piece of code both the server and the dialog use.

**On the engine's card.** The models are a table. The name and aliases come first; then, grouped at the end, the badges (what it is, `chat`, and its state, `loaded` while the router has it); then two columns of buttons that line up from row to row: **Loads** (`At startup` or `On demand`) and **Router** (On/Off). `At startup` writes the model's own `load-on-startup` setting (On, as a bare flag); `On demand` switches that row Off (a comment), or adds `load-on-startup = false` when the shared settings turn it on. It is the same setting as in the model's rows, nothing new is stored. The router reads it when it starts, so a running one says **Restart to apply**. The OpenAI and Anthropic URLs are links that open in a new tab, beside the copy button. Off means kept in the list but left out of the INI, so the router never sees it; the whole row is faded. **Click a model's name** and the dialog opens straight at that model. The **Models** button opens it at the first one.

**Name and alias are separate.**

- The **name** is the model's identity here and the INI section `[name]`; the router reports it as the model's `id`, and Jarvis lists it by it (`llama/<name>`). Names are unique, whatever the case.
- The **alias** is llama.cpp's own `alias` argument (written as `alias = …` in the section): another name a client may ask for. Empty for none; several are comma-separated.
- Checked against a real router: `GET /v1/models` shows `id = name` with `aliases: [alias]`, and a request for either one reaches the model.
- **Variants of one model.** To try the same model several ways, give the variants the **same alias** and different names, and keep **one On at a time**. Clients ask for the alias and get whichever is On; Jarvis can still pick a variant by its name. **Duplicate** copies a model with a new name ("… copy") and starts the copy **Off** when it has an alias.
- **The rule.** Among the models that are **On**, an alias can't be another model's name or alias, or the model's own name. llama.cpp enforces this by refusing to start at all (checked: _"failed to initialize router models: alias 'tiny' for model 'tiny-b' conflicts with alias of model 'tiny-a'"_), so Jarvis refuses it when you save or press On, naming the clash. Models that are Off clash with nothing.

**The dialog** has two tabs over the same data; a change in one shows in the other.

- **Settings.** A list of models on the left, with **Shared settings** first (the INI's `[*]`, which every model starts with; a model's own setting wins), and the picked one on the right: On/Off, Duplicate, Remove, name, alias, model file (`.gguf`), notes, and its settings. A vision projector is an ordinary setting, `mmproj = /path/to/mmproj.gguf`.
- **Rows or INI.** Above a model's settings (and the shared ones) a **Rows / INI** switch shows the same list either way; the choice stays as you go from model to model. INI is that list as the lines llama.cpp reads in the model's section: `key = value` is a setting, a bare `key` a flag (read back from `= true`), `## Name` a header, `; key = value` (or `#`) a setting that is off. The model's own fields (`model`, `alias`) and `[sections]` are errors there (they have their own boxes), and a comment that isn't a setting is dropped with a warning (notes have their own box). The text is applied as you type **while it reads**; a line it can't read is shown with its number, nothing is applied, Save is off, and you can't switch to Rows or another model until it is fixed. Pasting lines from a command-line or another INI is how settings are brought in in bulk. (The whole file isn't shown: the INI Jarvis writes is `<dataDir>/system/engines/<id>.ini`.)

**The settings table** (Settings tab): each row has a **handle** (three dots) first, then the argument and value, an **On/Off button**, and a delete button.

- **Headers.** **Add a header** adds a row with just a name, to separate groups of settings (GPU & Offload, Sampling, …). It is written to the INI as a `## Name` comment (a blank name as `##`) and has no effect on llama.cpp. In the data, a header is a row with `header: true`, no argument, and its name in `value`.
- **Moving.** Drag a row by its handle to where it should go (the row fades and a line shows where it will land), or focus the handle and press Up or Down. Headers move like settings. It is the browser's own drag and drop, so it works with a mouse and not on a touch screen; the arrow keys work everywhere. The handle is a `<span>` rather than a button because Firefox can't drag a button.
- **Trying values**: every setting has its own On/Off button, so a setting can stay in the list, off, while another value is tried, without deleting and typing it again. A setting that is off has its whole row faded (still editable); it comes back to about 75% only while a text box in it has the focus, not when its On/Off button was just clicked.

**Paths.** The preset keeps paths **as typed**, and the INI gets them **absolute**, so moving the models is a one-line change. The engine's **`modelDir`** setting (in `ai.engines`, absolute) is where relative paths start; without it, the folder the engine runs in.

- A model file starting without `/` is relative to `modelDir` (`Qwen/qwen3-8b.gguf`). `/…` and `~/…` are used as they are.
- A file setting (`mmproj`, `model-draft`, `chat-template-file`, `lora`, `control-vector`, `model-vocoder`, `grammar-file`, `json-schema-file`, and their short forms) starting `./` or `../` is relative to **the model file's folder**: `mmproj = ./mmproj-BF16.gguf`. Without `./`, it is read like a model file (from `modelDir`). Shared settings have no model file, so their `./` starts from `modelDir`. Other settings are never touched.
- **Checks.** Every file named (the model, and each file setting) is checked once resolved. Saving only **warns** (an unmounted disk, or a model that is Off, may wait): the field is marked, and the list shows a warning icon. **Starting the engine refuses** with `422 api.engine.missingFiles` naming each file, but only for those the router would read: a model that is On, and a setting that is On. Off ones are ignored.

**Saving** checks the preset (names unique and INI-safe; an alias free among the models that are On; nothing on two lines; `model` and `alias` only in their own fields; a header with no argument), stores it, and writes the INI at once. A file that doesn't exist is a warning, not an error (see Paths). Leading dashes on a setting are dropped (`--ctx-size` is `ctx-size`).

**The INI** Jarvis writes: `version = 1`, a comment saying Jarvis wrote it, `[*]` with the shared settings (when there are any), then one section per model that is On: its notes as `;` comments, `model = …`, `alias = …`, then its settings in order (`mmproj` among them). A flag is written `= true`.

**Starting the engine** writes the INI as it is now, then runs the engine's `command` and `args` followed by `--models-preset <dataDir>/system/engines/<id>.ini`.

**A running router keeps the models it started with.** Saving, or pressing On/Off, while it runs says "Stop and start llama.cpp to use it", and the card shows **Restart to apply**. That check looks at what llama.cpp would actually read, so a change to a **header, a note, or a setting that is Off** (all comments in the file) does not ask for a restart.

**Routes** (on the `authed` router): `GET /api/v1/ai/engine/:id/preset` → `{ engine, file, global, models, text, updatedAt }`; `PUT …/preset` with `{ global, models }` → `{ success, text, warnings, restart }`; `POST …/preset/enabled` with `{ name, enabled }` → `{ success, restart }` (the On/Off button; `409 api.engine.presetInvalid` for an alias clash); `POST …/preset/startup` with `{ name, loadOnStartup }` → `{ success, restart }` (the Loads button). `POST …/preset/import` with `{ file }` → `{ global, models, warnings }`: the engine's own file read by its kind, not saved, for **Import** (Basalt's; llama.cpp has none, `409 api.engine.noImport`). An engine without `"preset": true` answers `409 api.engine.noPreset`; one whose plugin is off, `409 api.engine.kindOff`.

**Older data.** A model saved before names and aliases were separate has no `name`: its old alias is read as its name, with no alias, so its INI section and what clients ask for are unchanged. A vision projector saved in its own field (before it was a setting) is read as the model's first `mmproj` setting, which writes the same INI line in the same place. Both are rewritten in the new form the next time the preset is saved.

**Later:** a fuller argument list with descriptions (the old GUI's `params.json`).

Tried on this machine: Qwen3.6-35B-A3B set up with the old GUI's settings (CUDA2 and CUDA3, tensor split, 262k context, MTP drafting), started by Jarvis, loaded, and answered on both `/v1/chat/completions` and `/v1/messages` (about 126 tokens/s). The alias behaviour above was tried on a real router with a small model on the CPU.

### Kinds in code

Inside the server, a kind is a small object, not a class: `{ kind, apis, task, healthPath, plugin, preset, models }`. The registry, `EngineKinds` (`utility/engine-kinds.ts`, `ENGINE_KINDS`, `kindInfo(kind)`), holds the core's (`CORE_KINDS`) and the ones the plugins in the registry bring, refuses two of one name, and is what `EngineKindSchema` checks a kind against: an engine of a kind it doesn't know is left out of the settings, with the reason. `models` says how models set up here become the engine's file (`EngineModelsDefinition`: llama.cpp's INI is `LLAMA_MODELS`; Basalt's JSON is its plugin's). `GET /api/v1/ai/engine/kinds` lists them for the screen. Adding a kind: [Plugins → Adding an engine kind](plugins.md#adding-an-engine-kind). This is a much smaller version of the old GUI's `EngineDriver` (`engines/driver.ts`).

## Server

### What we take from the old GUI

| Old GUI                                                                              | Jarvis                               | What changes                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `engines/worker.ts` `ProcessWorker`                                                  | `apps/server/src/utility/process.ts` | Keep: SIGTERM then SIGKILL. Change: the engine is spawned **detached in its own process group** with its output going **to a log file, not through Jarvis**, so it can outlive Jarvis ([Engines outlive Jarvis](#engines-outlive-jarvis)). Stopping signals the whole group (`process.kill(-pid)`), so wrapper scripts and Basalt's Python server don't leave their engine children running. It is `running` only when `/health` answers, not as soon as it spawns. |
| `engines/manager.ts` `EngineManager`                                                 | `models/engine.ts` `EngineModel`     | Keep: a map from id to process, a ring of recent log lines per engine, and `stopAll()`. Drop the legacy `LlamaConfig` spec and the migration.                                                                                                                                                                                                                                                                                                                       |
| `engines/args.ts` `splitArgs`                                                        | Not needed                           | `args` is already an array.                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `engines/llama.ts` log and metrics parsing                                           | Later, in the `llamacpp` kind        |                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `engines/strata.ts`, `strataDriver.ts`, `audio.ts`, `sd.ts`, `store.ts`, `launch.ts` | Not taken                            | These generate config files and convert between formats for the editors. The file names the configs directly instead.                                                                                                                                                                                                                                                                                                                                               |
| `proxy/*`                                                                            | Not taken                            | See [Why not the old proxy](#why-not-the-old-proxy).                                                                                                                                                                                                                                                                                                                                                                                                                |

### `EngineModel`

```ts
/** One engine's state, as the screen sees it. */
interface EngineView {
    id: string;
    name: string;
    kind: EngineKind;
    managed: boolean; // has a command
    status: 'stopped' | 'starting' | 'running' | 'stopping' | 'failed' | 'unreachable';
    elsewhere: boolean; // stopped as far as Jarvis knows, but its URL answers: started outside Jarvis
    outdated: boolean; // running with what the file no longer says
    pid: number | null;
    startedAt: Date | null;
    exitCode: number | null;
    error: string | null;
    urls: { openai: string; anthropic?: string }; // through the gateway when it's on: http://jarvis:6082/llama/v1, http://jarvis:6082/llama
    directUrls: { openai: string; anthropic?: string }; // the engine itself: http://127.0.0.1:7001/v1, http://127.0.0.1:7001
    models: EngineModelInfo[]; // what the running engine reports; a llama.cpp preset's models, on or off, even while it is stopped
}

interface EngineModelInfo {
    ref: string; // "llama/qwen3-8b"
    id: string; // "qwen3-8b"
    name: string;
    task: 'chat' | 'stt' | 'tts' | null; // reported by the engine (audio.cpp's `task`), else the kind's (chat kinds: chat)
    state: 'loaded' | 'loading' | 'unloaded' | 'failed' | null; // llama.cpp's router and Basalt: `status.value`; audio.cpp: `loaded`
    source: 'engine' | 'file';
}
```

| Method                               | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `start()` / `stop()`                 | The model's own lifecycle: read the file, take back recorded engines, start the `autoStart` ones, watch them; stop watching (and the engines, with `stopOnExit`).                                                                                                                                                                                                                                                                                                                                                |
| `list()`                             | Every engine with its status and models. A running engine's models are asked for when older than 10 s; an engine Jarvis doesn't have running is health-checked when older than 5 s (an unmanaged one is `running` or `unreachable`; a stopped one that answers is `elsewhere`).                                                                                                                                                                                                                                  |
| `startEngine(id)` / `stopEngine(id)` | Throws `api.engine.notFound`, `api.engine.disabled` (Start, [turned off](#turning-an-engine-off)), `api.engine.unmanaged`, `api.engine.alreadyRunning`, `api.engine.notRunning`, `api.engine.portInUse` (something else answers on `url` already), or `api.engine.startFailed` (no such command).                                                                                                                                                                                                                |
| `log(id, after)`                     | The engine's log file from byte `after` on (at most 256 KB at a time), as lines, and the new offset. The first call (`after` absent) gets the last 64 KB.                                                                                                                                                                                                                                                                                                                                                        |
| `reload()`                           | Reads the file again. Returns the issues. A running engine keeps running with its old command until it is restarted. Removing an engine from the file, or turning it off, stops it.                                                                                                                                                                                                                                                                                                                              |
| `chat(ref, messages, signal)`        | Sends `POST <url>/v1/chat/completions` with `stream: true` and `stream_options.include_usage`, and yields the text as it arrives (an async iterator over the engine's SSE), then once `{ stats }`: the usage, llama.cpp's speed (`timings`), and the context size (`/props`). Aborting `signal` cancels the engine's request and ends quietly. Throws `api.engine.notFound`, `notRunning`, `starting`, `unreachable`, `noAnswer` (no word for 10 min), or a refusal ([Why a reply failed](#why-a-reply-failed)). |
| `transcribe(audio)`                  | Sends a WAV to the `voice.stt` model (`POST /v1/audio/transcriptions`) and returns the text. Throws `api.engine.noVoice` when no STT model is set, plus the errors above.                                                                                                                                                                                                                                                                                                                                        |
| `speak(text, signal)`                | Sends one sentence to the `voice.tts` model (`POST /v1/audio/speech`, PCM over SSE) and yields its audio chunks.                                                                                                                                                                                                                                                                                                                                                                                                 |

**Status.** `starting`: spawned and checking `GET <url>/health` every second. `running`: `/health` answered 200. `failed`: exited without being asked to, or the start timed out (the process group is then killed). Every 2 s Jarvis checks that each running engine's process is still alive, so an engine that dies is `failed` within seconds, whether Jarvis started it in this run or an earlier one. An unmanaged engine is either `running` or `unreachable`, checked when the screen asks.

### Engines outlive Jarvis

Jarvis can stop, crash or restart (and under `npm run dev`, `node --watch` restarts it on every server file save) without taking the engines with it. A model that took a minute to load stays loaded.

- **Detached, with output to a file.** Each engine is spawned with `detached: true` (its own session and process group, so Ctrl+C in Jarvis's terminal doesn't reach it), stdin closed, and stdout and stderr opened on **`<dataDir>/system/logs/engines/<id>.log`**. Nothing connects it to Jarvis's process, so it doesn't die with it (an engine writing into a closed pipe would). Each start moves the previous log to `<id>.1.log`. The Engines screen reads the file, so the output is there across restarts too.
- **Jarvis records what it started**, in the database (`db.ai.engine`, collection `ai.engineRun`): `{ id, pid, startTime, spec, startedAt }` per running engine. `startTime` is the process's start time from `/proc/<pid>/stat`, so a PID reused by another program after a reboot is never mistaken for the engine. `spec` is a hash of the command, arguments, working folder and environment.
- **At start-up Jarvis takes its engines back.** For each record: if the process is alive and its start time matches, the engine is **adopted**. It is `running` (or `starting` until `/health` answers), and Stop works as for one started in this run. If its `spec` no longer matches the settings, it is shown as **outdated** ("restart to apply"). An engine that is **not in the settings** at start-up (a config that moved or has a typo) is **left running, with its record kept**, and a warning is logged: stopping a loaded model for that would lose it. It is taken back as soon as its engine is in the settings again. An engine removed from the settings **while Jarvis runs** (a Reload, or a save in the config editor) is stopped: that was asked for. A record whose process is gone is dropped, and one whose engine is [turned off](#turning-an-engine-off) is stopped instead of adopted (logged). Then the `autoStart` engines that are on and aren't running are started.
- **Port already in use.** Starting an engine whose `url` already answers, and which Jarvis didn't record, fails with `api.engine.portInUse` instead of starting a second copy. The list shows such an engine as **Running outside Jarvis** (`elsewhere`), with the models it reports, so a copy started by hand or by the old GUI is visible: stop that copy to manage it from Jarvis.
- **When Jarvis stops**, the engines are stopped only when `ai.stopOnExit` is on (a setting). Its default is **off in `development`** (saving a file doesn't touch the engines) and **on otherwise** (a shutdown or **Restart server** stops everything, and the `autoStart` engines come back). Either way, a crash leaves them running, and the next start adopts them.
- **Linux only** for adoption (`/proc`). Elsewhere, a recorded engine that is still alive is adopted by PID alone.

| Setting         | Default                       | Description                                                   |
| --------------- | ----------------------------- | ------------------------------------------------------------- |
| `ai.stopOnExit` | off in `development`, else on | Stop the engines when Jarvis stops. A crash never stops them. |

Log module: `'Engine'` in `LOG_MODULES`. Starts, stops, exits, adoptions and failed health checks are logged at `info` or `warn`. The engine's own output goes only to its log file, so it does not fill Jarvis's log.

### Routes (area `ai`, domain `engine`, on the `authed` router)

| Route                                          | Body          | Answer                                                                                                                                                                                            |
| ---------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/ai/engine`                        |               | `{ file, issues, defaultModel, engines: EngineView[] }`                                                                                                                                           |
| `POST /api/v1/ai/engine/reload`                |               | `{ success, issues }`                                                                                                                                                                             |
| `GET /api/v1/ai/engine/kinds`                  |               | `{ kinds: EngineKindView[] }`: each kind, the plugin that brings it and whether it is on, its APIs, its form preset, whether it sets up models and imports ([Engine plugins](engine-plugins.md)). |
| `POST /api/v1/ai/engine/:id/start`             |               | `{ success }`. Returns right away; the status goes from `starting` to `running`.                                                                                                                  |
| `POST /api/v1/ai/engine/:id/stop`              |               | `{ success }`                                                                                                                                                                                     |
| `POST /api/v1/ai/engine/:id/enabled`           | `{ enabled }` | `{ success, issues }`: turns it on or off in its settings ([Turning an engine off](#turning-an-engine-off)), applied at once.                                                                     |
| `GET /api/v1/ai/engine/:id/log?after=<offset>` |               | `{ text, offset, reset }`: the log from `after` on, and where to read next. `reset` when the file was replaced (a new start) since `after`.                                                       |

The domain is `engine`, not `model`, because the server's "model" layer would turn `model` into `ModelModel` and `Model.model`. The model catalog is a sub-resource of the engines.

## Talking to a model (Conversations)

Conversations asks a **responder** for each reply ([Conversations → Replies](conversations.md#replies)), which yields it a piece at a time: the model writing it, the text, and at the end what the engine said about it.

```ts
/** One piece of a reply: the model writing it (first), some text, or (at the end) the engine's counts. */
type ReplyPiece = { model: string } | { text: string } | { stats: ChatStats };

class EngineResponder implements ConversationResponder {
    async *reply(conversation: Conversation, signal: AbortSignal): AsyncIterable<ReplyPiece> {
        const ref = conversation.model ?? this.engines.defaultModel(); // none: api.conversation.noModel
        yield { model: ref };
        const messages = conversation.messages.filter(({ text }) => text).map(({ role, text }) => ({ role, content: text }));
        yield* this.engines.chat(ref, messages, signal);
    }
}
```

`EchoResponder` yields its echo a word at a time; the tests use it and scripted responders.

### The stream

`POST /assistant/conversation` (new), `POST /assistant/conversation/:id/message` and Retry (`/reply`) answer with **`text/event-stream`** (status 201) instead of JSON. See [Conversations → The stream](conversations.md#the-stream) for the events.

```
event: message    data: { "conversationId": 1, "message": { role: "user", … } }   // saved; for a new conversation, its id
event: delta      data: { "text": "Hello" }                                        // as many as the model writes
event: audio      data: { "seq": 0, "rate": 24000, "pcm": "<base64 s16le>" }      // later: only when speaking is on (see Voice)
event: done       data: { "message": { role: "assistant", text, model, stats } }   // saved; null when stopped before a word
event: error      data: { "statusCode": 409, "key": "api.engine.notRunning", … }   // instead of done
```

- **The client reads it with `fetch`**, not `EventSource`: it must send a POST with the access token, which `EventSource` can't. Reading a streamed **response** works in every browser; only streaming a request is a problem.
- **The user's message is saved before the stream starts**, as before, so a failure loses nothing. A failure before that (a bad id, an invalid body) is an ordinary JSON error. The assistant's message is saved once, when the reply ends.
- **Stop.** The Stop button calls `POST /assistant/conversation/:id/stop`: Jarvis aborts the engine's request (`signal`), saves what was written with `stopped: true`, and ends the stream with `done`. A client that goes away (the tab closed) stops the reply the same way. (A separate route, rather than aborting the fetch, lets the client receive the saved reply.) Speaking will stop with it.
- An error before the first word is an `error` event; the transcript shows it under your message with **Retry**. An error part-way saves the partial reply with `stopped: true`, and the `error` event carries it as `message`.
- `apps/api`'s `create`, `send` and `retry` take `{ saved, delta }` handlers and resolve with `{ message, error }`, so screens never touch the stream format.

**What's stored.** `ConversationSchema` has `model?: string` (optional, so existing files load; absent means `defaultModel` at the time; `PUT /assistant/conversation/:id` accepts `{ model }`, and creating one accepts `model` beside `text`). Assistant messages have `model?: string` (which model wrote it), `stopped?: boolean` and `stats?` (see [Conversations → Reply stats](conversations.md#reply-stats)). Later, user messages get `voice?: true` when they were spoken.

- **Jarvis uses OpenAI chat completions**, except with an `anthropic` engine, which gets the Messages API ([The Anthropic dialect](#the-anthropic-dialect)). Every local chat engine serves OpenAI, so they keep one dialect; the Anthropic URLs of llama.cpp and Basalt are for other projects.
- llama.cpp's and Basalt's reasoning (`reasoning_content` deltas) is kept as the reply's thinking, shown as a collapsible block and never spoken ([Conversations → Thinking](conversations.md#thinking)).
- There is no system prompt yet: the model sees only the conversation.

### Why a reply failed

An engine that refuses a reply (an HTTP error) is said with its cause, so the conversation shows why and what to do, not just "could not reply". `replyFailureCause` (`apps/server/src/utility/engine-failure.ts`) reads the engine's answer and, for an engine Jarvis runs, the end of its own log written since the request (at most the last 64 KB, read as the Engines screen reads it): llama.cpp's router answers only `model name=… failed to load`, and says why in its log. In this order:

- **Out of GPU memory** (`out of memory` anywhere, as in llama.cpp's `cudaMalloc failed: out of memory` or `CUDA out of memory`, or Basalt's `needs X GiB, Y GiB free`): `api.engine.outOfMemory`, or `api.engine.outOfMemoryShared` naming the other engines Jarvis has starting or running at that moment (`others`), which may hold the memory. The engine kinds don't say which GPUs they use, so they are named, not measured.
- **The context is full** (Basalt's `exceeds the context window`, llama.cpp's `exceeds the available context size`, OpenAI's `context_length_exceeded` or `maximum context length`): `api.engine.contextFull`, with the engine's reason and a hint to raise the model's context or start a new conversation.
- **Anything else**: `api.engine.replyFailed`, with the engine's reason.

Each carries `name`, `reason` (the engine's own words, passed through), and `model` for the first two. Only `replyFailed` makes the [tool loop](tools.md#the-loop-runtoolloop) ask again without tools: a model out of memory or out of context would refuse that too. A reply cut off part-way (a crash) is `api.engine.replyCut`, and its cause is only in the log.

### The picker

A `<select>` above the message box, grouped by engine (one `<optgroup>` per engine). Only `chat` models are listed; the audio models are set in `voice`:

```
Model: [ llama.cpp ▸ qwen3-8b (loaded)        ▾ ]
         llama.cpp
           qwen3-8b            (loaded)
           gemma-3-12b
         llama.cpp (stopped)
           Qwen3.6-35B-A3B     (from the preset)
```

It is under the message box, and reads `GET /ai/engine` (the Engines screen's list), again after each reply, so a model that loaded or swapped shows it. Only the engines that are running list their models: an engine tells Jarvis what it serves once it is up. The exception is a llama.cpp engine with a preset, whose models are known while it is stopped, so they are listed, marked with the engine's status, and the default model can name one. Picking one saves it to the conversation. Sending to it fails with `notRunning` until the engine is started. The engines [turned off](#turning-an-engine-off) are left out; a conversation that names one of their models keeps it, shown as "(engine disabled)", and sending to it fails with `api.engine.disabled`. Starting the engine automatically on the first message (`autoStart: "onDemand"`) is in [Later](#later).

## Voice

The point of Jarvis is talking to it. The MVP does both directions in the browser, with audio.cpp doing the work, and the `ai.voice` settings naming the models. Without `voice`, the microphone and speaker buttons are hidden.

```mermaid
sequenceDiagram
    participant B as Browser
    participant J as Jarvis
    participant A as audio.cpp
    participant L as Chat engine
    B->>J: WebSocket: PCM as you speak
    J->>A: live transcription
    A-->>J: words as they are recognised
    J-->>B: text, typed at the cursor
    B->>J: POST …/message { text, dictations, speak: true }
    J->>L: chat, stream
    L-->>J: deltas
    J-->>B: event: delta …
    J->>A: speech, sentence 1 (PCM over SSE)
    A-->>J: audio chunks
    J-->>B: event: audio …
    B->>B: play chunks in order
```

### You speak (speech-to-text)

Live, not recorded then sent: the audio streams from the browser through Jarvis to a model that writes while it listens (audio.cpp's `/v1/audio/transcriptions/live`, or llama.cpp's `/v1/realtime`), and the words appear at the cursor as you speak. Every dictation is kept as a recording. See [Dictation](dictation.md).

### Jarvis speaks (text-to-speech)

- **The speaker button** sits by the model picker and the voice button under the message box, shown when there is a speech model. On by default; the choice is remembered in the browser. (Later, a message sent by voice will always be spoken.)
- **Jarvis does the speech, inside the reply's stream.** The send (and Retry) body says `speak: true`. As deltas arrive, Jarvis cuts the text into **sentences** (`SentenceCutter`, `utility/speech.ts`): at `.`, `!`, `?` or `…` followed by a space, except after an abbreviation (`e.g.`, `Mr.`) or a single letter, and at every line end, so list items and headings are sentences of their own. A long line with no end is cut at a comma past 300 characters. The rules are in `@jarvis/shared` (`speech-text.ts`), so the client cuts by them too when it [reads aloud](read-aloud.md). Each finished sentence goes to `engine.speak`, and its audio comes back to the browser as an `audio` event in the same stream. One connection carries words and sound, already in order, and Stop stops both.
    - Doing it on the server, not the browser, also keeps the door open for speaking through a device that isn't the browser (the Devices screen, later).
- **One sentence at a time.** audio.cpp runs one job per model, so sentences queue and are spoken in order. The text keeps streaming at full speed; the voice follows behind. The reply is saved when its text ends; the `done` event comes after the last audio.
- **What's spoken is cleaned up first** (`speakable`): heading, list and quote marks, emphasis and code ticks are removed, links and images are read as their text, bare URLs, HTML tags and emoji are dropped. **Code blocks are not spoken.** A table row is said as a line of its cells with a comma between ("Big apple, 3 dollars"); the line under the header is not. Reasoning is never spoken.
- **The request.** `POST /v1/audio/speech` with `ai.voice.ttsOptions` merged in, the voice ([Voices](voices.md#what-speaks-the-choice)), `model`, `input` (the sentence) and `response_format: "wav"` (`speechBody`). llama.cpp's speech model needs its mmproj ([Voices → llama.cpp as the voice](voices.md#llamacpp-as-the-voice)). audio.cpp answers with a WAV (24 kHz mono 16-bit for Qwen3-TTS), which Jarvis reads as PCM (`parseWav`) and sends as `{ seq, rate, channels, pcm (base64), text }`. This works for offline-mode models; the PCM stream of a `mode: "streaming"` model would start each sentence sooner, but offline is already fast (a 2.6 s sentence in 0.36 s, and the first sound about 0.2 s after the first sentence is written).
- **Playback.** The browser decodes each chunk into an `AudioBuffer` and schedules it right after the previous one with Web Audio (`SpeechPlayer`), so there are no gaps, and the sentence and word being said are highlighted ([Read aloud](read-aloud.md)). Sound is unlocked on Send (browsers start audio only after a click or a key). **Stop** shows while a reply is written or still being said, and stops both; sending again, opening another conversation, or turning the speaker off stops the sound too.
- **If speech fails**, the text still arrives: an `audio-error` event (once per reply) shows as a small warning by the speaker button, and the reply is saved as usual.
- **Which voice, and which engine.** Jarvis keeps a voice library (`.data/system/media/voices/`) and sends the chosen voice with every sentence, in the shape the engine's kind takes, so llama.cpp and audio.cpp both say it; the speech model can be chosen too, on AI → Voices or by the speaker button. See [Voices](voices.md). `ai.voice.ttsOptions` is merged into every speech request as is: `language`, an `instruction`, a voice preset, or `voice`, a name from audio.cpp's `voice_dir`, used when no voice from the library is chosen. **Qwen3-TTS Base only clones a voice**: without one it refuses (audio.cpp: "Qwen3 base TTS requires voice clone reference audio") or mumbles (llama.cpp). A voice per agent is in [Agents → Later](agents.md#later).

### Not in the MVP

A wake word, voice activity detection (talk without pressing a button), interrupting Jarvis by speaking over it, telling speakers apart, and speaking through other devices. See [Later](#later).

## Client: AI → Engines

A new area in the side menu, `ai` (heading "AI"), with one screen for now, `ai-engine` (`pages/ai/EnginePage.vue`):

```
Engines                         [+ Add engine] [Expand all] [Collapse all] [Reload]
┌─────────────────────────────────────────────────────────────────────────────┐
│ ▾ llama.cpp  llamacpp  Running            [✎ Edit] [Models] [Stop]   [⋯]    │
│   OpenAI     http://jarvis:6082/llama/v1   [copy]                            │
│   Anthropic  http://jarvis:6082/llama      [copy]                            │
│   Models     Qwen3.6-35B-A3B  alias: fast  chat  loaded              [On ]   │
│   ▸ Show the log                                                             │
├─────────────────────────────────────────────────────────────────────────────┤
│ ▸ Basalt  basalt  Stopped · 3 models                  [✎ Edit] [Start] [⋯]  │
├─────────────────────────────────────────────────────────────────────────────┤
│ ▸ Claude  anthropic  ☁️ Anthropic  Answers · 9 models     [✎ Edit] [Test] [⋯] │
└─────────────────────────────────────────────────────────────────────────────┘
```

- **An On/Off switch** in each card's header ([Turning an engine off](#turning-an-engine-off); `POST /ai/engine/:id/enabled`). Off, the card stays in the list, dimmed (its name, badges and body), with **Disabled** in place of its status, and no Start or Test.
- **Each card collapses to one line** by the caret before its name (or a click on the name): the name, the kind, ☁️ and the provider for a cloud engine, the status, the number of models, and the key actions (**Edit**, **Models** for a preset, **Start**/**Stop**, or **Test** for an engine Jarvis doesn't run), with the rest in the ⋯ menu. Expanded, it is the full card as before. **Expand all** and **Collapse all** are in the header. Which engines are collapsed is remembered in this browser (`localStorage`, `jarvis.ai.engine.collapsed`, a list of engine ids; `common/engine-collapse.ts`), as the Configuration page remembers its sections. A new engine starts expanded.
- **Edit** opens the engine's dialog ([below](#adding-and-editing-engines-on-the-screen)). The ⋯ menu has **Open in Configuration** (`/system/config?focus=ai.engines[<index>]`, as the old Settings button did) and **Delete**.
- A llama.cpp engine's **models** are listed with an On/Off button each; clicking a name opens the dialog at it ([llama.cpp models](#llamacpp-models-the-router-preset)).
- The status refreshes every 2 s while the screen is open, and the open log every 1 s (`?after=`). The app has no live push yet. When conversations get streaming, the same mechanism (SSE) can replace the polling here.
- Problems from the last reload appear as a warning above the list, with their path in the config (`ai.engines[0].url`).
- All text goes through `t()` (`ai.engine.*`, `menu.item.engine`, `api.engine.*`). There are no third-party resources: the presets name the providers' API addresses, never their logos.

## Adding and editing engines on the screen

Every engine, local or cloud, can be added, edited and deleted on AI → Engines, so engines never need System → Configuration. Each engine is a settings record ([Settings](settings.md)); the screen and the Configuration page edit the same ones.

### The dialog

**Add engine** (header) and **Edit** (each engine) open one dialog:

1. **Add only: a preset**, which fills the kind and the URL: **OpenAI** (`openai`, `https://api.openai.com`), **Anthropic** (`anthropic`, `https://api.anthropic.com`), **OpenAI-compatible** (`openai`, a URL to type: OpenRouter `https://openrouter.ai/api`, Groq `https://api.groq.com/openai`, …, offered as suggestions), **llama.cpp**, **audio.cpp** (the local kinds, with `http://127.0.0.1:<port>` to fill), then one for each plugin's kind whose plugin is on (**Basalt**: its URL and arguments, from the kind's `preset`), and **Other** (everything empty). The preset only fills the form. The presets and the **Kind** list come from `GET /ai/engine/kinds`, so a plugin's kind needs no change to the client.
2. **The fields**, each with the schema's description as its hint: **Name**, **Id** (filled from the name while it is new; fixed once saved: it starts every model reference and names the engine's preset and its Vault key), **Kind**, **URL**, **Enabled** (`enabled`, on by default: the card's switch). Then, under **Runs on this machine** (hidden for a cloud preset, shown with a switch for the rest): **Command**, **Arguments** (one per line), **Working folder**, **Environment** (`NAME=value`, one per line), **Model folder** (llama.cpp), **Models set up here** (`preset`: llama.cpp, audio.cpp, and a plugin's kind that sets up models, Basalt's), **Start with Jarvis** (`autoStart`), **Start timeout**. Under **More**: **Offer through the gateway** (`gateway`) and **APIs** (`apis`, both shown only for a local engine).
3. **API key**: for a cloud preset and for the `openai` and `anthropic` kinds; optional for the others (an engine started with `--api-key`). It is typed once, in a password box, and goes to the Vault ([Keys](#keys-in-the-vault)). After that the dialog only says **Key set (in the Vault)** with **Replace** and **Remove**, or **Key from .env: `${NAME}`** for a hand-written `apiKey`. A key is never shown or sent back.
4. **Test** (before or after saving): asks the engine for its models (`GET /v1/models`, with the key) and says **Answers: 9 models** or why not ("Anthropic refused the key", "No answer from https://…"). For a local engine that isn't running it says so.
5. **Save**: the server keeps the engine's settings, checked with the rest of `ai` by the same rules as the Configuration page; an error names the setting ("ai.engines[1].url: Invalid URL"). Saved, it applies at once (no restart): a running engine whose command changed shows **Restart to apply**.

A `${NAME}` in a field (an argument, a variable) is kept as written: the dialog edits the settings as written, not what `.env` makes of them, so no secret from `.env` ever reaches the screen.

**Delete** (⋯ menu) asks first ("Delete Claude? It is removed from the settings (undo can bring it back) and stopped if Jarvis runs it; its key is removed from the Vault."), then removes its record. A running engine is stopped as the change applies. **To undo** a save or a delete: the record's history in the database (the undo screens are [to come](ledger-db.md#changes-undo-and-redo)), and the key's history in the Vault.

### How an engine is kept

An engine is a `settings.engine` record, `{ id, entry }`, its settings as written ([Settings](settings.md)). The dialog's save sets it **field by field** (`mergeBlock`, `utility/engine-settings.ts`): a field set back to its default or emptied is removed (so the default applies), fields the dialog doesn't know are left alone. A new engine goes last; a changed one keeps its place. The settings model checks the whole `ai` section with it first, writes it as one change, and gives the engines the new settings before the answer, so the screen shows the result at once.

### Keys in the Vault

API keys are **never written in the settings, never sent to the client, the model or the log**:

- A key typed on the screen is kept in the [Vault](vault.md#api-keys) as an **API key** entry named by the engine's id, encrypted with the vault key like a password, its earlier values in its history. The engine's settings say only `"vaultKey": "<id>"`.
- The Vault's filter learns it, so it is replaced in any tool result or log line by `[from the Vault: <id>]`, as passwords are.
- Jarvis reads it from the Vault for each request to the engine (the replies, the model list, Test). **While the Vault is locked** (a passphrase, after a start) the engine can't be used: its status says "The Vault is locked", and a reply fails with `api.engine.keyLocked`, which says to unlock it on System → Vault.
- The screen shows only how a key is kept (`key` on the engine: `vault`, `missing`, `config` or `none`; the dialog's `key.state`: `vault`, `missing`, `env` with the `${NAME}`, `file` or `none`), never the key; **Replace** types a new one, **Remove** deletes it (marked deleted, with its history).
- A hand-written `"apiKey": "${NAME}"` with `.env` still works, and is shown as such. Replacing it on the screen moves the engine to the Vault (`apiKey` removed, `vaultKey` set); `.env` is never read or written by the screen.
- **Why the Vault, not `.env`**: the Vault already encrypts secrets, locks with the passphrase, filters them out of results and logs, and keeps their history; and its design planned "API keys as a third kind of entry". Writing `.env` would mean a plain-text secret file edited by the server, read only at start (so a restart for every key), and one more file whose secrets the filter doesn't know.
- The Test route sends a saved key **only to the engine's saved URL**: testing another URL needs the key typed, so a changed URL can't be used to carry a saved key elsewhere.

### Routes (area `ai`, domain `engine`, on the `authed` router)

| Route                                | Body                                     | Answer                                                                                                                                                                                                        |
| ------------------------------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/ai/engine/:id/settings` |                                          | `{ index, settings, key }`: the engine's block as the file says (no `apiKey`, no `vaultKey`), and how its key is kept (`vault`, `env`, `missing`, `none`).                                                    |
| `POST /api/v1/ai/engine`             | `{ settings, key? }`                     | Adds it: `{ success, issues }` (the warnings left). `409 api.engine.duplicateId`, `422 api.engine.settingsInvalid` (with the first error).                                                                    |
| `PUT /api/v1/ai/engine/:id`          | `{ settings, key?, removeKey? }`         | Changes it (its `id` can't change). Same errors, `404 api.engine.notFound`.                                                                                                                                   |
| `DELETE /api/v1/ai/engine/:id`       |                                          | Removes it from the file (and stops it), and its key from the Vault.                                                                                                                                          |
| `POST /api/v1/ai/engine/test`        | `{ settings: { id?, kind, url }, key? }` | `{ ok, models, error, params }`: whether it answers `GET /v1/models`, how many models, and why not (an `api.engine.*` key and its values). Without `key`, the saved one, only when `url` is the engine's own. |

`settings` is the form (`EngineSettingsSchema`, strict: `id`, `name`, `kind`, `url`, `command`, `args`, `cwd`, `modelDir`, `env`, `apis`, `enabled`, `gateway`, `preset`, `autoStart`, `startTimeout`); it has no `apiKey` field, so a key can't be written to the file through it. A file built in code (tests) answers `404 api.config.noFile`. The code: `utility/engine-settings.ts` (pure: read a block, set it field by field, remove it), `EngineModel.addEngine`, `changeEngine`, `deleteEngine`, `testEngine`, `engineSettings`.

## Cloud engines: OpenAI and Anthropic

Jarvis is private and local, but you may want a big model now and then. A **cloud engine** is one Jarvis doesn't run and that is not on this machine or the local network: OpenAI, Anthropic, OpenRouter, Groq, Together, any OpenAI-compatible service.

- **Kinds.** OpenAI and every OpenAI-compatible service are the `openai` kind with their base URL (without `/v1`) and a key; Anthropic is the `anthropic` kind ([The Anthropic dialect](#the-anthropic-dialect)).
- **Which engines are cloud engines** is worked out, not set: an engine with no `command` whose URL's host is not this machine (`localhost`, `127.*`, `::1`), a private address (`10.*`, `172.16–31.*`, `192.168.*`, `169.254.*`, `100.64–127.*` as Tailscale gives, `fc00::/7`, `fe80::/10`), or a local name (no dot, `.local`, `.lan`, `.home.arpa`, `.internal`). So the "Lab box" on `192.168.1.50` is local, and a hand-written OpenAI engine is marked as cloud too. `EngineView.cloud` is the provider's name (`OpenAI`, `Anthropic`, `OpenRouter`, `Groq`, `Google`, `Mistral`, `Together`, `DeepSeek`, `xAI`, else the host), or null.
- **No process.** No Start, Stop or log. Its status is whether it answers: `running` ("Answers") or `unreachable`, with the reason (no key, the Vault locked, the key refused, no answer). It is asked `GET /v1/models` (with the key) at most once a minute while a screen lists the engines, and its models are kept for 5 minutes; **Test** asks at once.
- **Models** come from the provider's list (`GET /v1/models`, both APIs; Anthropic's `display_name` is the name, and its `max_input_tokens` the context size shown by the message box). OpenAI's list has models that don't chat; ids with `embedding`, `moderation`, `dall-e`, `image`, `realtime`, `audio`, `search`, `computer-use`, `whisper`, `transcribe` or `tts` get no `chat` task, so the picker leaves them out (`whisper`/`transcribe` are speech-to-text, `tts` text-to-speech).
- **The privacy mark.** A cloud engine has ☁️ and its provider beside its name on the Engines screen, and a line on its card: "Sends your messages to Anthropic." In the model picker its models are grouped under "☁️ Claude (Anthropic)", and the button shows ☁️ when one is picked, with the same sentence as its title. Nothing else is blocked: Jarvis's tools, memory and agents work with it as with a local model, so what the conversation holds (and what its tools return) goes to that provider.
- **Not on the gateway.** The [gateway](#the-gateway-one-entry-point-by-path) doesn't route to cloud engines (`gatewayTarget` is null for them, and they aren't in its list), so the key is never lent to whatever calls the gateway; their card shows only the provider's own URL. Other projects that want the provider use it directly, with their own key. For the same reason the gateway lends only a hand-written `apiKey`: a local engine whose key is in the Vault (`vaultKey`) gets no key through the gateway (see [Later](#later)).
- **Voice.** A cloud `openai` engine's speech routes (`/v1/audio/speech`) get the key too, so OpenAI's voices work as a speech model; live dictation stays local (it doesn't read the Vault).

### The Anthropic dialect

Jarvis's own replies on an `anthropic` engine go through the Messages API (`POST <url>/v1/messages`, `stream: true`, headers `x-api-key` and `anthropic-version: 2023-06-01`), behind the same `EngineModel.chat` the responder and the tool loop already use: they still give and get OpenAI-shaped messages and pieces, so nothing above `chat` changes and local engines behave as before. The mapping (`utility/anthropic.ts`, pure and tested with a recorded stream):

- **Messages.** The `system` messages become the top-level `system`. An assistant's tool calls become `tool_use` blocks (their arguments parsed); each `tool` message a `tool_result` block (`is_error` when it starts with `Error:`), consecutive ones in one user turn. Images (data URLs) become base64 `image` blocks.
- **Thinking across tool calls.** Claude's thinking blocks carry a signature and must come back unchanged in the next request of the same reply. The reply's last piece (`toolCalls`) carries the turn's blocks as Anthropic sent them (`replay`), the tool loop keeps them on the assistant message, and the dialect sends them back as they were. Saved replies keep no thinking blocks, so earlier turns go without them (removing all of them is allowed).
- **Tools.** Each tool as `{ name, description, input_schema }`; `auto` and `none` as `tool_choice`. On Anthropic's own API they are streamed as they are written (`eager_input_streaming`); arguments that don't parse are refused by the tool loop as for any engine.
- **Effort** ([Effort and sampling](effort-and-sampling.md#what-is-sent)): Off → `output_config.effort: "low"` and no thinking setting (newer models can't turn thinking off; they think little at Low); Low, Medium, High, Max → `thinking: { type: "adaptive", display: "summarized" }` and `output_config.effort` at that level. **Temperature** is sent as `temperature` when set. Models that refuse one of these (older ones have no effort; the newest have no temperature) answer 400 before writing: the request is sent once more without them, so it works on any Claude model.
- **Length.** `max_tokens` 64,000 (a stream has no time limit); a model that refuses it is asked again with 8,192.
- **The stream.** `text_delta` → text, `thinking_delta` → thinking (shown, never spoken), `input_json_delta` → the call's arguments, `message_delta.stop_reason`: `max_tokens` marks the calls as cut off, `refusal` fails the reply with the model's explanation when it wrote nothing. Usage: input tokens (with the cached ones) from `message_start`, output tokens from `message_delta`. An `error` event fails the reply with its message. A stream that ends without `message_stop` is `api.engine.replyCut`.
- **Debug** shows the request and the raw events, as for OpenAI; the key headers are hidden.
- **Raw HTTP, not the SDK.** The official SDK (`@anthropic-ai/sdk`) would be the usual way; adding the dependency wasn't allowed when this was built, so the dialect uses `fetch` and SSE like the OpenAI one (and gets Debug's raw capture for free). Switching to the SDK later changes only `EngineModel.chatAnthropic`.

## Order of work

Each step is complete and tested before the next, from the server to the API to the client. **Steps 1 to 5 are the [MVP](#mvp).**

1. ✅ **Engines: file, processes, routes, screen.** The `ai` settings schema and reader, `ManagedProcess`, `EngineModel` (start, stop, log, reload, `autoStart`, `stopAll` at shutdown), the routes, `api.engine.*`, and the Engines screen, with Basalt, llama.cpp and audio.cpp entries. Tests: the schema and its issues, process start and stop against a fake engine (a small Node script that serves `/health`, `/v1/models`, a streamed `/v1/chat/completions`, and the audio routes), the routes.
2. ✅ **Streamed replies.** `chat()` streaming, the streaming responder, `EngineResponder`, the SSE send and retry routes, Stop, `model` on conversations and replies, the picker, `api.conversation` with `delta` handlers; and each reply's stats (tokens, speed, time) and the context meter. Tests: deltas arrive in order, the reply is saved at the end with its stats, Stop and a client that goes away save a partial reply and cancel the engine's request, each error key.
3. ✅ **Jarvis speaks.** `speak()`, the sentence cutter and the text clean-up (`utility/speech.ts`, pure and tested), `audio` events in the stream, the speaker toggle, Web Audio playback. Tests: sentence cutting on tricky text, sentences spoken one after another and in order, a speech failure that leaves the text going, Stop ends the speech.
4. ✅ **You speak, live.** The `AudioWorklet` down-sampler, the dictation WebSocket and its recordings, `EngineModel.listen` with a connector for audio.cpp's live endpoint and one for llama.cpp's realtime WebSocket, the speech-to-text picker, the microphone in the message box. See [Dictation](dictation.md).
5. ✅ **Gateway.** The `ai.gateway` settings, the second listener, the pass-through (keys, headers, streaming, cancel on disconnect, error shapes), and the gateway URLs on the Engines screen (with the engine's own URL beside each, and a line saying where the gateway listens). Tests against the fake engine (`tests/models/gateway.test.ts`): a streamed answer arrives as sent, a client that disconnects ends the engine's request, the key is replaced, and a stopped or unknown engine gets the right error shape.
6. **More voice.** Voice activity detection, a wake word, interrupting Jarvis by speaking, telling speakers apart: on the dictation's audio stream.
7. **Kind extras.** Load/Unload for llama.cpp and Basalt, start on demand. (Tokens per second for Jarvis's own replies came with step 2: llama.cpp's `timings`, else output tokens over the time spent writing.)
8. **Token counts.** See [Token counts](#token-counts-later).
9. ✅ **Engines on the screen, and cloud engines** (built before 6 to 8). The pure block editing (`utility/engine-settings.ts`), the add, edit, delete and test routes through the config editor's save, API keys in the Vault, the `anthropic` kind and its dialect (`utility/anthropic.ts`), the cloud mark and the gateway leaving cloud engines out; the dialog, the collapsible cards and the picker's mark. Tests: the block editing keeps comments and other engines, a key never reaches the file or an answer, the routes (add, edit, delete, invalid settings, a duplicate id, the saved key only to its own URL), the Anthropic request and a recorded stream (text, thinking with its signature, a tool call, usage, refusal, errors), and a reply through a fake Anthropic server.

## Token counts (later)

**Not in the MVP.** This is recorded here so the design is ready when it's wanted. Token counts come from **what the engines already count**, not from reading the traffic, so the gateway stays a plain pass-through.

**What the engines report:**

- **Basalt:** `GET /metrics` (Prometheus, per model with `?model=NAME`): `basalt_prompt_tokens_total`, `basalt_generation_tokens_total`, `basalt_requests_finished_total`, `basalt_prefix_cache_hit_tokens_total`, `basalt_prompt_seconds_total`, `basalt_decode_seconds_total`. It also keeps running totals on disk across its own restarts (`basalt_config.totals*.json`).
- **llama.cpp:** `GET /metrics` with metrics on (`--metrics` or `LLAMA_ARG_ENDPOINT_METRICS=1`): `llamacpp:prompt_tokens_total`, `llamacpp:tokens_predicted_total`. **To check before building:** how router mode reports these (per model, or only for the router process).

These count every request, whether it came through the gateway, straight to the engine, or from Jarvis.

**Three tiers:**

| Tier | What                                      | How                                                                                                                                                                                                                                                                                                                                                                                                 | Verdict                                                                                                                                                                  |
| ---- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | Tokens for each of Jarvis's own replies   | ✅ Built with step 2. The reply carries `usage: { prompt_tokens, completion_tokens }` (Jarvis asks for it with `stream_options.include_usage`), stored on the assistant message as `stats.inputTokens` / `outputTokens` and shown under the reply.                                                                                                                                                  | Build first. Almost free.                                                                                                                                                |
| 2    | Totals per engine and model, by day       | Every 30 s, read `/metrics` from each running engine. Add the increase since the last reading to that day's total for the engine and model in the database (`db.ai.usage`). A counter that went down means the engine restarted, so its new value is the increase. Keep a capped number of days (like `MAX_SESSIONS`). The Engines screen shows tokens in and out for today, the week and all time. | Build next. Small, and covers all traffic. Can't tell which client used the tokens.                                                                                      |
| 3    | Per request or per client, at the gateway | Read a copy of each response for its `usage`. Anthropic streams always include it (`message_start`, `message_delta`). OpenAI streams include it only when the client sets `stream_options.include_usage`, so getting it anyway would mean **rewriting request bodies**.                                                                                                                             | Leave out. This is the old proxy again. If per-client numbers are ever needed, give each client its own gateway key and attribute requests by key, without parsing them. |

## Later

- The old GUI's friendlier editors (llama.cpp parameters, audio configs), if editing JSON by hand stops being enough.
- **Cloud engines:** the official Anthropic SDK in place of `fetch` (only `chatAnthropic` changes); OpenAI's Responses API; prompt caching for long conversations on Anthropic (`cache_control`); a per-engine "ask before sending to the cloud" switch, if the mark turns out not to be enough; the cost of each reply from the provider's prices; Google's Gemini API if its OpenAI-compatible URL isn't enough.
- **The gateway and Vault keys:** the gateway lends a local engine's key synchronously, from the file; a `vaultKey` would need the Vault read per request (and a locked Vault answered). Until then, a local engine reached through the gateway keeps its key in `.env` (`"apiKey": "${NAME}"`).
- **Reordering engines** on the screen (the file's order is the screen's).
- GPU and VRAM panel (the old GUI's `gpu.ts`, `nvidia-smi`).
- Token counts: see [Token counts](#token-counts-later).
- Voice extras: live transcription, a wake word, voice activity detection, interrupting by speaking, editing a transcript before sending, speaking through other devices (the Devices screen), speech.cpp if it isn't OpenAI-compatible.
- stable-diffusion.cpp (`sdcpp`), for images.
- **Bringing over the existing setups, at the end:** the old GUI's `.config/engines.json` (llama.cpp, audio.cpp) and its generated router and audio configs.

## Decided

- **MVP:** engines and their config, replies streamed word by word, Jarvis speaking them, you speaking to it (push to talk), and the gateway ([MVP](#mvp)). Token counts wait for a later release.
- **Engines:** Basalt and llama.cpp for chat, audio.cpp (Qwen3-ASR, Qwen3-TTS) for voice. Strata is not used. speech.cpp later, if needed.
- **Basalt** is the `basalt` kind, brought by its plugin and started through its `run.sh` (see [Basalt](basalt.md)).
- **One place for settings.** The engines, default model and voice models are the `ai` settings (no separate `engines.jsonc`; since 2026-12-04 records in the database, [Settings](settings.md)), edited on System → Configuration, with jump links from each engine, applied at once.
- **llama.cpp models** keep a **name** (identity, INI section) apart from an **alias** (llama.cpp's `alias`, what clients ask for), so variants of a model can be set up and swapped with On/Off.
- **Engines outlive Jarvis.** Output goes to a log file, Jarvis records the engines it started and takes them back when it starts again (also after a crash), and `ai.engines.stopOnExit` decides whether stopping Jarvis stops them (off in development). Then the `autoStart` engines that aren't running are started.
- **Your audio.cpp config** (Qwen3-TTS, the `task` array) is sorted out later; the code is built for Qwen3-ASR and Qwen3-TTS.
- **The existing JSON setups** are dealt with at the end ([Later](#later)).
- **Basalt keeps its Python server.** The native engine has no HTTP and doesn't read the JSON ([Basalt](basalt.md#what-basalt-is)).
- **One entry point, by path.** A pass-through gateway on its own port (`/<engine>/…`), with no body parsing ([The gateway](#the-gateway-one-entry-point-by-path)).
- **Local network is a setting:** `ai.gateway.host` (`127.0.0.1` or `0.0.0.0`). It requires a key when the gateway is open to the network. The engines themselves stay on `127.0.0.1`.
- **Engines are added and edited on AI → Engines**, every kind: each is a settings record, checked with the rest of `ai`, its history kept ([Adding and editing engines](#adding-and-editing-engines-on-the-screen)).
- **API keys typed on the screen are kept in the Vault**, never in the file, the client, the model or the log; `${NAME}` from `.env` still works by hand ([Keys in the Vault](#keys-in-the-vault)).
- **Cloud engines:** OpenAI and compatible services are the `openai` kind, Anthropic the new `anthropic` kind with its own dialect for Jarvis's replies. They have no process (their status is whether they answer), are **marked ☁️ with their provider** on the screen and in the picker, and are **not on the gateway**, so their key is never lent ([Cloud engines](#cloud-engines-openai-and-anthropic)).
- **Engine cards collapse** to one line, remembered per engine in the browser.
- **An engine can be turned off** (`enabled: false`) without deleting it: never started (a running one is stopped, also at start-up), its models in no list, not on the gateway; choices that name it are kept and fail with `api.engine.disabled`. Turning it on doesn't start it ([Turning an engine off](#turning-an-engine-off)).

## Open questions

1. **A combined `/v1/models` at the gateway's root?** It would list every engine's models as `engine/model`, which some tools could use to browse them. But a request for one of those names would then have to be routed by the body's `model`, which is the old proxy again. The proposal leaves it out: each engine's base URL has its own `/v1/models`.
