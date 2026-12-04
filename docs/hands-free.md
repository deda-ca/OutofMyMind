# Hands-free: talking with Jarvis

> **Status: built (2026-12-01): steps 1 to 5; step 6, the modes, built 2026-12-03 (tested in code, not yet tried in a browser).** Dictation keeps a model's pieces of words together; hands-free listens for anyone's voice (the wake word, follow-ups, dismissals, the end of a turn by its words, the recordings); and Jarvis can be interrupted by talking over it, with stop, go on and say that again, and its own voice heard back known for what it is; it knows your voice, trained on AI → People, so only you give it commands; and it learns other people's voices, named on the screen or by voice, hears them as context, and lets them ask when you say so ([the order of work](#order-of-work)). It brings over Jarvis v1's live conversation and speaker recognition ([v1's design](../../jarvis/docs/speaker-recognition.md), [its model evaluation](../../jarvis/docs/speaker-model-eval.md)), redesigned for v2's streaming audio.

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
- **Idle:** Jarvis listens but doesn't answer. **"Jarvis, …"** from your voice starts a conversation (an agent's name, "Chef, …", is [later](#later)), in the bubble's conversation ([the last one opened](bubble.md#using-it)). "Jarvis" alone gets "Yes?".
- **In a conversation:** what you say goes to Jarvis without its name, **sent when you finish talking**, until you dismiss it ("thanks, Jarvis", "that's all") or say nothing to it for the follow-up time (`listen.followUp`, 30 s by default, counted from when Jarvis stops talking). **"Only when I say your name"** turns follow-ups off; "normal mode" turns them back on.
- **What you hear on screen:** your words appear in the bubble as you say them, with **who said them** (a small name tag); others' words show too, greyed, as context.
- **Interrupting:** speak while Jarvis talks and its voice drops at once. If it was you, it stops and listens; if it wasn't (someone else, a noise, Jarvis's own echo), it comes back up. **Stop / go on / say that again** act at once and never go to the model.
- **Other people:** while you talk with Jarvis, others' phrases are passed to it as context ("Maria (sure): can it be done by Friday?"), so "answer Maria's question" works. They can't give commands unless you grant it.
- **Tapping the bubble** still works as today, and while hands-free is on it means "this is for you" (no name needed).

### Modes: wake word, button, hold to talk

> **Built (2026-12-03), step 6.** The owner's choice after the wake word proved unreliable in use: a button to wake Jarvis and to put it back to sleep. Tested: the rules per mode (`listen-rules.test.ts`), the socket and the settings (`listen.test.ts`), and the browser's side with stand-ins for the microphone and the socket (`hands-free.test.ts`: the microphone closed asleep, the chimes, the key, the mode remembered). **Not yet tried in a real browser**: the in-use light going off, how fast the microphone opens again, how the chimes sound, and the bubble's look awake and asleep are for the owner to try ([below](#trying-the-modes)).

`listen.mode` picks how a conversation starts and ends; switched on the bubble too (a small menu by the ear button), remembered on the device.

| Mode                     | Start                                                | While awake                                                                                                  | End                                                                                                        |
| ------------------------ | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| **`wake`** (the default) | "Jarvis, …" (the button too)                         | A conversation with follow-ups, as above                                                                     | "That's all", or the follow-up time (`listen.followUp`) after Jarvis stops talking                         |
| **`button`**             | **Press the button**: a rising chime, the bubble lit | A conversation: everything you say goes to Jarvis, sent when you finish talking; interrupting works as above | **Press it again**: a falling chime. Or "that's all", "thanks, Jarvis"; or the safety timer, when it is on |
| **`hold`**               | **Hold the button** and speak                        | Only what is said while it is held counts                                                                    | **Let go**: the phrase ends at once (no wait for a pause) and is sent                                      |

- **Asleep, the microphone is closed** in `button` and `hold` (the owner's choice): nothing is sent or heard until the button, so the wake word is never needed. The browser stops the microphone (its in-use light goes off); the socket stays open, so waking is instant. While asleep, a ringing alarm can't be stopped by voice: the screen or Telegram stops it.
- **No follow-up time in `button`**: awake until you press again. **The safety timer** puts Jarvis to sleep after a stretch with no speech, in case it is left on by mistake; **off by default**, its on and its length both settings ([below](#settings-for-the-modes)). It says "Going to sleep." first.
- **Who counts as you is unchanged**: once your voice is trained, others' speech while awake is context, never a request; untrained, anyone's voice counts.
- **Voice controls still work while awake**: stop, go on, say that again, new conversation.
- **In `wake` mode the button keeps today's meaning**: the next phrase is for Jarvis, without its name.

**The button**:

- **The bubble's ear button**: in `button`, a press wakes or sleeps; in `hold`, press and hold. Off, a click turns hands-free on, and in `button` wakes it at once (the click was the press). A small ▾ beside it opens the menu: the three modes (remembered on the device) and **Turn hands-free off** (the ear no longer does that in `button` and `hold`).
- **The bubble itself** is the button too: in `button` a tap wakes or sleeps (a tap while Jarvis writes or speaks still stops it first); in `hold`, press and hold it (a drag lets go at its end). Asleep it is grey with a deaf ear; awake it is lit green with a wide ring and an ear; the panel's line says which, and the key. Conversations' round ear stays the on/off switch.
- **A key**, while a Jarvis page has the focus (`listen.key`, `F9` by default: a browser can't take a key while another app is in front; that is the satellite's or a speakerphone's job). Pressed as the bubble's button is, held in `hold`. Not taken while you type in a text box, a list or anything editable, nor with Ctrl, Alt or Meta, nor while hands-free is off. Held in `hold`, it is let go when the page loses the focus (its key-up would never come). Matched by the key's name or code ("F9", "Pause", "Space"). `"MouseMiddle"` makes the middle mouse button (the wheel) the button instead, with the same rules; taken, its scrolling is stopped, and a middle click in a text box (a paste on Linux) is left alone.
- **A satellite's button** ([Satellites](#satellites-small-devices-around-the-house)): the same, on the device.
- **A speakerphone's button**, later, where it reports the press.

- **A device's button, later, through the server**: `ListenModel.press()` and `release()` act on every open session (one user) as the bubble's messages do, so an ESP32 button or a satellite needs only a route that calls them. No such route yet.

#### Settings for the modes

In `listen` (`config.jsonc`, applied on save):

```jsonc
"listen": {
    "mode": "button",            // "wake" (default), "button", or "hold"
    "key": "F9",                 // the key that is the button, on a Jarvis page
    "autoSleep": {
        "enabled": false,        // the safety timer, off by default
        "after": "10m"           // how long awake with no speech before Jarvis goes to sleep
    }
}
```

#### On the socket

| Direction        | Message                                          | Meaning                                                                                                              |
| ---------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| browser → Jarvis | `{ "type": "wake" }`                             | the button was pressed to wake (`button`), or is held (`hold`)                                                       |
| browser → Jarvis | `{ "type": "sleep" }`                            | pressed again (`button`): the phrase under way is dropped, the conversation ends                                     |
| browser → Jarvis | `{ "type": "release" }`                          | let go (`hold`): the phrase ends now and is sent                                                                     |
| Jarvis → browser | `{ "type": "state", …, "mode", "awake", "key" }` | the mode, awake or asleep, and the key, added to `state`                                                             |
| Jarvis → browser | `{ "type": "asleep", "why" }`                    | `pressed`, `dismissed` ("that's all"), `timer`: the browser plays the falling chime and closes the microphone        |
| browser → Jarvis | `{ "type": "mode", "mode" }`                     | this device's choice (the bubble's menu): it overrides `listen.mode`; sent when the socket opens and when it changes |
| Jarvis → browser | `{ "type": "say", "what": "sleeping" }`          | "Going to sleep.", before the safety timer's `asleep`                                                                |

The server keeps the rules: in `button` and `hold`, an idle phrase never wakes it (no name needed, none heard), the follow-up time doesn't end a conversation, and the safety timer counts from the last speech.

**As built:**

- `state` also carries `key` (`listen.key`), so the browser knows the key, and a save in the config editor reaches open pages. In `wake` mode `awake` is always true. To a paired device (a phone), `state` also carries `activity` (`idle`, `listening`, `thinking`, `speaking`), since the server writes and speaks its replies ([Android → The socket, for the phone](android.md#from-jarvis)); a browser's has none.
- **`hold` sends the turn only when you let go**: everything said while held is one request, however you pause (a pause doesn't send it, as it would in `button`). Let go mid-phrase, the phrase is ended at once, its last words awaited (about 40 ms), and the turn sent; a noise under way is dropped.
- **Asleep, nothing counts**: audio still on its way after `sleep` is dropped, and the phrase under way is dropped (not kept as a recording). `sleep`, `release` and `wake` are handled after the audio already sent, in order.
- **A dismissal** ("that's all", or the model's `people__dismiss`) in `button` and `hold` puts Jarvis to sleep (`asleep`, `dismissed`) as well as "Okay.". **Someone else joining in** doesn't end a `button` conversation (only the button, a dismissal or the timer do).
- **The safety timer** counts from the last speech, the press that woke it, or when Jarvis stopped writing or talking; it never fires while someone talks, a turn waits, or Jarvis is busy.
- **A mode change** (the menu, or a save when the device chose none) ends the conversation; in `button` and `hold` Jarvis starts asleep, also after a reconnect (a new session).
- **The browser**: asleep, the microphone's tracks are stopped (the in-use light off) while the socket and the audio graph (the `AudioContext` and its worklet) stay, so waking only asks for the microphone again; before the mode is known (no device choice, no `state` yet) the microphone waits rather than opening and closing. It acts on a press at once (chime, microphone) and doesn't take an older `state` that disagrees until the server has caught up. The chimes (`components/chime.ts`) are two short sine notes made with Web Audio, rising (A5, E6) and falling. A wake from elsewhere (`ListenModel.press()`) shows as `state` with `awake`, and the browser plays the rising chime and opens the microphone.
- In `wake` mode the key, like a tap on the bubble, makes the next phrase for Jarvis.

#### Trying the modes

In `.data/config.jsonc`, then save (the config editor applies it at once) or restart:

```jsonc
"listen": {
    "mode": "button",
    "key": "F9",
    "autoSleep": { "enabled": true, "after": "1m" }   // short, to see it go to sleep
}
```

Or leave the file as it is and pick **Button** or **Hold to talk** from the ▾ beside the ear in the bubble's panel (this device only). Check: the browser's microphone light goes off asleep and on when woken; the chimes; F9 on a page (and not in the message box); "that's all" puts it to sleep; in hold, letting go mid-sentence sends at once.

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
    S -- "hearing, heard, request, say, state" --> B[Bubble / Conversations]
    B -- "message { text, dictations, screen, speak }" --> C[ConversationModel]
    C -- "the reply, spoken (existing stream)" --> B
    B -- "busy: writing or talking" --> S
```

**The browser stays thin**, as with dictation: it sends the microphone and plays replies. Everything that decides is on the server, so the phone later only needs to send audio and play sound. It is a socket of its own, `/api/v1/assistant/listen`, with [dictation's](dictation.md#the-socket-get-apiv1assistantdictation) audio, sign-in and protocol ([The socket](#the-socket)). **The server decides, the browser sends**: when a turn is for Jarvis, the server says `request`, and the bubble sends it as it sends a typed message, so it carries the screen (📍) and goes through the same reply stream and reader. While a dictation has the microphone, hands-free waits.

### Finding speech: voice detection on the server

- **Silero VAD v6** (`apps/server/models/silero_vad_v6.onnx`, about 2 MB, MIT; v1 ran v5 in the browser) runs in the server on ONNX Runtime (`onnxruntime-node`), the same runtime as the voiceprints (`utility/vad.ts`). It scores every 32 ms of audio as speech or not: **0.12 ms a frame** here. On recordings from here, v5 and v6 agree; v6 passed over a noise v5 took for speech.
- A **phrase** starts at confident speech (with 0.3 s from before it, so the first syllable isn't clipped) and ends after a pause. v1's `PhraseSegmenter` is ported: pure logic, tested.
- audio.cpp also has voice detection models (FireRed VAD, PulseVAD), but each would be one more HTTP stream holding a model per request; Silero in-process is simpler, and is needed for interrupting anyway (every frame, at once).
- **Only phrases go to the transcription model**: hours of silence don't hold the GPU.

### The words of a phrase

**One live request per phrase**: it opens when the phrase starts (with the audio from just before), takes its audio as it is said, and ends with it. So a phrase's words are exactly its own, and **all of them come about 40 ms after it ends**: ending the request makes the model write the rest at once. One stream cut at pauses was measured too, and rejected: Nemotron's words trail the voice by about 0.7 s, so the last words of a phrase would come after the pause that ends it. The words are ready when you stop, where v1 transcribed each phrase after it ended. Replayed through the session in real time, a recording from here came out in four phrases, cut at its pauses, each with its words.

### When you have finished talking

A fixed pause either cuts you off mid-thought or makes Jarvis slow. Instead, **the pause depends on the words so far**. A phrase ends after `listen.pause` (700 ms). If its words finish a sentence (Nemotron punctuates), the turn is sent. If they stop mid-sentence (no full stop, or a last word such as "and", "so", "um", "the"), the turn waits up to `listen.pauseMid` (1.5 s) for more, and a phrase that starts meanwhile is part of the same turn, name or not (`endsTurn`, `utility/wake.ts`). And v1's rescue, in step 3: **if you go on talking to Jarvis while its reply is being written** (nothing said yet), the reply is stopped (kept as stopped) and what you said is a new request.

### The rules (v1's, ported)

Matched in code on the text, never by the model, so they are fast and always work. v1's `wake.ts` and `controls.ts` are ported, their words now [settings](#the-phrases) (`ListenPhrases`, tested):

| Heard                                                                        | From                                           | Does                                                  |
| ---------------------------------------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------- |
| "Jarvis, …" / an agent's name                                                | owner (or granted)                             | starts a conversation; the request goes to that agent |
| anything, in a conversation                                                  | owner (or granted)                             | a request (unless "only when I say your name")        |
| "stop", "wait", "hold on"                                                    | anyone but a voice that is surely someone else | stops speaking (can go on)                            |
| "go on", "continue"                                                          | same                                           | goes on from the sentence it stopped at               |
| "say that again", "pardon"                                                   | same                                           | repeats the last reply                                |
| "thanks, Jarvis", "that's all", "goodbye", "(please) stop listening (to me)" | owner                                          | "Okay." and back to idle                              |
| "new conversation", "start over"                                             | owner                                          | starts a new conversation                             |
| anything else                                                                | others                                         | context for the next request; never a request         |

- Controls are short ("stop" is too short for a reliable voiceprint), so only a voice that is **surely** someone else is ignored for them.
- **Someone else joins in** (surely not you, more than 30 s after your last request): you're talking with them now, so Jarvis goes idle and waits for its name. Not right after your request: a short phrase's voiceprint is often wrong.
- A ringing timer or alarm is stopped by **anyone** saying "stop" (it rings in the room), as in v1.
- **The model can end a conversation too** (`people__dismiss`). The phrases above are fixed, and "I'm not talking to you", "not you", "ignore that", a bare "stop" once Jarvis is quiet, or you plainly talking to someone else have too many forms to list. Those go to the model as a request, as anything in a conversation does; its instructions say to call `people__dismiss` and answer only "Okay.". The tool ends the conversation in every open hands-free session (one user) and drops a turn being said, so the follow-up time doesn't start when the reply ends. It costs a reply's time, and the first wrong answer isn't saved: Jarvis may have answered once before it was told. The fixed phrases stay, as the fast path.

### The phrases

Every word the rules act on is a setting, `listen.phrases` (`config.jsonc`, or the config editor), applied on save: so you can add the ones you say, or write them for another language. The defaults are English, and they are in `config.example.jsonc`. A list you set **replaces** its default, so copy the default and add to it.

| List                         | What it is                                                                                      |
| ---------------------------- | ----------------------------------------------------------------------------------------------- |
| `names`                      | the wake words: Jarvis's name, and how the speech-to-text model mishears it                     |
| `fillers`                    | words that don't count around a phrase ("please", "okay", "now")                                |
| `dismiss`                    | end a conversation, alone or with the name ("that's all", "stop listening")                     |
| `dismissWithName`            | end it only with the name or after a dismissal ("thanks, Jarvis")                               |
| `stop`, `continue`, `repeat` | the controls of what Jarvis is saying                                                           |
| `newConversation`            | start a new conversation                                                                        |
| `nameOnly`, `followUps`      | the two modes                                                                                   |
| `offRecord`, `onRecord`      | stop and start writing the transcript ([Scribe](scribe.md#using-it))                            |
| `meetingEnd`                 | end the meeting going on: during one, the only thing Jarvis acts on                             |
| `openEndings`                | last words that leave a sentence open ("and", "um"): the turn waits `pauseMid`                  |
| `yes`, `no`                  | the answer to a tool asking first on a device ([Replies on the server](#replies-on-the-server)) |

A phrase is matched **whole**, on its words: lower case, with punctuation and apostrophes taken out ("That's all." is "thats all"), and without the name and the fillers. So "Okay Jarvis, stop it please." is the control `stop it`, and "Stop the music in the kitchen" is a request. A dismissal may be several in a row ("okay, thank you, goodbye"), and never has a question mark. A phrase can hold choices: `(a|b)` is one of them, `[a|b]` one of them or nothing; `stop [it|that|talking]` is four phrases. A badly made one (a bracket not closed) is refused on save with where it is. Letters of any language work; Jarvis's own words ("Yes?", "Okay.") are the client's, in `en.ts`.

The rules are `ListenRules` (`models/listen-rules.ts`): plain logic fed phrases and times, tested with its own clock; `ListenModel` runs a session and its timer. Built: the name, follow-ups, dismissals, name-only mode, a new conversation, "Jarvis" alone answered "Yes?", the controls and interrupting (step 3), and who may ask (steps 4 and 5).

- **The browser says what it is doing** (`activity`: a reply being written; something being said, or held) and **each sentence it is about to say** (`saying`), whatever says it: a reply, ▶, Read aloud. A request just sent counts as busy until the browser says what it is doing.
- **A tap on the bubble** while hands-free listens makes the next phrase for Jarvis without its name.
- **The message carries what others said** since the last request (`heard`: who, what, when; up to 30 lines), and **who said it** when it was a person you let in (`speaker`). Both are saved on the message, shown in the transcript ("Said by Maria (you let them ask)", and "Heard nearby: 3 lines", which opens to them), and given to the model as blocks before the text, as the screen is: `<heard>` (context only, not requests) and `<speaker>`. Every hands-free message also carries **how its voice matched** (`voice`: who, the person's name, the score, and whether it was a short guess), shown under it in the transcript ("Your voice: 0.71", "Maria’s voice: 0.64"); each heard line has its score too. It is for tuning `listen.speakerThreshold`, and is not given to the model.

### Interrupting

v1's three steps (`bargeIn.ts`), moved to the server (`ListenRules`), with an echo check that **removes the need for headphones**. Anything said counts, a reply or a text in [Read aloud](reading.md):

1. **Someone starts talking** while Jarvis talks: nothing yet. It is **never turned down** and left playing (v1's duck to 30% is gone: a door or a chair squeaking left it quiet): it either pauses or goes on. A phrase with too little speech to be anything (a cough, a door) is dropped and never touches it.
2. After **0.4 s of speech** (v1's time, counted on each 32 ms frame of the voice detection, not on words): it is **paused** (`pause`: faded out in 80 ms, then held), unless the words heard so far are its own. If the words that follow turn out to be its echo, it **goes on at once** (`resume`, faded back in over 0.3 s).
3. At the end of the phrase:
    - **its own words** (its echo): it goes on, nothing done;
    - **stop** ("stop", "wait", "hold on"): it stays paused; **go on** ("go on", "continue"): it goes on (`resume`); **say that again**: the last reply is said again (`repeat`). No name needed while it talks or is held;
    - **a request**: it is stopped (`stop`: what is said, and the reply being written) and the phrase is handled as any other. In a conversation, **anything said** over it is a request (as v1 did before the owner's voice was trained); idle (a text read aloud with no conversation going), only **its name**;
    - **anything else**: it goes on (`resume`).

- **While a reply is written** (nothing said yet), what you say in the conversation stops it, and is a new request; "stop" stops it.
- In hands-free the browser sends **32 ms of audio at a time** (dictation sends 100 ms), so the server hears speech starting sooner.
- Measured on a recording from here played over a "talking" Jarvis: turned down as the phrase started, **paused 0.38 s later**, on again at its end (no conversation, no name); with Jarvis "saying" those same words, paused, then on again 0.6 s later once the words showed it was its echo.

**Jarvis's echo.** The browser's echo cancellation is on, but whether it removes a voice played through Web Audio varies by browser and device, so it isn't relied on. Instead, the browser tells the server each sentence as it is queued (`saying`), and a phrase that is **Jarvis's words in a row** (half of the phrase, three words at least; a word or two only if just said) is its echo (`isEcho`, `utility/echo.ts`). It is checked while Jarvis talks and for 3 s after. Pausing first and checking the words after means an echo the browser didn't cancel costs a short hold (about 0.6 s), not a missed interruption. In step 4, **Jarvis's own voice becomes a known voice** too (the chosen voice's recording from the [library](voices.md)), so its echo is known by its voice as well as its words. v1 needed headphones.

The reader's `pause()` and `resume()` ([Read aloud](read-aloud.md#in-read-aloud)) hold and go on; its `volume()` fades the `SpeechPlayer`'s gain; `sounding()` (sound queued or playing) and `paused` are what the browser reports; `queued` is each sentence's text as it is queued.

## Who is speaking

### Voiceprints

A **voiceprint** is 512 numbers computed from a few seconds of speech: two clips of one person give similar numbers, whatever they say. Matching a phrase compares its voiceprint with the clips of each known person (the mean of the 3 closest, v1's rule), and takes the best above the threshold.

- **3D-Speaker CAM++** (28 MB, Apache-2.0), on **ONNX Runtime** (`onnxruntime-node`), with v1's Kaldi-style features in TypeScript (`utility/voiceprint.ts`). v1 measured it at 0.1% equal error rate on LibriSpeech, about 130 ms per phrase on one CPU thread, unaffected by compression and little by noise ([evaluation](../../jarvis/docs/speaker-model-eval.md)). sherpa-onnx is not used: its voiceprints were wrong on this machine.
- **The model file is kept in the data folder**, `<data>/system/models/3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx` (28 MB), and read only from there: Jarvis never depends on a download (or on the file staying published) to run, and the [backups](backup.md) keep it with everything else. `npm run fetch-models` puts it there, checked against its SHA-256: from a file you have (`--from`, offline), or downloaded once. It is loaded the first time it is needed, not at every start. **Without it, voices aren't told apart**: every phrase is `unknown`, which counts as the owner's, as before this step, and AI → People says where the file goes.
- **Each phrase gets a tag** (`SpeakerTag`): `owner` (at least `listen.speakerThreshold`, 0.43, like the owner's clips, and closer than to any person), `person` (as close to a person's clips: who, and whether they may ask now), `jarvis` (as close to Jarvis's own voice, and closer than to anyone), `other` (matches nobody, once the owner has trained), or `unknown` (no model, no voiceprint, or the owner hasn't trained: counts as the owner's); with the similarities, and `short` under 1 s of speech (a guess). The voiceprint is of the phrase's speech, without the pause that ended it.
- **Commands go by the phrase's tag**, from the whole phrase: only `owner` (or `unknown`) and a `person` let in make requests; anyone else is context, even with the name; `jarvis` is ignored. **A turn is its speaker's**: someone else talking while they pause mid-sentence isn't part of it. A short phrase's voice is a guess, so a control ("stop") works unless the voice is surely someone else's. While someone holds Jarvis paused, their voice is checked **a second in**: another's (or Jarvis's own) lets it go on at once, not at the phrase's end.
- **Someone else joins in** well after your last request (30 s, v1's): you're talking with them now, so Jarvis goes idle and waits for its name. Someone else talking while you pause mid-sentence isn't part of your turn.
- **Measured here**, with four of your dictations as training: two others of yours scored 0.77 and 0.67, the two recordings of another voice 0.24 and 0.20; each in about 120 to 180 ms.

### Training your voice

On **AI → People**, **Train my voice**: 8 sentences (v1's) shown one at a time; for each, **Record**, read it, **Stop**. The recording is a [dictation](dictation.md) (so its words show as it is read, and it is kept), and the server checks it (`POST /ai/person/owner/clip { dictation, text, device }`): its speech is found with the voice detection (the silence around it trimmed), it needs **1.5 s of speech**, and, after the first, it must be at least **the threshold less 0.1** like your other clips (v1's rule). Kept, it becomes a clip; refused, the dialog says why (too short, or not like the others, with the similarity) and you read it again or skip. **Add more** runs the sentences again: do it **on each microphone** you use (a headset and a speakerphone sound different to the model); each clip records the microphone's name. **Until you have trained, anyone's voice counts as yours**, as in v1, so hands-free works from step 2. (Clips aren't added from conversation yet: [Later](#later).)

**Jarvis's own voice** isn't trained: the first time hands-free listens, Jarvis's speech model says two sample sentences with the voice chosen, and their voiceprint is its voice; learned again when the voice or the model changes (`PersonModel.prepare`), and not stored. Its echo is then known by its voice as well as its words.

### Other people

People aren't trained: **every voice Jarvis doesn't know becomes a numbered speaker** ("Speaker 3"), and you name them ([Scribe → Speakers](scribe.md#speakers-every-voice-is-a-person): the rule, merging, ignoring). They can also be **named from what they said**. Only phrases kept as recordings can be named (`listen.keep: "all"`, the default, keeps everyone's).

- **By voice:** "that was Maria", "the person speaking is my brother Tom". The model calls `people__name`, which takes the latest phrase within the last 10 minutes that wasn't yours or Jarvis's: a numbered speaker is renamed (a name someone else has is answered with "ask whether they are the same person", then `people__merge`); a phrase that matched nobody is named with the others in the same voice then (up to 5). It answers with what they said, so it can check it was the right voice.
- **On screen:** speakers are named on AI → People; it also lists what was **heard, not sure who** (the last three days, from the recordings' notes, so a restart keeps them), each to play. Tick one person's phrases, give a name (a new one, or someone known), **Name them**: their phrases become that person's clips (`POST /ai/person { name, recordings }`).
- **Each person keeps a library of clips**, at most 10 s each (v1's 2 to 10 s: a longer recording may change voice part-way, and a blend matches everyone a little). A phrase that clearly matches them (0.55, with 2 s of speech) adds a clip, up to 40, so a library keeps up with their voice (v1's adapting).
- **People are changed only by you**: on the screen, or by your voice, since a request from a person you let in gets read-only tools.
- **Measured here** (four of your dictations as training, the other voice named from one of its recordings): its other recording matched it at 0.92; your recordings matched it at 0.12 to 0.30.
- Not yet: correcting one phrase's tag ([Later](#later)). Merging two people and grouping voices not known are built, as [speakers](scribe.md#speakers-every-voice-is-a-person).

### Grants

| You say                                              | Grant                                         |
| ---------------------------------------------------- | --------------------------------------------- |
| "Answer Maria's question." / "Go ahead, answer her." | **Once**: Maria's next request, then it ends. |
| "Maria can use you."                                 | **Until revoked.**                            |
| "Stop listening to Maria."                           | Revokes.                                      |

Kept with the person (kind, when; every change in their history), shown on AI → People, where it can be given or ended too (`PUT /ai/person/:id { grant }`). By voice, the model calls `people__grant` (`once` or `always`) and `people__revoke`. **Once** is used up by their next request. **A person let in asks read-only**: a reply to their request gets only the tools that read, so they can't change anything, name people or let others in. Deleting a person ends their grant.

## Recordings

- **`listen.keep: "all"`** (the default): **every phrase anyone says** is kept, with its words and its tag: training data and a record. `"addressed"`: only what was said to Jarvis (its requests and the context sent with them). Silence is never kept.
- Kept with the dictations (`<data>/system/media/dictations/<id>.wav`, 16 kHz mono 16-bit), one file per phrase, linked from the message it went into (`dictations: [id, …]`, so it plays from the transcript as a dictation does); beside it `<id>.json`: `{ text, at, use, source: "hands-free" }`, its words and what it was (`request`, `command`, `context`). A phrase with no words (a noise) isn't kept. Speech only is far less than the 115 MB an hour of a dictation; compressing to Opus (v1 measured transcription and voiceprints unaffected at 32 kbps, about 14 MB an hour) comes later if the folder grows.
- **A phrase's tag can change** (a correction, a name given later), and the change is kept in its history, so training data stays labelled right. Nothing is deleted for now; a clean-up of old audio (sparing what is marked to keep) is [Later](#later).
- **Privacy:** recordings and voiceprints of other people are biometric data, kept only in the data folder, never sent anywhere. Tell people Jarvis is listening, and check the rules where you are.

## AI → People

Under Memory in the AI menu (domain `person`).

Built (`pages/ai/PeoplePage.vue`, `TrainVoiceDialog.vue`), reloaded when Jarvis changes people by voice (the `person` event):

- **Your voice**: trained or not (and the threshold), **Train my voice** / **Add more**, and your clips as a table: what was said, the microphone, its length, how close it was to the clips before it, when, and **Play**, **Remove** / **Restore**. A removed clip isn't matched against and stays listed, struck through.
- **People**: each with how many clips, whether they may ask (a badge), and a select to let them ask once, always, or not; **Rename**, **Delete** (hidden, struck through, **Restore**); their clips, to play, remove and restore.
- **Recently heard, not known**: phrases from the last three days in voices that match nobody, each to play and tick; a name (with the people known offered) and **Name them**.
- **Jarvis's own voice**: the voice and model it was learned from, or that it will be.
- Without the voiceprint model, it says so, and training is off.
- **The bubble** shows, after each phrase, who said it and how close it was to you and to Jarvis ("last: you (you 0.71, Jarvis 0.05)", "last: Maria …"), for tuning `listen.speakerThreshold`.
- **Undo:** as with Memory, nothing is deleted. A removed clip and a deleted person are hidden and restorable; every change to a person (created, renamed, deleted, restored, granted, revoked, a once used up, and by whom: you or Jarvis) is kept in their history.

### Data

- **The database** (through `Database` queries, `db.ai.voiceClip.*` and `db.ai.person.*`, [Adding data](database.md#adding-data)): `ai.voiceClips`, each `{ _id, person: "owner" | <person id>, text, device, seconds, similarity, recording, createdAt, deletedAt }`; `ai.people`, each `{ _id, name, grant: { kind, at } | null, createdAt, deletedAt, history }`.
- **Files**: clips' audio and voiceprints are binary, so they live as files, as [voices](voices.md#the-library-a-folder-per-voice) do: `<data>/system/media/people/<id>.wav` (the speech, 16 kHz) and `<id>.f32` (512 floats). Voiceprints are stored, not recomputed at start (130 ms each); the owner's are read into memory at start. Because every recording is kept, they can all be recomputed with a better model later, without training again.
- **A phrase's tag** is in its recording's `<id>.json` (`speaker`), beside its words.

### Tools for the model

👥 People (`tools/people.ts`), a built-in provider that, like Memory, **every agent has**:

| Tool              | Does                                                                                                     | Effect |
| ----------------- | -------------------------------------------------------------------------------------------------------- | ------ |
| `people__recent`  | what was said lately and by whom (default 10 minutes): how "her" and "the person speaking" are resolved  | read   |
| `people__list`    | the people, their clips, last heard, whether they may ask                                                | read   |
| `people__name`    | names the latest voice not known (and its phrases then)                                                  | write  |
| `people__grant`   | `once` or `always`                                                                                       | write  |
| `people__revoke`  | ends a person's grant                                                                                    | write  |
| `people__dismiss` | ends the hands-free conversation ("I'm not talking to you"): Jarvis waits for its name again (The rules) | read   |

The write tools are yours only: a reply to a person you let in is read-only (above). `people__dismiss` changes no data, so it is offered for them too.

## The socket

`GET /api/v1/assistant/listen`, a WebSocket signed in as the dictation socket is (the access token in the protocol list, `api.listen.open()`). Binary messages are 16 kHz mono 16-bit PCM, sent 100 ms at a time for as long as hands-free is on.

| Direction        | Message                                                      | Meaning                                                                                              |
| ---------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| browser → Jarvis | `{ "type": "activity", "writing", "playback" }`              | a reply is being written; something is being said (`playing`), held (`paused`) or not (`idle`)       |
| browser → Jarvis | `{ "type": "saying", "text" }`                               | a sentence about to be said: its echo is known                                                       |
| browser → Jarvis | `{ "type": "addressed" }`                                    | the bubble was tapped: the next phrase is for Jarvis without its name                                |
| browser → Jarvis | `{ "type": "stop" }`                                         | off: the phrase under way ends, and the socket closes                                                |
| Jarvis → browser | `{ "type": "ready", "model" }`                               | listening, with this speech-to-text model                                                            |
| Jarvis → browser | `{ "type": "state", "state", "nameOnly", "followUpEndsAt" }` | idle or in a conversation; follow-ups off; when the conversation ends unless followed up             |
| Jarvis → browser | `{ "type": "speech", "on" }`                                 | someone started or stopped talking                                                                   |
| Jarvis → browser | `{ "type": "hearing", "text" }`                              | the words of the phrase being said, so far                                                           |
| Jarvis → browser | `{ "type": "heard", "text", "use", "recording", "speaker" }` | a phrase ended: its words, what it was, its recording when kept, who said it (`SpeakerTag`, or null) |
| Jarvis → browser | `{ "type": "request", "text", "recordings" }`                | send this to Jarvis, with the recordings it was said in                                              |
| Jarvis → browser | `{ "type": "say", "what" }`                                  | say `yes` ("Yes?") or `okay` ("Okay.")                                                               |
| Jarvis → browser | `{ "type": "playback", "action" }`                           | to what is said: `pause`, `resume`, `stop` (and the reply being written), `repeat`                   |
| Jarvis → browser | `{ "type": "new" }`                                          | start a new conversation                                                                             |
| Jarvis → browser | `{ "type": "warning" \| "error", "key", "params" }`          | a phrase went wrong (listening goes on), or it failed (the socket closes); an i18n key               |

- **The browser** (`components/hands-free.ts`, one session for the app in `src/hands-free.ts`) keeps the microphone open, opens the socket again when it drops (a restart), and stops for good on an `error`. A page opened with hands-free on waits for a click before it hears (browsers hold the sound until one). While a dictation has the microphone it steps aside (`paused`), and comes back after.
- Settings (`listen` in [`config.jsonc`](config.md#settings), applied on save): `keep`, `speechThreshold`, `pause`, `pauseMid`, `speakerThreshold`, `followUp`, `mode`, `key`, `autoSleep`.

## Satellites: small devices around the house

> **Design (2026-12-03).** The server's side is built for devices (2026-12-04, with [Jarvis for Android](android.md)): pairing, the device token, and the voice turn on the server ([Replies on the server](#replies-on-the-server), [The socket for devices](#the-socket-for-devices)). **The firmware is not.** The reference device is M5Stack's **Atom VoiceS3R**, chosen over the Atom Voice (ESP32-PICO-D4, SPM1423 PDM microphone, no PSRAM) because only the S3R can clean its own audio before sending it.

Today Jarvis hears you through a browser. A **satellite** is a small device on a desk or a shelf, in a room, that hears for Jarvis and speaks its replies: "Jarvis, what's on today?" in the kitchen, with no screen open.

### The reference device: Atom VoiceS3R

| Part                                        | What it gives                                                                                                                                                                                                                                                          |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ESP32-S3 (ESP32-S3-PICO-1-N8R8), 8 MB PSRAM | Enough to run Espressif's speech front end (ESP-SR's AFE), which needs an S3 with PSRAM: **echo cancellation** against what its own speaker plays, **noise suppression**, and **voice detection** on the device. The original ESP32 without PSRAM can't do these well. |
| ES8311 codec, NS4150B amplifier, a speaker  | A proper audio path both ways: the microphone through a codec with gain control, and Jarvis's replies played on the device.                                                                                                                                            |
| Wi-Fi, 8 MB flash                           | Streaming to Jarvis; room for the firmware and updates.                                                                                                                                                                                                                |
| **One microphone**                          | Best within a few metres in a normal room. No array, so no aiming at a voice: across a large noisy room it hears less than a speakerphone or a multi-microphone board. (Its microphone's exact SNR is checked on its data sheet when one is in hand.)                  |

### What it does, and what Jarvis does

The rule of the browser holds: **the device sends and plays, the server decides.** Voice detection, the wake word, the end of a turn, who is speaking (voiceprints) and the rules stay on the server, as they are; a satellite is another way in.

- **On the device**: the microphone through ESP-SR's front end (echo cancelled against its speaker, noise suppressed), as **16 kHz mono 16-bit PCM** (the socket's format). It sends **only while it hears speech**, with half a second before it (its own voice detection gating the stream), so a quiet room isn't streamed all day; a setting sends always, for tuning.
- **Its echo**: cancelled on the device, where the speaker's own signal is known, which is better than the browser's. The server's check by words ([Interrupting](#interrupting)) stays, for what is left.
- **On the server**: everything else, unchanged. What changes is who acts on a request ([below](#replies-on-the-server)).
- **Its button** (when the device has one) is the button of [the modes](#modes-wake-word-button-hold-to-talk): in `button`, a tap wakes or sleeps (asleep, the microphone is closed and nothing is streamed); in `hold`, press and hold; in `wake`, a tap is `addressed` (the next phrase is for Jarvis) and a long press **mutes** the microphone. Shown on its light and on the screens.

### Replies on the server

In the browser, the server says `request` and the **bubble** sends it as a message, and the **reader** speaks the reply. A device has neither, so for it the server does both. **Built (2026-12-04)** for every paired device (`DeviceSession`, `models/listen-device.ts`; the phone first: [The socket, for the phone](android.md#the-socket-for-the-phone)):

- **The request goes to a conversation on the server** (`ConversationModel`, as the bubble's would): **the last conversation opened**, shared by every screen and device (the owner's choice for the phone, [Decided](android.md#decided)); none, a new one, which becomes the last opened. A room's own conversation for a satellite is for when satellites come.
- **The reply is spoken on the server**: each sentence through the chosen voice ([Voices](voices.md)), as a browser's spoken reply is, and streamed on the same socket (binary, 24 kHz mono 16-bit PCM, 100 ms a message, between `say` begin and end, at most a second ahead). `pause`, `resume`, `stop` and `repeat` ([Interrupting](#interrupting)) act on that stream instead of the reader; the echo check is fed each sentence as it is sent. The short answers ("Yes?", "Okay.") are spoken too.
- **No screen context**: the message carries its device (`device: { id, name }`, "📱 Pixel 6" in the transcript) in place of 📍 the screen; a room with satellites.
- **The screens show it live**: the reply goes to the open screens as it is written (the event stream's `reply`), with Stop and a tool's buttons.
- **Tools that ask first** ([Asking before acting](tools.md#asking-before-acting)) ask by voice on the device ("Send it? Say yes or no."), and on the screens as today; a yes or no from the owner (`listen.phrases.yes`, `.no`), the device's `answer`, or a screen's buttons settle it, whichever is first.
- **Who counts as the owner**: until the owner's voice is trained on the device, a phrase said on it while woken by its button counts as the owner's (the press is the proof); then the voice decides.

### Pairing and signing in

A satellite can't sign in as you: your access token is short-lived and opens everything. So (built for phones first: [Devices](devices.md); a satellite will pair the same way, with its Wi-Fi setup page in place of the QR codes):

1. **AI → Devices → Add a satellite** shows a **six-digit code** (valid 10 minutes) and Jarvis's address.
2. The device, new or reset, opens its own Wi-Fi network for setup; you join it from your phone, and its page asks for your Wi-Fi, Jarvis's address and the code.
3. Jarvis exchanges the code for a **device token**: long-lived, kept on the device, stored by Jarvis only as its hash (as sessions are, [Authentication](auth.md)), **good only for the listen socket** (it can't read your mail or call any other route), and revoked from AI → Devices. The exchange also gives the device **Jarvis's certificate fingerprint**, which it pins, since Jarvis's certificate is self-signed.
4. The device has a **name and a room** ("Kitchen"), set on AI → Devices, where each shows online or not, muted or not, last heard, its firmware, and **Remove**.

### Your voice on it

Voiceprints differ by microphone, so **Train my voice** is done once on each satellite (AI → People, the device chosen as the microphone): the clips record it, as they already record the browser's device.

### Several satellites

Two satellites hearing the same phrase (an open-plan room) would both send it. The server keeps **the first phrase that starts within 300 ms of another with the same words** and the device that heard it **loudest** answers; the other is told it was heard (`heard` with `elsewhere`) and stays quiet.

### The firmware

- **Jarvis's own firmware**, in this repository (`apps/satellite/`, ESP-IDF in C, with ESP-SR), small and doing only the above. Not ESPHome's voice assistant, which speaks Home Assistant's protocol, not this socket; its code is a reference.
- **Installed from the browser**: AI → Devices → **Install firmware** flashes a device plugged in by USB from the page (Web Serial, as ESP Web Tools does, in Chrome or Edge), from a build shipped with Jarvis's release. No toolchain on your machine.
- **Updated by Jarvis** over Wi-Fi (OTA) when a release has a newer one, after asking.

### The socket for devices

> **Built for devices (2026-12-04), for the phone first**: every message both ways, with fields and examples, is in [Jarvis for Android → The socket, for the phone](android.md#the-socket-for-the-phone), the contract the satellite's firmware follows too. Not built: the satellite's own messages below.

The same `/api/v1/assistant/listen`, signed in with the device token (`['jarvis', 'device.<token>']`). A satellite adds, when its firmware is written:

| Direction       | Message                                  | Meaning                                              |
| --------------- | ---------------------------------------- | ---------------------------------------------------- |
| device → Jarvis | `{ "type": "button", "press" }`          | `tap` (addressed), `long` (mute or unmute)           |
| Jarvis → device | `{ "type": "light", "state" }`           | `listening`, `thinking`, `speaking`, `muted`, `idle` |
| Jarvis → device | `{ "type": "update", "url", "version" }` | a firmware update to fetch                           |

Its `hello` already takes `firmware` and `gated`; its audio is sent only while it hears speech (gated), which the server takes as it takes the phone's.

### Order of work

1. ✅ **The voice turn on the server**: a request handled and its reply spoken by the server (built for the phone, 2026-12-04; tested in code).
2. ✅ **Device tokens and pairing**, AI → Devices (built for the phone, 2026-12-04).
3. **The firmware** on the Atom VoiceS3R: Wi-Fi setup, pairing, ESP-SR's front end, gated streaming, playback, the button and light.
4. **Install from the browser**, and updates over Wi-Fi.
5. **Several satellites** in one room.

### Open questions

- Does the S3R's microphone hear well enough at 2–3 m for the wake word and your voiceprint? Measured with the first device, against a USB speakerphone.
- On-device wake word (ESP-SR's WakeNet, "Jarvis" needs a custom model) to send nothing until the name is said, or the voice-gated stream as above? The gated stream keeps the server's rules (follow-ups without the name) and is the first choice.

## Code

| Layer      | Where                                                                                                                                                                                                                                                                                                                                                                      |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Types      | `types/listen.ts`: the socket's messages, `ListenState`, `PhraseUse`; `types/person.ts`: `VoiceClip`, `SpeakerTag`, `PeopleView`, `TrainClip`                                                                                                                                                                                                                              |
| Utility    | `utility/vad.ts` (Silero on ONNX Runtime), `utility/phrases.ts` (cutting phrases, from v1), `utility/wake.ts` (`ListenPhrases`: the name, dismissals, modes, controls, `endsTurn`, from v1, their words from `listen.phrases`), `utility/echo.ts`, `utility/voiceprint.ts` (CAM++ and its features, from v1); `cli/fetch-models.ts` (`npm run fetch-models`)               |
| Model      | `models/listen.ts`: `ListenModel`, a session per socket (voice detection, a live request per phrase, the voice of each, the recordings); `models/listen-rules.ts`: `ListenRules`; `models/listen-device.ts`: `DeviceSession`, `DeviceSpeech` (a paired device's voice turn on the server); `models/person.ts`: `PersonModel` (training, clips, Jarvis's voice, `identify`) |
| Routes     | `router.ts`: `upgrade` takes `/assistant/listen` as it takes the dictation socket; `GET /ai/person`, `POST /ai/person/owner/clip`, `GET /ai/person/clip/:id/audio`, `DELETE /ai/person/clip/:id`, `POST /ai/person/clip/:id/restore` (`api.person.clipNotFound`)                                                                                                           |
| API client | `api.listen.open()`, `api.person.view/train/audio/remove/restore`                                                                                                                                                                                                                                                                                                          |
| Client     | `components/hands-free.ts` (`HandsFree`: the modes, the key, the mode remembered), `components/chime.ts`, `src/hands-free.ts` (the app's session, busy, the toggle and the mode remembered, the key listened for), `pages/HandsFreeButton.vue` (the modes' menu), the bubble and Conversations; `pages/ai/PeoplePage.vue`, `pages/ai/TrainVoiceDialog.vue`                 |

## Routes

On the `authed` router (area `ai`, domain `person`). Error keys: `api.person.notFound`, `clipNotFound`, `nameTaken`, `noModel`.

| Method & path                                  | Does                                                                     |
| ---------------------------------------------- | ------------------------------------------------------------------------ |
| `GET /ai/person`                               | `PeopleView`: your clips, the people, recent voices not known, Jarvis's  |
| `POST /ai/person/owner/clip`                   | a training recording (`{ dictation, text, device }`): a clip, or why not |
| `POST /ai/person`                              | `{ name, recordings }`: names voices heard                               |
| `PUT /ai/person/:id`                           | `{ name?, grant? }`: renames, lets in (`once`, `always`) or out (null)   |
| `DELETE /ai/person/:id`, `POST …/restore`      | deletes (hidden) and restores a person                                   |
| `GET /ai/person/clip/:id/audio`                | a clip, as a WAV                                                         |
| `DELETE /ai/person/clip/:id`, `POST …/restore` | removes and restores a clip                                              |

## Order of work

1. ✅ **Dictation keeps the model's pieces of words together.** Nemotron sends pieces of words ("ad", "d those two"), and the message box put a space between them.
2. ✅ **Hands-free, for anyone's voice.** Voice detection on the server, phrases with their words, the end of a turn by the words, the rules (wake word, follow-ups, dismissal, name-only mode, new conversation), sending when you finish, the toggle in the bubble and Conversations, the recordings (`listen.keep`).
3. ✅ **Interrupting.** Pause and resume through the reader (the duck was taken out, 2026-12-02); stop, go on and repeat; a reply being written is stopped when you go on talking; the echo check by words.
4. ✅ **Know you.** CAM++ ported, AI → People with Train my voice, every phrase tagged, only your voice gives commands, Jarvis's own voice known, the similarity in the bubble for tuning.
5. ✅ **Other people.** Naming (on screen and `people__name`), libraries that learn, others' words as context (`heard`), grants (read-only), the People screen with Restore, who said a message in the transcript. (Correcting one phrase's tag: [Later](#later).)
6. ✅ **Modes**: `button` and `hold` beside `wake`, the bubble's button and the key, the microphone closed while asleep, the chimes, the safety timer ([Modes](#modes-wake-word-button-hold-to-talk)). Built 2026-12-03; tested in code, for the owner to try in a browser.

After step 2, "Jarvis, what time is it?" works without a tap; after step 4, only you can ask it.

## From v1

| v1                                                                                | Here                                                                                                                   |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Silero in the browser, only speech sent                                           | On the server: the browser sends all audio (as dictation does); only phrases go to the model.                          |
| Each phrase transcribed after it ended (and re-sent for live words)               | A live request per phrase: the words come as you speak, all of them 40 ms after you stop.                              |
| End of a phrase: a fixed pause                                                    | A pause that depends on the words so far.                                                                              |
| Interrupting needed headphones                                                    | Jarvis's own voice is known, and its sentence is matched: no headphones.                                               |
| `wake.ts`, `controls.ts`, `bargeIn.ts`, `PhraseSegmenter`, CAM++ and its features | Ported as they are: plain functions with their tests.                                                                  |
| `Assistant` (one class with the rules, the model calls and speaking)              | The rules only (`ListenRules`); the bubble sends, replies go through `ConversationModel`, speaking through the reader. |
| SQLite and its own session files                                                  | `Database` and the conversation files, like the rest of v2.                                                              |
| Unknown voices grouped as "Speaker A/B"; phrases split where the voice changes    | Later.                                                                                                                 |

## Later

- **Your clips kept up to date from conversation** (v1's "adapting"): a phrase clearly yours (well above the threshold, long enough) added as a clip, within a cap, so your voice on a new microphone is learned without training again.
- **A settings page for hands-free's knobs**, as v1 had: the voice detection's threshold, the pauses (end of a phrase, mid-sentence), the follow-up time, interrupting (how much speech pauses it, the fades), what is kept, and later the voice match thresholds, each with a slider and what it does, applied at once, so they can be tweaked while talking. Today they are `listen` in `config.jsonc` (a few), and constants in the code (the rest: `PAUSE_AFTER_MS`, the fades). The defaults are accepted as they are (2026-12-01).
- **An agent's name as the wake word** ("Chef, …", v1's `setAgentNames`): the request goes to that agent.
- **"Might be the same person"** (v1 M3): suggesting merges between speakers. Grouping voices not known is built ([speakers](scribe.md#speakers-every-voice-is-a-person)).
- **Splitting a phrase where the voice changes** (v1 M4 part 1: `changes.ts`), and **people talking at the same time** (audio.cpp's Sortformer or Nemotron diarization models).
- **Timed grants** ("for the next hour").
- **Correcting a phrase's tag** ("that wasn't Maria, it was Tom"), which moves its clip, on the screen and by voice. (Merging people is built: [Scribe](scribe.md#naming-merging-ignoring).)
- **Opus** for the recordings, and a **clean-up** of old audio that spares what is marked to keep.
- **The phone and a speakerphone**: the same socket; training on each device. Small devices around the house are designed: [Satellites](#satellites-small-devices-around-the-house).
- **A speakerphone's button** as the modes' button (the key is designed: [Modes](#modes-wake-word-button-hold-to-talk)).
- **Meetings**: designed in [Scribe](scribe.md), which also replaces naming voices not known with numbered speakers.

## Open questions

1. **Is a 1 s voiceprint enough to decide an interruption?** v1 measured about 98% of the owner's 1.5 s clips recognised (at 1% others let through). Measured in step 3 with real audio; TitaNet is the fallback for that early guess only.
