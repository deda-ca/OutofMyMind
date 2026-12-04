# Scribe: Jarvis takes the minutes

> **Status: built (2026-12-01): all four steps** ([the order of work](#order-of-work)): [speakers](#speakers-every-voice-is-a-person), [transcripts](#transcripts), meetings with their minutes, and [Find matches](#find-matches). Builds on [Hands-free](hands-free.md): its voice detection, phrases, voiceprints and recordings. Changes how [other people](hands-free.md#other-people) are learned: every voice gets a person of its own, numbered until you name it.

While hands-free listens, Jarvis is also **a scribe in the room**. It writes down everything it hears, in order and with who said it: you, the people it knows, voices it has numbered but not yet named ("Speaker 3"), and itself. Each day has its own **transcript**. A **meeting** you start by voice gets a transcript of its own, with a title. When you ask, Jarvis writes the **minutes** (the decisions and action items) from a transcript.

Scribe doesn't change how Jarvis answers. The wake word works as it does today, and the exchange goes into the transcript with everything else.

## Goals

1. **A record of what was said.** Everything heard, with the time and the speaker, kept and readable as a transcription sheet: live while it is being said, and by day afterwards.
2. **Every voice is someone.** A voice Jarvis doesn't know becomes a numbered speaker ("Speaker 3") and is recognised from then on, on any day. You name them when you like, and every transcript then shows the name.
3. **Not one new person for every phrase.** You are mostly around the same people, so Jarvis matches voices against everyone it has met before creating anyone, and two speakers that turn out to be one person can be merged.
4. **Meetings.** "Start a meeting about the budget" … "end the meeting": a titled transcript, and minutes on request.
5. **Ask about it.** "What did Zoe say about the deadline yesterday?" The model searches and reads transcripts.

## Decided

| Topic                        | Decision                                                                                                                                                                                                                                                                                                                        |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**                     | **Scribe** is the feature (what Jarvis does). What it writes is a **transcript**; a **meeting** is a titled one; the **minutes** are the model's write-up of one. Domain: `transcript`.                                                                                                                                         |
| **When it runs**             | **Always, while hands-free listens.** It isn't a separate mode to turn on. "Off the record" pauses it until "back on the record" or the next day, so forgetting can't lose more than a day.                                                                                                                                     |
| **How the stream is split**  | **One transcript a day** (local midnight). A **meeting** is its own transcript, started and ended by voice or on the screen, with a title. **During a meeting Jarvis doesn't answer**, even to its name; after it, Jarvis is back to normal.                                                                                    |
| **Unknown voices**           | **Every voice becomes a person**, numbered ("Speaker 1", "Speaker 2", never reused), under AI → People, matched on every day. Naming one changes the name everywhere, because transcripts keep the person's id.                                                                                                                 |
| **Storage**                  | Transcript lines go in **a JSON-lines file per transcript**, appended and never rewritten. The list of transcripts is a small file of its own, `transcripts/index.json`, written a few seconds after a line (decided 2026-12-01: not the database, which was then rewritten whole each time; the ledger takes them at step 4). ([Storage](#storage)) |
| **Undo**                     | Nothing is deleted. Every change (a line given to another speaker, a merge, a rename, a deleted transcript) is kept with who made it and when, and can be undone.                                                                                                                                                               |
| **Not in the first version** | Clean-up of old transcripts, export to a file, transcribing again with a better model ([Later](#later)).                                                                                                                                                                                                                        |

## Speakers: every voice is a person

This replaces "a voice matching nobody" in hands-free. Today, a voice Jarvis doesn't know is `other` until you name it. With Scribe, it becomes a **person without a name**, shown as **Speaker N**.

- **A phrase is matched first.** Against you, Jarvis's own voice, and every person, named or not (`PersonModel.identify`, as today). A match above the threshold (`listen.speakerThreshold`, 0.43) is that person, and their library keeps learning from it (the current rule: 0.55 and 2 s of speech, up to 40 clips).
- **A new speaker only when the voice is clearly new.** A phrase with **at least 2 s of speech** that is **below the threshold less a margin (0.1)** for everyone becomes a new person, "Speaker N", with that phrase as their first clip. N comes from a counter that never goes back, so "Speaker 3" always means the same person, even after it is deleted.
- **In between, no new person.** A short phrase (under 2 s), or one close to someone but not close enough, is put down as **not sure**: the line shows the best guess with a "?" (or just "?"), and nobody is created or taught from it. This band is what stops one person being split into several on a cold day or a new microphone. Those lines can still be given to someone later ([Find matches](#find-matches)).
- **Only after you have trained your voice.** Until then every voice counts as yours (as today), so nobody is created.
- **Not off the record.** While Scribe is paused, nobody is created or taught.
- **Jarvis's own voice** is never a speaker. Its lines are what it said (the text of each sentence, as the browser reports it), not the echo the microphone heard back.

### Naming, merging, ignoring

- **Naming** is renaming. On AI → People, or by voice: "that was Zoe" (`people__name`) now names **the speaker of the latest phrase** that isn't you, instead of making a new person from unknown phrases. Every transcript shows "Zoe" from then on, because the lines keep her id, not a name.
- **A name already taken means it's the same person.** Naming Speaker 7 "Zoe" when Zoe exists asks to **merge** them (on the screen; by voice the model is told and asks you). This will happen: the same person sounds different on a phone, with a cold, or across the room.
- **Merging** marks one person as merged into the other (`mergedInto`, followed if that one is merged too). Their clips count for the person they were merged into, and their transcript lines show that person, so no file is rewritten. **Undo** (Unmerge) clears `mergedInto` and both come back as they were. A person's score is the best of their own clips' and each merged person's, each the mean of its three closest (v1's rule), so a merged voice with one clip isn't watered down by the other's.
- **Merging into you** is on the screen only, never by voice, because your clips decide who gives commands.
- **Ignoring a voice** (the TV, the radio, a delivery person you'll never see again): **Ignore** keeps the person, so the voice is still recognised and not created again, but hides them from the People list. Their lines are greyed in transcripts and left out of what the model is given as `heard`. Delete, as today, stops the voice being matched at all, so it would be created again next time. Ignore is what you'll usually want.

### Find matches

On a person (AI → People, a named one or a speaker), **Find matches** looks through the transcripts' lines of the **last 30 days** that have a recording and aren't the person's already: lines that were "?" and lines given to other people. Yours and Jarvis's are left out (a line wrongly yours is changed on Transcripts). It lists those whose voice matches the person at the threshold (`listen.speakerThreshold`) or closer, grouped by whom they belong to now ("Not sure who" first), best first, each one playable, with its day (or meeting), time and score. You tick the ones to give to the person (**Tick all** per group) and press **Give N lines to Zoe**. When most of another speaker's lines match (60%, and at least 3), it says they are perhaps the same person and offers **Merge Speaker 7 into Zoe** instead. At most the newest 3000 lines are looked at in one go (it says so).

- It runs on demand, never by itself, so a wrong match is something you saw and approved.
- It needs **each phrase's voiceprint**. From now on, it is kept beside the phrase's recording when the phrase is heard (`<data>/system/media/dictations/<id>.f32`, 2 KB). Recordings from before then get theirs computed the first time Find matches runs (about 130 ms each), and kept.
- Assigning a line is a change in the transcript, so it can be undone ([Storage](#storage)). It doesn't add a clip: the library only learns from phrases heard live (the rule above), so one search can't skew a voice.

### AI → People

- **People**: you, the people you have named, and then **Speakers** (unnamed, the most recently heard first). Each one shows when they were last heard (in the last three days) and how many clips they have, a ▶ for their first clip, and **Name** (or Rename), **Merge into…**, **Ignore** and **Delete**; named people also have who may ask. **Find matches** opens under them ([above](#find-matches)).
- **Ignored** and **Deleted**: two collapsed sections, each with **Restore**.
- **Heard, not sure who**: the old "recently heard, not known" list stays, for the phrases now marked "?" (too short, or in the band): tick one person's phrases, give a name (someone known, or a new one), and they become that person's clips. Find matches is the same from the other side: from a person, the phrases that are theirs.
- Each person's history shows created, renamed, merged, unmerged, ignored, assigned lines, deleted and restored, with who did it (`user` or `jarvis`).

## Transcripts

### Using it

- **It's on whenever hands-free is.** The hands-free ear shows a small dot while it is writing (the warning colour when off the record), and says so in its tooltip. "**Off the record**" / "stop taking notes" pauses it: nothing is written, recorded or learned until "**back on the record**" / "take notes" (phrases in `listen.phrases`, as the others are). It stays paused, across restarts too, until you turn it back on **or the day ends** (local midnight): the next day starts on the record, so forgetting to turn it back on loses at most the rest of a day. The dot shows it is paused. The phrases are matched in code, from your voice only, with or without the name, in a conversation or not; Jarvis says "Okay.". Off the record, a phrase is still acted on (a request still goes to Jarvis), but nothing of it is written, kept as a recording, learned from or made a speaker. "Off the record" itself is the last line written, and an **Off the record** / **Back on the record** mark shows where. **Off the record** / **Back on the record** on the Transcripts screen do the same.
- **Each day** has a transcript from its first phrase, ending at local midnight.
- **A meeting**: "Jarvis, start a meeting about the budget" opens a transcript titled "Budget". Everything heard goes there, not to the day's, until "Jarvis, end the meeting", **End the meeting** on the screen, or 30 minutes with no speech (it then ends as of its last line; looked for every minute, and at start). One meeting at a time. The day's transcript shows a marker where it happened ("Meeting: Budget, 10:02 to 11:15"), linking to it. A meeting keeps going past midnight.
- **During a meeting, Jarvis doesn't answer**, even when someone says its name, so it never talks over the meeting by mistake. "Jarvis, …" is written down as a line like any other and nothing is sent to the model. Only these still work, matched in code without the model (new lists in `listen.phrases`, as the others are):
    - **Ending the meeting**: `meetingEnd` ("[Jarvis] end the meeting", "the meeting is over", "that's it for this meeting"), from your voice. Jarvis says "Meeting ended." and is back to normal.
    - **Off the record** and **back on the record**.
    - **The controls** (stop, go on, say that again), in case something was already being said when the meeting started.
    - **A tap on the bubble**: that one is deliberate, so the next phrase goes to Jarvis as today and it answers. This is the way to ask something mid-meeting without ending it.
      Starting a meeting ends the conversation going on; once the meeting ends, hands-free is as it was (its mode, follow-ups or name only). Each phrase's session asks the transcripts whether a meeting is going on, so a meeting started on the screen or by the model applies at once, in every session. Letting Jarvis answer in a particular meeting is [Later](#later).
- **Starting a meeting** is a request to Jarvis ("Jarvis, start a meeting about the budget"; the model calls `transcript__meeting_start` with the title it heard), or **Start a meeting** on the screen. Jarvis answers "Meeting started: Budget." and goes quiet.
- **Minutes**: "Jarvis, write up the minutes" (after a meeting, or for a day; during one, with a tap on the bubble). The model reads the transcript (`transcript__read`) and writes a summary, the decisions and the action items, saves them (`transcript__minutes`, the latest meeting's by default), answers with them, and offers to add the action items as to-dos. They are shown at the top of the transcript (Markdown); minutes written again replace them, and the ones replaced stay in its history. A meeting ended without minutes says to ask for them.
- **Requests and replies are lines too**: your "Jarvis, …" and its answer, in the order they were said, so the sheet reads as what happened in the room. Jarvis's lines are the sentences it says of a message (a reply, said again, or its "Yes?" and waiting lines), as the browser tells hands-free (`saying` with `reply`); a text read aloud isn't written. Two screens saying one sentence write it once. Its own voice heard back, and words taken for its echo, aren't lines.

### The Transcripts screen

**Assistant → Transcripts**, after Conversations.

- **A list on the left** (above, on a phone): by day ("Today", then the date, or its title), newest first, each with its number of lines and who spoke. A search box finds the transcripts with those words. Deleted ones are folded at the bottom, with **Restore**. A day's meetings are under it, indented ("Meeting: Budget, 10:02 to 11:15", the icon red while it goes on). While a meeting goes on, it is what opens by default.
- **The sheet**: one row per line: **time**, **speaker** (the name, "Speaker 3", "You", "Jarvis"; a person in a colour of their own; "?" when not sure, "Zoe?" or "You?" for a guess), **words**. Consecutive lines from one speaker are grouped: the speaker is shown on the first. Lines of an ignored voice are greyed. **Live**: the open transcript adds lines as they are said, and follows them while you are at its end (scrolled up, it stays, with **Go to the latest**). When the newest is open, a new day's transcript opens by itself.
- **A line**: ▶ plays its recording. The speaker (or the ✎ on a grouped line) opens **Who said this?**: you, anyone shown on People, or "Not sure"; the change is a row in the file, undone by choosing again, and the line shows ✎. A numbered speaker has **Name Speaker 3** there (a name taken says to merge on People). The tooltip has the voice match.
- **The header**: ✎ gives the transcript a title, 🗑 deletes it (restorable). Under it: whether Jarvis is writing, **Off the record** / **Back on the record**, and **Start a meeting** (it asks the title) or, while one goes on, its name and **End the meeting**. In a day's sheet, a meeting is a line of its own where it started, which opens it. (Copy: select the text.)
- **The hands-free ear's dot** is bigger and red during a meeting, and its tooltip names the meeting and how to ask or end it.

### Tools for the model

| Tool                                              | What it does                                                                                                                                                                             | Changes data |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `transcript__search { words, from, to, person }`  | Lines with all the words (days `from` to `to`, a person by name or "owner"), newest first, up to 30, each with the line before and after, under its transcript's day, number and people. | No           |
| `transcript__read { day, transcript, from, to }`  | A day's transcript (today's by default) or one by number, between two times (`HH:MM`); the last 300 lines of what is asked, saying how many earlier ones were left out.                  | No           |
| `transcript__meeting_start { title }`             | Starts a meeting (one at a time: says so when one is going on). The model answers only "Meeting started: …".                                                                             | Yes          |
| `transcript__meeting_end`                         | Ends it (from a tap mid-meeting; by voice it's `meetingEnd`, matched in code).                                                                                                           | Yes          |
| `transcript__minutes { text, transcript }`        | Saves the minutes the model wrote (Markdown), the latest meeting's by default.                                                                                                           | Yes          |
| `people__name`, `people__merge`, `people__ignore` | Name the latest speaker, merge two, ignore one.                                                                                                                                          | Yes          |

A person you let in asks read-only, as today, so they get only the first two. **Every agent has the Transcript tools**, as it has Memory's and People's ([Tools](tools.md)). A line reads `[14:32] Zoe: …`, "The owner", "Jarvis", "Someone (not sure who)", and "(a guess)" after a name not sure.

### Storage

The transcripts **aren't in the database yet**: a busy day is thousands of lines, a record each; they move into [Ledger DB](ledger-db.md) at step 4. Nor in `FileCollection` (one JSON file per record, rewritten whole), which is fine for a conversation but not for a file that gets a line every few seconds all day.

- **One JSON-lines file per transcript**: `<data>/system/data/transcripts/<id>.jsonl` (`transcriptDir`), **appended only**, never rewritten. Each row (`TranscriptRowSchema`, `types/transcript.ts`) is one of:
    - a **line**: `{ "type": "line", "line": <n>, "at", "speaker": { "who": "owner" | "person" | "jarvis" | "other", "person", "score", "sure" }, "text", "recording", "use": "request" | "command" | "context" | "reply" }`;
    - a **mark**: `{ "type": "mark", "at", "mark": "off" | "on" }`;
    - a **speaker change**: `{ "type": "speaker", "at", "line", "from", "to", "by" }`;
    - in a day's, a **meeting** started there: `{ "type": "meeting", "at", "meeting": <its transcript's id> }`.
      Reading a transcript replays its rows. So a change is an appended row that knows what it replaced, and undoing it is another row. Nothing is lost.
- **The list is a file of its own**, `<data>/system/data/transcripts/index.json` (`db.assistant.transcript`, through a `JsonFile`: checked, written to a temporary file and renamed, mode `600`; a damaged one stops the server and is left as it is): id, kind (`day` or `meeting`), date, title, start and end, line count, the people in it (ids), whether a meeting is going on (`open`), its minutes (`minutes`: text, when, by whom), `deletedAt`, and its history (created, renamed, deleted, restored, ended, minutes, with the minutes each replaced). It is held in memory. A new transcript, a title, a deletion are written at once; a line's count, end and people **10 seconds later**, one write for all the lines said meanwhile, and when the server stops. The database isn't written when someone speaks. A crash loses no line (they are in the line files): at start, the transcripts of the last two days have their line count checked against their files. Off the record is in the database (the `scribe` setting, `offUntil`: the next local midnight, or null): it changes rarely.
- **`JsonlFile`** (`db/jsonl-file.ts`) holds the file rules, as `JsonFile` does: rows checked by the schema before they are written, appends queued, mode `600`. A damaged row (half written by a crash) is skipped when read and left as it is; the next row written starts on a line of its own. The queries go through `Database` (`db.assistant.transcript.append(id, row)`, `.rows(id)`). This is the seam for moving them into [Ledger DB](ledger-db.md).
- **Speakers are resolved when read**: lines keep the person's id, and the name (or "Speaker N"), `mergedInto` and ignored are looked up from People. A rename or a merge changes no transcript.
- **The recordings stay where they are** (`<data>/system/media/dictations/`, `listen.keep`). A line links to its recording, and has none when `listen.keep` didn't keep it. The line is kept anyway.
- **The [backups](backup.md)** take `transcripts/` with the rest of the data folder.

## How it works

```mermaid
flowchart LR
    P[phrase, its words and audio] --> I[PersonModel.identify]
    I -->|known| L[line: that person]
    I -->|clearly new, 2 s+| N[new Speaker N] --> L
    I -->|not sure| Q[line: ? with best guess]
    L --> T[TranscriptModel.add]
    Q --> T
    S[Jarvis says a sentence] --> T
    T --> F[(transcripts/id.jsonl)]
    T --> E[event stream: transcript line] --> C[Transcripts screen, live]
```

- **`ListenModel`** gives every phrase it has finished, after `identify` and the rules, to **`TranscriptModel.heard`** (as `ListenScribe`), unless the rules ignored it (an echo). Jarvis's sentences come from the `saying` messages the browser already sends, with `reply: true` for a message's (`TranscriptModel.said`). The rules' `record` action ("off the record") calls `setRecord`. Off the record, the phrase isn't kept, learned from or made a speaker (`isOn`).
- **`TranscriptModel`** (`models/transcript.ts`) decides which transcript a line goes to (the meeting going on, or today's, made with its first line), one line after another so their numbers follow, appends it, updates the list, and sends a `transcript` event on the server's [event stream](notifications.md) (`GET /system/event`, `EventModel`): `{ transcript, item }`, the line or mark added (the open sheet adds it), or `item` null (reload; `transcript` null: the list, or the record). Names come from `PersonModel.whois` (whom a person is now, merges followed) when read.
- **`PersonModel`** gains the new-speaker rule, `mergedInto`, ignore, the counter, Find matches, and each phrase's voiceprint kept.
- **The routes** are on the `authed` router, area `assistant`, domain `transcript`:

| Route                                      | What it does                                      |
| ------------------------------------------ | ------------------------------------------------- |
| `GET /assistant/transcript`                | The list (`from`, `to`, `q`) and the record state |
| `GET /assistant/transcript/:id`            | Its lines and marks, speakers as they are now     |
| `PUT /assistant/transcript/:id`            | Title, deleted/restored                           |
| `PUT /assistant/transcript/:id/line/:line` | The line's speaker (a change row)                 |
| `POST /assistant/transcript/meeting`       | Start a meeting `{ title }`                       |
| `POST /assistant/transcript/meeting/end`   | End it                                            |
| `GET /assistant/transcript/record`         | On the record, or off until when                  |
| `PUT /assistant/transcript/record`         | On or off the record `{ on }`                     |
| `POST /ai/person/:id/merge`                | Merge into `{ into }` (and undo)                  |
| `GET /ai/person/:id/matches`               | Find matches                                      |
| `POST /ai/person/:id/assign`               | Give it lines `{ lines: [{ transcript, line }] }` |

`GET /ai/person/:id/matches` takes `days` (1 to 365, 30 by default); both are on the transcript model (`matches`, `assign`), which asks the person model for each phrase's voiceprint (`printOf`) and its score against the person (`matchScore`). Error keys: `api.transcript.notFound`, `lineNotFound`, `noMeeting`, `meetingOpen`; `api.person.mergeSelf`, `mergeOwner`.

## Order of work

Each step goes through all the layers (types → data → model → routes → API → screen) before the next one starts.

1. ✅ **Speakers.** People without names (numbered), the new-speaker rule and the "not sure" band, each phrase's voiceprint kept, naming as renaming, merge, ignore, the People screen in sections.
2. ✅ **Transcripts.** `JsonlFile`, the day's transcript, lines from every phrase and from Jarvis's sentences, off the record, the Transcripts screen (live), changing a line's speaker, and `transcript__search` / `transcript__read`.
3. ✅ **Meetings.** Start and end (by voice, on screen, 30 minutes without speech), the marker in the day, Jarvis quiet during a meeting (`meetingEnd` and the controls in code, a tap still asks), the minutes.
4. ✅ **Find matches.** Each kept phrase's voiceprint (kept since step 1, made once for older recordings), the lines of the last 30 days scored against the person, grouped, ticked and given to them (speaker changes), and a speaker mostly matching offered as a merge.

## Later

- **Letting Jarvis answer in a meeting**: an option on a meeting ("start a meeting about the budget, you can answer"), and on the screen, for when its name should work as usual. Built only once a quiet meeting turns out not to be enough.
- **Two people talking at once**, and a phrase where the voice changes part way: it goes to whoever is louder for now (hands-free's Later: Sortformer, `changes.ts`).
- **Clean-up** of old transcripts and recordings (keeping meetings and anything marked to keep), and **Opus** for the recordings.
- **Export** of a transcript or the minutes (Markdown, a document).
- **Transcribing a meeting again** with a slower, better model, from its recordings.
- **Correcting a line's words** (the speech-to-text got it wrong).
- **Meetings on the phone**: a call's audio as another source of phrases.
- **A JSON-lines database** for more of Jarvis's data, with `JsonlFile` as its start.

## Open questions

1. **The thresholds for a new speaker** (2 s of speech, the threshold less 0.1) are guesses, accepted as the starting point (2026-12-01). They are tuned once there is real use: too many speakers means widen the band, people merged wrongly means narrow it. The scores shown on each line are there for this.
2. **How many speakers can be matched quickly.** Every phrase is scored against every library (up to 40 clips each). With hundreds of speakers, mostly ignored, this may need each person's clips averaged to one voiceprint first. Measure it once there are speakers.
