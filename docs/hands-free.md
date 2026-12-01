# Hands-free: talking with Jarvis

> **Status: design, for review (2026-12-01).** Nothing here is built yet, except step 1 of [the order of work](#order-of-work) (dictation keeping a model's pieces of words together). It brings over Jarvis v1's live conversation and speaker recognition ([v1's design](../../jarvis/docs/speaker-recognition.md), [its model evaluation](../../jarvis/docs/speaker-model-eval.md)), redesigned for v2's streaming audio.

Today you talk to Jarvis by tapping the microphone, speaking, and sending. Hands-free is a **natural conversation**: Jarvis listens all the time, answers when you say its name, keeps listening for follow-ups, can be **cut off by talking over it**, and **knows who is speaking**. It acts for **you only**, recognised by your voice, until you tell it otherwise; everyone else is heard, recognised over time, and given to it as context.

## Goals

1. **Talk without touching anything.** "Jarvis, …" starts a conversation; follow-ups need no name; "thanks, Jarvis" ends it.
2. **Interrupt it.** Talking while Jarvis speaks lowers its voice at once, and stops it if it was you. "Stop", "go on", "say that again" always work, and fast.
3. **Know you.** You train your voice once; every phrase is tagged as you or not. Only your voice gives commands.
4. **Know other people.** You name someone from what they said ("that was Maria", or on screen); from then on Jarvis recognises them.
5. **Let others in, by your word.** "Answer her question", "Maria can use you", "stop listening to Maria". Checked in code, never by the AI.

Everything runs locally, as the rest of Jarvis.

## Decided

| Topic                               | Decision                                                                                                                                                                |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **What is recorded**                | **Everything heard, by default**, kept as training data and a record. A setting (`listen.keep`) can narrow it to what was said to Jarvis.                               |
| **Where hands-free lives**          | **A toggle in the [bubble](bubble.md)**, and the same toggle in Conversations, working the same way in both.                                                            |
| **Training your voice, and people** | A new screen, **AI → People**, in the menu under Memory.                                                                                                                |
| **Who gives commands**              | **The owner**, by voiceprint, **decided in code**. Others only with a grant from the owner. Their words reach the model as context, never as a request.                 |
| **Voiceprints**                     | **3D-Speaker CAM++ on ONNX Runtime**, in Jarvis's server process, with v1's measured threshold (0.43) as the starting point. Ported from v1, which measured six models. |

## Using it

- **The hands-free toggle** (an ear icon) in the bubble's panel and by Conversations' speaker button. On, the microphone stays open and the bubble shows a ring while it hears speech. It stays on across pages and is remembered on the device. Off, everything works as today (tap to talk).
- **Idle:** Jarvis listens but doesn't answer. **"Jarvis, …"** (or an agent's name: "Chef, …") from your voice starts a conversation, in the bubble's conversation ([the last one opened](bubble.md#using-it)). "Jarvis" alone gets "Yes?".
- **In a conversation:** what you say goes to Jarvis without its name, **sent when you finish talking**, until you dismiss it ("thanks, Jarvis", "that's all") or say nothing to it for the follow-up time (`listen.followUpMs`, 30 s by default, counted from when Jarvis stops talking). **"Only when I say your name"** turns follow-ups off; "normal mode" turns them back on.
- **What you hear on screen:** your words appear in the bubble as you say them, with **who said them** (a small name tag); others' words show too, greyed, as context.
- **Interrupting:** speak while Jarvis talks and its voice drops at once. If it was you, it stops and listens; if it wasn't (someone else, a noise, Jarvis's own echo), it comes back up. **Stop / go on / say that again** act at once and never go to the model.
- **Other people:** while you talk with Jarvis, others' phrases are passed to it as context ("Maria (sure): can it be done by Friday?"), so "answer Maria's question" works. They can't give commands unless you grant it.
- **Tapping the bubble** still works as today, and while hands-free is on it means "this is for you" (no name needed).

## How it works

```mermaid
flowchart LR
    M[Browser microphone] -- "16 kHz PCM, 100 ms" --> S
    subgraph S[ListenSession, on the server]
        V[Voice detection: Silero] --> P[Phrases]
        T[Live transcription: Nemotron] --> P
        P --> W[Voiceprint: CAM++]
        W --> R[The rules: wake, follow-ups, controls, owner check]
        P --> K[(Recordings)]
    end
    R -- "message { text, heard, speaker, recordings }" --> C[ConversationModel]
    S -- "phrase, speaker, duck / pause / resume" --> B[Bubble / Conversations]
    C -- "the reply, spoken (existing stream)" --> B
```

