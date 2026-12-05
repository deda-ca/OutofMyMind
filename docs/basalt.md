# Basalt

> **Status: built (2026-12-05)**, branch `engine-plugins`, for the owner to try on a real Basalt: importing `basalt_config.json`, restarting, and talking to each model. The first engine kind a plugin brings ([Engine plugins](engine-plugins.md)).

🪨 **Basalt** is a local inference engine with several models per server, one loaded at a time, swapped on request. In Jarvis it is the **Basalt plugin** (`plugins/basalt/`, `@jarvis/plugin-basalt`), which brings the `basalt` engine kind: an engine of that kind is started, listed and talked to like any other ([Engines and models](engines.md)), and its models can be set up on AI → Engines → **Models** in the same dialog as llama.cpp's, without editing `basalt_config.json` by hand.

The plugin has no tools. Its card on AI → Tools is only its switch, **on by default**. While it is off, a Basalt engine is held back as an engine turned off is: kept, listed, not started, its models not offered, and its card says **Turn on the Basalt plugin** ([Engine plugins → When the plugin is off](engine-plugins.md#when-the-plugin-is-off)).

## Adding a Basalt engine

AI → Engines → **Add engine** → **Basalt** (offered while the plugin is on) fills the kind (`basalt`), the URL (`http://127.0.0.1:5554`) and the arguments (`--port 5554`). The command is Basalt's `run.sh`:

```jsonc
{
    "id": "basalt",
    "name": "Basalt",
    "kind": "basalt",
    "url": "http://127.0.0.1:5554",
    // run.sh sets PATH (venv, CUDA) and the working folder, then execs `basalt serve --config basalt_config.json "$@"`.
    "command": "/home/me/Programs/AI/basalt/run.sh",
    "args": ["--port", "5554"]
}
```

Without **Models set up here** (`preset`), Basalt reads its own `basalt_config.json`, and Jarvis only lists what it serves.

## Its models, set up here

With **Models set up here** on, the models are Jarvis's: kept in the database (each save one change, with its history and undo), and written to the file Basalt starts with. The dialog is llama.cpp's ([Engines → llama.cpp models](engines.md#llamacpp-models-the-router-preset)), in Basalt's words: add a model, name it, give it an alias and its `.basalt` file, and its settings as rows (`gpu = 2,3`, `kv = fp8`, `max-context = 262144`), with headers, On/Off and dragging, or typed as lines in the **Text** view. **Duplicate** makes a variant; variants share an alias with one On at a time.

Basalt's settings are named as in its config (its `src/docs/configuration/models.md`), and Basalt checks them when it starts, so Jarvis doesn't list or check them.

- **Name and alias.** Basalt serves a model by its alias, and one with no alias by the name stored inside its model file, which Jarvis can't know. So the file always has an alias: the model's own, else its name. The model's id on the card and in a request is that alias; the name stays Jarvis's own, for the list and to tell variants apart. One alias per model.
- **Shared settings** are Basalt's `engine` block. A setting named `server.<name>` goes to its `server` block instead: `server.model-cache-mib = 65536`.
- **Values.** Basalt's switches take only booleans, so an empty value (a flag) and `true` are written `true`, `false` is `false`, a number is a number, and the rest is text (`gpu = 2,3` stays text, which Basalt reads). Two settings of one key that are On make a list.
- **Paths.** The model file and the file settings (`tokenizer`, `image-dir`, `server.image-dir`) are written absolute: relative to the engine's **Model folder** (`modelDir`), and `./` in a file setting from the model file's folder. A file that doesn't exist is a warning on save, and refuses the start while a model that is On names it.
- **Refused on save**, with the reason: `server.host` and `server.port` (the engine's arguments and URL say where it listens), a `server.` setting in a model (it is shared), an API key (Basalt takes it only on the command line), `version` (Jarvis writes it), `engine-bin` (`basalt serve` sets it).

**The file** is Basalt's `version: 2` JSON, `system/engines/<id>.json`: `server` and `engine` (each only when it has settings), then `models`, one entry per model that is On: `model`, `alias`, then its settings that are On, in order. Headers and notes aren't in it, so changing them asks for no restart. The code: `plugins/basalt/src/models.ts`.

**Starting it.** Jarvis runs the engine's command and arguments, then `--config <file>`. `run.sh` already passes `--config basalt_config.json`; `basalt serve` passes every `--config` on in order, and Basalt's argument parser keeps the last, so Jarvis's file wins and Basalt's own is left alone. A running Basalt keeps the models it started with: after a save the card shows **Restart to apply**.

### Import

**Models** → **Import from a file…** reads a `basalt_config.json` on the machine Jarvis runs on (`version: 2` only) and adds what it found to the dialog, unsaved: **Save** keeps it.

- Each model is named by its alias; its other keys are rows (`true` a flag, a list several rows, `gpu`'s numbers one row), On.
- `engine` is the shared settings; `server` is `server.<name>` rows, without `host` and `port` (with a warning).
- Paths are made absolute from the file's folder, `~/` from home.
- A model with no alias is named by its file (`Inkling-2-Mini-NVFP4-MX8`), with a warning: from then on Basalt serves it by that name.
- A model whose name is taken here is renamed; a shared setting already here is kept.

Imported, then written, a config gives the same file back, without `server.port`, and with an alias for each model (tested against a copy of a real `basalt_config.json`, `plugins/basalt/tests/fixtures/`).

### Moving your Basalt to it

An engine `basalt` without `preset` keeps working as it does. To set its models up here: **Edit** → **Models set up here** → Save; then **Models** → **Import from a file…** with the path of `basalt_config.json` → **Read** → **Save**; then **Restart to apply**. From then on the file Jarvis writes is the one Basalt reads. Nothing is moved by code (Jarvis isn't released, so there is no migration).

## What Basalt is

Read from `~/Programs/AI/basalt` (`run.sh`, `basalt_config.json`, `src/serve/handler.py`, `src/docs/configuration/models.md`):

- **Skipping the Python server isn't practical.** `basalt serve` is a thin launcher (`src/program/cli/serve.cpp`). It changes to `src/` and **execs** `python -m serve.server --engine-bin src/bin/basalt --config …`, using `src/.venv/bin/python` if that exists and `python3` otherwise. The native engine (`basalt --serve`) has **no HTTP and doesn't read the JSON**. It speaks a line protocol over stdin and stdout (`GEN <max_new> <token ids>` → `T <id>` … `DONE`; see `serve/engine/process.py`). The Python server (about 12,700 lines) is what reads `basalt_config.json` (`serve/config.py`), serves OpenAI, Anthropic and Responses, applies the chat template, routes and swaps models, and manages slots, the conversation cache and vision. Launching the engine directly would mean rewriting all of that in Jarvis. The Python layer only handles requests; the GPU work is in the native engine, so it costs little.
- **Starting it.** `run.sh` adds `venv/bin` and `/usr/local/cuda/bin` to `PATH`, changes to the Basalt folder, and runs `exec src/bin/basalt serve --config basalt_config.json "$@"`. Using `run.sh` as the `command` keeps that setup in one place, and because of `exec` the PID Jarvis gets is Basalt's own.
- **Its config.** `basalt_config.json` (`"version": 2`) lists the models (`model` file, `alias`, `gpu`, `kv`, `max-context`, …), shared `engine` settings, and `server` (`host`, `port`). The command line overrides the file, so the engine's `args` pin the port (`--port 5554`) to match `url`. Paths in it are read relative to the file.
- **Models.** `GET /v1/models` lists **every configured model**, loaded or not: `{ id: <alias or the name in its file>, status: { value: "loaded" | "loading" | "unloaded" | "failed" } }`. A request names its model by alias. A request for an unloaded model queues and **swaps** (stop one engine process, start the next). The client just waits, so nothing in Jarvis has to load the model first. Each model also gives its loaded context in `meta.n_ctx` (0.6.2), which Jarvis reads as the model's context window: the conversation's context meter shows how full it is.
- **Health.** `GET /health` answers `200` as soon as the HTTP server is up, **before the weights load**, with `{ loaded, loading, percent, swap }`. So "the engine is running" and "the model is loaded" are separate things. The Engines screen shows the engine's status from `/health` and each model's from `/v1/models`.
- **APIs.** `/v1/chat/completions`, `/v1/responses` and `/v1/messages` (plus `count_tokens`). There is a stats page at `/`, and `/metrics` per model. OpenAI base: `http://127.0.0.1:5554/v1`. Anthropic base: `http://127.0.0.1:5554`.
- **API key.** Only on the command line (`--api-key` or `--api-key-file`); the config file refuses it. Clients send it as `Authorization: Bearer` or `x-api-key`. With a key, the engine's `args` take `"--api-key", "${BASALT_API_KEY}"` and `apiKey` holds the same `${BASALT_API_KEY}`.
- **Stopping.** `basalt` runs a Python server, which runs the engine as a child (`stop.sh` kills both). This is why Jarvis stops a **process group**, not one PID ([Engines → `EngineModel`](engines.md#enginemodel)).
- **Long waits.** A swap or a first load can take a minute or more. Jarvis's chat request to an engine has no short timeout: it allows 10 minutes, and while streaming there is no limit as long as data keeps arriving.

## The plugin

```
plugins/basalt/
  index.ts          its definition: the `basalt` kind (APIs, health, the form's preset) and its models
  src/models.ts     BASALT_MODELS: Basalt's JSON written from the models, read for Import, and its rules
  src/provider.ts   its provider: no tools
  i18n/en.ts        its words in the models dialog (plugin.basalt.*)
  tests/            its file and import, against a real config's copy
```

## Later

- **Load and Unload** (`POST /v1/load`, `/v1/unload` with `{ model }`), as an optional `load(model)` on the kind.
- **Its numbers**: tokens per second and totals from `/metrics` ([Engines → Token counts](engines.md#token-counts-later)).
