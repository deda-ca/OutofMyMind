# Timers, alarms, reminders and tasks

> **Status: built (2026-12-01).** This release: named **timers** ("a 5-minute timer called turn off the oven"), **alarms** ("wake me at 5", "6 pm: pick up the kids"), **reminders** ("every weekday at 8: take your pills") and scheduled **tasks** ("every morning at 7, check the weather and tell me if I need an umbrella"), set up by talking to Jarvis and delivered as [notifications](notifications.md) on Telegram, on every open Jarvis screen and on the paired Android phones (which are sent the next day's timers and alarms ahead: [Set ahead on the phone](#set-ahead-on-the-phone)). Timers and alarms **ring**: on the screen they pop up and beep without a break, and on Telegram they keep coming, until you press ⏹ Stop, or 💤 Snooze (5 minutes, or as set for each one).

A **schedule** is something Jarvis does at a time, once or repeatedly. There are four kinds here, and a fifth, **script** (a saved script run on a schedule, no model; see [Scripts → On a schedule](scripts.md#on-a-schedule), built 2026-12-03), and they differ in two ways: what is sent, and how insistently.

| Kind         | Set as                                    | What is sent                                                    | How                              | Example                                                   |
| ------------ | ----------------------------------------- | --------------------------------------------------------------- | -------------------------------- | --------------------------------------------------------- |
| **timer**    | a duration from now, with a name          | "⏲ Turn off the oven: 5 minutes are up"                         | **rings**                        | "Set a 5-minute timer called turn off the oven"           |
| **alarm**    | a time (once, or repeating)               | "⏰ Pick up the kids"                                           | **rings**                        | "Wake me up at 5 am", "Alarm at 6 pm to pick up the kids" |
| **reminder** | a time or a duration (once, or repeating) | its message, as written                                         | once, or until ✓ Got it if asked | "Remind me at 6 to call Sam"                              |
| **task**     | a time (once, or repeating)               | the model's answer to its instructions, run then with its tools | once, or until ✓ Got it if asked | "Every morning at 7, tell me if I need an umbrella"       |
| **script**   | a time, or every so often                 | nothing, unless it fails (or as its `notifyOn` says)            | once, or until ✓ Got it if asked | "Run site-check every 15 minutes, tell me if it fails"    |

- **Rings** means it doesn't stop until you do: a notification that repeats every minute (`schedule.ring`, default every minute, 15 times), with a **⏹ Stop** button instead of ✓ Got it. On Telegram each repeat makes the phone buzz; on a Jarvis screen (next release) it beeps without a break until stopped.
- **A reminder or task** is said once, unless you ask for it to be repeated until ✓ Got it ("…and make sure I see it").

Almost every schedule is made in a conversation, so the tools take everything a schedule can be; the screen is for seeing what's coming, the timers counting down, and what happened.

```mermaid
flowchart LR
    C[Conversation: schedule__set] --> S[ScheduleModel]
    S -->|timer, alarm: rings| N[NotificationModel]
    S -->|reminder| N
    S -->|task| R[a reply in the task's conversation] --> N
    N --> T[Telegram]
```

## One component, or timers apart?

Timers behave differently enough that it's worth asking whether they are their own module. They are kept in this one, as a kind, because:

- **What they share is the hard part**: one clock that wakes for the next thing due, catching up after Jarvis was off, kept in the database, a notification that rings until stopped, the tools the model uses to set, list and cancel. A separate timer module would repeat all of it.
- **What is theirs is small**: a duration instead of a time, **pause**, **resume** and **add time**, and being shown counting down. Those are a few fields and three operations on the same record (`duration`, `pausedLeft`), and a section of the screen.
- A finished timer and a ringing alarm are the same thing to stop ("stop", ⏹ Stop, the screen's button), so they should be one thing underneath.

The screen shows them apart: **Timers** at the top with their countdowns (shown big on [the timer board](#the-timer-board)), then **Alarms**, then **Reminders and tasks**.

## What v1 did, and what changes

| v1                                                                                                                                                                                                                                                                                                                                                                                                            | v2                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Four kinds (timer, alarm, reminder, task), but every one had a message **and** a prompt, and the kinds differed mostly in how they were shown.                                                                                                                                                                                                                                                                | The same four kinds, each with one clear job: timers and alarms **ring**, reminders send their message, tasks send the model's answer. Timers can be paused, resumed and given more time.                               |
| **Every schedule with a prompt was a model turn** that decided what to say and how to reach the owner (a messaging tool, or the screen), with fallbacks when it reached nobody.                                                                                                                                                                                                                               | **Only a task uses the model**, and only to write the answer; delivering it is `NotificationModel`'s, so it can't be "sent nowhere". A failed task still notifies: "Couldn't run _Weather_: …".                         |
| Alarms rang on the screen; an alarm nobody stopped woke the model to "try another way".                                                                                                                                                                                                                                                                                                                       | Ringing is a notification that repeats every minute until ⏹ Stop (Telegram), and pops up beeping without a break on every open Jarvis screen.                                                                           |
| `schedules.json` in the workspace, editable by hand and watched for changes.                                                                                                                                                                                                                                                                                                                                  | In the database, through `Database`'s queries, like everything else. Changed by talking to Jarvis or on the screen.                                                                                                          |
| A task's run was recorded in the active session.                                                                                                                                                                                                                                                                                                                                                              | A task runs as a **reply in its own conversation** (one per task, made at its first run), so every run is there to read and to answer ("why did you say that?"). Each run starts fresh: earlier runs aren't sent again. |
| Kept from v1: **the model never works out a date.** It passes what was said ("in": "10m"; "time": "7pm", "date": "friday"; "repeat": "weekdays"), and the tool answers with the real time, which the model says back. Repeats keep their wall-clock time across daylight saving. A missed one-off goes off late, marked so; a missed repeat goes off once if within 30 minutes, else waits for its next time. | Same: v1's `when.ts` (parsing, next time, saying it) is ported with its tests.                                                                                                                                          |

## The schedule

```ts
interface Schedule {
    _id: Id;
    createdAt: Date;
    updatedAt: Date;
    kind: 'timer' | 'alarm' | 'reminder' | 'task' | 'script';
    title: string; // the name: "Turn off the oven", "Pick up the kids", "Pills", "Weather"
    /** A reminder's message, sent as it is; an alarm's or a timer's optional line under the title. */
    message: string;
    /** A task's instructions for the model. */
    instructions: string;
    /** The first time, and how it repeats; null: once. A timer never repeats. */
    start: Date;
    repeat: Repeat | null;
    /** The next time it goes off; null: done (a one-off that went off, or a repeat past `until`), or a paused timer. */
    next: Date | null;
    enabled: boolean; // paused when false
    /** A timer's: its length as set (ms), and, while paused, what was left. */
    duration: number | null;
    pausedLeft: number | null;
    /** How a reminder's or task's notification is sent: once, or until ✓ Got it. Timers and alarms always ring. */
    notify: { untilAcknowledged: boolean; every?: number; times?: number };
    /** A task's: the agent it runs as (default: the default agent), whether it may change things, and its conversation. */
    agent: Id | null;
    allowChanges: boolean;
    conversationId: Id | null;
    /** A script schedule's (docs/scripts.md): the script's name ('' otherwise), its arguments, when to tell you, its failures in a row (five pause it). */
    script: string;
    args: string[];
    notifyOn: 'failure' | 'output' | 'always' | 'never';
    failures: number;
    /** Where it was made: the conversation, for "where did this come from?". */
    source: { kind: 'conversation' | 'screen'; id?: Id };
    /** The last time it went off: when, what happened, and the notification sent (ringing, while it rings). */
    /** quiet: a task with nothing to tell. */
    last: { at: Date; result: 'sent' | 'late' | 'skipped' | 'failed' | 'quiet'; note?: string; notificationId?: Id; runId?: Id } | null; // runId: a script's run
}

interface Repeat {
    every: 'minute' | 'hour' | 'day' | 'week' | 'month' | 'year';
    interval?: number; // every n units (default 1)
    days?: Weekday[]; // day or week: only these days
    until?: Date; // none after this
}
```

- **A timer** is set with a duration: `start` is now, `next` is now + `duration`. **Pause** keeps `pausedLeft` and clears `next`; **resume** sets `next` to now + `pausedLeft`; **add time** moves `next` (or `pausedLeft`) on. When it ends it rings, and is done.
- **A one-off** (timer, or alarm, reminder, task without a repeat) is done once it went off and has been stopped: kept a day (to show), then removed.
- **A repeat whose last notification is still waiting** when it goes off again: the old one is stopped (`cancelled`), so only one rings at a time for a schedule.
- **Paused** (`enabled: false`): it doesn't go off. Resumed, it goes on from now, not from everything it missed.
- **Size**: at most 200 schedules.

## Ringing

A timer or alarm going off sends a notification with `{ ring: true }`: it repeats every `schedule.ring.every` (default 1 minute; the notifications' own minimum), `schedule.ring.times` times (default 15), and its button is **⏹ Stop** rather than ✓ Got it. Stopping it is acknowledging it, by any of the ways a notification is acknowledged: the button, the Notifications screen, or telling Jarvis ("stop", "I'm up"). This adds one field to a notification (`ring`), which the Telegram channel reads for the button's words, and the screen channel will read to beep.

## Set ahead on the phone

The paired Android phones are sent the **timers and alarms due in the next 24 hours** (`ScheduleModel.upcoming`), so each rings from the phone's own exact alarm even without a connection ([Notifications → Android phones](notifications.md#android-phones), [Jarvis for Android](android.md#notifications)):

- **What is in it**: every timer and alarm running (not paused), each run of a repeat that falls in the day (at most 50 in all), and one snoozed at the end of its snooze. Reminders and tasks aren't: they don't ring.
- **When it is sent**: to a phone as it connects, and again whenever the schedules change (set, changed, paused, resumed, deleted, gone off) or a ringing one is snoozed, stopped or cancelled; each phone only when its list is different from the last it was sent.
- **A run is named by its schedule and when it was due**: `s:<schedule>:<due, epoch ms>`. The notification it sends keeps that time (`source.due`), and its `notify` to the phone carries the same id, so the phone doesn't ring it twice. A one-off missed while Jarvis was off goes off late under its original time, so its id still matches.
- **Stopped on the phone first**: if the phone's ⏹ Stop for a run comes before the run goes off here, the run's notification is kept as acknowledged on the phone and sent nowhere (its `last` is `sent`, the notification `acknowledged` via `android`).

## When it goes off

One timer in the model, set for the soonest `next` (at most a minute's sleep, so a clock change or a sleeping machine doesn't hold it up).

**A timer or alarm**: `NotificationModel.send({ title: '⏲ Turn off the oven', text: '5 minutes are up.', ring: true }, { kind: 'schedule', id, due })` (`due`: when this run was due, which names it for the phones).

**A reminder**: `NotificationModel.send({ title, text: message, …notify }, { kind: 'schedule', id })`.

**A task**:

1. A reply in the task's conversation (made at the first run, titled "⏰ Weather", agent as set), as if the user had sent: `(Scheduled task "Weather", every day at 07:00.) Check the weather; tell me if I need an umbrella.` The message's opening line says it is from the schedule, that nobody is watching, and to answer only "nothing" when there is nothing to tell.
2. The reply is **fresh**: the model gets the system prompt and this message, not the conversation's earlier runs, so a daily task doesn't grow its context every day.
3. **Unattended**: its tools are the agent's **read** tools (and external ones that only read: the weather), unless the task was made with `allowChanges` (the user asked for it to change things). It can't send notifications itself: its answer is the notification.
4. **The answer is the notification**: its text, titled with the task's title. An empty answer, or one that says there's nothing to tell, sends nothing ("Tell me _if_ I need an umbrella").
5. **At most 2 minutes**; a model that fails or takes longer sends "Couldn't run _Weather_: the model didn't answer.", so a task is never lost silently.
6. Tasks run one at a time; nothing else waits for them.

**Missed while Jarvis was off** (v1's rule): a one-off goes off when Jarvis starts, its notification saying "(late: due at 06:45)"; a repeat goes off once if it was due in the last 30 minutes, else it's recorded as `skipped` and waits for its next time. A timer that ran out while Jarvis was off rings when it starts, saying so.

## The tools

A built-in provider, **⏰ Schedule** (`schedule`):

| Tool               | Effect      | Arguments                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Does                                                                                                                                                                    |
| ------------------ | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schedule__set`    | write       | `kind`; `title`; `message?`; `instructions` (a task); when: `in` ("10m": a timer's length) or `time` ("5am") with `date?` ("friday", "2026-12-24"); repeats: `repeat?` ("daily", "weekdays", "weekly", "monthly"…), `days?` (["mon","thu"]), `every?` ("2h"), `until?`; a reminder's or task's `untilAcknowledged?`, `notifyEvery?`, `notifyTimes?`; a task's `allowChanges?`; a script's `script`, `args?`, `notifyOn?` (`title` defaults to the script's name) | Makes it; answers with the real time ("Set: alarm _Pick up the kids_ today at 18:00 (in 2 h 10 min); it rings until you press Stop. Id 12.") for the model to say back. |
| `schedule__list`   | read        | `kind?`; `all?` (with paused and done)                                                                                                                                                                                                                                                                                                                                                                                                                           | What's coming, soonest first: id, kind, title, next time (a timer: what's left), repeat, paused.                                                                        |
| `schedule__change` | write       | `id` or `title`; any of `set`'s fields; `enabled?`; a timer's `pause?`, `resume?`, `add?` ("2m")                                                                                                                                                                                                                                                                                                                                                                 | Changes it ("move the alarm to 5:30", "pause the oven timer", "add 2 minutes"); answers with the new time.                                                              |
| `schedule__cancel` | destructive | `id` or `title`; `onlyNext?`                                                                                                                                                                                                                                                                                                                                                                                                                                     | Deletes it, or skips only its next time ("no alarm tomorrow").                                                                                                          |

- **A script schedule** is refused unless the script exists, has no problems and every rule it needs ([Scripts](scripts.md#on-a-schedule)). Its run doesn't hold up the clock or wait in the task queue; still running when due again, that time is `skipped`.
- **Stopping what rings** is `notify__acknowledge`: "stop" stops everything ringing. **Snoozing** is `notify__snooze` ("snooze", "ten more minutes").
- Found by id, or by title (exact, then partial: "cancel the oven one"); several matches are listed back for the model to ask which.
- Times are said back in the server's time zone, the way people say them: "18:42 today", "tomorrow at 05:00", "Friday 4 December at 17:00".
- The provider's instructions tell the model: never work out a date, pass what the user said; confirm with the time the tool gives; "set a timer" is a timer, "wake me", "alarm" an alarm, "remind me" a reminder, and a task only when something must be looked up or decided at the time.

## The Schedules screen

**Assistant → Schedules** (area `assistant`, domain `schedule`). For seeing what's coming and what happened; schedules are made by talking to Jarvis.

```
┌──────────────────────────────────────────────────────────────────────────┐
│ ⏰ Schedules                                                             │
│ Timers                                                                   │
│  ⏲ Turn off the oven     03:42 left  (of 5:00)        [⏸][+1m][🗑]       │
│  ⏲ Tea                   paused, 1:10 left              [▶][+1m][🗑]       │
│ Alarms                                                                   │
│  ⏰ Wake up              tomorrow at 05:00 · weekdays      [⏸][▶ now][🗑] │
│  ⏰ Pick up the kids     today at 18:00                    [⏸][▶ now][🗑] │
│ Reminders and tasks                                                      │
│  🔔 Pills               tomorrow at 08:00 · weekdays · until Got it   …  │
│  🤖 Weather             tomorrow at 07:00 · daily · last: sent        …  │
└──────────────────────────────────────────────────────────────────────────┘
```

- Timers count down live, from `next` (no polling needed for that; the list itself reloads every 10 seconds).
- A row opens its details: the message or instructions, how it's sent, where it was made (a link to the conversation), a task's conversation (its runs), the last result.
- **Pause / Resume**, **Run now** (goes off now, as if due; its next time doesn't move), **Delete**; a timer's **+1 min**.
- **A script schedule** shows under Reminders and tasks with the script icon (📜): its details say the script and its arguments, when it tells you, its failures in a row, and link to Assistant → Scripts.
- **Timer board** (in the title bar) opens the timer board.

### The timer board

`/assistant/schedule/timers` (`TimerBoardPage.vue`): the timers counting down, as big as the screen allows, for a screen left open (a kitchen tablet). It is the whole window, with no side menu: a route of its own beside the app's layout, signed in like the rest.

```
┌───────────────────────────────────────────────────────────┐
│ ← Schedules                                    18:42   ⛶ │
│ ┌──────────────────────────┐ ┌──────────────────────────┐ │
│ │      Turn off the oven   │ │           Tea            │ │
│ │         03:42            │ │          1:10            │ │
│ │        of 5:00           │ │         Paused           │ │
│ │  ▓▓▓▓▓▓▓▓░░░░░░░░░░░░░   │ │  ▓▓▓▓▓▓▓▓▓▓▓▓▓▓░░░░░░░   │ │
│ │    [⏸] [+1 min] [🗑]     │ │    [▶] [+1 min] [🗑]     │ │
│ └──────────────────────────┘ └──────────────────────────┘ │
└───────────────────────────────────────────────────────────┘
```

- **What it shows**: running and paused timers, soonest first, and one that has run out while it rings or is snoozed (at 0:00, marked so). No timers: the time of day, big. Alarms and reminders aren't on it, but they ring and pop up here as on any Jarvis screen: the page runs the alerts and `AlertStack` itself (`startAlerts` is counted, so the stream stays open going between the board and the app).
- **Size**: one timer fills the screen; more are laid out in the columns that make each card biggest for the window (`boardColumns` in `common/schedule.ts`: two side by side on a wide screen, one above the other on a tall one). The text is sized from its card (CSS container units).
- **Kept awake**: it holds a screen wake lock (`navigator.wakeLock`, on HTTPS), asked again when the tab comes back; **⛶** puts the page full screen, where the browser allows it.
- Each timer has **Pause / Resume**, **+1 min** and **Delete**, big enough to touch; a ringing or snoozed one only **Delete** (⏹ Stop is on its pop-up). It reloads when the event stream says the schedules or notifications changed, and every 10 seconds.

## Code

| Piece                                                       | Where                                                                                                                           |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Types                                                       | `apps/server/src/types/schedule.ts`: `ScheduleSchema`, `RepeatSchema`, `ScheduleSetSchema`, `ScheduleChangeSchema`              |
| When: parsing what was said, the next time, saying it       | `apps/shared/src/when.ts`: v1's `when.ts`, ported (pure functions, the clock passed in); modules: `@jarvis/module`              |
| The rules: the clock, going off, missed runs, pause, timers | `apps/server/src/models/schedule.ts`: `ScheduleModel`                                                                           |
| Ringing                                                     | `ring` on a notification (`types/notification.ts`); the Telegram channel's ⏹ Stop                                               |
| A task's run                                                | `ConversationModel.runTask(conversationId, text, { fresh, tools })`: a reply with no stream, made with the conversation's agent |
| The tools                                                   | `apps/server/src/tools/schedule.ts`                                                                                             |
| Data                                                        | `db.assistant.schedule.*` in `Database`                                                                                           |
| Settings                                                    | `schedule.ring.every`, `.times` in the config file                                                                              |
| Log module                                                  | `'Schedule'` in `LOG_MODULES`                                                                                                   |
| API client, screen                                          | `api.schedule.*`; `apps/client/src/pages/assistant/SchedulePage.vue`                                                            |
| Timer board                                                 | `apps/client/src/pages/assistant/TimerBoardPage.vue`; `boardTimers`, `boardColumns` in `pages/assistant/common/schedule.ts`     |

### Routes (area `assistant`, domain `schedule`, on the `authed` router)

| Route                                     | Body                                     | Answer                                                                   |
| ----------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------ |
| `GET /api/v1/assistant/schedule`          |                                          | `{ schedules }`: soonest first, paused and done last.                    |
| `PUT /api/v1/assistant/schedule/:id`      | any of `{ enabled, pause, resume, add }` | `{ success }`. `404 api.schedule.notFound`; `400 api.schedule.notTimer`. |
| `POST /api/v1/assistant/schedule/:id/run` |                                          | `{ success }`: goes off now.                                             |
| `DELETE /api/v1/assistant/schedule/:id`   |                                          | `{ success }`.                                                           |

Making and changing schedules is the tools'; the API has what the screen needs.

## Building it

1. **`when.ts`**, ported with v1's tests: durations, times, dates, repeats, the next time across daylight saving, saying it.
2. **Ringing** on notifications: `ring`, the ⏹ Stop button, `schedule.ring` defaults.
3. **Types, data, `ScheduleModel`** with a fake notifier and a fake clock: timers (pause, resume, add), alarms, reminders, one-offs and repeats, pause and resume, missed runs (late, skipped), the waiting notification stopped by the next, the cap.
4. **Tasks**: `ConversationModel.runTask` (fresh, read tools only, a time limit), the answer as the notification, nothing to tell, a failure that still notifies.
5. **The tools**, then the routes, error keys, API client and the screen.
6. With the real bot: "set a 2-minute timer called tea", "alarm in 3 minutes to pick up the kids" (rings until ⏹ Stop), "remind me tomorrow at 9 to call Sam", "every day at 7, check the weather and tell me if I need an umbrella" (with Run now).

## Decided

- **Four kinds in one module**: timers and alarms ring; reminders and tasks are said once unless asked otherwise. Timers are a kind, not a module of their own ([above](#one-component-or-timers-apart)).
- **A task's runs** go in one conversation per task, each run fresh.
- **Telegram and the Jarvis screen**, sent on together. The screen pops up and beeps; Telegram buzzes the phone each minute.
- **Snooze** now: 5 minutes by default, set per schedule.

## Snooze

Every timer and alarm, and a reminder or task sent until ✓ Got it, has a **💤 Snooze** button next to ⏹ Stop (or ✓ Got it). Snoozing stops it now and sends it again after the snooze, as a new round of rings counted from 1. The length is the schedule's own (`snooze` in `schedule__set`: "snooze for 10 minutes"), else `schedule.snooze` in the config file (5 minutes). Telling Jarvis "snooze" or "ten more minutes" is `notify__snooze`. On the Notifications screen, **Snooze** does the same. Snoozing a notification is a notification's own feature ([Notifications](notifications.md#the-notification)), so a screen channel will offer it too.

## Later

- **Routes**: "the screen if I'm at one, else my phone" ([Notifications → Later](notifications.md#later)), for a timer board left open.
- **Time zones**: a schedule in another zone ("9am Paris time"); this release uses the server's.
- **The calendar**: schedules from calendar events ("remind me 30 minutes before each meeting").
- **Conditions**: a task that notifies only when something changed since its last run, by keeping a note between runs.
