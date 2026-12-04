# Voices

AI → Voices: the **voice library** Jarvis speaks with, and the **speech model** that does the speaking. A voice is a short recording of one person and exactly what it says; Jarvis sends it with every sentence, so any engine that clones a voice from a reference says it in that voice. Speaking a reply itself (sentences, clean-up, the stream) is in [Engines → Jarvis speaks](engines.md#jarvis-speaks-text-to-speech).

## Why Jarvis keeps the voices

audio.cpp has a `voice_dir` and takes a voice by name, but llama.cpp has no voice folder: its `/v1/audio/speech` takes the reference **with each request** (`speaker_ref_b64` and `speaker_ref_text`). audio.cpp takes it inline too (`voice_ref: { type: "base64", data }` and `reference_text`, up to 5 MiB). So the library lives in Jarvis's data folder and every speech request carries the chosen voice, which makes **one library work with every engine**, and switching engines keeps the voice.

Measured on the setup here (Qwen3-TTS 1.7B Base, a 4-second sentence): audio.cpp about 0.46 s with the voice inline, the same as with its own `voice_dir` name once warm (the first request with a new voice takes about 1 s); llama.cpp about 0.4 s. Both answer with a 24 kHz mono 16-bit WAV.

## The library: a folder per voice

```
.data/system/media/voices/
  jarvis/
    reference.wav      the recording: a 16-bit PCM WAV, up to 5 MB (5 to 20 seconds is plenty)
    transcript.txt     exactly what it says
  zoe/
    …
```

- **A voice's name is its folder**: letters, digits, spaces, `-` and `_`, up to 40, starting with a letter or digit (`VoiceNameSchema`). Names are unique whatever their case.
- **A voice can be added by copying a folder in**, as well as on the screen: the list reads the folder each time. A folder without both files isn't a voice, and one whose recording can't be read is left out with a warning in the log.
- **The files, not the database, hold the voices.** The recordings are binary and up to 5 MB each, which doesn't belong in the JSON file that is rewritten on every change; and a folder is what you would copy in by hand. The backups include them (they zip the data folder).
- **Only 16-bit PCM WAV** is taken (`parseWav`), so Jarvis can check it and show its length without a decoder. Both engines would take other formats; convert with `ffmpeg -i in.mp3 -ac 1 -ar 24000 -sample_fmt s16 reference.wav`.
- The recordings are read once and kept in memory, read again when their files change.

## What speaks: the choice

The **speech model** and the **voice** chosen are stored in the database (the `voiceChoice` setting: `{ model, voice }`), so every device uses the same ones. Null means the default:

- **Model**: null is `ai.voice.tts` from the configuration. Otherwise any model reference; the pickers list the models whose task is `tts` (audio.cpp's speech models, and a llama.cpp model that reports `output_modalities: ["audio"]`).
- **Voice**: null sends no voice from the library, so `ai.voice.ttsOptions` apply as they are (audio.cpp's `"voice": "jarvis"` from its `voice_dir`, say). A voice from the library replaces any `voice`, `voice_ref` or reference in the options. Deleting the chosen voice sets it back to null.

Every sentence of a spoken reply goes through `VoiceModel.speak`, which reads the choice and calls `EngineModel.speak(text, signal, { model, voice })`. The request body is built per kind by `speechBody` (`utility/engine.ts`): the options, then the voice as the kind takes it, then `model`, `input` and `response_format: "wav"`. For llama.cpp, `language` in the options is also sent as `lang`.

### llama.cpp as the voice

llama.cpp speaks only when the TTS model is loaded **with its mmproj** (the audio encoder and codec). Without it, `/v1/audio/speech` answers "this server does not support audio generation" and the model is listed as a chat model. In AI → Engines → Models, give the Qwen3-TTS model its mmproj:

```ini
[Qwen3-TTS]
model = /…/Qwen3-TTS/Qwen3-TTS-12Hz-1.7B-Base-Q8_0.gguf
mmproj = /…/Qwen3-TTS/mmproj-Qwen3-TTS-12Hz-1.7B-Base-Q8_0.gguf
tts-lang = en
```

Then restart the engine, and pick `llama/Qwen3-TTS` as the speech model. The mmproj here clones from the speaker embedding (the log says "no reference codes … cloning from the speaker embedding only"); an mmproj converted with the speech tokenizer encoder also uses the transcript, which clones more closely.

### Speed

How fast Jarvis speaks (`ai.voiceChoice.speed`, 0.5 to 2, default 1) is chosen beside the voice. **Qwen3-TTS has no speed of its own on either engine**: llama.cpp's `speed` field only reaches the models that have one (Kokoro, tiny-voca, ZONOS3) and refuses it for others, and audio.cpp refuses any speed but 1 for a model whose spec doesn't declare one. So Jarvis changes the speed itself, after the engine answers: `changeTempo` (`utility/speech.ts`) time-stretches the PCM with WSOLA (30 ms windows, each moved by up to 12 ms to where it best continues the last), which keeps the pitch, so a faster voice doesn't sound higher. It takes about 20 ms for a 4-second sentence. It works the same with every engine and model; a model with its own speed can still be given one in `ai.voice.ttsOptions`.

## What listens: the choice

The **speech-to-text model** that [dictation](dictation.md) streams to is chosen the same way, beside the voice: `voiceChoice.stt` in the database's settings, null for the default (`ai.voice.stt` in the configuration). `PUT /ai/voice/choice { stt }` sets it, `GET /ai/voice` gives it (`stt`, and the default as `sttDefault`), and the voice button's bubble and AI → Voices have a **Listens with** picker.

The **speaker** Jarvis speaks on is chosen in the browser, not on the server: Conversations' speaker button has a caret whose menu lists the browser's audio outputs (`components/speakers.ts`, like the microphones; `pages/assistant/SpeakerButton.vue`). The choice is remembered in this browser (`jarvis.speaker`) and `SpeechPlayer` sends its audio context to it with `setSinkId`, so it applies to the next sentence. Chrome and Edge can do this; a browser without `setSinkId` plays on the system's default, and the menu says so.

- The picker lists the models that can listen live, from every engine, by engine: an engine's model has `listens: true` when it is audio.cpp's `asr` model in `streaming` mode, or a llama.cpp model with audio input (which may still turn out not to stream: [Dictation → The engines](dictation.md#the-engines-one-connector-per-kind)). Any other engine's model listens when it reports the `stt` task.
- Adding a model is adding it to its engine (AI → Engines → Models); it shows in the picker once the engine reports it. Nothing in Jarvis names a model.
- `ai.voice.sttOptions` (configuration) are added to every audio.cpp live request as is: `language` (`English`), `prompt` (names and words to expect).

## Saying a reply again

Each reply's stats line has a **▶** button: Jarvis says that reply again, with the voice and model chosen now. `POST /assistant/conversation/:id/message/:messageId/speak` streams it like a reply ([Conversations → The stream](conversations.md#the-stream)): an `audio` event per sentence, then `done` (`{ message: null }`), or `error` when speaking fails. The text goes through the same cutter and clean-up as a reply being written, and the sentences are spoken one at a time, so the first is heard after one sentence's wait.

- The sentence and word being said are highlighted, and a double click on a word reads the reply from there ([Read aloud](read-aloud.md)).
- While it plays, its button is **■**, which stops it; so do the main Stop button, another ▶, sending a message, turning the speaker off and opening another conversation. Stopping closes the stream, which cancels the engine's request.
- The buttons show when there is a speech model.

## Waiting lines

While a spoken reply hasn't started, Jarvis says short lines that grow more sorry the longer it waits, and name the tool it waits on ("Checking Schedule.", then "Schedule is taking longer than I expected."). The bubble shows the tool too, in place of "Thinking…".

- **Two clocks**, each with three stages and then a line every so often, set in `ai.voice.wait` (applied on save; a stage of 0 is none):

    | Waiting on         | From                                      | First | Second | Third | Then every |
    | ------------------ | ----------------------------------------- | ----- | ------ | ----- | ---------- |
    | The model thinking | the request, or a tool finishing          | 4 s   | 8 s    | 15 s  | 20 s       |
    | A tool             | its start (its lines name its tool group) | 2 s   | 6 s    | 10 s  | 20 s       |

    A new wait (a tool starting, the model thinking again) starts its own clock. Held past a stage (by a sound, or the gap), the later stage is said, not the ones it passed.

- **Only for a reply that is spoken** (the reader follows it: hands-free, or the speaker on), and **never over a sound** or within 4 s of the last line. A line is said into the reply's own reading (`ReadAloud.interject`), so the reply's first sentence comes after it, and hands-free knows it as Jarvis's echo. Once the reply is heard, the lines stop until a tool starts.
- **The words** are in `en.ts` (`waiting`): a pool of 10 lines per kind and stage, `{tool}` for the tool group's name. Each pool goes round in a **shuffled loop**, kept in the browser, so no line comes again before the rest, and a new round doesn't start with the one the last ended on. A line is added by adding a key.
- Code: `components/waiting-lines.ts` (`WaitingLines`, `nextInPool`: plain logic, tested on a fake clock), `waiting.ts` (the pools), started with the app's conversation store (`conversations.ts`).

## The speech cache

The same few words said often are kept: `POST /ai/voice/speak { cache: true }` says them from `<voices>/.cache/<key>.wav` when they are there, else says them and keeps them. The key is the speech model, the voice (and when its files changed) and the text; the WAV is at the model's own speed, so the speed is applied as it is played. Choosing another voice or model, or changing or deleting the chosen voice, empties it.

- **The thinking lines are said ahead**: when the speech model or the voice is known, and again 3 s after either changes, the browser sends them to `POST /ai/voice/prepare`, which says the ones not kept yet in the background, one after another, so they play at once. The tool lines are said when first needed (they name the tool), and kept from then on.
- **"Yes?" and "Okay."** (hands-free) go through it too; on a phone the server says them itself through it (`VoiceModel.words`), as it says a failed reply's apology. A tool's question there is said without it (it changes each time).
- The `.cache` folder starts with a dot, so it is never taken for a voice.

## Routes (area `ai`, domain `voice`, on the `authed` router)

| Method & path               | Body                                         | Answer                                                                                                                                                                                                                              |
| --------------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /ai/voice`             |                                              | `{ dir, voices, model, defaultModel, voice, speed, stt, sttDefault, wait }` (`wait`: `ai.voice.wait`, in ms)                                                                                                                        |
| `POST /ai/voice`            | `{ name, transcript, audio }` (WAV, base64)  | `201 { success: true }`. `409 nameTaken`, `413 tooLarge`, `422 badAudio`                                                                                                                                                            |
| `PUT /ai/voice/choice`      | `{ model?, voice?, speed? }` (null: default) | `{ success: true }`. `404 notFound` for a voice not in the library                                                                                                                                                                  |
| `POST /ai/voice/prepare`    | `{ texts }` (1 to 200)                       | `{ added }`: said ahead into [the speech cache](#the-speech-cache) in the background, with the chosen voice; texts kept or waiting already are skipped                                                                              |
| `POST /ai/voice/speak`      | `{ text, voice?, cache? }`                   | `{ rate, channels, pcm }`: the words said with that voice (absent: the chosen one) and the chosen model and speed. **Try**, and each sentence [read aloud](read-aloud.md) from a word. The client closing the connection cancels it |
| `GET /ai/voice/:name/audio` |                                              | the recording (`audio/wav`)                                                                                                                                                                                                         |
| `PUT /ai/voice/:name`       | `{ transcript?, audio? }`                    | `{ success: true }`. Changes the transcript and/or the recording; the name stays. `404 notFound`, `413 tooLarge`, `422 badAudio`                                                                                                    |
| `DELETE /ai/voice/:name`    |                                              | `{ success: true }`                                                                                                                                                                                                                 |

`/api/v1/ai/voice` takes JSON bodies up to 8 MB (a 5 MB recording as base64). Error keys: `api.voice.notFound`, `nameTaken`, `tooLarge`, `badAudio`, and `api.conversation.messageNotFound` for replaying a message that isn't a reply.

## The screens

- **AI → Voices** (`pages/ai/VoicePage.vue`): the speech model and voice pickers; the library as a table, each voice a row with its name and length, and the same buttons in the same columns: **Recording** (plays the WAV), **Try** (Jarvis says a sentence with it and the chosen model), **Use** and **Edit**. **Add a voice**, in the library's header, and **Edit** open one dialog (`pages/ai/VoiceDialog.vue`): a name (fixed when editing, it is the folder), a WAV (checked for size before it is sent, and named from the file's; optional when editing, with **Recording** and **Try** for the current one) and the transcript, with **Delete** when editing.
- **Undo**: editing overwrites the recording and transcript, and deleting removes the voice's folder, with no way back yet; both are confirmed or deliberate. When undo with a history of changes is planned, a voice's files are what it would keep.
- **The voice button** (`pages/ai/VoiceButton.vue`), in Conversations (by the speaker button, while it is on), Read aloud and the Jarvis bubble's panel: "Jarvis · 1.2×", with a bubble holding the voice picker (when the library has voices), the speed, and the speech model picker (when there is more than one speech model). One store for the app (`useSpeech().voice`, `src/speech.ts`), so they all change, and show, the same choice. See [Read aloud → The voice button](read-aloud.md#the-voice-button).

## Later

- A voice per agent ([Agents → Later](agents.md#later)): the agent's voice over the chosen one.
- Recording a voice in the browser, and trimming one.
- Converting other formats on the server.
