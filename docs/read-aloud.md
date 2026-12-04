# Read aloud

Text that Jarvis reads out loud shows **where it is**: the sentence being read is lightly highlighted, and the word being said more strongly, moving along as it speaks. **Double-click a word** to jump there: reading goes on from that word. It is one component and one class, with **one reader for the whole app**, so a text goes on being read while another page is open, and the [Jarvis bubble](bubble.md#step-4-the-apps-one-voice) shows it there. Conversations and [Applications → Read aloud](reading.md) use it, and any app that reads aloud (notes, to-dos) will.

## The parts

| File (`apps/client/src/components/`) | Role                                                                                                                                                                                                                |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ReadAloudText.vue`                  | Shows Markdown (through `MarkdownText`), puts each word in a span after every render, paints the reader's mark, and emits `seek(word)` on a double click (when `seekable`).                                         |
| `spoken-words.ts`                    | `wrapWords(root)`: the words under an element, each in a `span[data-word]` (and the space after it in a `span[data-space]`), cut into sentences: `SpokenWords` (`words`, `spaced`, `starts`). Plain data, by index. |
| `read-aloud.ts`                      | `ReadAloud`: which text is being read (`key`), the word being said (`mark`), the sound, and the two ways of reading (below). Also `wordAt` (timing) and `matchSpoken` (matching speech to words).                   |
| `src/speech.ts`                      | `useSpeech()`: the app's one `ReadAloud` (with its `SpeechPlayer`) and the voice settings (`createVoiceSettings`), made once.                                                                                       |
| `src/pages/bubble/`                  | How the Jarvis bubble shows a reading: its ring, title chip, arc of buttons and panel section ([below](#in-the-jarvis-bubble)).                                                                                     |
| `reading-hold.ts`                    | `ReadingHold`: a reading paused while the bubble listens and Jarvis answers, and resumed after ([below](#in-the-jarvis-bubble)).                                                                                    |
| `src/pages/ai/VoiceButton.vue`       | The voice button: the voice and speed, and a bubble with the voice, speed and speech model pickers (`VoicePickers.vue`).                                                                                            |
| `speech-player.ts`                   | `SpeechPlayer`: sounds scheduled back to back with Web Audio. Each `play` returns its `Clip` (`start`, `end` on the player's clock, and an `ended` promise), which the reader times words by.                       |

The sentence rules (`sentenceEnds`, `speakable`, `LONG_SENTENCE`) are in **`@jarvis/shared`** (`src/speech-text.ts`), so the client cuts sentences exactly where the server does when it speaks a reply ([Engines → Jarvis speaks](engines.md#jarvis-speaks-text-to-speech)).

```mermaid
flowchart LR
    T[ReadAloudText] -- "attach(key, SpokenWords)" --> R[ReadAloud]
    T -- "seek(word)" --> P[the page]
    P -- "readFrom(key, word)" --> R
    S[a speaking stream] -- "feed(sentence)" --> R
    R -- "speak(text)" --> A[POST /ai/voice/speak]
    R -- "play(sound)" --> SP[SpeechPlayer]
    R -- "mark { key, word, sentence }" --> T
```

## Texts, by key

The app has **one `ReadAloud`** (`useSpeech().reader`) and any number of `ReadAloudText`s, each with a `readKey`. Keys are unique across the app, so they start with the app's name: `message:12` in Conversations (`messageKey`), `reading:3` in Read aloud (`readingKey`). Each text tells the reader its words after every render (`attach`), and paints the mark when the mark's key is its own. The reader never touches the page: it works on word indexes, so it is tested without a browser.

The words are found again **whenever the text changes**, so a reply can be highlighted, and double-clicked, while it is still being written. A text that only grows keeps its indexes. In Conversations the reply being written is the key `message:live`; when it is saved, the store's `replied` hook calls `reader.rekey('message:live', 'message:<id>')`, and the highlight carries on in the saved message.

## Two ways of reading

- **Fed:** a stream that already speaks, a reply being written or ▶ saying one again, sends each sentence's sound **and its text**. `follow(key)` starts it, `feed(sentence)` takes each one, and the returned `Feed.end()` says no more will come. Each sentence's text (cleaned of Markdown by the server) is **matched word by word** to the words on screen (`matchSpoken`: lower case, letters and digits; a word shown but not said, such as a URL, is passed over).
- **Read:** `readFrom(key, word)` reads from a word to the end of the text by itself. It takes the rest of that word's sentence, then each sentence after it, and asks for each sentence's sound with `speak(text, signal)` (in Conversations, `POST /ai/voice/speak`, with the chosen voice, model and speed). It asks while **fewer than two** sentences are waiting to play, so the next is ready when one ends and a jump doesn't leave a pile of unwanted sound. Stopping or jumping aborts the request; the server then cancels the engine's job (audio.cpp runs one at a time).

Either way, starting a reading stops the one before, whichever page started it: one voice at a time.

## One reader for the app

A page doesn't make a reader or close it: it uses `useSpeech()`, and **leaving the page doesn't stop the reading**. What is read is a **`ReadSource`**, given to `readFrom` and `follow` (a bare key still works, for tests):

```ts
reader.readFrom(
    {
        key: 'reading:3',
        title: 'Chapter 3', // shown by the Jarvis bubble
        route: { name: 'assistant-reading', params: { id: 3 } }, // where the bubble's title links to; its chip hides there
        progress: (sentence, now) => save(sentence, now), // the sentence moved; `now`: paused or stopped there
        end: () => save(0, true), // read to its end
        error: (error) => show(error) // a sentence couldn't be said: reading stopped
    },
    word
);
```

- **The reader keeps the text's words** (`SpokenWords`) as last seen on screen. When the page goes, its `ReadAloudText` detaches, and reading goes on from that copy; when it comes back, the text attaches again and shows the mark.
- **The source keeps its own place.** `progress` is called as the sentence moves, and with `now` on pause and stop; `end` when the text was read to its end. The source's code outlives its page (the closure), so a reading started in Read aloud saves where it is while Conversations is open.
- **What each page stops.** A page stops only its own readings (by key): Conversations' Stop, Send with the speaker off and opening another conversation don't stop a text being read in Read aloud, and the other way round. Leaving a page stops nothing: a reading by itself (`readFrom`, a double click) and a **stream** (`follow`: a reply being written, or ▶) both go on, so Jarvis talks back wherever you are in the app.
- **A stream off screen.** The reply goes on being written while another page is open (Conversations' store is one for the app), but its words aren't on screen to match the spoken sentences to. Past the words last seen, each sentence's words are counted instead (`feed`), so the cursor keeps up and matching picks up again when the page is back. Meanwhile "Sentence n of m" (and the bubble's ring) counts only the words seen before leaving.
- **A tab out of sight.** The mark moves on each animation frame, which browsers don't give a hidden tab; the sound (Web Audio) plays on. So the reader also ticks as each sentence ends (`Clip.ended`): the place is saved and the end is noticed with the tab hidden.
- Signing out stops it (`AppLayout` unmounts).

## In the Jarvis bubble

Nothing else floats: the [Jarvis bubble](bubble.md#step-4-the-apps-one-voice) shows a reading over every page, the floating player that did is gone.

- **A ring** round the bubble fills as the reading goes on ("sentence 12 of 80", `reader.position()`), pulsing while it is said and still while paused.
- **A title chip** beside it while something is being read and **its page isn't the one open** (`source.route`, resolved, against the current path; a route with no params means any page of that screen): the title, a link back to the text.
- **An arc of buttons**, on hover or a long press: ⏮ ⏯ ⏭ ⏹, `step(-1)`, `pause()` / `resume()`, `step(1)`, `stop()`. `step` reads from the sentence before or after and stays paused if it was; a stream can't step. Stop keeps the place (the source's `progress`), unlike Read aloud's ⏹, which goes back to the top.
- **Its panel** has the title, "Sentence 12 of 80", the voice button, and, when a sentence couldn't be said, the reason (`reader.error`) until closed (the chip shows it too).

**A conversation's message isn't a reading** (a key starting `message:`): the bubble shows it as itself speaking, and tapping it stops it.

**A tap on the bubble is talk.** It pauses a reading (`ReadingHold.hold`, so the microphone doesn't hear it), and once Jarvis's reply has been written and said the reading goes on (`release`): resumed when nothing was said in between, else read on from the start of the sentence it was in (`reader.place()`, then `readFrom(source, word, kept)`: the words kept, so a text whose page is closed is read on too). Stopping it, skipping or another reading in between lets it go.

## The voice button

The voice, speed and speech model are one choice for the app (`PUT /ai/voice/choice`, [Voices](voices.md)), loaded into one store (`useSpeech().voice`). `VoiceButton.vue` shows it as one small button, "Jarvis · 1.2×", whose bubble (Bootstrap's `.menu`, closing only on a click outside it) has the three pickers and a link to the voice library. It is in the Conversations message box, the Read aloud player and the bubble's panel; picking in one changes them all. Opening it loads the choice again, as AI → Voices may have changed it.

## Where sentences end

`wrapWords` reads the text nodes in order, skipping **code blocks** (the server doesn't speak them) and **Mermaid diagrams** (`.md-mermaid`, drawn or not: a code block to the server). A new sentence starts at each **block** (`p`, `li`, a heading, `blockquote`, a table row, …) and each **line break**, as the server starts one at each line end. A **table row** is read as one line, header row too: a comma goes between its cells (`cells`, `cellJoin` in `@jarvis/shared`, none after a cell already ending in punctuation), so `| Big apple | 3 dollars |` is said "Big apple, 3 dollars", as the server says it (`tableRow`). Within a line, sentences end where `sentenceEnds` says (`.`, `!`, `?` or `…` before a space, not after an abbreviation or an initial). A sentence with no end is cut after a comma past 300 characters, and anywhere past 450 (the speech route takes 500).

A word is what is between spaces in one text node, so `**bold**,` is two words, `bold` and `,` (with `spaced: false`), and their text is put back together without the space.

## The word being said

**Engines don't say when each word is spoken**, so it is estimated, as v1 did: a sentence's time (from its `Clip`) is shared among its words by length, plus a little for each space and a pause after commas (3) and sentence ends (5) (`wordAt`). A `requestAnimationFrame` loop moves the mark while reading. Between sentences, while the next is still being made, the mark stays on the last word; reading ends, and the mark goes, when the last sound has played and none will come.

## On screen

- **The highlight:** the sentence in `--bs-primary-bg-subtle`, the word in `--bs-primary-bg-muted` (both follow the light or dark theme). The spaces between a sentence's words are highlighted too, so it is one band.
- **Following:** the page scrolls to keep the word being said in view, but only if the word before it was in view: someone who scrolled away to read something else isn't pulled back.
- **Double click:** when `seekable` (in Conversations, when there is a speech model), a double click on a word reads from it, whether that reply was being read or not, and clears the selection the double click made. Not seekable, it selects as usual.

## In Conversations

- A reply written with the speaker on is followed as it is spoken (`follow('live')`, from Send and Retry), and ▶ follows the reply it says again (`follow(id)`). The ▶ of the reply being read is ■.
- A double click reads that reply from the word clicked. If the reply is still being written, its text goes on but the stream's sound is ignored: the reader reads it itself, as far as it has been written when it gets there.
- **Stop**, another ▶, Send, turning the speaker off and opening another conversation stop it. Stop shows while anything is being read.
- A sentence that can't be said shows as the speech warning by the speaker button, and reading stops.
- A reply goes on being said when another page is opened, by the bubble: one being written, one said again (▶) or one read from a double click. Coming back shows the reply still being written, with its highlight. The store is made once, in the page's module, not per visit; arriving without an id shows the conversation still open. A new conversation's id goes into the URL only while Conversations is open.

## In Read aloud

[Applications → Read aloud](reading.md) renders one `ReadAloudText` keyed by the text's id and reads it with `readFrom`. It uses the rest of the reader too:

- `pause()` / `resume()` (`paused`): the player suspends its `AudioContext`, so the sound and the clock, and so the mark, hold where they are. Sentences go on being asked for, two ahead. Stopping or starting a reading ends a pause.
- `cue(key, word)`: stops, and puts the mark on a word without saying anything (where reading stopped, or ⏮ ⏭ while not playing).
- `spoken(key)`: a text's words and sentences as on screen, reactive, for the stats and for moving by sentence.
- `step(delta)`: reads from the sentence before or after, staying paused when paused (⏮ ⏭ while reading).
- The source's `progress` and `end`: where reading is, saved as it goes ([Read aloud → Where reading stopped](reading.md#where-reading-stopped)).