**The browser stays thin**, as with dictation: it sends the microphone and plays replies. Everything that decides is on the server, so the phone later only needs to send audio and play sound. It is the [dictation socket](dictation.md#the-socket-get-apiv1assistantdictation) with a hands-free mode, not a second connection.

### Finding speech: voice detection on the server

- **Silero VAD v5** (`silero_vad_v5.onnx`, about 2 MB, the one v1 ran in the browser) runs in the server on ONNX Runtime, the same runtime as the voiceprints. It scores every 32 ms of audio as speech or not, in well under a millisecond each.
- A **phrase** starts at confident speech (with 0.3 s from before it, so the first syllable isn't clipped) and ends after a pause. v1's `PhraseSegmenter` is ported: pure logic, tested.
- audio.cpp also has voice detection models (FireRed VAD, PulseVAD), but each would be one more HTTP stream holding a model per request; Silero in-process is simpler, and is needed for interrupting anyway (every frame, at once).
- **Only speech goes to the transcription model** (with the padding): hours of silence don't hold the GPU. The stream to the engine stays open while hands-free is on, and is renewed in a quiet moment before an engine's limit.

### The words of a phrase

The live model writes as you speak (as in dictation), so the words are ready when you stop: **the wait after you stop is just the pause**, where v1 transcribed each phrase after it ended. A phrase's words are the text the model sent between its start and its end, taken once the model goes quiet after the pause (no new text for 0.3 s, at most 1 s). Phrases follow pauses, so the cut falls in a quiet moment. _To measure in step 2:_ if the model's lag makes words land in the wrong phrase, the fallback is one live request per phrase.

### When you have finished talking

A fixed pause either cuts you off mid-thought or makes Jarvis slow. Instead, **the pause depends on the words so far**: about 0.6 s after a finished sentence (Nemotron punctuates), about 1.5 s after "and", "so", "um", a comma or no punctuation. Settings: `listen.pauseMs` and `listen.pauseMidMs`. And v1's rescue stays: **if you go on talking before the reply has said anything, the reply is cancelled** and starts again with all of what you said.

### The rules (v1's, ported)

Matched in code on the text, never by the model, so they are fast and always work. v1's `wake.ts` and `controls.ts` are ported as they are (plain functions, tested):

| Heard                                     | From                                           | Does                                                  |
| ----------------------------------------- | ---------------------------------------------- | ----------------------------------------------------- |
| "Jarvis, …" / an agent's name             | owner (or granted)                             | starts a conversation; the request goes to that agent |
| anything, in a conversation               | owner (or granted)                             | a request (unless "only when I say your name")        |
| "stop", "wait", "hold on"                 | anyone but a voice that is surely someone else | stops speaking (can go on)                            |
| "go on", "continue"                       | same                                           | goes on from the sentence it stopped at               |
| "say that again", "pardon"                | same                                           | repeats the last reply                                |
| "thanks, Jarvis", "that's all", "goodbye" | owner                                          | "Okay." and back to idle                              |
| "new conversation", "start over"          | owner                                          | starts a new conversation                             |
| anything else                             | others                                         | context for the next request; never a request         |

- Controls are short ("stop" is too short for a reliable voiceprint), so only a voice that is **surely** someone else is ignored for them.
- **Someone else joins in** (surely not you, more than 30 s after your last request): you're talking with them now, so Jarvis goes idle and waits for its name. Not right after your request: a short phrase's voiceprint is often wrong.
- A ringing timer or alarm is stopped by **anyone** saying "stop" (it rings in the room), as in v1.

These rules are a model of their own (`ListenModel`), which sends a request through `ConversationModel` like the bubble does: the message carries its recordings, the screen (📍), who said it, and what others said since the last message (`heard`), shown in the transcript as a small line and given to the model as a block, as the screen is.

### Interrupting

v1's three steps (`bargeIn.ts`), moved to the server, with a voice check that **removes the need for headphones**:

1. **Maybe speech** while Jarvis talks: the browser **lowers its voice** at once (`duck`, through the app's one reader).
2. After about **1 s of speech**, a voiceprint of it: **you** (or someone granted) → `pause`, and what you say is handled as a phrase. **Jarvis's own voice, someone else or a noise** → `resume` (back to full volume).
3. The phrase was a control (stop, go on, repeat) or a new request: done as above. It wasn't for Jarvis: it goes on.

**Jarvis's echo.** The browser's echo cancellation is on, but whether it removes a voice played through Web Audio varies by browser and device, so it isn't relied on. Two checks instead: **Jarvis's own voice is a known voice** (the chosen voice's recording from the [library](voices.md) is enrolled automatically, so its echo matches "Jarvis" and never interrupts), and heard text that **matches the sentence being said** is dropped. v1 needed headphones for this.

The reader already has `pause()` and `resume()` ([Read aloud](read-aloud.md#in-read-aloud)); ducking is a volume on the `SpeechPlayer`.

## Who is speaking

### Voiceprints

A **voiceprint** is 512 numbers computed from a few seconds of speech: two clips of one person give similar numbers, whatever they say. Matching a phrase compares its voiceprint with the clips of each known person (the mean of the 3 closest, v1's rule), and takes the best above the threshold.

- **3D-Speaker CAM++** (28 MB, Apache-2.0), on **ONNX Runtime** (`onnxruntime-node`), with v1's Kaldi-style features in TypeScript (`features.ts`, `voiceprint.ts`, ported with their tests). v1 measured it at 0.1% equal error rate on LibriSpeech, about 130 ms per phrase on one CPU thread, unaffected by compression and little by noise ([evaluation](../../jarvis/docs/speaker-model-eval.md)). sherpa-onnx is not used: its voiceprints were wrong on this machine.
- **Each phrase gets a tag**: the owner, a person, **unknown**, or **unsure** (too short, a mix of voices, too close to call), with its similarity. Under about 1 s, a phrase takes the tag of the phrases around it when that is clear.
- **Commands go by the final tag** (the whole phrase), never the early guess.
- Settings: `listen.speakerThreshold` (0.43), `listen.learnThreshold` (0.55: only clear matches add clips).

### Training your voice

On **AI → People**, **Train my voice**: read about 8 short sentences shown on screen (30 to 60 seconds). Each recording is checked (long enough, not too noisy, consistent with the others) and becomes one of your clips. Do it **on each device** you use (the computer's microphone and a phone or speakerphone sound different to the model); after that, confident matches keep your clips up to date. **Until you have trained, anyone's voice counts as yours**, as in v1, so hands-free works from step 2.

### Other people

People aren't trained: they are **named from what they said**.

- **By voice:** "the person who just spoke is Maria", "that was Maria". The model calls `people__name`, which takes the most recent phrases of a voice other than yours (asking which, if there were several).
- **On screen:** AI → People lists **recently heard voices not known** (with their phrases, to play); **Name** makes them a person. A phrase's tag in the transcript can be corrected the same way, which moves its clip.
- **Each person keeps a small library of clips**: clean, 2 to 10 s, from different days and devices, at most 40 (the most redundant goes when full; it stays in the recordings). Confident matches add clips, so a library keeps up without drifting towards someone else.
- **The model can change people only from your voice** (or typed): the tool checks who made the request.

### Grants

| You say                                              | Grant                                         |
| ---------------------------------------------------- | --------------------------------------------- |
| "Answer Maria's question." / "Go ahead, answer her." | **Once**: Maria's next request, then it ends. |
| "Maria can use you."                                 | **Until revoked.**                            |
| "Stop listening to Maria."                           | Revokes.                                      |

Kept with the person (who, kind, when, by which request), shown on AI → People, where they can be ended too. A grant lets a person make requests; it doesn't let them name people or grant others.

## Recordings

- **`listen.keep: "all"`** (the default): **every phrase anyone says** is kept, with its words and its tag: training data and a record. `"addressed"`: only what was said to Jarvis (its requests and the context sent with them). Silence is never kept.
- Kept like dictations (`<data>/recordings/<id>.wav`, 16 kHz mono 16-bit), one file per phrase, linked from the message it went into. Speech only is far less than the 115 MB an hour of a dictation; compressing to Opus (v1 measured transcription and voiceprints unaffected at 32 kbps, about 14 MB an hour) comes later if the folder grows.
- **A phrase's tag can change** (a correction, a name given later), and the change is kept in its history, so training data stays labelled right. Nothing is deleted for now; a clean-up of old audio (sparing what is marked to keep) is [Later](#later).
- **Privacy:** recordings and voiceprints of other people are biometric data, kept only in the data folder, never sent anywhere. Tell people Jarvis is listening, and check the rules where you are.

## AI → People

Under Memory in the AI menu (domain `person`).

- **You**: trained or not, clips per device, **Train my voice** and **Add a device**, your clips (play, remove).
- **People**: each with their clips (play, remove), when last heard, and grants (end them). **Rename**, **Delete**.
- **Recently heard, not known**: voices from the last days that match nobody, grouped per phrase for now, each with **Name** (a new person, or add to one).
- **Undo:** as with Memory, nothing is deleted. A deleted person is hidden and can be restored, with its clips; every change (name, clips, grants) is kept in a history with Restore ([undo for every app](bubble.md#later)).

### Data

- **`db.json`** (through `JsonDB` queries, [Adding data](database.md#adding-data)): people (`id`, `name`, `owner`, `deleted`, history), clips (`id`, `person`, `recording`, `device`, `at`, `seconds`, `similarity`), grants, phrases' tags.
- **Files**: clips' audio and voiceprints are binary, so they live as files, as [voices](voices.md#the-library-a-folder-per-voice) do: `<data>/people/<id>/<clip>.wav` and `<clip>.f32` (512 floats). Voiceprints are stored, not recomputed at start (130 ms each). Because every recording is kept, they can all be recomputed with a better model later, without training again.

### Tools for the model

| Tool             | Does                                                                                                             | Owner only |
| ---------------- | ---------------------------------------------------------------------------------------------------------------- | ---------- |
| `people__recent` | who has spoken lately, in order, with their latest phrases: how "her" and "the person speaking now" are resolved | no (reads) |
| `people__list`   | the people, their clips, last heard, grants                                                                      | no (reads) |
| `people__name`   | names a recent voice, or adds it to a person                                                                     | yes        |
| `people__grant`  | `once` or `always`                                                                                               | yes        |
| `people__revoke` | ends a person's grants                                                                                           | yes        |

## Routes (sketch)

| Method & path                                                | Does                                                                                               |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| socket `/assistant/dictation`, `start { mode: "handsfree" }` | the listening session: binary audio up; `phrase`, `speaker`, `duck`/`pause`/`resume`, `state` down |
| `GET /ai/person`                                             | you, people, recent unknown voices                                                                 |
| `POST /ai/person`                                            | a new person (`name`, from phrases)                                                                |
| `PUT /ai/person/:id`, `DELETE`, `POST …/restore`             | rename, hide, restore                                                                              |
| `POST /ai/person/owner/clip`                                 | a training recording (checked, then kept as a clip)                                                |
| `DELETE /ai/person/:id/clip/:clip`                           | removes a clip                                                                                     |
| `POST /ai/person/:id/grant`, `DELETE …/grant`                | grants                                                                                             |
| `PUT /assistant/recording/:id/speaker`                       | corrects a phrase's tag                                                                            |

## Order of work

1. ✅ **Dictation keeps the model's pieces of words together.** Nemotron sends pieces of words ("ad", "d those two"), and the message box put a space between them.
2. **Hands-free, for anyone's voice.** Voice detection on the server, phrases with their words, the end of a turn by the words, the rules (wake word, follow-ups, dismissal, name-only mode, new conversation), sending when you finish, the toggle in the bubble and Conversations, the recordings (`listen.keep`).
3. **Interrupting.** Duck, pause and resume through the reader; stop, go on and repeat; a reply not yet started is cancelled when you go on talking; the echo checks.
4. **Know you.** CAM++ ported, AI → People with Train my voice, every phrase tagged, only your voice gives commands, Jarvis's own voice known; the tags in the transcript, and the similarity in the bubble for tuning.
5. **Other people.** Naming (on screen and `people__name`), libraries that learn, corrections, others' words as context (`heard`), grants, the People screen's history and Restore.

After step 2, "Jarvis, what time is it?" works without a tap; after step 4, only you can ask it.

## From v1

| v1                                                                                | Here                                                                                                 |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Silero in the browser, only speech sent                                           | On the server: the browser sends all audio (as dictation does); only speech goes to the model.       |
| Each phrase transcribed after it ended (and re-sent for live words)               | The live model writes as you speak: the words are ready when you stop.                               |
| End of a phrase: a fixed pause                                                    | A pause that depends on the words so far.                                                            |
| Interrupting needed headphones                                                    | Jarvis's own voice is known, and its sentence is matched: no headphones.                             |
| `wake.ts`, `controls.ts`, `bargeIn.ts`, `PhraseSegmenter`, CAM++ and its features | Ported as they are: plain functions with their tests.                                                |
| `Assistant` (one class with the rules, the model calls and speaking)              | The rules only (`ListenModel`); replies go through `ConversationModel`, speaking through the reader. |
| SQLite and its own session files                                                  | `JsonDB` and the conversation files, like the rest of v2.                                            |
| Unknown voices grouped as "Speaker A/B"; phrases split where the voice changes    | Later.                                                                                               |

## Later

- **Grouping unknown voices** ("Speaker A", "Speaker B") before they are named, and "might be the same person" (v1 M3).
- **Splitting a phrase where the voice changes** (v1 M4 part 1: `changes.ts`), and **people talking at the same time** (audio.cpp's Sortformer or Nemotron diarization models).
- **Timed grants** ("for the next hour").
- **Merging people**, and correcting tags by voice.
- **Opus** for the recordings, and a **clean-up** of old audio that spares what is marked to keep.
- **The phone and a speakerphone**: the same socket; training on each device.
- **A key to talk** on the keyboard, and a speakerphone's button.
- **Meetings**: a long listening session kept with its transcript and who said what.

## Open questions

1. **Words to phrases**: one open live stream with text cut at pauses, or one live request per phrase? Measured in step 2 (the first is planned).
2. **Is a 1 s voiceprint enough to decide an interruption?** v1 measured about 98% of the owner's 1.5 s clips recognised (at 1% others let through). Measured in step 3 with real audio; TitaNet is the fallback for that early guess only.
