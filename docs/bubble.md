# The Jarvis bubble

> **Status: steps 1 to 5 built (2026-12-04).** The screen sent with a message and read by the model ([step 1](#step-1-the-screen-on-a-message)), the bubble with selecting on the To-do screen ([step 2](#step-2-the-bubble-and-selecting)), Jarvis opening places in the tab you talk from ([step 3](#step-3-opening-places)), the bubble as the app's one voice, showing and controlling a text being read, with the floating player retired ([step 4](#step-4-the-apps-one-voice)), and actions on a page, run in the tab you talk from ([step 5](#step-5-actions-on-a-page)), are in place. Hands-free comes next, in [the order below](#order-of-work).

Jarvis is meant to be used by voice, **while you look at what it is doing**. Today talking to it means going to Conversations, and Jarvis can't see what you have open. The bubble fixes both: **one bubble on every screen** that you talk to, and every message it sends says **what is on the screen and what is selected**, so "add this note to it", "mark it done" or "move it to Work" mean the to-do you picked. Jarvis does it with the tools it already has, and the screen updates as it does (the event stream), so you see it happen.

Every app added later (notes, a calendar…) joins the same way: it says what it shows, what is selected, and what can be done on it ([step 5](#step-5-actions-on-a-page)). Nothing about the bubble is To-do specific.

## Using it

- **One bubble, everywhere.** A round button floating over every screen of the app (in `AppLayout`), the only thing that floats: a text being read shows on it too ([step 4](#step-4-the-apps-one-voice)). **Drag it** anywhere; let go near an edge, it **snaps to that edge** (or into the corner). Where it was left is **remembered on that device** (in the browser), so a tablet and a desktop each keep their own.
- **It holds the voice both ways**: the microphone (with the recording kept, as [dictation](dictation.md) does) and the speaker (the reply read aloud, through [the app's one reader](read-aloud.md#one-reader-for-the-app)). It shows what it is doing: idle, listening (with the words as they are heard), thinking, speaking.
- **Tap to talk**, then speak: the panel opens and what it hears is written in its box at the cursor, as in [dictation](dictation.md) (type, fix or move the cursor while it listens). **Nothing is sent until you say so**: Send, Enter, or a tap on the bubble. A pause to think sends nothing. The panel's microphone stops listening and keeps the words, as do Esc and closing the panel; a minute with no words stops it too. **After a message sent by voice it listens again**, once the reply is written and said (so it doesn't hear Jarvis). Tap it while Jarvis writes or speaks to stop it (and it doesn't listen again). Without a listening model, a tap opens the panel to type instead. **A tap while a text is being read is still talk**: the reading pauses, and goes on once Jarvis has answered ([step 4](#step-4-the-apps-one-voice)).
- **Its small 💬 button** opens a panel beside it: the conversation's name (a link to it in Conversations), the speaker (replies spoken or not: the same choice as Conversations' speaker button), **New**, the last few messages with the reply as it comes, what the next message will carry (📍), and a box to type in. Esc closes it.
- **It talks into the last conversation you had open.** No conversation of its own and nothing per day: whatever conversation was last opened (in Conversations or in the bubble) is the one it writes to, so everything said in the bubble is in that conversation's transcript too, with its tools, recordings and stats. **New** in the bubble (or in Conversations, or on the phone) starts a fresh one, which becomes the bubble's. Kept by the server and shared by every screen and device: opened or started on the phone, the bubble moves to it too, unless a reply is being written ([Conversations → The last conversation opened](conversations.md#the-last-conversation-opened)).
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

| Piece                            | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/conversations.ts`           | The app's one conversation store (`useConversations()`), moved out of the Conversations page so the bubble shares it; the last conversation, kept by the server (`lastConversation`, `rememberConversation`, and following it when it changes elsewhere by `last-conversation.ts`'s rule: [Conversations](conversations.md#the-last-conversation-opened)), and `ensureConversation()`: before the bubble's first send, opens the last one unless one was opened (or New pressed) since the app started; the speaker choice (`setSpeak`, `jarvis.speak`). |
| `src/screen.ts`                  | `useScreen(describe)` in a page's setup: while the page is shown, `currentScreen()` is what it describes, cut to the server's limits (`fitScreen`). `screenLine` is the 📍 line.                                                                                                                                                                                                                                                                                                                                                                         |
| `src/pages/JarvisBubble.vue`     | The bubble, in `AppLayout`: dragging (pointer events, so mouse and touch; a press that moves past 6 px is a drag, else a tap), listening into the panel's box through the dictation socket (`Dictation`, the words placed by `dictation-text.ts`, as in Conversations), sending only when asked, listening again after a reply sent by voice, sending with the screen, the reply followed by the reader (`LIVE`), the caption, the panel.                                                                                                                |
| `src/components/bubble.ts`       | Its place, kept as a share (0–1) of the room across and down (`jarvis.bubble.place`), so it keeps its corner when the window changes size; the side its panel and caption open on (`besideBubble`). Tested.                                                                                                                                                                                                                                                                                                                                              |
| `pages/assistant/common/todo.ts` | `listScreen` and `masterScreen`: the To-do screen for Jarvis. Tested.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `TodoPage.vue`, `TodoRow.vue`    | The selection, Esc, the pencil, and `useScreen`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `ConversationTranscript.vue`     | The 📍 line on a message sent with a screen.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `ReadAloudBar.vue`               | A conversation's message being said no longer shows in the floating player: the bubble shows it, and a tap stops it. (The floating player is gone since [step 4](#step-4-the-apps-one-voice).)                                                                                                                                                                                                                                                                                                                                                           |

**The To-do screen, as Jarvis reads it.** A list: `List: Home (list 1), ordered by due date.`, then each heading with its id and its open to-dos, one a line, `- [ ] Buy milk (todo 5) · Today · high · pinned · steps 1/3 · notes`, how many are done (hidden), and `[folded on screen]` on a folded heading. The master: the lists it is built from and those left out, with their ids, then each part with its to-dos and where they are (`🏠 Home › Repairs`). The title is `To-do › Home` or `To-do › Master to-do`.

**Sound.** A reply's audio can only start after a click or a key, and a reply sent after a quiet spell has neither, so the tap that starts listening unlocks the player (`reader.unlock()`).

## Step 3: opening places

**Built (2026-12-03).** "Open the shopping list file", "show me the to-do lists", "go to the Work list", "open my schedules": Jarvis moves the screen you are talking from. This is the first half of screen actions; actions on a page ("collapse all") are [step 5](#step-5-actions-on-a-page), the half where the browser sends a result back.

**One tool, `screen__open`**, takes a **place**, not an address. Places are a fixed list, shared by the server and the client:

| Place                           | Opens                                                                                                                                               |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{ place: 'todo', list }`       | A to-do list, by its id (`/assistant/todo/:id`).                                                                                                    |
| `{ place: 'todo' }`             | The master to-do (`/assistant/todo`).                                                                                                               |
| `{ place: 'file', path }`       | A file in the workspace (`/assistant/workspace?path=…`).                                                                                            |
| `{ place: 'conversation', id }` | A conversation (`/assistant/conversation/:id`).                                                                                                     |
| `{ place: '<screen>' }`         | Any other menu screen by its route name: `assistant-schedule`, `ai-memory`, `system-log`… (the menu's items, those of plugins turned off left out). |

- **The server checks it, the browser does it.** The tool checks the place exists (the list, the file, the conversation, the screen) and answers `Opened: Shopping list.` or an error the model can use ("no file `shopping.md`; files with that name: `lists/shopping-list.md`"). It doesn't wait for the browser.
- **Only the tab that asked moves.** The bubble already follows the reply's tool calls (`ReplyHandlers.tool`). When a `screen__open` call ends without an error, the client turns its place into a route and calls `router.push`. Other open tabs stay put, so this is not sent on the event stream, which reaches all of them.
- **Offered only when the message has a screen.** A message from the bubble always has one, on every page: a page that doesn't describe itself (Conversations, Engines…) sends which screen it is, from the route (`routeScreen`: `{ app: 'conversation', title: 'Conversations' }`), so "open the shopping list" works from anywhere, by voice or typed. A message typed in Conversations' own box carries the Conversations screen the same way (its 📍 line isn't shown: it says nothing), so it can open places too. A scheduled task or a satellite has none, so the tool isn't offered there.
- **One call for lists, a search first for files.** The tool's description lists the to-do lists with their ids and the screens with their names, so "show me the groceries list" is one call. A file is found with the Workspace tools first, then opened.
- **What it says.** Only a few words ("Opening your shopping list."), or nothing: you see the page change. That's in the tool's notes.
- **What comes next works at once.** The page opened describes itself (`useScreen`), so "open the shopping list" then "add oat milk to it" is about that file.
- **No undo needed.** Opening a place changes no data, and the browser's Back goes back.
- **Effect:** read. It changes nothing, so it runs even when tools that write are off.

| Piece                                 | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/shared/src/screen.ts`           | The one list of the menu's screens (`MENU_SCREENS`: area, domain, the plugin it needs, and a few words for the model), their route names (`MenuScreenName`), `ScreenPlace`, and `placeFilePath` (a file's path as the Workspace screen names it, `.md` added as the Workspace tools do), so the server checks and the client opens the same path. The client's menu, Overview cards and routes are built from it (`sections.ts` adds each screen's label and icon). Tested. |
| `apps/server/src/tools/screen.ts`     | 🧭 Screen, `screen__open` (read): checks the place (the list, the file, the conversation, the screen, a plugin's only while it is on) and answers `Opened: the to-do list Home.`, or an error the model can use (the lists with their ids; files with a name like the one asked for; the places). Its description is made for each reply (`describe`), with the to-do lists and their ids and the screens. Tested (`tests/tools/screen.test.ts`).                           |
| `Tool.describe` (`@jarvis/plugin`)    | A tool's description as it is now, for one that changes with the data: `ToolModel.toolset` asks it for each reply (its own `description` if it fails); the Tools screen shows `description`.                                                                                                                                                                                                                                                                                |
| `ToolModel.toolset(…, { screen })`    | The Screen tool is every agent's, like Memory's, but offered only when the latest message has a screen (`EngineResponder` sets `screen`). From Conversations, a scheduled task or a satellite it isn't, and a call says it can't be used. Tested end to end (`tests/tool.test.ts`).                                                                                                                                                                                         |
| `apps/client/src/screen-place.ts`     | `openedPlace` (a `screen__open` call that ended without an error, its arguments read as the server checks them) and `placeRoute` (the place as a route; Conversations opens on the bubble's conversation, not a new one). Tested.                                                                                                                                                                                                                                           |
| `JarvisBubble.vue`, `conversation.ts` | The store's `send` takes `onTool`, called for every call of the reply even once another conversation is open; the bubble's opens the place with `router.push`. A conversation other than the bubble's opens when the reply is over, as opening it at once would take the screen off the reply (and stop it being said).                                                                                                                                                     |

## Step 4: the app's one voice

**Built (2026-12-04).** Until now a text read aloud ([Read aloud](read-aloud.md), a workspace file) went on over other pages in a floating player of its own, at the bottom right, and the bubble showed only Jarvis's replies. Two floating things, and a tap on the bubble cut the reading off with the reply. Now **the bubble is the app's one voice**: what is read shows on it and is controlled from it, and the floating player (`ReadAloudBar.vue`) is gone.

**The look.** A soft circle (lit from the top left, in its colour) with a gentle glow, in the light and the dark theme alike. Around it, while Jarvis speaks or a text is read:

- **A thin ring** that fills as a reading goes on: the sentence being read, counted, out of all of them (`reader.position()`), so "sentence 12 of 80" is 15 % of the way round. While a reply is said the ring is whole. It **pulses while Jarvis is speaking** (a reply, or a reading that isn't paused) and holds still while paused.
- **A title chip** beside the bubble while a reading is under way and **its own page isn't open**: the title, a link back to the text (`source.route`). On the text's own page there is no chip (the page has its own player); the ring still shows. A sentence that couldn't be said turns the chip into a warning (the reason on hover) with a ✕, until closed, as the player used to.
- **An arc of round buttons**, ⏮ ⏯ ⏭ ⏹, opened by **hovering** over the bubble with a mouse, or a **long press** (half a second) on a touch screen; a touch elsewhere closes it. They do what the player's did: `step(-1)`, `pause()` / `resume()`, `step(1)`, `stop()`. A stream (a reply being written) can't step, and Stop keeps the place (the source's `progress`). The buttons are in the Tab order: one that has the focus opens the arc, so the keyboard reaches them, each with its label and title.
- **The panel** (💬) has the details at its top while a reading is on: the title as a link, "Sentence 12 of 80", the voice button (`VoiceButton.vue`), and why it stopped when a sentence couldn't be said, until closed.

A conversation's message being said (a `message:` key: a reply, ▶, a word said back by hands-free) isn't a reading: the bubble shows it as itself speaking, and a tap stops it, as before.

**Where things open.** Let go within 48 px of an edge, the bubble goes against it, or into the corner (`snapToEdge`), gliding there. Everything opens away from the edges it is near, towards the middle of the window (`facing`): the arc spreads its four buttons over 120° that way (`arcOffsets`), so in a corner of a phone's screen they still fit; the chip sits level with the bubble on the side with more room (`chipBeside`); the panel and the caption open as before (`besideBubble`). `prefers-reduced-motion` turns off the pulse, the ring's filling and the glide.

**Tap means talk, always.** A tap while a text is being read:

1. **pauses the reading** and listens, as the bubble does (the microphone mustn't hear Jarvis read);
2. when the message is sent, the reply is written and, with the speaker on, said; a reply that is said takes the reader (one voice at a time), and the reading's place is saved by its source as it stops;
3. **once the reply has been written and said**, the reading **goes on**: from where it paused when nothing was said in between, or, when the reply was said, from the start of the sentence it was in, with the text's words as last seen (so it works on any page). One the user had paused comes back paused.

It **doesn't** go on when the user **stopped** it, **skipped** a sentence or **started another reading** meanwhile: any change of what the reader reads, other than the reply (`ReadingHold`, watching `reader.source`), lets it go. After a message sent by voice the bubble listens again, as before; the reading waits until the conversation is over (listening stopped, the panel closed). A tap that stops Jarvis's reply ends the reply, not the reading: the reading goes on. Typing a message in the panel holds a reading the same way.

| Piece                                                                                              | What                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/components/reading-hold.ts`                                                                   | `ReadingHold`: `hold()` (pauses a reading by itself, not a `message:` one, and keeps its place), `giveWay()` (the reply is about to be said), `release()` (resume, or read on from the place). Tested.      |
| `src/components/read-aloud.ts`                                                                     | `place()`: the reading's source, the start of its sentence and its words; `readFrom(source, word, kept)` reads from those words when the text isn't on screen.                                              |
| `src/components/bubble.ts`                                                                         | `snapToEdge`, `facing`, `arcOffsets`, `chipBeside`. Tested.                                                                                                                                                 |
| `src/components/bubble-reading.ts`                                                                 | `ringProgress` (the ring's share) and `onItsPage` (the reading's page is the one open: no chip). Tested.                                                                                                    |
| `src/pages/bubble/reading.ts`                                                                      | `useBubbleReading()`: the reading as the bubble shows it (not a conversation's message), where it is, its title and link, the chip, and its error kept until closed. One object, given to the pieces below. |
| `BubbleRing.vue`, `BubbleArc.vue`, `BubbleChip.vue`, `BubbleReadingInfo.vue` (`src/pages/bubble/`) | The ring, the arc of buttons, the title chip, and the panel's reading section. `arc-open.ts`: when the arc is open (hover, a long press, closed by a touch elsewhere).                                      |
| `JarvisBubble.vue`                                                                                 | Snapping on let-go, and the hold: `hold()` when it starts listening or sends, `giveWay()` before following a reply, `release()` when it is idle again and not about to listen again (`settle`).             |

## Step 5: actions on a page

**Built (2026-12-04).** "Collapse all", "fold the Groceries heading", "show me the milk one", "make the text bigger": things you could do with a click on the page you are looking at, done by voice. A page says what can be done on it, the model is offered those actions **for that reply only**, and **the tab you talk from runs them** and sends back what happened, which the model reads as the call's result.

**Only what is on the screen, never data.** An action changes the view: folding and unfolding, selecting, scrolling to something, the text size. It never adds, changes or deletes anything: data stays with the tools that already do it (`todo__done`, `workspace__write`…), which check, ask first where they must, and publish their events. So an action needs no undo (a fold is one click back), and the tool's **effect is read**: it is offered even when tools that write are off. The tool's description says so to the model.

**A page declares its actions** with its screen, in `useScreen()`: the describe function's `actions`, each

| Field   | What                                                                                                                                                                                                                  | Limit                       |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `id`    | The action's name for the model: `fold-all`. Lower case, digits and `-`.                                                                                                                                              | 40                          |
| `about` | A few words for the model: "Folds every heading on the list."                                                                                                                                                         | 200                         |
| `args`  | Optional, kept tiny: each argument's `type` (`string`, `number` or `boolean`), a few words (`about`), and `optional`. `{ heading: { type: 'number', about: 'the heading’s id' } }`.                                   | 4 arguments, 120 an `about` |
| `run`   | In the browser only: does it, and returns a short text of what was done ("Folded Groceries."), or throws an `Error` whose message the model reads ("There is no heading 12. The headings: Groceries (3), Work (4)."). | 500 chars of result         |

The page writes them from its state as it is now, like the rest of its screen: the master to-do offers no `show-done` (it has no done to-dos), a list with no headings no `fold`. At most 20 actions a screen.

**Sent with the message, saved on it.** `screen.actions` carries each action's `id`, `about` and `args` (not `run`): `ScreenContextSchema` takes them with the limits above, the message keeps them as sent, like the rest of `screen`. The `<screen>` block doesn't list them: the tool's description does.

**One tool, `screen__act { action, args? }`**, offered only in the reply to the message that carried the actions (a send, or a new conversation's first message), **not** in a retry or Go on: by then the page may be gone, and the tab retrying may not be the one that sent. Its description is made for that reply and lists the actions:

```
Does one of the actions of the page the user is talking from, as a click would. It only changes what the screen shows
(folding, selecting, scrolling, the text size), never data: change things with the other tools. The page runs it and
says what it did. The page's actions:
- fold-all: Folds every heading, so only their names show.
- fold { heading: number, the heading’s id }: Folds one heading.
- show-done { heading?: number, the heading’s id; none: every heading }: Shows the done to-dos, hidden under each heading.
…
```

and its `action` argument is an `enum` of the ids. **Why one tool, not one per action**: the tool keeps one fixed name, so it is one line on the Tools screen (turned off, or set to ask, like any other), and a saved reply's calls replay with the name they had; the list of tools the model is given doesn't grow and shift with every page (a dozen small tools a page would crowd out the ones that matter, and local models pick worse from long lists); and the `enum` lets an engine that constrains a call to its schema (llama.cpp's grammar) write only an action that exists. The cost is one level of nesting (`args`), which the description's examples show.

**How the result gets back.** The server can't reach a tab on its own, but the tab that sent the message is already reading the reply's stream, and the approvals ([Tools → Asking before acting](tools.md#asking-before-acting)) already wait for a tab's answer. The action does the same:

1. **The server checks the call**: an action the page doesn't have is refused with the list of those it has; arguments that don't fit the action's (`screenActionProblem`, in `@jarvis/shared`) are refused naming the problem. Nothing waits then.
2. **The call waits**: the tool asks the conversation for the tab's answer to this call (`ConversationModel.awaitAction(id, callId)`, its waiting kept by conversation and call id, as `approve`'s is), at most `SCREEN_ACTION_WAIT_MS` (15 s); stopping the reply stops the wait.
3. **The tab runs it**: the call reaches the bubble on the reply's stream (`ReplyHandlers.tool`, `status: 'running'`), and `screen-action.ts` runs the action on the page that described the screen when the message was sent, if that page is still the one showing; then it posts the outcome, `POST /assistant/conversation/:id/tool/:callId/action { result } | { error }`.
4. **The model reads it**: the result as the call's result, an error as a failed one it can explain or work around.

- **Only the tab that sent runs it.** The stream reaches only that tab (not the event stream, which reaches all of them), as `screen__open` moves only that tab. The route takes the first answer; a second gets `404 api.conversation.actionNotFound`, as does an answer to a call that isn't waiting (answered, timed out, stopped) or of another conversation.
- **Another page now open**: the tab answers at once, "That page isn't open any more: nothing was done." So "open the Work list and fold all" in one reply opens the list, then folds on the list's page (the To-do page is still the one showing, its actions read as they are when the call comes); the model is told when they don't match.
- **The tab closed, or not listening** (the reply followed elsewhere): no answer comes, and after 15 s the model is told "The screen didn't answer in time (the page was closed, or the message was sent from elsewhere): nothing was done."
- **What it says.** Only a few words, or nothing: the user sees the page change. That's in the provider's notes.

**The actions each page has.**

| Page      | Actions                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| To-do     | `fold-all`, `unfold-all` (the headings, or the master's parts, as the header's two buttons); `fold` and `unfold` one heading (`heading`: its id) or, on the master, one part (`part`: `pinned`, `overdue`, `today`, `week`, `month`, `later`); `show-done` and `hide-done`, a heading's done to-dos (a list only); `select` a to-do (`todo`: its id), which unfolds its heading and scrolls it into view, and `unselect`; `text-bigger`, `text-smaller`. |
| Workspace | `expand-folders`, `collapse-folders` (the tree, as its two buttons); `text-bigger`, `text-smaller`.                                                                                                                                                                                                                                                                                                                                                      |
| Skills    | `select` a skill (`skill`: its id), scrolled into view, and `unselect`.                                                                                                                                                                                                                                                                                                                                                                                  |

Sorting a list isn't an action: a list's order is saved with it (data), so it stays with `todo__list_update`. Opening a list is `screen__open`'s.

| Piece                                                  | What                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/shared/src/screen.ts`                            | `SCREEN_ACT_TOOL`, `ScreenAction` and its limits (`SCREEN_ACTIONS_MAX`, `SCREEN_ACTION_ARGS_MAX`, `SCREEN_ACTION_RESULT_MAX`), and `screenActionProblem` (arguments checked against an action's, the same on both sides). Tested.                                                                                |
| `apps/server/src/types/screen.ts`                      | `ScreenActionSchema` on `ScreenContextSchema.actions`; the API client's `ScreenContext` takes them too.                                                                                                                                                                                                          |
| `apps/server/src/tools/screen.ts`                      | `screen__act` (read): `actTool(actions)` makes it for one reply, its description listing the actions and `action` an enum; it checks the action and its arguments, then waits for the tab (`ScreenBackend.act`). The provider's own `act` is what the Tools screen shows. Tested (`tests/tools/screen.test.ts`). |
| `ToolContext.callId` (`@jarvis/plugin`)                | The call's id, given to every tool's run: the wait is by call.                                                                                                                                                                                                                                                   |
| `ToolModel.toolset(…, { actions })`                    | `screen__act` is offered only with actions, made with them (`EngineResponder` passes the reply's `actions`, which `send` and `create` set from the message's screen). Tested (`tests/tool.test.ts`).                                                                                                             |
| `ConversationModel`                                    | `awaitAction(id, callId, signal)`: the wait, `SCREEN_ACTION_WAIT_MS`, stopped with the reply; `actionResult(id, callId, outcome)`: the tab's answer, `404 api.conversation.actionNotFound` when nothing waits. Tested.                                                                                           |
| `POST /assistant/conversation/:id/tool/:callId/action` | `{ result } \| { error }`, the answer; `api.conversation.actionResult` in the API client.                                                                                                                                                                                                                        |
| `src/screen.ts`                                        | `PageAction` (an action with its `run`), `useScreen` taking them, `fitScreen` sending them without `run`, and `capturePage()`: the page showing as a message is sent.                                                                                                                                            |
| `src/screen-action.ts`                                 | `followActions(page, post)`: given each of the reply's calls, runs a `screen__act` call once, on that page if it is still showing, and posts its result or its error. Tested.                                                                                                                                    |
| `JarvisBubble.vue`, `conversation.ts`                  | The store's `onTool` is told the conversation too; the bubble's follows the actions as it opens places.                                                                                                                                                                                                          |
| `TodoPage.vue`, `WorkspacePage.vue`, `SkillPage.vue`   | Their actions, from what their buttons already do: `pages/assistant/common/todo-actions.ts` (folding and done to-dos, tested) for the To-do page; `src/page-actions.ts` for what pages share (`select` and `unselect` by id, the text size, scrolling to what was selected).                                     |

## Over a dialog

A modal dialog (a skill, a to-do) makes the rest of the page inert and paints over it, which would put the bubble out of reach exactly when you want to talk about what is open. So while one is open the bubble moves **into it** (`components/modal-host.ts`: a `MutationObserver` on the dialogs' `open` attribute finds the top modal one, and the bubble's `<Teleport>` target follows it) and back out when it closes; its state, its panel and a recording in progress are kept, since the elements are moved, not made again. Esc closes the bubble's panel first and leaves the dialog open. A dialog opened with `show()` (not modal) needs none of this.

## Order of work

1. **The screen on a message** (server, then the API client). ✅
2. **The bubble and selection.** ✅ The bubble in `AppLayout` (dragging, its place remembered, tap to talk with the dictation socket, sending when you stop, the reply spoken, the panel with the last messages, a text box and New); the last-opened conversation shared with Conversations; the screen registry; the To-do screen providing its screen, with select on click and the pencil to edit; the "📍" line on a message in the transcript. After this, "select a to-do, then say _add this note_ or _mark it done_" works.
3. **Screen actions.** First **opening places** ([step 3](#step-3-opening-places)): `screen__open` and the bubble moving the tab. ✅
4. **The app's one voice.** ✅ The floating player folded into the bubble: the ring, the title chip, the arc of buttons, snapping to an edge, and a tap pausing a reading and resuming it after the reply ([step 4](#step-4-the-apps-one-voice)).
5. **Actions on a page.** ✅ A page lists what can be done on it ("collapse all", "select this one"); the bubble sends them with the message, the model is offered them as one tool for that reply only, `screen__act`, and the tab that sent runs them and posts the result, which the call waits for ([step 5](#step-5-actions-on-a-page)).
6. **Hands-free.** Voice activity detection on the server's audio stream, so Jarvis hears when you start and stop talking without a tap; then a **wake word** ("Jarvis, …"), so it only reacts when addressed. Only what follows the wake word is kept as a recording. Interrupting Jarvis by speaking over it. ([Engines → Later](engines.md#later) has these on the audio stream already.)

## Decided

- **One bubble on every screen**, dragged anywhere, its place remembered per device.
- **One floating thing.** A reading shows on the bubble (ring, chip, arc, panel), not in a player of its own; a tap is always talk, and the reading waits for the answer.
- **The bubble holds the microphone, the recording and the speaker.**
- **It uses the last conversation opened**, not one of its own or one per day; New starts another.
- **Selecting is a click; editing is a pencil button.** A row's click no longer opens its dialog.
- **The screen is data on the message, not text the user wrote**: kept apart, shown as a small line, and given to the model as a block.

## Later

- **Opening a place with no model**: a plain "open X" matched in the browser against the menu and the list names, if waiting for the model feels slow. **Which tab to move** when a satellite or a hands-free message has no screen (the last one used, likely); the same tab would run its actions.
- **More pages with actions**, each from what its own buttons do (Schedules, Memory, Conversations), as they are wanted. **An action that changes data** stays a tool's, never a page's.
- **Hands-free listening** ([Order of work](#order-of-work), step 6).
- **Sending by itself** when you finish talking, and listening while Jarvis speaks. Both wait for hands-free (step 6): a pause is not the end of what you mean to say, and until then the microphone would hear Jarvis. Until then it listens again only after the reply is said, and sends only when told.
- **Undo, and a history of what Jarvis changed.** Today a to-do or heading Jarvis deletes is gone (deleting a list asks first). The plan: each tool call that changes data records what it changed (before and after) in a change log, shown as a history where each change can be undone, and "undo that" by voice. Until then, deleting by voice is as final as deleting by hand. (Memory is the exception: nothing is ever deleted and every change is in its history, so [“forget that”](memory.md#undo-and-history) can be restored.)
- **A key to talk** (push-to-talk on a keyboard).
- **Selecting several** (Ctrl/⌘-click) for "mark these done"; `selected` already takes a list.
- **Highlighting what Jarvis changed** on the screen for a moment, so a change by voice is easy to spot.
- **The bubble on the timer board** and other full-screen views, and on a phone.
