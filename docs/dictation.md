# Dictation

You speak, and the words are typed into the Conversations message box **as you say them**, where the cursor is. The audio streams from the browser through Jarvis to a speech-to-text model that writes while it listens, and every dictation is **kept as a recording**, linked from the message it went into. Choosing the model is in [Voices → What listens](voices.md#what-listens-the-choice).

## Using it

- **The message box** is a rounded box, **two lines high** whatever is written (more scrolls), with the text on top and a **row of buttons along its bottom**: the paperclip at the start, and at the end the **microphone** (one button group with a small caret that opens the list of inputs, below), then the **play** button. **Enter sends**; there is no Send button. While a reply is written or read, a **Stop** button shows beside the box, as high as it. Listening, the microphone group is red and pulses.
- **The microphone button.** Press it once: it turns red and Jarvis listens. Press it again (or Esc) to stop; the last words still on their way (under a second) are typed before it goes quiet.
- **The words go where the cursor is.** Move the cursor while you talk, and the sentence being said finishes where it was, then the next one starts at the new place.
- **The box follows the words.** When what is said passes the bottom of the box (the conversation's two lines, the bubble's three), it scrolls so the newest words stay in view; with the cursor moved into the middle it stays where it is (`placeCaret`).
- **You can type while it listens.** Go quiet, fix something, and talk on: what is said next goes at the cursor, wherever the typing left it (click back at the end to continue there). Words a model hasn't settled yet are taken out when you type (the model sends them again).
- **Play** reads the message in the box back in Jarvis's voice (the one chosen), sentence by sentence with the one being said highlighted (and on the Jarvis bubble if you leave the page), so you can proofread before sending. Press it again to stop; typing, the microphone or Send stops it too. It waits while the microphone is on (Jarvis would be heard).
- **Enter sends what is on screen**, at once, and stops listening. It doesn't wait for words still on their way: with a TV or other voices in the room, the model may never go quiet.
- **A dictated message is marked as spoken** (a microphone by it in the transcript), and its recordings can be played from there. Whether the reply is spoken is still the speaker button's choice.
- **The listening model** is picked with a small microphone-and-caret button by the speaker button under the box: its menu lists the models that can listen, by engine, with a tick by the one in use (and a link to AI → Voices). So models can be compared without leaving the conversation. It is the same choice as in the voice button's bubble and on AI → Voices, and can't be changed while listening.
- **The input** the microphone listens with is chosen by the caret beside it: its menu lists the browser's audio inputs (the laptop's, a headset, a webcam), with a tick by the one in use, and "The system's default" first. The choice is the app's (the bubble and the alerts listen with it too) and is remembered in this browser (`jarvis.microphone`); it can't be changed while listening. A browser gives the inputs' names only after the microphone has been allowed once, so before that they are "Microphone 1, 2…" and the menu has "Show the microphones' names", which asks once and lets the microphone go. An input that is unplugged falls back to the default (`deviceId: { ideal }`). The code is `components/microphones.ts` and `pages/assistant/MicrophoneButton.vue`.
- The microphone shows when a speech-to-text model is chosen or set (`ai.voice.stt`), as the speaker does for text-to-speech. Only the Conversations message box has it.

## How it works

```mermaid
sequenceDiagram
    participant B as Browser
    participant J as Jarvis
    participant E as Engine
    B->>J: WebSocket /api/v1/assistant/dictation (token in the protocol)
    J->>E: open the live transcription (audio.cpp: chunked POST; llama.cpp: WebSocket)
    J-->>B: ready { id, model }
    loop while listening
        B->>J: 100 ms of 16 kHz PCM (binary)
        J->>J: append to <id>.wav
        J->>E: the same PCM
        E-->>J: text as it is recognised
        J-->>B: text { text } / partial { text }
    end
    B->>J: stop
    J->>E: end of the audio
    E-->>J: the last words, then the end
    J-->>B: text …, done
```

