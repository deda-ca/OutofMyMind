# The Jarvis bubble

> **Status: steps 1 and 2 built (2026-12-01).** The screen sent with a message and read by the model ([step 1](#step-1-the-screen-on-a-message)), and the bubble with selecting on the To-do screen ([step 2](#step-2-the-bubble-and-selecting)), are in place. Screen actions and hands-free listening come next, in [the order below](#order-of-work).

Jarvis is meant to be used by voice, **while you look at what it is doing**. Today talking to it means going to Conversations, and Jarvis can't see what you have open. The bubble fixes both: **one bubble on every screen** that you talk to, and every message it sends says **what is on the screen and what is selected**, so "add this note to it", "mark it done" or "move it to Work" mean the to-do you picked. Jarvis does it with the tools it already has, and the screen updates as it does (the event stream), so you see it happen.

Every app added later (notes, a calendar…) joins the same way: it says what it shows and what is selected, and later what can be done on it. Nothing about the bubble is To-do specific.

## Using it

- **One bubble, everywhere.** A round button floating over every screen of the app (in `AppLayout`, as the [floating player](read-aloud.md#the-floating-player) is). **Drag it** anywhere; where it was left is **remembered on that device** (in the browser), so a tablet and a desktop each keep their own.
- **It holds the voice both ways**: the microphone (with the recording kept, as [dictation](dictation.md) does) and the speaker (the reply read aloud, through [the app's one reader](read-aloud.md#one-reader-for-the-app)). It shows what it is doing: idle, listening (with the words as they are heard), thinking, speaking.
- **Tap to talk**, then speak: the panel opens and what it hears is written in its box at the cursor, as in [dictation](dictation.md) (type, fix or move the cursor while it listens). **Nothing is sent until you say so**: Send, Enter, or a tap on the bubble. A pause to think sends nothing. The panel's microphone stops listening and keeps the words, as do Esc and closing the panel; a minute with no words stops it too. **After a message sent by voice it listens again**, once the reply is written and said (so it doesn't hear Jarvis). Tap it while Jarvis writes or speaks to stop it (and it doesn't listen again). Without a listening model, a tap opens the panel to type instead.
- **Its small 💬 button** opens a panel beside it: the conversation's name (a link to it in Conversations), the speaker (replies spoken or not: the same choice as Conversations' speaker button), **New**, the last few messages with the reply as it comes, what the next message will carry (📍), and a box to type in. Esc closes it.
- **It talks into the last conversation you had open.** No conversation of its own and nothing per day: whatever conversation was last opened (in Conversations or in the bubble) is the one it writes to, so everything said in the bubble is in that conversation's transcript too, with its tools, recordings and stats. **New** in the bubble (or in Conversations) starts a fresh one, which becomes the bubble's. Remembered on the device, like the conversation Conversations reopens.
- **Each message carries the screen**: which app and screen, what is selected, and a short text of what is shown ([step 1](#step-1-the-screen-on-a-message)). The transcript shows it on the message as a small line, "📍 To-do › Home · Buy milk".

## Selecting

To say "this", a screen needs a selection. On the To-do screen (and every app after it):

- **Clicking a row selects it** (highlighted and outlined). Clicking it again, or Esc, clears it; opening another list clears it too.
- **A pencil button on the row edits it** (opens the to-do dialog), instead of the click doing it; a double click still opens it. The pencil shows on hover or when the row is selected (always on a touch screen). The tick box still ticks at once.
- **Opening a to-do selects it**: talking while it is open is about that to-do.
- The selection is the page's own; the bubble only reads it when it sends.
- **The Skills screen works the same way**: a click on a card selects it, Edit opens it (and selects it), and the skill open in the dialog, with its form when it holds changes not saved, goes with the message ([Skills → Editing skills with Jarvis](skills.md#editing-skills-with-jarvis)).

## How it works

```mermaid
flowchart LR
    P[A page: To-do…] -->|"provides: app, title, selected, view"| R[screen registry in the client]
    B[The bubble] -->|reads it when sending| R
    B -->|"POST …/message { text, dictations, speak, screen }"| S[ConversationModel]
    S -->|saves it on the message| D[(the conversation's file)]
    S -->|"&lt;screen&gt; block before the text"| M[the model]
    M -->|todo__note, todo__done…| T[TodoModel]
    T -->|"event { type: 'todo' }"| P
```

- **The page says what it shows**: a small client registry (`useScreen()` in a page) holding the current screen's `app`, `title`, `selected` and `view`, kept up to date as the page changes. The page that is showing provides it; leaving the page clears it. ([Step 2](#order-of-work).)
- **The bubble sends it with the message**, as `screen` on `POST /assistant/conversation/:id/message` (and on creating a conversation). The Conversations screen sends none: you are looking at the conversation.
- **The server keeps it on the message and gives it to the model** ([step 1](#step-1-the-screen-on-a-message)).
- **Jarvis acts with its tools** (the to-do tools take the ids the screen gave), and the screen reloads on the event they publish, as it does now when Jarvis changes something.

## Step 1: the screen on a message

**Built.** A user's message can carry `screen` (`ScreenContextSchema`, `apps/server/src/types/screen.ts`):

| Field      | What                                                                                                                                                        | Limit       |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `app`      | The app, by its domain: `todo`.                                                                                                                             | 40          |
| `title`    | What the screen is, in words: "To-do › Home".                                                                                                               | 200         |
| `selected` | What is selected, each `{ kind, _id, label }`: `{ kind: 'todo', _id: 123, label: 'Buy milk' }`. `kind` is the record's domain, `_id` the id its tools take. | 50 items    |
| `view`     | What is on the screen, as short text the page writes (the headings and the to-dos with their ids, say). Optional.                                           | 8,000 chars |

It is **saved on the message** as sent, so a retry, Go on and the context meter see what the reply saw.

**What the model reads.** The block goes **before the message's text** (after its files, as a file's block does), as a `<screen>` element:

```
<screen app="todo" title="To-do › Home">
[What the user has open in Jarvis as they say this. "This", "it", "these" and "here" mean what is selected, or else what is on the screen. Use the ids with your tools.]
Selected:
- todo 123: Buy milk
On screen:
Groceries: Buy milk (123), Eggs (124)…
</screen>

add a note to it: the oat one
```

Only the **latest** message's screen is given in full. Earlier messages keep a short line, `<screen app="todo" title="To-do › Home" selected="todo 123: Buy milk"/>`, so the model knows what they were about without the whole old screen filling the context. The [context breakdown](conversations.md#context-breakdown) shows these as their own part, **Screen**.

A scheduled task's run sends no screen. Nothing is added to the system prompt: the block explains itself, and only messages with a screen pay for it.

## Step 2: the bubble and selecting

**Built.**

| Piece                            | What                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/conversations.ts`           | The app's one conversation store (`useConversations()`), moved out of the Conversations page so the bubble shares it; the last conversation (`lastConversation`, `jarvis.conversation` in the browser), and `ensureConversation()`: before the bubble's first send, opens the last one unless one was opened (or New pressed) since the app started; the speaker choice (`setSpeak`, `jarvis.speak`).                                     |
| `src/screen.ts`                  | `useScreen(describe)` in a page's setup: while the page is shown, `currentScreen()` is what it describes, cut to the server's limits (`fitScreen`). `screenLine` is the 📍 line.                                                                                                                                                                                                                                                          |
| `src/pages/JarvisBubble.vue`     | The bubble, in `AppLayout`: dragging (pointer events, so mouse and touch; a press that moves past 6 px is a drag, else a tap), listening into the panel's box through the dictation socket (`Dictation`, the words placed by `dictation-text.ts`, as in Conversations), sending only when asked, listening again after a reply sent by voice, sending with the screen, the reply followed by the reader (`LIVE`), the caption, the panel. |
| `src/components/bubble.ts`       | Its place, kept as a share (0–1) of the room across and down (`jarvis.bubble.place`), so it keeps its corner when the window changes size; the side its panel and caption open on (`besideBubble`). Tested.                                                                                                                                                                                                                               |
| `pages/assistant/common/todo.ts` | `listScreen` and `masterScreen`: the To-do screen for Jarvis. Tested.                                                                                                                                                                                                                                                                                                                                                                     |
| `TodoPage.vue`, `TodoRow.vue`    | The selection, Esc, the pencil, and `useScreen`.                                                                                                                                                                                                                                                                                                                                                                                          |
| `ConversationTranscript.vue`     | The 📍 line on a message sent with a screen.                                                                                                                                                                                                                                                                                                                                                                                              |
| `ReadAloudBar.vue`               | A conversation's message being said no longer shows in the floating player: the bubble shows it, and a tap stops it.                                                                                                                                                                                                                                                                                                                      |

**The To-do screen, as Jarvis reads it.** A list: `List: Home (list 1), ordered by due date.`, then each heading with its id and its open to-dos, one a line, `- [ ] Buy milk (todo 5) · Today · high · pinned · steps 1/3 · notes`, how many are done (hidden), and `[folded on screen]` on a folded heading. The master: the lists it is built from and those left out, with their ids, then each part with its to-dos and where they are (`🏠 Home › Repairs`). The title is `To-do › Home` or `To-do › Master to-do`.

**Sound.** A reply's audio can only start after a click or a key, and a reply sent after a quiet spell has neither, so the tap that starts listening unlocks the player (`reader.unlock()`).

## Over a dialog

A modal dialog (a skill, a to-do) makes the rest of the page inert and paints over it, which would put the bubble out of reach exactly when you want to talk about what is open. So while one is open the bubble moves **into it** (`components/modal-host.ts`: a `MutationObserver` on the dialogs' `open` attribute finds the top modal one, and the bubble's `<Teleport>` target follows it) and back out when it closes; its state, its panel and a recording in progress are kept, since the elements are moved, not made again. Esc closes the bubble's panel first and leaves the dialog open. A dialog opened with `show()` (not modal) needs none of this.

## Order of work

1. **The screen on a message** (server, then the API client). ✅
2. **The bubble and selection.** ✅ The bubble in `AppLayout` (dragging, its place remembered, tap to talk with the dictation socket, sending when you stop, the reply spoken, the panel with the last messages, a text box and New); the last-opened conversation shared with Conversations; the screen registry; the To-do screen providing its screen, with select on click and the pencil to edit; the "📍" line on a message in the transcript. After this, "select a to-do, then say _add this note_ or _mark it done_" works.
3. **Screen actions.** A page lists what can be done on it ("collapse all", "open the Work list", "show the master"); the bubble sends them with the message, the model is offered them as tools for that reply only, and the browser runs them when called (the call's result goes back through the reply's stream).
4. **Hands-free.** Voice activity detection on the server's audio stream, so Jarvis hears when you start and stop talking without a tap; then a **wake word** ("Jarvis, …"), so it only reacts when addressed. Only what follows the wake word is kept as a recording. Interrupting Jarvis by speaking over it. ([Engines → Later](engines.md#later) has these on the audio stream already.)

## Decided

- **One bubble on every screen**, dragged anywhere, its place remembered per device.
- **The bubble holds the microphone, the recording and the speaker.**
- **It uses the last conversation opened**, not one of its own or one per day; New starts another.
- **Selecting is a click; editing is a pencil button.** A row's click no longer opens its dialog.
- **The screen is data on the message, not text the user wrote**: kept apart, shown as a small line, and given to the model as a block.

## Later

- **Screen actions** and **hands-free listening** ([Order of work](#order-of-work), steps 3 and 4).
- **Sending by itself** when you finish talking, and listening while Jarvis speaks. Both wait for hands-free (step 4): a pause is not the end of what you mean to say, and until then the microphone would hear Jarvis. Until then it listens again only after the reply is said, and sends only when told.
- **Undo, and a history of what Jarvis changed.** Today a to-do or heading Jarvis deletes is gone (deleting a list asks first). The plan: each tool call that changes data records what it changed (before and after) in a change log, shown as a history where each change can be undone, and "undo that" by voice. Until then, deleting by voice is as final as deleting by hand. (Memory is the exception: nothing is ever deleted and every change is in its history, so [“forget that”](memory.md#undo-and-history) can be restored.)
- **A key to talk** (push-to-talk on a keyboard).
- **Selecting several** (Ctrl/⌘-click) for "mark these done"; `selected` already takes a list.
- **Highlighting what Jarvis changed** on the screen for a moment, so a change by voice is easy to spot.
- **The bubble on the timer board** and other full-screen views, and on a phone.
