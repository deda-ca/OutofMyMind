# Read aloud

**Assistant → Read aloud** (`/assistant/reading`) reads a pasted text out loud, sentence by sentence, with the sentence and the word being said highlighted ([Read aloud](read-aloud.md) is the part that does the reading). The texts are kept, so it is also a history: the right-hand panel lists them, **New** starts another, and each one opens where reading stopped. It is v1's Read aloud tab rebuilt as a screen.

## On screen

- **The text.** A new text (or an empty one) opens in a text box: paste or type, and it is saved as you go (0.8 s after the last keystroke). The first keystrokes create it, so New never leaves empty entries behind. **Pasting** into the empty box saves the text, shows it, and starts reading it from the top; typing stays in the box until **Done**. **Edit** goes back to the box, where pasting over the whole text (all of it selected) replaces it and reads the new one, while pasting among the text is an edit like typing: the box stays. **Pasting anywhere else on the page** (not in a box) makes a new text of what was pasted and reads it; the one that was open stays as it was, where it stopped. Changing the text starts reading again from the top. **Paste** (a button at the top, by the text size) does the same with whatever is on the clipboard, for when Ctrl+V isn't at hand: it asks the browser to read the clipboard (the browser asks once), and says so when that is refused or there is no text.
- **The player.** ⏮ previous sentence, **Play / Pause / Resume**, ⏹ stop (back to the top), ⏭ next sentence. Pause holds the sound where it is (the player's clock is suspended) and Resume goes on mid-word. Previous and next read from that sentence while reading (staying paused when paused), and just move the highlight otherwise. A **double click on a word** reads from there.
- **Leaving the page doesn't stop it.** The text is read by the app's reader ([Read aloud → One reader for the app](read-aloud.md#one-reader-for-the-app)), so it goes on while Conversations or any other page is open, and the [Jarvis bubble](read-aloud.md#in-the-jarvis-bubble) shows it there (a ring, the title beside it, and ⏮ ⏯ ⏭ ⏹ on hover or a long press). A tap on the bubble to talk pauses it, and it goes on once Jarvis has answered. Coming back to the text shows it being read, highlight and all. Opening another text here, editing, deleting or Stop stops it; reading another text or message anywhere takes over (one voice at a time).
- **Where it is.** "Sentence 12 of 140 · 8% · about 9 min left · 2,310 words", from the words on screen (`readingStats`, at 160 words a minute times the speed).
- **The voice.** The voice button (`VoiceButton.vue`, as in Conversations and the bubble's panel): it shows the voice and the speed, and its bubble has the voice, speed and speech model pickers. The choice is the app's one choice (`PUT /ai/voice/choice`), so changing it here changes it everywhere. With no speech model, Play is off and the page says where to set one.
- **The text size.** A− and A+ step through 85% to 280%, remembered in this browser (`localStorage`, `jarvis.reading.zoom`). The buttons and the steps are shared (`components/TextSizeButtons.vue`, `components/text-size.ts`) with [To-do](todos.md) and [Workspace](workspace.md), each screen keeping its own size.
- **Keys** (outside the text box): Space plays or pauses, ← and → move a sentence, + and − change the text size.
- **Pinning.** 📌 on a text in the list keeps it at the top (pinned first, then the most recently changed), as in Conversations; pinning doesn't change when it was changed. Pinned texts are never deleted to make room.
- **Day groups.** The list is in groups so it stays short: the pinned texts, then one group a calendar day (local time), newest first, by `updatedAt` (the date the list is ordered by, so the order inside and across groups is the list's). A header says **Today**, **Yesterday** or the date ("Mon, Nov 30", with the year when it isn't this one) and how many texts it holds; clicking it opens or closes the group. Pinned and Today start open, older days closed, and the open text's day opens, so it is never hidden. What the user opens or closes is remembered in this browser (`localStorage`, `jarvis.reading.days`; days gone from the list are forgotten). The grouping is `reading-days.ts`.
- Coming back to the screen opens the last text, as Conversations does.

## Where reading stopped

Each text has `sentence`: the sentence reading is at. It is sent to the server 5 s after the highlight moves, and at once on Pause, Stop, ⏮ ⏭, reaching the end (back to 0), and opening another text. The reading tells its source where it is (`progress`), so this goes on after the page is left. The saves go through **one saver for the app** (`createSentenceSaver`, made in the page's plugin, not per visit): a page that comes back while the reading it started goes on makes a new store, and two stores saving on their own could land out of order. Opening a text highlights that sentence, and Play starts there. A sentence is counted on screen (`SpokenWords.starts`), so it is only as stable as the text: editing the text sets it back to 0.

## Storage

Each text is a record in `db.ledger`, `app.reading`, read when asked for, its summary (the list) held in memory ([Database](database.md#conversations-transcripts-and-texts)). The queries are `db.app.reading.*`. **Where reading stopped (`sentence`) is not in the database**: it is no record of anything, so the reading model holds it in memory, and after a restart a text is read from its start (decided 2026-12-05). A text is up to 500,000 characters (`READING_TEXT_MAX`); the route takes a 4 MB body. At most 500 texts are kept (`MAX_READINGS`); past that, the oldest not pinned go.

Moving through a text or pinning it doesn't change its `updatedAt`, so the list order (pinned first, then the most recently changed) doesn't jump while reading. `pinned` is absent on texts kept before pinning, which counts as not pinned.

## Routes

| Route                     | Body                                    | Answer                                                                                                              |
| ------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `GET /app/reading`        |                                         | The summaries (`_id`, `title`, `pinned`, `preview`, `length`, dates), pinned first, then the most recently changed. |
| `POST /app/reading`       | `{ title?, text? }`                     | `201 { success, _id }`                                                                                              |
| `GET /app/reading/:id`    |                                         | The text, with `sentence`. `404 api.reading.notFound`.                                                              |
| `PUT /app/reading/:id`    | `{ title?, text?, sentence?, pinned? }` | A new `text` sets `sentence` to 0 unless one comes with it.                                                         |
| `DELETE /app/reading/:id` |                                         |                                                                                                                     |

## The parts

| File                                                                   | Role                                                                                                                                  |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server/src/types/reading.ts`, `models/reading.ts`                | The schema and the model (`ReadingModel`).                                                                                            |
| `apps/client/src/pages/app/ReadingPage.vue`                            | The page: player, stats, voice button, text box or text. Reads under `reading:<id>`.                                                  |
| `apps/client/src/pages/app/ReadingList.vue`                            | The list in the panel, in day groups: pin, rename and delete on hover.                                                                |
| `apps/client/src/pages/app/common/reading-days.ts`                     | The list's day groups (`groupReadings`), which start open (`isGroupOpen`), and the remembered choices (`parseChoices`).               |
| `apps/client/src/pages/app/common/reading.ts`                          | The store (open, edit, save in line, rename, delete), the sentence saver, and the helpers (`readingStats`, `zoomStep`, `readingKey`). |
| `apps/client/src/pages/ai/common/voice-settings.ts`, `VoiceButton.vue` | The voice, speed and speech model, one for the app (`speech.ts`), for any screen that speaks.                                         |
