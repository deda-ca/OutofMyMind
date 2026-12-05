# Scripts and commands

> **Status: built (2026-12-03).** Steps 1 to 10 of the [Order of work](#order-of-work) are built and tested: the sandbox, the classifier, the header, `ScriptModel`, the undo snapshot, the tool contract's additions, the 📜 Scripts tools, script schedules, the routes and the API client, and the screens (Assistant → Scripts, a file that isn't text on Workspace, the 📜 row on Schedules). Step 11 was run against the real sandbox in a test server (not yet by talking to a model on the owner's machine). The owner's decisions and what the build settled are under [Decided](#decided); both open questions are settled there.

Jarvis **does things on the computer by scripting**: "extract the audio from this video", "convert these to PDF", "how big is that folder", "every 15 minutes, check whether the site is up". One runner, two ways in:

- **Scripts**: TypeScript or JavaScript files in the workspace's `scripts/`, with a description and arguments, kept, run again and run on a schedule.
- **Commands**: a shell line (or a few), not saved, for a one-off: `ffmpeg -i …`, `du -sh sandbox/photos`.

Both run in the **same sandbox**, with the same limits, Stop, run records, approvals and screen. Whatever runs sees **one folder of yours, `workspace/sandbox/`**, where you drop things for Jarvis and find what it made, and nothing else of yours: not the rest of the workspace, not your home folder, never the data folder. It can start the programs installed on the machine (ffmpeg, git, curl, python) and reach the network **once you have allowed it**; "Always" is an answer, so you are asked once.

```
"Extract the audio from this"  (talk.mp4 open in sandbox/)  →  scripts__run extract-audio  →  first time: "Always allow ffmpeg?"  →  sandbox/videos/talk.mp3
"How big is the photos folder?"                              →  scripts__command "du -sh sandbox/photos"                      →  "2.4G  sandbox/photos"
"Check the site every 15 minutes and tell me if it's down"   →  scripts__save site-check  +  schedule__set { kind: 'script' } →  a notification when it fails
```

Everything is set up by talking to Jarvis. **Assistant → Scripts** is for seeing what there is, testing a script, reading what each run did, Stop, Undo, and the approvals you gave (listed, and taken back with one click).

## Where it fits

| Piece              | What it is                                                                                                   | Built on                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| The sandbox folder | `workspace/sandbox/`: the one folder of yours that scripts and commands read and write                       | The workspace ([Workspace](workspace.md)), shown on Assistant → Workspace like any folder     |
| The scripts        | `workspace/scripts/<name>.ts` or `.js`, a comment at the top saying what it does and what it needs           | The workspace, editable on Assistant → Workspace                                              |
| The sandbox        | bubblewrap (filesystem, network, processes) for everything; Node's permission model on top for scripts       | v1's `plugins/scripts/runner.ts`, ported and widened                                          |
| The approvals      | Rules: "Always allow ffmpeg", "site-check may use the network"; listed and revocable                         | The database, through `Database`, out of reach of any script or file edit                     |
| The runs           | A record per run: what ran, who started it, the exit, the output, the files it changed, and how to undo them | The database (the record), a log file per run, and hard links kept for undo                   |
| The tools          | 📜 Scripts (`scripts`): `list`, `read`, `save`, `run`, `command`, `runs`, `stop`, `undo`, `delete`           | A built-in provider ([Tools](tools.md#built-in-tools))                                        |
| On a schedule      | A fifth schedule kind, `script`, beside timer, alarm, reminder and task: saved, approved scripts only        | The one clock in `ScheduleModel` ([Schedules](schedules.md)); no second scheduler             |
| Telling you        | Failures (and output, when asked), and a long run's end, as notifications                                    | `NotificationModel` ([Notifications](notifications.md)): Telegram and the open Jarvis screens |

## What v1 did, and what changes

v1's scripts were the **scripts plugin** (`plugins/scripts/`, an MCP server): the model wrote small programs for exact answers and ran them in a sandbox with no network and no programs, reading the workspace and writing only `scripts/out/`. There were no commands, schedules, run records or screen. Background work was meant to be **services** (v1's `docs/services.md`), a larger design that was never used.

| v1                                                                                                                                                                                                    | v2                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| An MCP plugin, a Node process of its own.                                                                                                                                                             | A **built-in provider and model** in the server ([Built in, not a plugin](#built-in-not-a-plugin)). Each run is still its own process, in the sandbox.                               |
| `run_script` (code or a saved name) and `list_scripts`.                                                                                                                                               | A tool per job; **commands** beside scripts (`scripts__command`), on the same runner.                                                                                                |
| Read the whole workspace; wrote only `scripts/out/`.                                                                                                                                                  | **Reads and writes one folder, `workspace/sandbox/`**, and sees nothing else of yours. Your notes (which may hold secrets) aren't in it.                                             |
| Never network, never programs.                                                                                                                                                                        | **Network and the machine's programs, once you allow them**, by rules you give once ("Always allow ffmpeg") and see on the screen.                                                   |
| bubblewrap and Node's permission model.                                                                                                                                                               | **The same two layers for scripts**; bubblewrap alone around a command's shell (Node's permissions can't hold a shell). No sandbox, no run.                                          |
| 30 s, 256 MB, 5,000 characters of output.                                                                                                                                                             | 60 s by default, up to an hour; 512 MB; 8,000 characters to the model, the whole output (to 1 MB) kept. A run that takes longer than 30 s goes on in the background and notifies.    |
| No record of runs; no undo.                                                                                                                                                                           | **A record per run** (who, what, exit, output, files changed), and **Undo** for what a run deleted or replaced in `sandbox/` ([Undo](#undo-and-history)).                            |
| No schedules.                                                                                                                                                                                         | **The schedule runs the script**: a `script` schedule kind on the existing clock. Never a loose command.                                                                             |
| Nothing about untrusted input.                                                                                                                                                                        | After a reply has read from outside, scripts can't be saved or deleted, and every run that can change or send anything asks, with no "Always" ([Untrusted input](#untrusted-input)). |
| Kept from v1: TypeScript run as is, ES modules, killing the whole process group, errors without Node's internal frames, the list of files written, checking the sandbox at start with a plain reason. | Ported with v1's tests (`plugins/test/scripts.test.ts`), which run only where bubblewrap works.                                                                                      |

## The sandbox folder

**`workspace/sandbox/`** is created on first start, and is created again if it is ever missing. It is an ordinary folder in Assistant → Workspace: you drop a video there from your file manager (it is `<dataDir>/workspace/sandbox/`) and see the `.mp3` Jarvis made appear beside it.

- **Scripts and commands read and write it**, make folders in it, move, rename and delete in it.
- **They see nothing else of yours.** Not the rest of the workspace (notes, lists, recipes), not your home folder, never the data folder (`.env`, the database, the keys, the logs, the backups). Scripts' own code (`workspace/scripts/`) is there **read-only**, so a script can be run and import its helpers but can't change itself.
- **Paths are the Workspace tools' paths**: the working directory is the workspace, so `sandbox/videos/talk.mp4` is the same path in a script, in a command, in `workspace__read` and on the Workspace screen. Inside the sandbox the workspace holds only `sandbox/` and `scripts/`.
- **It is a list of allowed folders that starts with this one.** The list is kept in the database (`assistant.scriptFolder`), shown on the Scripts screen. **Only you add to it**, on the screen; no tool adds a folder, so Jarvis can never grant itself one. In this version the list holds `sandbox` alone and the screen has no Add button: a folder outside the workspace needs a way to name its paths (the Workspace tools can't see it) and makes the undo snapshot bigger, so adding folders is [Later](#later). Whatever is added later, the data folder and the home folder itself are refused.
- **The Workspace tools work in it as anywhere** (`workspace__list` and `workspace__read` see its text files; `workspace__delete` asks). A big file (a video) is listed; only text is read.
- **The Workspace screen** shows a file it can't display (a video, an archive) as its name, type and size, with no viewer, instead of "not text"; and the bubble is told its path as for any open file (`fileScreen`), so "this" works for a video too.

### A file outside the sandbox

"Extract the audio from this" with a file open **outside** `sandbox/` can't be run: no script or command can see it. Jarvis says so and how: "_talk.mp4_ is in videos/, which scripts can't see. Move it into sandbox/ (from your file manager, `<dataDir>/workspace/sandbox/`) and ask again." For a **text file** it offers to copy it into `sandbox/` with the Workspace tools, and does it only when you say yes, because a copy in `sandbox/` is readable by every script after it (one with the network included). There is no tool that copies a binary file, so a video is moved by you. A file under 20 MB can also be dropped on the message box and saved into `sandbox/` with `workspace__save_attachment`.

## A script

### Where scripts live

**`workspace/scripts/`**. A script is one file, `<name>.ts` or `<name>.js`, the name a slug (`extract-audio`; lowercase letters, digits, `-` and `_`, up to 64). One name is one script.

- **Helpers** go in `workspace/scripts/lib/`; a script imports them (`import { … } from './lib/media.ts'`). Files in `lib/` aren't scripts.
- **Folders inside `scripts/`** other than `lib/` are left alone.
- Jarvis changes scripts only with `scripts__save`: [the Workspace tools don't write in `scripts/`](#the-files-tools-and-scripts). You can edit them on Assistant → Workspace or in your editor.

### The header

The first block comment in the file, read as text: the script is never run to find out what it is.

| Line                       | Means                                                                                                                         |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| The text before any `@`    | **The description**, for the model and the screen. Required.                                                                  |
| `@arg name  Description`   | An argument, in order; `[name]` is optional. For the model and the screen's Run form. The script reads `process.argv` itself. |
| `@programs ffmpeg ffprobe` | The programs it starts, by name. Each needs your OK once ([Permissions](#permissions)).                                       |
| `@network`                 | It reaches the network. Needs your OK once, for this script.                                                                  |
| `@timeout 30m`             | How long one run may take (default 60 s, at most `script.timeoutMax`, 1 hour).                                                |
| `@memory 1024`             | Megabytes (default 512, at most 4,096).                                                                                       |

There is no `@writes` any more: every run reads and writes the allowed folders, and only them. A line the parser doesn't know, a program given as a path (`/usr/bin/ffmpeg`), a refused program (`sudo`, [below](#what-is-never-allowed)) or a malformed value is a **problem**: `save` refuses it with the reason; a file changed by hand with a problem is listed with it and refuses to run until fixed.

```ts
interface ScriptNeeds {
    programs: string[]; // ['ffmpeg', 'ffprobe']
    network: boolean;
    timeoutMs: number;
    memoryMb: number;
}
```

### Writing one

- **TypeScript runs as it is.** Node 26 (Jarvis's own) strips types: annotations, interfaces and `import type` are fine; enums, namespaces and parameter properties aren't. `scripts__save` checks this (`stripTypeScriptTypes` from `node:module`), so a script that can't run isn't saved.
- **ES modules**, top-level `await`. **Node's built-in modules only** (`node:fs`, `node:child_process`, `fetch`, `Intl`…); no npm packages ([Later](#later)).
- **Programs** are started with `node:child_process` (`spawn`, `execFile`), found on the sandbox's `PATH`.
- **In**: `args`, as `process.argv.slice(2)` (at most 20, 1,000 characters each). The model passes what was said ("for October" → `["2026-10"]`; a script, not the model, works out dates when it can).
- **Out**: what it **prints** (stdout) is its result. Exit code 0 is success; anything else, or an uncaught error, is a failure, with the end of stderr as the reason. A scheduled script with **nothing to tell prints nothing** ([On a schedule](#on-a-schedule)).
- **Its environment** (nothing else of Jarvis's):

| Variable             | Value                                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `JARVIS_SCRIPT`      | Its name.                                                                                                                 |
| `JARVIS_RUN`         | This run's id.                                                                                                            |
| `JARVIS_BY`          | `conversation`, `screen` or `schedule`.                                                                                   |
| `JARVIS_STATE`       | Its own folder for what it keeps between runs (the last item it saw), writable: `<dataDir>/system/scripts/state/<name>/`. |
| `HOME`, `TMPDIR`     | A scratch folder, emptied after the run.                                                                                  |
| `PATH`, `LANG`, `TZ` | `/usr/local/bin:/usr/bin:/bin`, and Jarvis's own language and time zone.                                                  |

## Commands

`scripts__command` runs a shell line that isn't saved: for a one-off, when no script fits and none is worth writing.

```json
{ "command": "ffmpeg -hide_banner -n -i sandbox/videos/talk.mp4 -vn -c:a libmp3lame -q:a 2 sandbox/videos/talk.mp3", "timeout": "30m" }
```

- **Run as** `bwrap … /bin/bash --noprofile --norc -c '<command>'`, in the workspace (so `sandbox/…` paths work), with the same filesystem, environment, limits and Stop as a script. Bash, not `sh`, because that is what models write (`[[ ]]`, `{a,b}`, `$(…)`).
- **Arguments**: `command` (up to 4,000 characters; a few lines are fine), `network?` (default false: the sandbox has no network unless asked for, and asking for it is part of the approval), `timeout?` (default 60 s, up to `script.timeoutMax`), `wait?` (as `scripts__run`).
- **Classified before it runs** ([below](#how-a-command-is-classified)): the programs it starts, whether it destroys anything, whether it can be classified at all. That decides whether it asks.
- **"Keep that"** is `scripts__save`: the model writes a script that does what the command did, with `@programs` from the command's.

### Commands, scripts and one-offs

| Way in                             | For                                                                                     | Sees                                                        | Asks                                                         |
| ---------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------ |
| `scripts__run { name }`: a script  | Something done again, with arguments, or on a schedule                                  | The allowed folders, read-write; `scripts/` read-only       | The first time for each program and for the network          |
| `scripts__command`: a command      | A one-off action with the machine's programs ("convert this", "how big is that folder") | The same                                                    | The first time for each program; destructive ones every time |
| `scripts__run { code }`: a one-off | An exact answer: sums, dates, counts over files in `sandbox/`                           | The allowed folders, **read-only**; no network, no programs | Never                                                        |

**The TypeScript one-off stays.** It is the safe way to an exact answer: Node's permission layer as well as bubblewrap, nothing it can change or send, so it never asks, even after reading from outside, and a local model writes small JavaScript for numbers and dates more reliably than shell arithmetic. Folding it into commands (`node -e`) would lose Node's layer and make "work out the average" ask like an action. One-offs are read-only (unlike the previous draft of this design, where they read the whole workspace): what they can read is the sandbox folder, like everything else here ([open question 1](#open-questions) is about exact answers over notes outside it).

## How it runs

```mermaid
flowchart LR
    T[scripts__run / scripts__command / Run on the screen / a schedule] --> M[ScriptModel]
    M -->|classify, rules, ask, limits| Q[queue: 4 at once, 1 per script]
    Q --> U[undo snapshot of the allowed folders]
    U --> S[bwrap + node --permission, or bwrap + bash -c]
    S -->|stdout, stderr, exit, changes| R[the run's record + log file]
    R --> A[the tool's answer / the screen / a notification]
```

### The sandbox

Every run is one process tree started by `bwrap`. **bubblewrap holds everything**: the filesystem, the network, the processes. Scripts get Node's permission model as a second layer, so a mistake in one isn't an escape.

| Layer                            | What it gives                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **bubblewrap** (all)             | A filesystem of its own. **Read-only**: `/usr` (so `/usr/bin` and `/usr/local/bin` programs run), `/lib*`, `/bin`, `/sbin`; from `/etc` only what programs need (`alternatives`, `ld.so.cache`, `ssl`, `localtime`, `fonts`, and `resolv.conf`, `hosts` with the network); Node's own folder; `workspace/scripts/`. **Read-write**: the allowed folders (`workspace/sandbox/`) at their real paths, and a script's `JARVIS_STATE`. A scratch `/tmp` (a tmpfs), which is also `HOME` and `TMPDIR`. A small made-up `/etc/passwd` and `/etc/group`. Nothing else: no home folder, no data folder, no `/run`, no other users' files, no devices but `/dev/null` and friends. `--unshare-all` (its own process list, so it can't see Jarvis's or read its environment), `--share-net` **only when the network is allowed**, `--die-with-parent`, `--new-session`, `--clearenv`, `--cap-drop ALL`. Programs can't gain privileges inside (no new privileges: `sudo` and other set-user-id programs don't work). |
| **Node's permissions** (scripts) | `--permission` with `--allow-fs-read` (the allowed folders, `scripts/`, its scratch, Node's own), `--allow-fs-write` (the allowed folders, its state, its scratch; none for a one-off), `--allow-net` only with `@network`, `--allow-child-process` only with `@programs`; never workers, addons, WASI or the inspector. `--max-old-space-size` from `@memory`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

- **Node is Jarvis's own** (`process.execPath`, Node 26).
- **A program a script starts** isn't bound by Node's permissions, but it is inside bubblewrap: it sees the same folders and network as the script, and nothing more. The sandbox can't hold a script to the programs it names in `@programs` (any program in `/usr` can be started once child processes are allowed); what it holds is **what any program can reach**: the allowed folders, and the network only when allowed. `@programs` is what you approve, and what the screen shows; the boundary is the folders and the network.
- **Which programs exist** is what is installed in `/usr` (apt's). Snaps (`/snap/bin`), Flatpaks and programs in your home folder (`~/.local/bin`) aren't in the sandbox and can't run; the classifier says so plainly ("`yt-dlp` isn't installed where the sandbox can run it: install it with apt, or in /usr/local/bin").
- **bubblewrap is required.** At start, the model checks the sandbox once, as v1's `checkSandbox` (bwrap found, a test sandbox starts). Without it the 📜 Scripts card on the Tools screen and the Scripts screen show the reason ("bubblewrap isn't installed: `sudo apt install bubblewrap`"), and every run fails with it. **Never a fallback to running without the sandbox.**

### What is never allowed

At no level, whatever you approve:

- **Anything outside the allowed folders** (and `scripts/` read-only). There is no "on the machine" level.
- **Root**: `sudo`, `su`, `doas`, `pkexec` are refused by the classifier and in `@programs` ("Scripts never run as root"), and couldn't work inside anyway.
- **Installing system packages**: `apt`, `apt-get`, `dpkg`, `snap`, `flatpak`, `systemctl` are refused the same way. `/usr` is read-only, so nothing a run does changes the machine. (A program that installs into a folder of `sandbox/`, `npm install` in a project there, is just a program with the network, and asks as any.)
- **Unrestricted access as a setting**: there is none to turn on.

### Secrets: the Vault never leaks

Runs are your user, so without the sandbox a script could read `.env`, `.key-encryption.key` and `db.ledger`, which together open the Vault. The sandbox is what stops that:

- **None of the data folder exists inside** but the allowed folders, `scripts/` and a script's state folder.
- **A clean environment** (`--clearenv`): none of Jarvis's `.env` values.
- **Its own process namespace**: it can't see Jarvis's process or read its environment or memory.
- **Its output is filtered** like every tool result and the log ([Vault → Never to the model](vault.md#never-to-the-model)).
- **No secrets for scripts** in this version ([Later](#later)).

What you put in `sandbox/` is readable by every run, and a run with the network can send it. That is why the network needs your OK, why your notes aren't in it, and why Jarvis asks before copying a note there.

### Limits

| Limit                     | Default                                                  | Past it                                                                                                                                                                                          |
| ------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Time                      | 60 s (`@timeout`, or the command's `timeout`, up to 1 h) | The process group is killed: `timeout`.                                                                                                                                                          |
| Memory                    | 512 MB (`@memory`)                                       | Stopped: a failure. Node's heap for a script; for the whole tree, a cgroup (`systemd-run --user --scope -p MemoryMax=…`) where the user's systemd is there, else `prlimit` on a command's shell. |
| Output                    | 1 MB, stdout and stderr together                         | Killed: `output` ("printed too much").                                                                                                                                                           |
| At once                   | 4 runs (`script.concurrent`)                             | Waits its turn (`queued`), up to 20 waiting; more is refused (`api.script.busy`).                                                                                                                |
| The same script           | 1 run at a time                                          | A second is refused while one runs; a schedule's is skipped.                                                                                                                                     |
| Waiting in a conversation | 30 s (`script.wait`)                                     | The run goes on in the background; the tool answers "still running".                                                                                                                             |

Runs are started with `nice`, so a long ffmpeg doesn't slow the model's replies.

- **The cgroup** is started with `--expand-environment=no` (so `$$` in a command reaches bash as written) and `MemorySwapMax=0`. When its OOM killer takes a process, systemd stops the whole scope, which reaches the run as a `SIGTERM` nothing of Jarvis's sent: that, a `SIGKILL`, or Node's "heap out of memory" are recorded as the memory limit.
- **The `prlimit` fallback** (no user systemd) limits a command's data size (`--data`); a script has Node's heap limit only.

### Stopping a run

`scripts__stop` (by run id, or a script's name), **Stop** on the screen, or the reply being stopped while the tool waits: the whole process group gets `SIGTERM`, then `SIGKILL` after 5 seconds, and the run is `stopped`. A run handed to the background isn't stopped by stopping the reply. Jarvis shutting down stops every run.

### In a conversation

`scripts__run` and `scripts__command` wait up to `script.wait` (30 s; `wait` up to 120). If the run ends by then, the answer is the result. If not, it **goes on in the background** and the tool answers at once:

> Still running (run 223740481527808, up to 30 minutes). The user will be notified when it ends; scripts\_\_runs with id 223740481527808 shows it then.

Run ids are Jarvis's usual generated ids (time-based, as every record's), not small counters.

When it ends, a notification says so ("📜 _extract-audio_ finished in 1 min 48 s: Wrote sandbox/videos/talk.mp3 (38.2 MB)." or "📜 `ffmpeg …` failed: …"), linked to the run. The result isn't added to the conversation; asked later, the model reads it with `scripts__runs`.

## Permissions

Two things need your OK: **the programs** a run starts and **the network**. Writing in `sandbox/` doesn't ask (as `workspace__write` doesn't), and deleting there asks only for a command that says so plainly; Undo covers the rest. Your answer can be **Always**, kept as a rule, so you are asked once.

| What runs                                                                                          | Asks                                                                                        | "Always" makes                                                                      |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| A one-off (`scripts__run { code }`)                                                                | **Never**: read-only, no network, no programs                                               |                                                                                     |
| A script with no `@programs` and no `@network`                                                     | **Never**                                                                                   |                                                                                     |
| A script with `@programs`                                                                          | When a program it names has no rule                                                         | A program rule for each (`ffmpeg`, `ffprobe`)                                       |
| A script with `@network`                                                                           | When this script has no network rule                                                        | A script rule: _site-check_ may use the network                                     |
| A command                                                                                          | When a program in it has no rule (with the network, when it asks for the network)           | A program rule for each program not yet allowed (`ffmpeg`; `curl` with the network) |
| A command that **destroys** ([below](#how-a-command-is-classified))                                | **Every time**, rules or not                                                                | Not offered                                                                         |
| A command that **can't be classified**                                                             | **Every time**                                                                              | Not offered                                                                         |
| A command running an **interpreter** on code it doesn't show (`bash x.sh`, `python3 -c …`, `eval`) | **Every time**                                                                              | Not offered                                                                         |
| **Anything after the reply has read from outside** that can change or send something               | **Every time** ([Untrusted input](#untrusted-input))                                        | Not offered                                                                         |
| A scheduled run                                                                                    | Can't ask: runs only a saved script whose rules are all there; else `refused`, notified     |                                                                                     |
| Run on the Scripts screen                                                                          | The dialog shows what it needs; **Run** there is your OK, with **Always** ticked by default |                                                                                     |

- **What you see**: the approval in the transcript and the bubble (the [tool loop's](tools.md#asking-before-acting)) with three answers: **Allow once**, **Always allow ffmpeg** (naming what the rule will be), **Deny**. The summary says what will run and what it needs: "Run `ffmpeg -i sandbox/videos/talk.mp4 … talk.mp3`. Programs: ffmpeg (new). No network."
- **Fewer never asks.** A script that drops `@network` runs without asking; one that adds a program asks for that program.
- **Changing a script's code doesn't ask again.** The rules are about programs and the network, which the sandbox holds whatever the code; the screen shows "changed since you allowed it" with the versions. Jarvis can't change a script after reading from outside anyway.
- **A script's network covers the programs it starts**: they share its sandbox. A program rule made in a script ("Always allow ffmpeg") also lets a command run `ffmpeg`, and the other way round: one rule per program, wherever it was given.
- **Interpreters in a script** (`@programs python3`) are programs like any: the script's code shows what it runs. In a command, `python3 -c …` or `bash file.sh` runs code the line doesn't show, so it asks every time.
- **The Tools screen's "Ask first: Never"** can't be chosen for `scripts__run` and `scripts__command` (`400 api.tool.asksByRule`, greyed out): the rules on the Scripts screen are where you give trust, and a blanket Never would skip the destructive and untrusted-input asks. Such a tool says so with `asksByRule: true` in its definition (beside `alwaysAsks`); the tool view's `neverRefused` greys the option.

### The rules

Kept in the database (`assistant.scriptRule`), **out of the workspace: no script, command or file edit can reach them**, and no tool makes one except through your **Always** on an approval.

```ts
interface ScriptRule {
    _id: Id;
    /** A program by name, for commands and scripts' @programs; or a saved script, for its network. */
    kind: 'program' | 'script';
    name: string; // 'ffmpeg', or 'site-check'
    /** A program: may run with the network when a command asks for it. A script: may use the network. */
    network: boolean;
    at: Date;
    by: { kind: 'conversation' | 'screen'; id?: Id }; // where you said Always
    lastUsedAt: Date | null;
    uses: number;
}
```

- **Listed on the Scripts screen** ([Allowed](#the-scripts-screen)), each with when and where you gave it and when it was last used; **Remove** takes one back at once (a run already going isn't stopped). Removing a script's network rule, or the program a schedule's script needs, says which schedules will now be refused.
- **A script deleted** takes its script rule with it; program rules stay (they are about the program).
- **Starts empty.** Even `ls` asks once; after a few days of use the common programs are allowed and asking is rare. (Seeding a list of programs that only look, `ls`, `du`, `wc`, `ffprobe`, was considered: it saves a few first-time questions and makes a list you didn't write. Not now.)

### How a command is classified

Before a command runs, `classifyCommand(line)` (`utility/command-line.ts`, tested on a long table of real lines) parses it as bash and answers **the programs, whether it destroys, and whether it could be classified**:

- **Every program in the line counts.** A line is split on `|`, `&&`, `||`, `;`, `&` and new lines; `( … )`, `{ …; }`, `$( … )` and back-ticks are parsed inside; `for`, `while`, `if`, `case` bodies too. Each simple command's program is its first word after `VAR=value` assignments, its basename (`/usr/bin/ffmpeg` is `ffmpeg`). **All must be allowed** for the line to run without asking; the approval names the ones that aren't.
- **Wrappers are seen through**: `env`, `nice`, `ionice`, `timeout`, `time` (and `time -p`), `nohup`, `stdbuf`, `command`, `builtin` count as what they run (`command -v x` only looks `x` up); `xargs prog` and `find … -exec prog` count `prog` too. `(( … ))` arithmetic and `[[ … ]]` tests are builtins.
- **Shell builtins aren't programs** (`cd`, `echo`, `printf`, `test`, `[`, `export`, `read`, `true`): they never ask.
- **Interpreters on hidden code ask every time**: `bash`, `sh`, `zsh`, `python*`, `node`, `perl`, `ruby`, `php` with `-c`/`-e` or a file; and `eval`, `exec`, `source`, `.`.
- **Destructive ask every time** (and are refused when the Destructive switch is off): `rm`, `rmdir`, `unlink`, `shred`, `truncate`, `dd`; `mv`, `cp`, `ln -f`, `rsync`, `tar -x`, `unzip` unless told not to overwrite (`-n`, `--no-clobber`, `--ignore-existing`, `-k`) or moving or copying one named file onto a name that doesn't exist yet; `find` with `-delete` or `-exec rm`; `rsync --delete`; `sed -i`, `perl -i`; `git` `clean`, `reset --hard`, `checkout --`, `restore`, `push --force`; a program's own overwrite flag (`ffmpeg -y`); and **`>` onto a file that exists**. The summary names the paths it can see ("Deletes sandbox/old/*.tmp"). The list lives in code with its tests and grows as lines are met.
- **Refused outright**: root and system packages ([What is never allowed](#what-is-never-allowed)), and a program that isn't installed where the sandbox can run it. Refused with a reason, so the model doesn't retry.
- **Can't be classified, asks every time**: a line the parser can't read, a here-document feeding a shell, a program named by a variable (`$CMD x`), a function defined and called in the line. Asking is the safe answer, and the approval shows the line as it is.

The parser is a small hand-written bash tokenizer (quotes, escapes, `$( )`, back-ticks, `<( )`, here-documents, the operators) with a walk over its words; no package. Anything it can't follow (an unclosed quote or `if`, a word it doesn't expect) is "can't be classified" and asks every time. Nothing about it is trusted beyond "these are the words". The sandbox is the boundary; the classifier only decides when to ask.

## Untrusted input

Memory's rule ([Memory → Safety](memory.md#safety)) is that once a reply has read from outside (an MCP server, a tool that leaves the machine, a run with the network), its writing tools are refused. Scripts and commands are code, so the same web page could plant a program or a destructive line. Once the reply has read from outside:

| Tool                                | After reading from outside                                                                                                  |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `scripts__save`, `scripts__delete`  | **Refused.** A saved script runs later, on a schedule, with no one watching. The model is told to ask you in a new message. |
| `scripts__run { code }` (a one-off) | **Runs**: read-only, no network, no programs. Nothing leaves, nothing changes.                                              |
| `scripts__run { name }`, any script | **Asks every time**, rules or not, with **no Always**: every script can change `sandbox/`.                                  |
| `scripts__command`, any command     | **Asks every time**, with **no Always**, even `ls`.                                                                         |
| `scripts__undo`                     | Asks, as always.                                                                                                            |
| A run with the network              | **Taints the reply** too: what it fetched is outside text, as a web page is.                                                |

In a scheduled task (no one to ask), what would ask isn't done: the toolset tells the tool `unattended: true` in its `ToolContext`, and `scripts__command` is refused outright there.

This needs small additions to the tool contract (`@jarvis/plugin`'s `tool.ts`), the general form of what the `Toolset` does for Memory alone today:

- **`readOutside` in `ToolContext`, and passed to `ask`**: whether the reply has read from outside so far. A tool decides what that means for it. Memory's check can move into its own tools the same way.
- **`outside: true` on a `ToolOutcome`**: this result carries outside text, so the reply is tainted from here on (a run with the network, though the tool isn't `external` itself).
- **"Always" on an approval**: `ask` may answer `{ summary, always: { label } }` (`label`: "Always allow ffmpeg"); the approval route takes `{ allow, always? }`; the tool's `run` is told `approval: 'once' | 'always'` and saves its own rule. The tool doesn't offer `always` when `readOutside` is set, and the route refuses `always: true` for a call that didn't offer it.

### The Workspace tools and scripts

`workspace__write`, `workspace__append` and `workspace__delete` **refuse paths under `scripts/`** ("Scripts are changed with scripts__save"); `workspace__read`, `list` and `search` still see them. Without this, a reply that read a web page could write code into a script with `workspace__write` (which isn't refused after reading from outside) and a schedule would run it. You can still edit a script on Assistant → Workspace or in your editor. The Workspace tools also refuse to delete `sandbox/` itself.

## Worked through: extract the audio

You drop `talk.mp4` into `workspace/sandbox/videos/` from your file manager, open it on Assistant → Workspace (the page shows "talk.mp4", "MP4 file · 412.0 MB") and tell the bubble: **"Extract the audio from this."**

### As a saved script

The script, written by Jarvis earlier ("write me a script that pulls the audio out of a video"):

```ts
/**
 * Extracts the audio of a video into an audio file beside it (talk.mp4 → talk.mp3),
 * never overwriting: talk (2).mp3 if talk.mp3 is there.
 *
 * @arg video     The video, as its path in the workspace: sandbox/videos/talk.mp4.
 * @arg [format]  mp3 (default), m4a, wav or flac.
 * @programs ffmpeg ffprobe
 * @timeout 30m
 * @memory 256
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const CODECS: Record<string, string[]> = {
    mp3: ['-c:a', 'libmp3lame', '-q:a', '2'],
    m4a: ['-c:a', 'aac', '-b:a', '192k'],
    wav: ['-c:a', 'pcm_s16le'],
    flac: ['-c:a', 'flac']
};

const [video, format = 'mp3'] = process.argv.slice(2);
if (!video || !fs.existsSync(video)) fail(`No video at ${video ?? '(none given)'}.`);
if (!CODECS[format]) fail(`Unknown format ${format}: mp3, m4a, wav or flac.`);

// Is there an audio track at all? (ffprobe prints nothing when there isn't.)
const probe = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', video], { encoding: 'utf8' });
if (!probe.stdout.trim()) fail(`${video} has no audio track.`);

const out = freeName(video.replace(/\.[^./]+$/, '') + `.${format}`);
const run = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-n', '-i', video, '-vn', ...CODECS[format], out], { stdio: ['ignore', 'inherit', 'inherit'] });
if (run.status !== 0) process.exit(run.status ?? 1);
console.log(`Wrote ${out} (${(fs.statSync(out).size / 1e6).toFixed(1)} MB).`);

function freeName(file: string): string {
    for (let n = 2, name = file; ; name = file.replace(/(\.[^.]+)$/, ` (${n++})$1`)) if (!fs.existsSync(name)) return name;
}

function fail(why: string): never {
    console.error(why);
    process.exit(2);
}
```

1. **The message** carries the screen: `<screen app="workspace" title="Workspace › sandbox/videos/talk.mp4">` with the open file's path.
2. **The model** calls `scripts__list`, finds _extract-audio_ ("Args: video, [format]. Programs: ffmpeg, ffprobe (not allowed yet)"), and calls `scripts__run { name: 'extract-audio', args: ['sandbox/videos/talk.mp4'] }`.
3. **The first time, it asks.** The bubble opens on the approval: "Run _extract-audio_ with `sandbox/videos/talk.mp4`. Programs: ffmpeg, ffprobe (new). No network." **[Allow once] [Always allow ffmpeg, ffprobe] [Deny]**. You press Always: two program rules are saved (`by`: this conversation).
4. **The run**: snapshot of `sandbox/` for undo, then `bwrap … node --permission --allow-child-process … workspace/scripts/extract-audio.ts sandbox/videos/talk.mp4`. ffmpeg takes 1 min 48 s, so after 30 s the tool answers "Still running (run 41)" and Jarvis says "It's working on it; I'll tell you when it's done."
5. **The end**: the run's record has `exit 0`, the output "Wrote sandbox/videos/talk.mp3 (38.2 MB).", and `changes.created: ['sandbox/videos/talk.mp3']`. A notification: "📜 _extract-audio_ finished in 1 min 48 s: Wrote sandbox/videos/talk.mp3 (38.2 MB)." A `workspace` event tells the open screens, and **talk.mp3 appears in the Workspace tree**. "Open it" is `screen__open { place: 'file', path: 'sandbox/videos/talk.mp3' }`.
6. **Next time** ("and this one, as flac"), nothing asks: both programs have rules.

### As a command

With no script saved, the model can do the same in one line:

```
scripts__command { command: "ffmpeg -hide_banner -loglevel error -n -i sandbox/videos/talk.mp4 -vn -c:a libmp3lame -q:a 2 sandbox/videos/talk.mp3", timeout: "30m" }
```

- **Classified**: programs `ffmpeg`; not destructive (`-n`: never overwrite); no network.
- **The first time**: "Run `ffmpeg … talk.mp3`. Programs: ffmpeg (new). No network." **[Allow once] [Always allow ffmpeg] [Deny]**. If you already said Always to the script, this runs without asking: one rule per program.
- **The run, the record, the notification, the file in the tree**: as above. The record keeps the line instead of a script name.
- **With `-y`** in place of `-n` (overwrite), or a `rm talk.mp4` after it (`&& rm …`), it asks every time, with no Always, naming the file.
- "Make that a script" → `scripts__save extract-audio`, with `@programs ffmpeg` from the command.

## The run's record

```ts
interface ScriptRun {
    _id: Id;
    kind: 'script' | 'oneoff' | 'command';
    script: string; // the name; '' for a one-off or a command
    code: string | null; // a one-off's code (up to 100 KB), or a command's line; null for a script
    codeHash: string; // sha256 of what ran: which version of a script this was
    args: string[];
    by: { kind: 'conversation' | 'screen' | 'schedule'; id?: Id };
    needs: { programs: string[]; network: boolean; destructive: boolean; classified: boolean };
    approval: { how: 'none' | 'rules' | 'once' | 'always' | 'screen'; rules: Id[] }; // how it was allowed
    readOutside: boolean; // the reply had read from outside when it ran
    status: 'queued' | 'running' | 'done' | 'failed' | 'timeout' | 'output' | 'stopped' | 'refused';
    exitCode: number | null;
    queuedAt: Date;
    startedAt: Date | null;
    endedAt: Date | null;
    durationMs: number | null;
    output: string; // the start of stdout, up to 8,000 characters (filtered)
    errors: string; // the end of stderr, up to 4,000, without Node's internal frames (filtered)
    /** What it changed in the allowed folders, relative to the workspace. */
    changes: { created: string[]; changed: string[]; deleted: string[]; inPlace: string[] };
    undo: { kept: boolean; undoneAt: Date | null; note: string; files: number; ms: number | null }; // whether its before-images are kept; how many files the snapshot linked, and how long it took
    note: string; // why it was refused or stopped, in words
    notificationId: Id | null;
}
```

- **The whole output** (to 1 MB, filtered) is a file beside it: `<dataDir>/system/scripts/runs/<id>.log`, deleted with the record. The record stays small, because the database holds its records in memory.
- **Kept**: the last 20 runs of each script, the last 50 one-offs and the last 100 commands (`script.keepRuns: { script, oneoff, command }`); older ones are deleted with their files and undo.
- **At start**, a run a previous Jarvis left `queued` or `running` is marked `stopped` ("Jarvis stopped while it ran."), its snapshot dropped.
- **The log** (`'Script'` in `LOG_MODULES`): each run's start and end (kind, script or the start of the line, run id, who, exit, duration, and how long its snapshot took, `snapshotMs`) at `info`, a refusal at `warn`. Never the output.
- **Files changed** are told to the open screens as the Workspace tools' are (a `workspace` event).

## Undo and history

Before a run that can write (any script or command; not a one-off), Jarvis takes a **snapshot of the allowed folders by hard links**: every file in `sandbox/` linked into `<dataDir>/system/scripts/undo/<runId>/`. A hard link copies nothing (it is the same file under a second name, on the same disk: both are in the data folder), so it is fast and costs no space until something is deleted. After the run, the snapshot is compared with the folder (inode, size, time): that is the run's `changes`, and what Undo can put back.

| What                                                                                                                            | Can it be undone                                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **A file a run created**                                                                                                        | **Yes**: Undo deletes it (if it is still as the run left it).                                                                                                                                                            |
| **A file a run deleted**                                                                                                        | **Yes**: the snapshot's link still holds it; Undo links it back.                                                                                                                                                         |
| **A file a run replaced** (written to a new file and renamed over, as `sed -i`, `mv`, most programs and Jarvis's own writes do) | **Yes**: the old file is the snapshot's link.                                                                                                                                                                            |
| **A file a run changed in place** (written into the same file: `>`, `cp` onto it, `ffmpeg -y` onto it)                          | **No**: a hard link is the same file, so the old content is gone. The run lists these as `inPlace`, and Undo says it can't restore them. Commands that overwrite ask first ([classified](#how-a-command-is-classified)). |
| **Anything sent over the network**                                                                                              | **Never.** A request made, a file uploaded, a message posted can't be called back. That is why the network asks first.                                                                                                   |
| **A script Jarvis wrote or changed**                                                                                            | **Yes.** `save` keeps the text it replaced as a version (`<dataDir>/system/scripts/versions/<name>/<time>.ts`, the last 20), with **Restore** on the screen.                                                             |
| **A script deleted**                                                                                                            | **Yes**: its last version is kept; Restore brings the file back (not its runs or rules).                                                                                                                                 |
| **A rule**                                                                                                                      | Remove on the screen; give it again with Always.                                                                                                                                                                         |
| **A schedule for a script**                                                                                                     | As any schedule ([Bubble → Later](bubble.md#later)).                                                                                                                                                                     |

- **Undo a run**: **Undo** on the run (screen), or `scripts__undo { id }` ("undo that"). It says first what it will do ("Deletes sandbox/videos/talk.mp3; brings back nothing; can't restore: none") and **asks** (it deletes). A file changed again since the run (by you or a later run) is left alone and named. Undoing is itself recorded on the run (`undoneAt`).
- **Kept** for the last 20 writing runs or 7 days, whichever is more (`script.undoKeep`, `script.undoDays`); the screen shows the space held by deleted files still linked. A folder over 20,000 files isn't snapshotted: that run says "no undo (too many files)". How long each snapshot took is kept on the run (`undo.ms`, shown on the run) and logged, to measure on the real folder ([Decided](#decided)).
- **Not in the backups**: `script/undo/` and `script/runs/` are left out of [Backup](backup.md)'s zips.
- **Later, exact before-images**: bubblewrap's overlay (a run writes into a layer that is applied after it ends, so every replaced byte is kept) would undo in-place changes too; and the workspace's [file history](ledger-db.md#the-workspaces-history) in the ledger. Both [Later](#later).

## The tools

A built-in provider, **📜 Scripts** (`scripts`; the domain is `script`). Built in, so its tools start on. A new database's Jarvis agent gets them with every built-in tool; an agent made before has exactly the tools it lists ([Tools → The tool picker](tools.md#the-tool-picker)), so they are added on AI → Agents (**All tools**, or tick 📜 Scripts).

| Tool               | Effect      | Arguments                                                                                                 | Does                                                                                                                                                                                                                                                                                                       |
| ------------------ | ----------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts__list`    | read        | none                                                                                                      | Every script: name, description, arguments, programs and network (and which wait for your OK), its schedules, its last run, problems. And the allowed folders.                                                                                                                                             |
| `scripts__read`    | read        | `name`                                                                                                    | The file, its header parsed, its last few runs.                                                                                                                                                                                                                                                            |
| `scripts__save`    | write       | `name`; `code` or `edits` (`[{ find, replace }]`); `language?` (`ts`, `js`)                               | Makes or changes a script; checks the name, the header and that it runs as TypeScript; keeps the replaced text as a version. Answers with what it understood ("Saved _extract-audio_. Args: video, [format]. Programs: ffmpeg, ffprobe: the first run will ask you."). Refused after reading from outside. |
| `scripts__run`     | write       | `name` **or** `code` (a one-off); `args?`; `read?` (a one-off's files); `wait?` (up to 120 s, default 30) | Runs it; answers with how it ended and in how long, what it printed, the end of its errors, the files it changed. Or "still running". Asks as [Permissions](#permissions) and [Untrusted input](#untrusted-input) say.                                                                                     |
| `scripts__command` | write       | `command`; `network?`; `timeout?`; `wait?`                                                                | Classifies the line, asks when the rules say, runs it under bash in the sandbox; answers as `run`. Refused in a scheduled task's reply.                                                                                                                                                                    |
| `scripts__runs`    | read        | `name?`; `kind?`; `id?`; `limit?` (10)                                                                    | The runs, newest first. With `id`: that run in full (its output cut to 8,000 characters, its errors, its changes).                                                                                                                                                                                         |
| `scripts__stop`    | write       | `id` or `name`                                                                                            | Stops a run that is waiting or running.                                                                                                                                                                                                                                                                    |
| `scripts__undo`    | destructive | `id`                                                                                                      | Undoes a run's changes ([Undo](#undo-and-history)). **Asks**, saying what it will do and what it can't.                                                                                                                                                                                                    |
| `scripts__delete`  | destructive | `name`                                                                                                    | Deletes the script (its last version kept), its script rule and its runs; cancels its schedules, saying which. **Asks.** Refused after reading from outside.                                                                                                                                               |

**Why `scripts__command` is its own tool**, not `scripts__run { command }`: it takes different arguments (`network`, a line instead of a name and args), asks for different reasons (programs found by parsing, destructive lines), and is refused in scheduled tasks where `scripts__run` isn't. A separate name and description tells a local model plainly which one it is calling, and the transcript, the Tools screen and the approvals say "command" where it is one. There is no tool to add a folder or a rule: those are yours, on the screen.

Scheduling a script is `schedule__set` ([On a schedule](#on-a-schedule)).

**The provider's instructions** (for the model, with the tools):

> You can act on files in the sandbox folder (sandbox/ in the workspace) with the machine's programs. A saved script (scripts__run) for what is done again or on a schedule: scripts__list first, it may exist. A command (scripts__command) for a one-off action: one bash line, paths like sandbox/videos/a.mp4. A one-off (scripts__run with code) for an exact answer: sums, counts, dates. Nothing outside sandbox/ can be reached: if {{user}} points at a file elsewhere, say to move it into sandbox/ (for a text file, offer to copy it, and do it only if they say yes). Never overwrite or delete unless asked; prefer -n and new names. Ask for the network only when the task needs it. The first use of a program asks {{user}}; that is expected. If a run fails, read the error, fix it, try again two or three times at most, then say plainly. Never say something was done without the run's result.

**The bubble** is told which script or run is open on the Scripts screen (`useScreen`), so "run this with October" or "undo that" means that one.

## Against the global switches

`scripts__run` and `scripts__command` are **write** tools (fixed, as every built-in tool's effect). Each call is also checked against [the switches](tools.md#effects) by what it needs:

- **Write off**: neither is offered, so nothing runs from a conversation; a read-only one-off neither. (Kept simple: one switch, one meaning.)
- **External off**: a run with the network is refused ("the External switch is off").
- **Run on the Scripts screen** is yours: the External and Destructive switches limit what a model does, so they don't stop it; the provider's switch does.
- **Destructive off**: a destructive command is refused; `scripts__undo` and `scripts__delete` aren't offered.
- **The provider off** (📜 Scripts' switch on the Tools screen): no tool, and **no scheduled script runs** (`skipped`, "Scripts are off").

## On a schedule

A fifth kind of [schedule](schedules.md#the-schedule): **`script`**. It uses everything schedules have (the one clock, repeats across daylight saving, `until`, pause and resume, Run now, missed runs, the Schedules screen) and runs a saved script instead of sending a message or asking the model. No second scheduler. **Never a command**: a schedule names a saved script, which you can read, whose versions are kept, and whose programs and network you allowed.

| Kind       | Set as                                         | What is sent                                     | Example                                                   |
| ---------- | ---------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------- |
| **script** | a time (once, or repeating), or every so often | nothing, unless it fails (or as `notifyOn` says) | "Run site-check every 15 minutes and tell me if it fails" |

Fields added to `Schedule` (`types/schedule.ts`):

```ts
kind: 'timer' | 'alarm' | 'reminder' | 'task' | 'script';
/** A script schedule's: the script's name, its arguments, when to tell you, and its failures in a row. */
script: string; // '' for the other kinds
args: string[];
notifyOn: 'failure' | 'output' | 'always' | 'never'; // default 'failure'
failures: number; // five in a row pause it; reset when it is resumed
// and on `last`: runId?, the run it started
```

- **`schedule__set { kind: 'script', script: 'site-check', every: '15m' }`**; `title` defaults to the script's name; `args?`, `notifyOn?`, and `untilAcknowledged?` (for a failure that must be seen) as for the other kinds. **The script must exist, have no problems, and have every rule it needs**; else it is refused with how to give them ("Run _site-check_ once and press Always"), so a schedule isn't made to fail every time.
- **Unattended, nothing asks.** A run whose rules were removed since is `refused` at once, with a notification saying which rule and how to give it again; the schedule's `last` says so.
- **Cycles**: "every 15 minutes" is the repeat `{ every: 'minute', interval: 15 }`; the shortest is every minute. Cron's other forms aren't ([Later](#later)).
- **Going off**: `ScheduleModel` calls `ScriptModel.run(name, args, { by: { kind: 'schedule', id } })` and doesn't wait in the task queue. The schedule's `last` says how it ended (`sent`, `quiet`, `failed`, `skipped`) with the run's id.
- **What is sent** (a notification, source `{ kind: 'script', id: runId }`, a new source kind):

    | `notifyOn` | Sends                                                                                                                                   |
    | ---------- | --------------------------------------------------------------------------------------------------------------------------------------- |
    | `failure`  | Only when it failed, timed out or was refused: "📜 _site-check_ failed: fetch failed (ECONNREFUSED)". Once, unless `untilAcknowledged`. |
    | `output`   | What it printed, when it printed something other than nothing; and failures.                                                            |
    | `always`   | Every run: its output, or "finished, nothing printed".                                                                                  |
    | `never`    | Nothing, not even failures (the screen still shows them).                                                                               |

- **Overlap**: still running when due again, this time is skipped (`skipped`, "still running from 14:15").
- **Missed while Jarvis was off**: the schedules' rule ([When it goes off](schedules.md#when-it-goes-off)): a repeat runs once if it was due in the last 30 minutes, else waits for its next time.
- **Failing again and again**: five failures in a row **pause the schedule** and say so ("📜 _site-check_ failed 5 times in a row: paused. Ask me to resume it.").
- **A task** (the model on a schedule) may call `scripts__run` for a script that needs no asking, when the model should read the output and decide what to say; `scripts__command` is refused there. A `script` schedule is for when no model is needed: cheaper, the same every time.

The Schedules screen shows a script schedule under **Reminders and tasks** with 📜, linked to the Scripts screen.

## The Scripts screen

**Assistant → Scripts** (`/assistant/script`, domain `script`, `ScriptPage.vue`). Three tabs: **Scripts**, **Runs** (every run: scripts, commands, one-offs) and **Allowed** (the folders and the rules).

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ 📜 Scripts      [Scripts] [Runs] [Allowed]                                   │
│ ┌───────────────────────────┐ ┌────────────────────────────────────────────┐ │
│ │ extract-audio ⚙ ✓ 2 min ago│ │ extract-audio                  [Run] [Stop]│ │
│ │ site-check  🌐  ✗ 14:15    │ │ Extracts the audio of a video into an …    │ │
│ │ backup-notes ⚙ ● running   │ │ ⚙ ffmpeg ✓, ffprobe ✓ · 30 min · 256 MB    │ │
│ └───────────────────────────┘ │ Args: video [sandbox/videos/talk.mp4]      │ │
│                               │       format [mp3 ]                        │ │
│                               │ ── Runs ────────────────────────────────── │ │
│                               │ 14:20 you  ✓ done 1m48s  +talk.mp3  [Undo] │ │
│                               │ ── Code ──  (version 2 · changed 2 Dec)    │ │
│                               │ /** Extracts the audio of a video … */     │ │
│                               └────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────────────────────┘

 Runs:     14:31 command  ✓ done  0.1 s  du -sh sandbox/photos              you, bubble
           14:20 script   ✓ done  1m48s  extract-audio sandbox/videos/…     you, bubble   [Undo]
           14:15 script   ✗ failed 0.4 s site-check                         schedule 7

 Allowed:  Folders   sandbox/   read and write     (the only folder in this version)
           Programs  ffmpeg     · Always · 3 Dec, in "Extract audio" · used 4×   [Remove]
                     curl 🌐    · Always · 1 Dec, on this screen     · used 12×  [Remove]
           Scripts   site-check 🌐 network · 1 Dec, on this screen             [Remove]
```

- **Scripts**: each with its needs as icons (⚙ programs, 🌐 network) and whether they are allowed, its last run (✓, ✗, ● running), a problem marked. A script shows its description, needs, schedules (linked), **Run** with a box per argument, **Stop**, its runs and its code (read-only, with versions and **Restore**; **Edit in Workspace** opens it there).
- **Run** on a script that needs an OK shows a dialog with what it needs and **Always** ticked; **Run** there is your OK.
- **Runs**: every run, newest first, filterable by kind. A run opens its whole output, errors, args or line, who started it (linked), its changes (links to Workspace), the version it ran, and **Undo** while its snapshot is kept.
- **Allowed**: the folders (one, in this version; adding is [Later](#later)) and the rules, each with where and when you gave it and its use; **Remove** takes it back. This is the one place trust is given and taken back.
- It reloads on a `script` event (a run queued, started or ended, a script saved, a rule changed).

## Built in, not a plugin

[Plugins](plugins.md) are for a feature you may turn off or that has packages of its own. Scripts has none (bubblewrap is a program on the machine), and is turned off by its provider's switch. It is built into the server because:

- **It is part of the trust boundary.** The sandbox, the rules kept out of the workspace, the taint rule and the switches are Jarvis's own safety, like the Vault and Memory's rule.
- **It needs what the plugin host doesn't give**: routes, a schedule kind, the Workspace tools' refusal of `scripts/`, the toolset's taint and "Always".
- **It lifts out later**: `ScriptModel` gets everything through one backend interface built in `models/index.ts` (the workspace, the store, the notifier, the Vault filter, the switches, an event publisher), and the sandbox and the classifier are utilities of their own ([v3 notes](v3-plugins.md#building-v2-features-so-they-lift-out)).

## Code

| Piece                                                                                                | Where                                                                                                                                                                                                                                                                                           |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The sandbox: the bwrap layout, running a script or a command, limits, output                         | `apps/server/src/utility/script-sandbox.ts`: v1's `runner.ts`, ported and widened; `checkSandbox`                                                                                                                                                                                               |
| The classifier                                                                                       | `apps/server/src/utility/command-line.ts`: `classifyCommand(line)` → programs, destructive, classified, refused (with reasons). Tested on a table of lines.                                                                                                                                     |
| The undo snapshot                                                                                    | `apps/server/src/utility/run-snapshot.ts`: link, compare, restore, prune                                                                                                                                                                                                                        |
| The header                                                                                           | `apps/server/src/utility/script-header.ts`: `parseHeader(text)` → description, args, needs, problems                                                                                                                                                                                            |
| Types                                                                                                | `apps/server/src/types/script.ts`: `ScriptRecordSchema`, `ScriptRunSchema`, `ScriptRuleSchema`, `ScriptFolderSchema`, `ScriptNeedsSchema`, the tools' inputs                                                                                                                                    |
| The rules: list, save, versions, run, command, queue, approvals, stop, undo, runs, pruning           | `apps/server/src/models/script.ts`: `ScriptModel`; `Model.script`                                                                                                                                                                                                                               |
| The tools                                                                                            | `apps/server/src/tools/scripts.ts`: `ScriptsProvider`; `'scripts'` in `BUILTIN_PROVIDER_IDS`                                                                                                                                                                                                    |
| The tool contract's additions                                                                        | `apps/plugin/src/tool.ts`: `ToolContext.readOutside`, `ask(args, context)` with `always`, `ToolOutcome.outside`; `tools/toolset.ts`; the approval route's `always`                                                                                                                              |
| Workspace: `scripts/` refused, `sandbox/` and `scripts/` made at start, a file shown that isn't text | `apps/server/src/tools/workspace.ts` (`checkNotScript`); `ScriptModel.start`; `WorkspacePage.vue`, `common/workspace.ts` (`state.other`, `fileType`, `workspaceScreen`)                                                                                                                         |
| The schedule kind                                                                                    | `types/schedule.ts`, `models/schedule.ts`, `tools/schedule.ts`; `'script'` in `NotificationSourceSchema`                                                                                                                                                                                        |
| Data                                                                                                 | `db.assistant.script.*`, `scriptRun.*`, `scriptRule.*`, `scriptFolder.*` in `Database`; `<dataDir>/system/scripts/` (`runs/`, `state/`, `versions/`, `undo/`), backed up but for `runs/` and `undo/`                                                                                            |
| Settings                                                                                             | `script` in the [settings](settings.md): `timeout` (`60s`), `timeoutMax` (`1h`), `memory` (512), `concurrent` (4), `wait` (`30s`), `keepRuns`, `undoKeep` (20), `undoDays` (7). Defaults for everything. The folders and rules are not settings: they are in the database, given on the screen. |
| Log module                                                                                           | `'Script'` in `LOG_MODULES`                                                                                                                                                                                                                                                                     |
| API client                                                                                           | `api.script.*` (`apps/api`)                                                                                                                                                                                                                                                                     |
| Screen                                                                                               | `apps/client/src/pages/assistant/ScriptPage.vue`; `pages/assistant/common/script.ts` (tested); `script` in `pages/sections.ts`                                                                                                                                                                  |
| Text                                                                                                 | `assistant.script.*`, `menu.item.script`, `menu.card.script`, `api.script.*` in `apps/client/src/i18n/en.ts`                                                                                                                                                                                    |

### Routes (area `assistant`, domain `script`, on the `authed` router)

| Route                                         | Body / query            | Answer                                                                                                                                                                          |
| --------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/assistant/script`                |                         | `{ scripts: ScriptView[], folders: ScriptFolderView[], sandbox: { ok, error } }`                                                                                                |
| `GET /api/v1/assistant/script/:name`          |                         | `{ script: ScriptView, code, versions: { id, at, bytes }[] }`. `404 api.script.notFound`.                                                                                       |
| `POST /api/v1/assistant/script/:name/run`     | `{ args, always }`      | `{ run }`, queued at once. Your run: it allows what the header needs, and saves rules with `always`. `409 api.script.running`, `503 api.script.sandbox`, `429 api.script.busy`. |
| `POST /api/v1/assistant/script/:name/restore` | `{ version }`           | `{ success }`. `404 api.script.versionNotFound`.                                                                                                                                |
| `GET /api/v1/assistant/script/run`            | `?script=&kind=&limit=` | `{ runs: ScriptRunView[] }`, newest first.                                                                                                                                      |
| `GET /api/v1/assistant/script/run/:id`        |                         | `{ run, output }`. `404 api.script.runNotFound`.                                                                                                                                |
| `POST /api/v1/assistant/script/run/:id/stop`  |                         | `{ success }`.                                                                                                                                                                  |
| `POST /api/v1/assistant/script/run/:id/undo`  |                         | `{ restored, deleted, skipped }`. `410 api.script.undoGone` once pruned.                                                                                                        |
| `GET /api/v1/assistant/script/rule`           |                         | `{ rules: ScriptRuleView[] }`                                                                                                                                                   |
| `DELETE /api/v1/assistant/script/rule/:id`    |                         | `{ success, schedules }`: the schedules that will now be refused. `404 api.script.ruleNotFound`.                                                                                |

There is no route that makes a rule outside a run you started, and none that adds a folder in this version. Commands aren't run from the screen: they come from conversations.

```ts
interface ScriptView {
    name: string;
    path: string; // 'scripts/extract-audio.ts'
    language: 'ts' | 'js';
    description: string;
    args: { name: string; description: string; optional: boolean }[];
    needs: ScriptNeeds; // as the header says now
    missing: { programs: string[]; network: boolean }; // what has no rule yet
    changedSinceAllowed: boolean;
    problems: string[];
    running: ScriptRunView | null;
    last: ScriptRunView | null;
    schedules: { id: number; title: string; next: string | null; repeat: string; notifyOn: string; enabled: boolean }[];
    bytes: number;
    updatedAt: string;
}
```

## Order of work

Server, then the API, then the client; each step tested before the next.

1. ✅ **The sandbox** (`script-sandbox.ts`), from v1's `runner.ts` with its tests (they skip where bubblewrap can't start): the bwrap layout (system read-only, the allowed folders read-write, `scripts/` read-only, nothing else of the data folder), scripts under Node's permissions, commands under `bash -c`, network only when asked, the clean environment, killing the group, the output and memory limits. Tests that a run can't read `.env`, `db.ledger`, the home folder or a note beside `sandbox/`, or Jarvis's environment; that ffmpeg and curl run; that `sudo` can't.
2. ✅ **The classifier** (`command-line.ts`), test-first on a table of real lines: programs through pipes, `&&`, subshells, substitutions, loops and wrappers; builtins; interpreters; the destructive list; lines it can't classify.
3. ✅ **The header** (`script-header.ts`) with tests.
4. ✅ **Types, data, `ScriptModel`** with a fake sandbox and clock: save (checks, versions), run and command (rules, asking, queue, one per script, limits, the background hand-off, the end's notification), rules (Always, remove), stop, runs and pruning, the Vault filter.
5. ✅ **The undo snapshot** (`run-snapshot.ts`): link, compare (created, changed, deleted, in place), undo, prune; tests on a real folder.
6. ✅ **The tool contract**: `readOutside`, `outside` and "Always" in `@jarvis/plugin`, the `Toolset` and the approval route; the transcript and bubble's third button; Memory's rule unchanged.
7. ✅ **The tools** (`tools/scripts.ts`), the Workspace tools' refusal of `scripts/`, `sandbox/` created at start; tests for the permissions table, the untrusted-input table and the switches.
8. ✅ **Schedules**: the `script` kind, `notifyOn`, overlap, refused without rules, five failures pause; tests with the fake clock.
9. ✅ **Routes, error keys, `en.ts`, the API client.**
10. ✅ **The screens**: `ScriptPage.vue` (Scripts, Runs, Allowed), `common/script.ts` with tests, the section, the bubble's context; the Workspace screen showing a file that isn't text; the Schedules screen's 📜 row.
11. **With the real thing**: a video in `sandbox/`, "extract the audio from this" with and without the script (asked once, then not); "how big is the photos folder"; "delete the .tmp files there" (asks every time) then Undo; a `curl` command asking for the network; a 2-minute ffmpeg (the background hand-off, the notification, the file in the tree); Stop from the screen; _site-check_ every minute against a URL that fails (five then paused); removing a rule and the schedule refused.

    _Done so far (2026-12-03), against the real sandbox in a test server, through the `Toolset` as a reply calls it:_ a video made with ffmpeg in `sandbox/`; `ffprobe` asked once ("Always allow ffprobe") then not; _extract-audio_ saved, asked for ffmpeg once, wrote `talk.mp3`, then ran without asking; `du -sh sandbox` asked; `rm sandbox/*.tmp` asked with no Always, deleted both, and Undo brought them back (a 4-file snapshot in 1 ms); `curl` to the server's `/health` failed without the network and worked with it; `sudo` refused; `cat ../.env` found nothing; a `sleep 3` handed to the background after 1 s and notified "📜 sleep 3; echo slept: finished in 3.0 s: slept"; a `sleep 30` stopped. The five-failures pause and a removed rule refusing a schedule are tested with the fake clock (`tests/models/schedule.test.ts`). _Left for the owner_: the same by voice and in the bubble with a local model, a real 2-minute ffmpeg, Stop on the screen, and _site-check_ every minute for five minutes.

## Decided

**By the owner, 2026-12-03:**

- **Network and the machine's programs are in the first version.** Jarvis acts on the computer through scripting: "extract the audio from this video with ffmpeg", "convert this", "use a script on this file".
- **Commands are part of this feature**: one runner, two ways in, saved scripts and commands, sharing the limits, Stop, run records, approvals, undo and screen.
- **Always sandboxed, never unrestricted**, at any level: no "on the machine" level, no root, no installing system packages.
- **Approve once is enough**: the first time a script needs the network or a program, or a command uses a program, Jarvis asks, and **Always** is an answer (keyed by program: "Always allow ffmpeg"). Destructive commands and anything after reading from outside still ask, with no Always for the latter; schedules run only saved, approved scripts, never commands. The rules live in the database, listed and revocable on the screen.
- **One folder of yours, not the home folder**: `workspace/sandbox/`, read-write, made for dropping things in for Jarvis. Nothing else of yours is visible (not the rest of the workspace, not the home folder, never the data folder); `workspace/scripts/` read-only. **A list of allowed folders** starting with this one; only you add to it, on the screen; no tool for it.

**In this revision (for review):**

- **Bubblewrap for everything**, Node's permission model on top for scripts; commands under `bash -c`. bubblewrap is required; no fallback.
- **`scripts__command` is a tool of its own** ([why](#the-tools)); **the TypeScript one-off stays**, read-only, never asking ([why](#commands-scripts-and-one-offs)).
- **Program rules are shared** between commands and scripts' `@programs`; a script's network is a rule for that script; a command asks for the network with `network: true`.
- **Every program in a line must be allowed**; interpreters on hidden code, destructive lines and lines that can't be classified ask every time.
- **No seeded rules**: the list starts empty.
- **"Ask first: Never" can't be set** on `scripts__run` and `scripts__command`.
- **Deleting and overwriting in `sandbox/` by a saved script doesn't ask**; Undo by hard-link snapshots covers what it deleted or replaced, and says plainly what it can't (changes in place, anything sent).
- **A file outside `sandbox/`**: Jarvis says to move it there; for a text file it offers to copy it, and only does on a yes.
- **Adding folders beyond `sandbox/` is Later**: the list exists from the start, the Add button doesn't.
- **The screen is Assistant → Scripts**; a failure notifies once by default (`untilAcknowledged` when asked); changing an allowed script's code doesn't ask again; the Write switch off stops every run, one-offs included.

**In the build (2026-12-03), decided by the builder for review:**

- **Open question 1, settled**: a one-off may name files from the workspace (`read: ['weight.md']`), bound read-only for that run only (each must be a file in the workspace, not under a dot name; up to 20). It still has no network, no programs, and writes nothing (`sandbox/` is read-only for it).
- **Open question 2, settled**: the hard-link snapshot is built as designed; each run records how long its snapshot took (`undo.ms`, `undo.files`) and logs it (`snapshotMs`), to measure on the real folder before changing anything.
- **The tool contract** gained, beside `readOutside`, `outside` and Always: **`asksByRule`** on a tool (it asks by its own rules, so "Never" is refused with `api.tool.asksByRule`; the tool view says `neverRefused`) and **`unattended`** in `ToolContext` (a scheduled task's reply), so a tool can refuse what would need someone to answer.
- **The route refuses Always** for a call that didn't offer it: `400 api.conversation.alwaysNotOffered`.
- **A program that isn't installed** where the sandbox can run it is refused when a script naming it is saved, and on every run, so a schedule isn't made for it.
- **Moving or copying one named file onto a name that doesn't exist** (`mv a.txt b.txt` with no `b.txt`) isn't destructive; onto one that exists, or with a glob or several sources, it is.
- **Memory without the user's systemd**: `prlimit --data` on commands only; a script has Node's heap limit. Never a run without bubblewrap.
- **`HOME` and `TMPDIR` are the scratch `/tmp`** (a tmpfs, gone with the run); a script's state folder is `JARVIS_STATE`.
- **"Changed since you allowed it"** is kept per script in the database (`assistant.script`: the code's hash when you last allowed it).
- **Run ids** are the usual generated ids, not small counters (`run 41` in the examples reads as a long number).
- **`script.keepRuns` is by kind** (`{ script: 20, oneoff: 50, command: 100 }`).
- **The External and Destructive switches don't apply to Run on the Scripts screen**: they limit the model; the provider's switch stops screen runs too.
- **A script schedule has `failures`** (in a row; five pause it, resuming resets it), and its `title` may be left out (the script's name).
- **The scripts tools aren't added to an agent made before them**, as for any new tool: an agent has exactly the tools it lists; pick them on AI → Agents.
- **A file that isn't text on Workspace** (a video, an archive, a file too large to show) is shown by its name, type and size, and the bubble is told its path, type and size, so "extract the audio from this" works on it.
- **Run on the screen** saves its rules (Always) by default; the dialog shows only when something isn't allowed yet.

## Open questions

None left: both are settled above.

<details><summary>As they were asked</summary>

1. **Exact answers over notes outside `sandbox/`** ("what's my average weight in weight.md for October?"). A one-off can't see `weight.md` now. _Recommendation_: let a one-off name files from the workspace to read (`read: ['weight.md']`), bound read-only for that run only. A one-off has no network, no programs and writes nothing, and the model can read those files with `workspace__read` anyway, so nothing new is exposed. Until then the model reads the file and does the sum in the one-off's code.
2. **Undo for a big `sandbox/`**: hard links are cheap, but walking 20,000 files before each run isn't free, and the snapshot keeps deleted files' space for 7 days. _Recommendation_: build it as designed and measure on the real folder; if it is slow, snapshot only the folders a command names, and say "no undo" for the rest.

</details>

## Later

- **More allowed folders** (`~/Videos`, a project folder), added on the screen only, read-only or read-write, never the home folder itself or the data folder; with paths named as `@videos/…` or by their real path, and the undo snapshot per folder.
- **Exact before-images** with bubblewrap's overlay (in-place changes undone too), and the workspace's **file history** in the ledger.
- **Secrets for scripts**: when the Vault keeps API keys, `@secret name`, allowed once, in its environment, filtered from its output.
- **npm packages** in scripts: a `scripts/package.json` installed from the screen.
- **The network limited to named hosts**, in place of all or nothing.
- **Programs outside `/usr`** (snaps, `~/.local/bin`) as folders you add read-only.
- **Live output** on the screen while a run goes on; **editing and test runs** on the Scripts screen.
- **Scripts that talk back** (a notification or a question from inside a run).
- **Triggers other than time**: a file dropped in `sandbox/inbox/`, new mail; with the [plugin host's events](plugins.md#the-host).
- **Cron's other forms** ("the last Friday of the month"), and a script after another.
- **Long-running scripts** (watchers): v1's services, a design of their own if ever needed.
- **A plugin** in v3, when Schedules is one and the host has routes.