**Jarvis is in the middle of all the audio**, never the browser talking to an engine. A browser can't drive either engine's live endpoint (audio.cpp's needs a request body that streams while the answer does; llama.cpp's is a WebSocket on the engine's own port, with its key). And keeping the audio in Jarvis is what lets it be **recorded**, and later go to more than one model at once: telling speakers apart, separating voices that overlap, a wake word. Each of those is another consumer of the same stream, not a change to the browser.

### In the browser

- `getUserMedia` with the browser's echo cancellation, noise suppression and gain control on (its defaults), so Jarvis speaking isn't heard back. An `AudioWorklet` down-samples to **16 kHz mono 16-bit** (what every speech-to-text model here wants) and posts **100 ms** at a time; each goes to Jarvis as one binary WebSocket message. Nothing is cut out: silence is sent too, as it is.
- The microphone needs a secure page, which Jarvis is (HTTPS).
- `Dictation` (`components/dictation.ts`) holds the microphone, the worklet and the socket. `dictation-text.ts` (`pages/assistant/common/`) puts the words in the text, and follows the cursor and the typing (`addText`, `setPartial`, `moveCursor`, `edited`): plain functions, tested. **The model's pieces go in as it spaced them**: they are often pieces of words (Nemotron: `"ad"`, `"d those two"`), so a space is added only where the words first meet other text (the start, a moved cursor, an edit), after a sentence's end when the next starts with a capital (a model writing in windows), and double spaces are made one. Play uses `plainSpokenWords` (`components/spoken-words.ts`) to cut the box's text into sentences the way the reader does.

### The socket: `GET /api/v1/assistant/dictation`

A WebSocket on the app's own port. A browser can't set `Authorization` on a WebSocket, so the access token goes in the protocol list: `new WebSocket(url, ['jarvis', 'bearer.<jwt>'])`. The server checks it as it checks a bearer token and answers with the `jarvis` protocol; a missing or refused token is a `401` and no socket. The API client opens it (`api.dictation.open()`).

| Direction        | Message                                | Meaning                                                                                          |
| ---------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------ |
| browser → Jarvis | binary                                 | 16 kHz mono 16-bit little-endian PCM, any length up to 64 KiB (an even number of bytes)          |
| browser → Jarvis | `{ "type": "stop" }`                   | the end of the audio: finish, then close                                                         |
| Jarvis → browser | `{ "type": "ready", "id", "model" }`   | listening: the recording's id, and the model (`engine/model`)                                    |
| Jarvis → browser | `{ "type": "text", "text" }`           | words recognised for good: append them                                                           |
| Jarvis → browser | `{ "type": "partial", "text" }`        | the words after those, not settled yet: show them in place of the last partial (empty clears it) |
| Jarvis → browser | `{ "type": "error", "key", "params" }` | it failed (an i18n key, as an `AppError`); the socket closes                                     |
| Jarvis → browser | `{ "type": "done" }`                   | all the text is sent; the socket closes                                                          |

- Audio sent before `ready` is kept and passed on, so the first word isn't lost while the engine opens.
- **Closing the socket without `stop`** (Enter, leaving the page) ends the dictation the same way, without sending the rest of the text: the engine is still told the audio has ended (audio.cpp refuses a request that is cut off), and the recording is still saved.
- A dictation lasts at most **one hour** (`DICTATION_MAX_MS`); then Jarvis ends it as a `stop` would.

### The engines: one connector per kind

The model is a reference like any other (`engine/model`). How Jarvis streams to it depends on the engine's **kind**, not the model, so a new model that streams needs no code (`EngineModel.listen`, `utility/transcription.ts`):

| Kind                           | Endpoint                                                                                     | How                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------ | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `audiocpp`                     | `POST /v1/audio/transcriptions/live?model=&sample_rate=16000&channels=1&sample_format=s16le` | The PCM as a chunked request body, the text back as Server-Sent Events on the same connection: `transcript.text.delta` (text), `transcript.text.partial` (partial, for models that revise), `transcript.text.done`, `error`. Ending the body ends the audio. `ai.voice.sttOptions` are added to the query (`language`, `prompt` for names and hot words).  |
| `llamacpp`, `openai`, `basalt` | WebSocket `/v1/realtime?model=<id>&intent=transcription`                                     | OpenAI's Realtime API: `session.update` with the 16 kHz rate, then `input_audio_buffer.append` (base64 PCM) for each piece; `conversation.item.input_audio_transcription.delta` (text). The end is `input_audio_buffer.commit` with `final: true`, and the engine closes the socket once the last words are out. The engine's key goes in `Authorization`. |

Tried on audio.cpp here with Qwen3-ASR 1.7B in streaming mode, on 22 seconds of speech sent at real time: the words came every 2 seconds while it was talking, and the last ones 0.1 s after it ended. Its fixed windows cut sentences (a full stop in the middle of one, a word lost at a cut), which a model built for live use (R2T2) avoids. llama.cpp's realtime socket answered, through its router, with its refusal for a model that doesn't stream, word for word.

**Only models that stream can dictate.** There is no fallback that re-sends a growing recording (Jarvis v1's way): a model either writes while it listens or isn't offered.

- **audio.cpp** says so: a model's `mode` must be `streaming` (set in AI → Engines → Models; the same file can be listed twice, once offline and once streaming). Qwen3-ASR streams in windows (`audio_chunk_duration_sec`, 30 s by default: set it to a few seconds for live text); Confucius4-R2T2, a Qwen3-ASR fine-tune, is built for it and never revises what it has written.
- **llama.cpp** doesn't say in advance. A model with audio input is offered (`input_modalities` has `audio`), and one whose encoder doesn't stream answers "does not support realtime transcription", which is shown as the error. Voxtral Realtime streams; Qwen3-ASR doesn't on llama.cpp (only offline).
- audio.cpp runs one request per model at a time, and a dictation holds the model while it lasts: a second dictation on the same model waits (its `busy_timeout_ms`) or fails.

### Recordings

Every dictation is saved, sent or not: `<data>/system/media/dictations/<id>.wav`, 16 kHz mono 16-bit, written as the audio arrives (the header's sizes are filled in at the end), so it is there even if Jarvis stops mid-way. An empty one (no audio) is deleted. The id is the dictation's (`generateId()`, which sorts by time).

- **A message lists its recordings**: `dictations: [id, …]` on the user's message (sent with it: `POST …/message { text, dictations }`). Several when the microphone was started more than once for one message. That is also what marks it as spoken.
- `GET /api/v1/assistant/dictation/:id/audio` gives one back, as a WAV.
- They are kept when their conversation is deleted: they are a record of what was said, for later (meetings, telling speakers apart, training a voice). About 115 MB an hour. The backups include them (they zip the data folder); add the folder to `backup.exclude` to leave them out.

## Code

| Layer      | Where                                                                                                                                                               |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Types      | `types/dictation.ts`: the socket's messages, `DICTATION_MAX_MS`, the id param                                                                                       |
| Model      | `models/dictation.ts`: `DictationModel`: one session per socket, the recording, the audio route                                                                     |
| Connectors | `utility/transcription.ts`: `audiocppLive`, `realtimeLive`, the event parsers; `EngineModel.listen` picks one                                                       |
| Routes     | `router.ts`: `upgrade` (the socket, authenticated) and `GET /assistant/dictation/:id/audio`; `server.ts` passes the HTTP server's `upgrade` to it                   |
| API client | `api.dictation.open()`, `.audio(id)`                                                                                                                                |
| Client     | `components/dictation.ts` (microphone, worklet, socket), `pages/assistant/common/dictation-text.ts` (where the words go), the message box in `ConversationPage.vue` |

## Later

- **Telling speakers apart** (Jarvis v1's voiceprints) and **separating overlapping voices**: more consumers of the same audio in Jarvis, marking or removing what wasn't said by you. The browser and the socket stay as they are.
- **Meetings**: a dictation that isn't for the message box, kept with its transcript.
- Playing a recording with the words highlighted as they were said.
