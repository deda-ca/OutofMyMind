# Files

**Assistant → Files** (`/assistant/file`) shows the files Jarvis keeps with its Files tool: the text files in the data folder's `files/` ([Tools → Built-in tools](tools.md#built-in-tools)). The folder is a tree in the right-hand panel; a file opens in the page, shown as on [Read aloud](reading.md), read aloud with the sentence and word highlighted, and editable.

## On screen

- **The tree** (right-hand panel). Folders first, then files, by name. A click on a folder opens or closes it; a click on a file opens it. **Open every folder** and **Close every folder** are by the panel's title, with **Reload** (to see a file Jarvis just wrote; the open file is read again too, unless it has changes waiting). The folders open are remembered in this browser (`localStorage`, `jarvis.file.expanded`); opening a file opens the folders it is in.
- **The last file opens again.** The open file is in the URL (`?path=recipes/soup.md`) and remembered (`jarvis.file.last`); coming back to Files opens it, if it is still there.
- **The path.** The page's header shows the open file's path in the files folder in place of its name (`recipes/soup.md`, as in the URL and Jarvis's Files tool): the folders in a lighter grey, then the name. A long path is cut with an ellipsis, the folders first so the name stays, the whole in its tooltip. A button right after it copies it. With no file open the header says Files.
- **The viewer.** Markdown, `.txt` and files without an extension are shown as Markdown; anything else (`.csv`, `.json`) is shown exactly as written, in a code block (and so isn't read aloud).
- **Reading aloud.** The player is Read aloud's: ⏮, Play / Pause / Resume, ⏹, ⏭, where it is, the voice button, A− and A+ (remembered as `jarvis.file.zoom`), and the same keys (Space, ← →, + −). A **double click on a word** reads from there. Reading goes on when the page is left, in the floating player, which comes back here. Where reading stopped isn't kept: a file opens at its start.
- **Tasks.** A task in Markdown (`- [ ] eggs`, `- [x] milk`; a shopping list) shows a box in place of its bullet, a done one greyed and struck through. A click on the box (or Space or Enter on it) ticks or unticks it: its line changes from `[ ]` to `[x]` and back, saved as an edit is. The boxes are matched to the lines top to bottom (`toggleTask`, `common/file.ts`; lines in a fenced code block aren't tasks); if the file has more or fewer task lines than boxes shown (Markdown read another way), nothing changes and the page says to tick it with Edit. The box is a `<span role="checkbox">`, not an `<input>`, which `markdown.ts` removes; in a conversation the box shows but can't be ticked.
- **Editing.** **Edit** shows the text in a box, saved 0.8 s after the last keystroke (as is); **Done** shows it again. There is no New, rename or delete yet: Jarvis's tool makes and deletes files.
- **A file that isn't text** (a video, an archive, a PDF; or a text file over 256 KB): the page shows its name, its type (from its extension: "MP4 file") and its size, with a line saying Jarvis can work on it ("extract the audio from this"); it can't be edited or read aloud (`state.other` in `common/file.ts`). Its path still goes to the bubble.
- **The bubble** is told which file is open, by its path, and its text, so "add eggs to this" means this file (`useScreen`, `fileScreen`). For a file that isn't text, its path, type and size, and that a script or command can work on it ([Scripts](scripts.md#worked-through-extract-the-audio)).
- **`sandbox/` and `scripts/`** are made at start by [Scripts and commands](scripts.md): `sandbox/` is the one folder scripts and commands see (drop things in for Jarvis), `scripts/` holds the saved scripts. Both show in the tree like any folder; the Files tools read `scripts/` but never write or delete there (`scripts__save` does).

## Images and links

A file can show images and link to other files in the folder, as Markdown writes them:

- `![Soup](images/soup.jpg)` shows the image in place. The path is looked for **from the file's own folder first** (Markdown's meaning: `images/soup.jpg` beside `recipes/soup.md`), **then from the top of the files folder** (as Jarvis often writes it: `recipes/images/soup.jpg`); `/recipes/…` is from the top only. PNG, JPEG, GIF, WebP, AVIF and BMP, up to 20 MB; not SVG, which can carry a script. An image that isn't there shows a small broken-image mark, its path in the tooltip.
- `[Bread](bread.md)` opens that file here, found the same way; the tree opens its folders, highlights it and scrolls to it. A link to a file that isn't there says so. A link to the web (`https://…`) opens in a new tab, as before.
- **Getting an image in.** Give Jarvis the photo in a conversation and ask it to keep it with the recipe: `files__save_attachment` copies it into the folder as it is, and Jarvis links it from the Markdown ([Tools → Built-in tools](tools.md#built-in-tools)). The text tools refuse an image's name, so the model can't write a note where the picture should be (as it once did: a 45-byte `.jpg` saying `[Image stored: …]`).
- An image file picked in the tree (or linked to) is shown on its own; it can't be edited or read aloud.

How: the route needs the access token, which an `<img>` can't send, so `renderMarkdown(text, { localImages: true })` (`markdown.ts`) leaves an image at a path as an empty placeholder, `<span class="md-image" data-src="…">`, and the page fills it with the image it fetched (`GET /assistant/file/image`), shown from an object URL (`createFileImages`, freed when the page closes). An image on the web stays a link, and in conversations every image is still a link: nothing is loaded from elsewhere. The paths are worked out in `resolveFilePath` (`common/file.ts`), which only answers a path the tree has.

## A change made meanwhile

Jarvis can write a file while it is open here. The Files tools tell the open screens which file they wrote, added to, saved an attachment as, or deleted (a `file` event on the event stream, [Notifications → The Jarvis screen](notifications.md); `onFileChange`, published in `models/index.ts`), and the page (`store.changed`):

- reads the tree again, and forgets that image if it had fetched it;
- **shown**, with nothing waiting to be saved: shows the file's new text (a deleted file says so);
- **being edited**, or with a change waiting (a box just ticked): asks **Reload** or **Keep mine** at once, as below, and saves nothing more until then, so nothing more is typed over Jarvis's change. If the text is what is here already, only when it changed is taken.

Only Jarvis's changes are told: a save from this page (or another screen) isn't, so another tab open on the file finds out at its next save, as below.

Each save sends `updatedAt`, when the file last changed as the page knows it; if the file changed since, the save is refused (`409 api.file.changed`), nothing more is saved, and the page asks: **Reload** (the file as it is now; what was typed is dropped) or **Keep mine** (saved over it, without `updatedAt`).

## The rules

The screen and the Files tool share them (`apps/server/src/utility/files-folder.ts`): a path is relative to `files/` and can't leave it (no `..`, no absolute path, no symbolic link out, `400 api.file.badPath`); dot names are hidden and refused; only text (UTF-8, no NUL) is shown (`422 api.file.notText`); a file is at most 256 KB (`422 api.file.tooLarge`). A save writes to a temporary file renamed over the file, so a crash can't leave half of it. A save only changes a file that is there (`404 api.file.notFound`).

## Routes

| Route                         | Body / query                    | Answer                                                                                     |
| ----------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------ |
| `GET /assistant/file`         |                                 | Every file and folder: `{ path, folder, bytes, updatedAt }`, by path.                      |
| `GET /assistant/file/content` | `?path=recipes/soup.md`         | `{ path, text, bytes, updatedAt }`.                                                        |
| `GET /assistant/file/image`   | `?path=recipes/images/soup.jpg` | The image's bytes, with its type and `nosniff`; `422 api.file.notImage` for anything else. |
| `PUT /assistant/file/content` | `{ path, text, updatedAt? }`    | `{ success, bytes, updatedAt }`; `409 api.file.changed` when it changed since `updatedAt`. |

The PUT takes a 1 MB body (a 256 KB file, escaped as JSON).

## The parts

| File                                              | Role                                                                                                    |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `apps/server/src/utility/files-folder.ts`         | The folder's rules, shared with the Files tool: resolving a path, walking the folder, the atomic write. |
| `apps/server/src/types/file.ts`, `models/file.ts` | The schemas and the model (`FileModel`).                                                                |
| `apps/client/src/pages/assistant/FilePage.vue`    | The page: player, viewer, editor, the change-made-meanwhile choice.                                     |
| `apps/client/src/pages/assistant/FileTree.vue`    | The tree in the panel.                                                                                  |
| `apps/client/src/pages/assistant/common/file.ts`  | The store (open, edit, save, reload, keep mine) and the tree helpers, tested in `tests/file.test.ts`.   |

## Undo

A save replaces the file: there is no history yet. The change check above keeps an edit here and a write by Jarvis from overwriting each other unseen. When undo is built ([The Jarvis bubble → Later](bubble.md#later)), a save would keep the text it replaced, as Memory does.

## Later

- New file and new folder, rename, move and delete from the tree.
- Where reading stopped, kept per file.
- Reloading the tree by itself when Jarvis writes a file (an event, as transcripts and people have).
