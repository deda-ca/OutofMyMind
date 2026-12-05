# Workspace

**Assistant → Workspace** (`/assistant/workspace`) shows the files Jarvis keeps with its Workspace tool: the text files in the data folder's `workspace/` ([Tools → Built-in tools](tools.md#built-in-tools)). The folder is a tree in the right-hand panel; a file opens in the page, shown as on [Read aloud](reading.md), read aloud with the sentence and word highlighted, and editable.

## On screen

- **The tree** (right-hand panel). Folders first, then files, by name. A click on a folder opens or closes it; a click on a file opens it. **Open every folder** and **Close every folder** are by the panel's title, with **Reload** (to see a file Jarvis just wrote; the open file is read again too, unless it has changes waiting). The folders open are remembered in this browser (`localStorage`, `jarvis.workspace.expanded`); opening a file opens the folders it is in.
- **The last file opens again.** The open file is in the URL (`?path=recipes/soup.md`) and remembered (`jarvis.workspace.last`); coming back to Workspace opens it, if it is still there.
- **The path.** The page's header shows the open file's path in the workspace in place of its name (`recipes/soup.md`, as in the URL and Jarvis's Workspace tool): the folders in a lighter grey, then the name. A long path is cut with an ellipsis, the folders first so the name stays, the whole in its tooltip. A button right after it copies it. With no file open the header says Workspace.
- **The viewer.** Markdown, `.txt` and files without an extension are shown as Markdown (a ` ```mermaid ` block as its diagram, as in a message: [Conversations → Markdown](conversations.md#markdown)); anything else (`.csv`, `.json`) is shown exactly as written, in a code block (and so isn't read aloud).
- **Reading aloud.** The player is Read aloud's: ⏮, Play / Pause / Resume, ⏹, ⏭, where it is, the voice button, A− and A+ (remembered as `jarvis.workspace.zoom`), and the same keys (Space, ← →, + −). A **double click on a word** reads from there. Reading goes on when the page is left, on the Jarvis bubble, whose title chip comes back here. Where reading stopped isn't kept: a file opens at its start.
- **Tasks.** A task in Markdown (`- [ ] eggs`, `- [x] milk`; a shopping list) shows a box in place of its bullet, a done one greyed and struck through. A click on the box (or Space or Enter on it) ticks or unticks it: its line changes from `[ ]` to `[x]` and back, saved as an edit is. The boxes are matched to the lines top to bottom (`toggleTask`, `common/workspace.ts`; lines in a fenced code block aren't tasks); if the file has more or fewer task lines than boxes shown (Markdown read another way), nothing changes and the page says to tick it with Edit. The box is a `<span role="checkbox">`, not an `<input>`, which `markdown.ts` removes; in a conversation the box shows but can't be ticked.
- **Editing.** **Edit** shows the text in a box, saved 0.8 s after the last keystroke (as is); **Done** shows it again. There is no New, rename or delete yet: Jarvis's tool makes and deletes files.
- **Audio and video** play in the page, in the browser's own player: see [Audio and video](#audio-and-video).
- **A file that isn't text** (an archive, a PDF, a video the browser can't play; or a text file over 256 KB): the page shows its name, its type (from its extension: "MP4 file") and its size, with a line saying Jarvis can work on it ("extract the audio from this"); it can't be edited or read aloud (`state.other` in `common/workspace.ts`). Its path still goes to the bubble.
- **The bubble** is told which file is open, by its path, and its text, so "add eggs to this" means this file (`useScreen`, `fileScreen`). For a file that isn't text, its path, type and size, and that a script or command can work on it ([Scripts](scripts.md#worked-through-extract-the-audio)).
- **`sandbox/` and `scripts/`** are made at start by [Scripts and commands](scripts.md): `sandbox/` is the one folder scripts and commands see (drop things in for Jarvis), `scripts/` holds the saved scripts. Both show in the tree like any folder; the Workspace tools read `scripts/` but never write or delete there (`scripts__save` does).

## Images and links

A file can show images and link to other files in the folder, as Markdown writes them:

- `![Soup](images/soup.jpg)` shows the image in place. The path is looked for **from the file's own folder first** (Markdown's meaning: `images/soup.jpg` beside `recipes/soup.md`), **then from the top of the workspace** (as Jarvis often writes it: `recipes/images/soup.jpg`); `/recipes/…` is from the top only. PNG, JPEG, GIF, WebP, AVIF and BMP, up to 20 MB; not SVG, which can carry a script. An image that isn't there shows a small broken-image mark, its path in the tooltip. In a message, see [In a conversation](#in-a-conversation).
- `[Bread](bread.md)` opens that file here, found the same way; the tree opens its folders, highlights it and scrolls to it. A link to a file that isn't there says so. A link to the web (`https://…`) opens in a new tab, as before.
- **Getting an image in.** Give Jarvis the photo in a conversation and ask it to keep it with the recipe: `workspace__save_attachment` copies it into the folder as it is, and Jarvis links it from the Markdown ([Tools → Built-in tools](tools.md#built-in-tools)). The text tools refuse an image's name, so the model can't write a note where the picture should be (as it once did: a 45-byte `.jpg` saying `[Image stored: …]`).
- An image file picked in the tree (or linked to) is shown on its own; it can't be edited or read aloud.

How: the route needs the access token, which an `<img>` can't send, so `renderMarkdown(text, { file: true })` (`markdown.ts`) leaves an image at a path as an empty placeholder, `<span class="md-image" data-src="…">`, and the page fills it with the image it fetched (`GET /assistant/workspace/image`), shown from an object URL (`createFileImages`, `fillImage`, freed when the page closes). An image on the web stays a link: nothing is loaded from elsewhere. The paths are worked out in `resolveFilePath` (`common/workspace.ts`), which only answers a path the tree has.

### In a conversation

A message on the Conversations screen shows a workspace image in place too, so when Jarvis saves a photo and says `![Soup](recipes/images/soup.jpg)`, the photo is there in its reply (and in yours, if you write one).

- **What counts as a workspace path:** an image at a path, not an address, read **from the top of the workspace**, as the Workspace tools name files and as `save_attachment` tells Jarvis to link them: `recipes/images/soup.jpg`, also `/recipes/images/soup.jpg` and `./recipes/…`; `%20` is a space, `?…` and `#…` are dropped. A path that climbs out (`../x.png`) or isn't an image (by its extension, as above) isn't fetched. A message has no folder of its own, so there is no "from the file's folder first".
- **An image on the web** (`https:`, `//host`, `data:`) stays a link, as everywhere: nothing is loaded from elsewhere. Raw `<img>` in a message is still removed (DOMPurify's forbidden tags are unchanged).
- It fits the message: at most its width and `min(24rem, 60vh)` high; a click opens it full size in a new tab. One that isn't there (or can't be fetched) shows a small image mark with its description or path, and the path in the tooltip, not a broken image.
- **Fetched once** per page: the screen keeps each image's object URL while it is open (a reply re-rendered as it is written, or the conversation opened again, uses the same one), forgets one when Jarvis changes that file, and frees them all when the screen closes.

How: `ConversationPage` provides `MESSAGE_IMAGES` (`components/message-images.ts`) with `createMessageImages` (`common/workspace.ts`: `messageImagePath`, then `createFileImages` and `fillImage`, as above). `MarkdownText` under it renders with `renderMarkdown(text, { localImages: true })`, which makes the placeholders but leaves tasks unticked (only a file's can be ticked), and hands each new placeholder to it after each render. The rule for which src is a workspace image is `messageImagePath` in `@jarvis/shared`, the server's too. **Where no page provides it, every image is a link**: the [bubble](bubble.md) and a transcript's minutes.

**On the phone.** The [`/android` page](android.md#the-page-as-built) has no credential to fetch with (its one credential, the device token, is the shell's and opens only the listen socket: [Authentication → Device tokens](auth.md#device-tokens)), so the server pushes the images its messages show on that socket, up to 3 MB each, once a connection, and the page shows them from those ([Jarvis for Android → Images](android.md#images)).

## Audio and video

An audio or video file picked in the tree (or linked to) plays in the page, in the browser's own `<video>` or `<audio>` player; no package does the decoding. The tree marks them with a film or a sound icon.

- **What plays:** MP4 and M4V, WebM, OGV, MOV and MKV (video, when the browser has the codec: H.264, VP9, AV1); MP3, M4A, AAC, Ogg, Opus, WAV, FLAC and WEBA (audio). AVI, WMV and the like don't play in a browser: the page says so and suggests asking Jarvis to convert it ([Scripts](scripts.md)). The list is `FILE_MEDIA_TYPES` (server) and `MEDIA_TYPES` (`common/workspace.ts`), kept in step.
- **Any size, at once.** The file isn't fetched whole: the player asks for it in pieces (HTTP `Range`, `206 Partial Content`) as it plays and when it seeks, so a two-hour film starts at once and jumps anywhere.
- **Keys:** Space plays or pauses, ← and → go back or forward 5 seconds (outside the player; on it, the browser's own keys). Playing stops reading aloud.
- **In a file:** `![Talk](clips/talk.mp4)` shows a player in place, found as an image is.
- It can't be edited or read aloud. The bubble is told it is audio or video, with its type and size.

How: a `<video src>` can't send the access token, so the page asks `GET /assistant/workspace/media-link?path=` for a **link token** for that one file ([Authentication → Link tokens](auth.md#link-tokens)), and plays `GET /assistant/workspace/media?path=&token=` (`api.workspace.mediaUrl`). That route is public but checks the token: for this file, and a session still signed in. It sends the file with Express's `sendFile` (ranges, `ETag`, `Last-Modified`), only for the types above, with `nosniff` and `Content-Security-Policy: default-src 'none'; sandbox`, so nothing in the folder can be served from it as a page. The token lasts 6 hours; if a request is refused (a long pause), the player gets a new link once and carries on from where it was.

## A change made meanwhile

Jarvis can write a file while it is open here. The Workspace tools tell the open screens which file they wrote, added to, saved an attachment as, or deleted (a `workspace` event on the event stream, [Notifications → The Jarvis screen](notifications.md); `onFileChange`, published in `models/index.ts`), and the page (`store.changed`):

- reads the tree again, and forgets that image if it had fetched it;
- **shown**, with nothing waiting to be saved: shows the file's new text (a deleted file says so);
- **being edited**, or with a change waiting (a box just ticked): asks **Reload** or **Keep mine** at once, as below, and saves nothing more until then, so nothing more is typed over Jarvis's change. If the text is what is here already, only when it changed is taken.

Only Jarvis's changes are told: a save from this page (or another screen) isn't, so another tab open on the file finds out at its next save, as below.

Each save sends `updatedAt`, when the file last changed as the page knows it; if the file changed since, the save is refused (`409 api.workspace.changed`), nothing more is saved, and the page asks: **Reload** (the file as it is now; what was typed is dropped) or **Keep mine** (saved over it, without `updatedAt`).

## The rules

The screen and the Workspace tool share them (`apps/server/src/utility/workspace-folder.ts`): a path is relative to `workspace/` and can't leave it (no `..`, no absolute path, no symbolic link out, `400 api.workspace.badPath`); dot names are hidden and refused; only text (UTF-8, no NUL) is shown (`422 api.workspace.notText`); a file is at most 256 KB (`422 api.workspace.tooLarge`). A save writes to a temporary file renamed over the file, so a crash can't leave half of it. A save only changes a file that is there (`404 api.workspace.notFound`).

## Routes

| Route                                                | Body / query                           | Answer                                                                                                                                                                                             |
| ---------------------------------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /assistant/workspace`                           |                                        | Every file and folder: `{ path, folder, bytes, updatedAt }`, by path.                                                                                                                              |
| `GET /assistant/workspace/content`                   | `?path=recipes/soup.md`                | `{ path, text, bytes, updatedAt }`.                                                                                                                                                                |
| `GET /assistant/workspace/image`                     | `?path=recipes/images/soup.jpg`        | The image's bytes, with its type and `nosniff`; `422 api.workspace.notImage` for anything else.                                                                                                    |
| `GET /assistant/workspace/media-link`                | `?path=clips/talk.mp4`                 | `{ token, expireAt }`: a link token for that file; `422 api.workspace.notMedia`, `404 api.workspace.notFound`.                                                                                     |
| `GET /assistant/workspace/media`                     | `?path=clips/talk.mp4&token=…`         | The file, in pieces (`Range`), with its type, `nosniff` and a sandbox. Public, with the link token: `401` without a right one.                                                                     |
| `PUT /assistant/workspace/content`                   | `{ path, text, updatedAt?, version? }` | `{ success, bytes, updatedAt }`; `409 api.workspace.changed` when it changed since `updatedAt`. `version`: a save you mean (Ctrl+S, Save), a version in its history; without it an autosave, none. |
| `POST /assistant/workspace/version`                  | `{ path }`                             | `{ success, versioned }`: what was autosaved since the file's last version made one (the file left, the page closed).                                                                              |
| `GET /assistant/workspace/file`                      | `?path=notes.md`                       | The file's record in its history: `{ id, path, bytes, type, kept }`; `404 api.workspace.noHistory`.                                                                                                |
| `GET /assistant/workspace/file/:id/version/:version` |                                        | One version: `{ id, version, path, bytes, type, deleted, text }` (`text` null when not kept, or not text); `404 api.workspace.versionGone`.                                                        |
| `GET /assistant/workspace/trash`                     |                                        | The [Trash](#trash), newest first: `{ id, path, bytes, type, deletedAt, by, conversationId? }` (`id`: the file's record).                                                                          |
| `POST /assistant/workspace/trash/:id/restore`        | `{ as? }`                              | `{ success, path }`; `409 api.workspace.pathTaken` (`{ name }`) when another file holds the path, `404 api.workspace.notInTrash`, `400 api.workspace.badPath`.                                     |
| `DELETE /assistant/workspace/trash`                  |                                        | Empty trash: `{ success, removed }`. The moved files deleted for good; the deleted text files too when `workspace.trash.emptyText` is on.                                                          |

The PUT takes a 1 MB body (a 256 KB file, escaped as JSON).

## The parts

| File                                                                                 | Role                                                                                                                              |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server/src/utility/workspace-folder.ts`                                        | The folder's rules, shared with the Workspace tool: resolving a path, walking the folder, the atomic write.                       |
| `apps/server/src/types/workspace.ts`, `models/workspace.ts`                          | The schemas and the model (`WorkspaceModel`).                                                                                     |
| `apps/client/src/pages/assistant/WorkspacePage.vue`                                  | The page: player, viewer, editor, the change-made-meanwhile choice.                                                               |
| `apps/client/src/pages/assistant/WorkspaceTree.vue`                                  | The tree in the panel.                                                                                                            |
| `apps/client/src/pages/assistant/common/workspace.ts`                                | The store (open, edit, save, save a version, leave, reload, keep mine) and the tree helpers, tested in `tests/workspace.test.ts`. |
| `apps/server/src/models/workspace-history.ts`                                        | The files' history (`WorkspaceHistory`): versions, the watcher, the start's comparison, undo written back.                        |
| `apps/server/src/utility/folder-watcher.ts`                                          | The folder watcher (recursive `fs.watch`, batched), for the history and later Search.                                             |
| `apps/client/src/pages/assistant/WorkspaceFileHistory.vue`, `common/file-history.ts` | A file's History: its changes, Show (the line diff, `diff`), Undo and Restore.                                                    |
| `apps/client/src/pages/assistant/WorkspaceTrash.vue`                                 | The [Trash](#trash): the list, Restore (another name when taken: `restoreName`), Empty trash.                                     |

## Undo

Built 2026-12-05 ([Ledger DB → The workspace's history](ledger-db.md#the-workspaces-history), step 10). Each file is a record in the ledger (`workspace.file`), its bytes in `workspace.content`; the file stays a plain file here.

- **Typing autosaves and makes no version.** **Ctrl+S** (or **Save**) makes one; so do leaving the file (another file, another screen, the page closed) and 10 minutes of autosaves without one. "Saved" shows for a moment after a version.
- **Each change by Jarvis** (a Workspace tool's write, append, attachment saved, delete) is a version at once, in a change with its conversation: "undo that" takes it back.
- **A change outside Jarvis** (your editor, a script, a copy) is seen by the folder watcher and is a version by you, "outside Jarvis"; saves closer than 30 seconds are one. What changed while Jarvis was stopped is found at start.
- **History** on the toolbar shows the file's changes, newest first, each with Undo, **Show** (what that version changed, line by line) and **Restore**. Undo and Restore write the file back on disk; an undo is refused when the file changed since, even in your editor.
- **What isn't kept**: only text (by MIME type) up to 1 MB keeps its content, by the settings `workspace.history` (`types`, `maxBytes`, `days`; System → Configuration). An image or a large file gets a record of its details, so its History lists its changes but can't put one back; deleted, it is moved to the [Trash](#trash) (a Workspace tool doesn't ask first). Versions are kept 90 days, the newest of each file always.
- The change check above still keeps an edit here and a write by Jarvis from overwriting each other unseen.

## Trash

> **Status: built (2026-12-05), from the owner's decisions the same day. The choices made building it are in [Choices](#choices-made-building-it); [What to try](#what-to-try-the-trash) is the owner's.**

A deleted file can come back, whatever its kind. Nothing deleted through Jarvis is gone at once.

- **A deleted text file** (any file whose content its history keeps: `workspace.history.types`, up to `maxBytes`) comes back **from its history**: its record's last version before the delete. Nothing new is stored.
- **Any other file** (an image, a film, a large file: a record of its details only) is **moved** to `system/trash/` instead of deleted, with a small record in the ledger, `workspace.trash`: its original path, who deleted it, when, and the conversation, if any. Restore moves it back.
- **Outside Jarvis** (your own file manager, a script): a delete there can't be caught. The OS's own trash covers those, and a text file still has its history, so it is in the Trash list all the same; an image deleted there is gone (its History says it was deleted).

### On screen: Assistant → Workspace → Trash

**Trash** (the bin by the tree's title, beside Reload) shows the trash in place of the file: one list for both kinds, newest first, each with its path, when it was deleted, by whom, its size, and **Restore**. The screen doesn't show which kind each is.

- **Restore** puts it back at its path, and opens it. If another file holds that path now, the row asks for another name (the path offered with " (restored)" before the extension) and restores it there.
- **Empty trash** asks first, and then deletes the moved files for good. **Whether it also forgets the deleted text files is a setting**, `workspace.trash.emptyText` (off by default, decided by the owner 2026-12-05): on, their history is purged from the ledger too (as a purge on History is), so the list is empty after it; off, they stay in the list, restorable, until their history lets them go (`workspace.history.days`, 90 by default). It is the one permanent delete.
- **How long things stay is set by the owner** on System → Configuration (the Trash's **Trash settings** link): `workspace.trash.days` for moved files (30), `workspace.history.days` for deleted text files (90), and `workspace.trash.emptyText`.
- The list is read again when a file is deleted or restored meanwhile (the `workspace` event).

### Emptied by age

- **`workspace.trash.days`** (a setting in `SettingsSchema`, System → Configuration, default **30**): a moved file deleted longer ago than that is deleted for good, with its record. The check runs at start and then once a day (a timer in `WorkspaceModel`, so it runs whether or not backups are on).
- A deleted text file goes with its history, by `workspace.history.days` (90 by default), at compaction: until then it is restorable, so the list shows it.

### By voice

Two Workspace tools, beside `delete`:

- **`workspace__trash`** (read): what is in the trash, newest first, with when and who: "what's in the trash?".
- **`workspace__restore`** (write, `path`, `as?`): "restore photo.jpg" puts back the newest deleted file at that path. When the path is taken it changes nothing and answers with the clash, so Jarvis asks for another name and calls it again with `as`.
- **`workspace__delete` no longer asks** for a file whose content isn't kept: every delete can be restored now. Its description says where it goes.
- Emptying the trash is not a tool: it is on the screen only.

### Undo

- **A delete that moves a file is one change**: the file's record deleted and the trash's record added, by Jarvis with its conversation. History reads "Jarvis deleted the file 'photo.jpg' (in the trash)" (its action `workspace.trash`).
- **Undo** puts the file's record back; `WorkspaceModel` (which follows the database's undos, [Ledger DB → When a version is made](ledger-db.md#when-a-version-is-made)) moves the file back from the trash and drops the trash's record. Refused (`409 api.workspace.notKept`) once the file left the trash (emptied, by hand or by age).
- **The other way too**: an undo or a redo that deletes a file without content (undoing Jarvis's `save_attachment`, say) moves it to the trash rather than refusing.
- **Restore from the Trash** is a change like any ("You restored the file 'photo.jpg'"), undone by moving the file back to the trash.

### Choices (made building it)

- **One key for both kinds**: an item is named by its file's record id (`workspace.file`), the same for a text file and a moved one, so `POST /assistant/workspace/trash/:id/restore` restores either. The trash's records name the file's record (`file`).
- **`workspace.trash` keeps no history** (`history: 'none'`): undo passes over it, and the file's record carries the undo. Its records are few and small, loaded at open.
- **A moved file is kept as `system/trash/<key>/<name>`**: a folder each, its own name kept, so the folder reads by hand too. `<key>` is the time and a few random characters.
- **The order**: the change is written first, then the file is moved, as a delete is. A crash between is put right at start (a file at a trashed record's path with its bytes is moved to the trash), as a delete's is. A folder in `system/trash/` with no record (left by a crash the other way) is deleted with the old ones once it is older than the days.
- **Restore checks the path first** (`409 api.workspace.pathTaken` with `{name}`), then moves the file back and writes the change; a change that fails moves it back to the trash.
- **The trash is in the backups**, as the rest of `system/` that isn't left out.
- **A trashed file's record isn't continued** by a new file at its path (as a deleted text file's is): the new file is a record of its own, so the one in the trash stays in the list, and restoring it there asks for another name.
- **Restore by voice finds the file** by its path as the list gives it, then with `.md` added, then by its name alone when only one file in the trash has it ("restore photo.jpg" for `pics/photo.jpg`). Its `as` keeps the file's extension when none is given, and can't go into `scripts/` (as the other Workspace tools can't).
- **A restored file opens** on the screen, and the Trash closes. A file restored keeps its type; a text file restored is versioned by the settings as they are now.
- **`workspace__trash` lists the 50 newest**, with how many more.
- **`workspace.trash.days` changed** applies from the next daily check (or the next start), not at once.
- **Empty trash purges** the deleted text files' records only when `workspace.trash.emptyText` is on (the ledger's purge: a change of its own, which can't be undone). Their contents go at the next compaction (`keptBy`).
- **`workspace__delete` stays `destructive`** (its effect on the Tools screen), though it no longer asks by its own rule: the owner's setting for destructive tools still applies.

### What to try (the trash)

1. **An image, deleted and restored**: "save this photo as pics/cat.jpg", then "delete pics/cat.jpg". Jarvis doesn't ask. The file is gone from the tree, and is in `system/trash/<key>/cat.jpg`. System → History says "Jarvis deleted the file 'pics/cat.jpg' (in the trash)". Open **Trash** (the bin by the tree's title): it is there, with when, by Jarvis, and its size. **Restore**: it is back in the tree, opened.
2. **Undo**: delete it again ("delete pics/cat.jpg"), then "undo that": it is back, and the Trash is empty. Undo the undo (Redo on History): it is in the trash again.
3. **A text file**: "delete old-notes.md". It is in the Trash too, beside the image. Restore it: its text is back. Delete a note in your own file manager: it is in the Trash within a second or two, by you.
4. **A path taken**: delete `pics/cat.jpg`, then save another photo as `pics/cat.jpg`. Restore the first from the Trash: the row says the path is taken and offers `pics/cat (restored).jpg`; **Restore as** puts it there.
5. **By voice**: "what's in the trash?", then "restore cat.jpg". With its path taken, Jarvis says so and asks for another name.
6. **Empty trash**: it asks; then `system/trash/` is empty and the moved files can't be brought back. Deleted text files stay in the list, restorable, unless `workspace.trash.emptyText` is on, when they go too.
7. **By age**: on System → Configuration, `workspace.trash.days` (30). Files moved to the trash longer ago than that are deleted at the next start, or the next daily check.

## Later

- New file and new folder, rename, move and delete from the tree.
- Where reading stopped, kept per file.
- Reloading the tree by itself when Jarvis writes a file (an event, as transcripts and people have).
