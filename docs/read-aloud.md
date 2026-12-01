# Read aloud

Text that Jarvis reads out loud shows **where it is**: the sentence being read is lightly highlighted, and the word being said more strongly, moving along as it speaks. **Double-click a word** to jump there: reading goes on from that word. It is one component and one class, used by Conversations now and meant for a Read aloud page later (v1 had both; this is v1's Read aloud tab rebuilt as a part any screen can use).

## The parts

| File (`apps/client/src/components/`) | Role                                                                                                                                                                                                                |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ReadAloudText.vue`                  | Shows Markdown (through `MarkdownText`), puts each word in a span after every render, paints the reader's mark, and emits `seek(word)` on a double click (when `seekable`).                                         |
| `spoken-words.ts`                    | `wrapWords(root)`: the words under an element, each in a `span[data-word]` (and the space after it in a `span[data-space]`), cut into sentences: `SpokenWords` (`words`, `spaced`, `starts`). Plain data, by index. |
| `read-aloud.ts`                      | `ReadAloud`: which text is being read (`key`), the word being said (`mark`), the sound, and the two ways of reading (below). Also `wordAt` (timing) and `matchSpoken` (matching speech to words).                   |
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

A page has **one `ReadAloud`** and any number of `ReadAloudText`s, each with a `readKey` (in Conversations, the message's id). Each text tells the reader its words after every render (`attach`), and paints the mark when the mark's key is its own. The reader never touches the page: it works on word indexes, so it is tested without a browser.

The words are found again **whenever the text changes**, so a reply can be highlighted, and double-clicked, while it is still being written. A text that only grows keeps its indexes. In Conversations the reply being written is the key `'live'`; when it is saved, the store's `replied` hook calls `reader.rekey('live', id)`, and the highlight carries on in the saved message.

## Two ways of reading

- **Fed:** a stream that already speaks, a reply being written or ▶ saying one again, sends each sentence's sound **and its text**. `follow(key)` starts it, `feed(sentence)` takes each one, and the returned `Feed.end()` says no more will come. Each sentence's text (cleaned of Markdown by the server) is **matched word by word** to the words on screen (`matchSpoken`: lower case, letters and digits; a word shown but not said, such as a URL, is passed over).
- **Read:** `readFrom(key, word)` reads from a word to the end of the text by itself. It takes the rest of that word's sentence, then each sentence after it, and asks for each sentence's sound with `speak(text, signal)` (in Conversations, `POST /ai/voice/speak`, with the chosen voice, model and speed). It asks while **fewer than two** sentences are waiting to play, so the next is ready when one ends and a jump doesn't leave a pile of unwanted sound. Stopping or jumping aborts the request; the server then cancels the engine's job (audio.cpp runs one at a time).

Either way, starting a reading stops the one before.

## Where sentences end

`wrapWords` reads the text nodes in order, skipping **code blocks and tables** (the server doesn't speak them). A new sentence starts at each **block** (`p`, `li`, a heading, `blockquote`, …) and each **line break**, as the server starts one at each line end. Within a line, sentences end where `sentenceEnds` says (`.`, `!`, `?` or `…` before a space, not after an abbreviation or an initial). A sentence with no end is cut after a comma past 300 characters, and anywhere past 450 (the speech route takes 500).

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

## In Read aloud

[Applications → Read aloud](reading.md) renders one `ReadAloudText` keyed by the text's id and reads it with `readFrom`. It uses the rest of the reader too:

- `pause()` / `resume()` (`paused`): the player suspends its `AudioContext`, so the sound and the clock, and so the mark, hold where they are. Sentences go on being asked for, two ahead. Stopping or starting a reading ends a pause.
- `cue(key, word)`: stops, and puts the mark on a word without saying anything (where reading stopped, or ⏮ ⏭ while not playing).
- `spoken(key)`: a text's words and sentences as on screen, reactive, for the stats and for moving by sentence.
- `onEnd(key)`: a reading reached the end of its text (not stopped).
