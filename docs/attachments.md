# Files in conversations

> **Status: built.** Files dropped on the message box (or pasted, or chosen with the paperclip) are kept on the server and sent to the model with the message. The model saves one into the workspace with `workspace__save_attachment`, by its `id` ([Tools → Built-in tools](tools.md#built-in-tools)).

A message to Jarvis can carry files: up to **10 per message**, up to **20 MB each**. The domain name is **attachment** (`Attachment`, `AttachmentModel`, `/assistant/attachment`, `api.attachment.*`, `api.attachment`): `File` is the browser's own type.

## How it works

```mermaid
sequenceDiagram
    participant C as Client (message box)
    participant S as Server
    participant E as Engine
    C->>S: POST /assistant/attachment?name=notes.md (the file's bytes)
    S-->>C: 201 { attachment }  (kept in <data>/system/media/attachments/<id>/)
    C->>S: POST /assistant/conversation/:id/message { text, attachments: [id] }
    S->>E: chat: the files as <file> blocks (and images as image parts), then the text
    E-->>C: the reply, streamed
```

1. **A file is sent to the server as soon as it is added**, not with the message. Its chip on the message box shows a spinner until it is kept, and Send waits for it. Taking the chip off cancels the upload, or deletes the kept file.
2. **Send names the files by id.** The message keeps a copy of each file's description (`Attachment`: name, type, size, kind, pages), so the transcript shows them even if a file is deleted later. The text may be empty when there are files.
3. **The reply** is asked for with every message's files read again from the folder, so the model sees them on every turn, not just the first.
4. **Deleting a conversation deletes the files its messages carried.**

## What the model is given

What a file is, its **kind**, is decided once, from its bytes, when it is added (`classify`, `models/attachment.ts`):

| Kind    | Recognised by                                                                | The model is given                                                        |
| ------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `image` | PNG, JPEG, GIF, WebP or BMP signature                                        | The image, as an OpenAI `image_url` part (a `data:` URL)                  |
| `pdf`   | `%PDF-`                                                                      | The text read out of it when it was added (`unpdf`), pages joined         |
| `text`  | No NUL byte in the first 8 KB, and valid UTF-8 (or the browser said `text/`) | The text as it is                                                         |
| `other` | Anything else (zip, binaries)                                                | Only its name, type and size: the file is kept, but can't be read as text |

Each file goes before the message's text as a block:

```text
<file id="1764512345678" name="notes.md" type="text/markdown" size="1532 bytes">
# Plan
…
</file>

Summarize this.
```

- **Text over 100,000 characters** (`ATTACHMENT_TEXT_MAX`) is cut there, and a line under it says how much was shown.
- **A PDF with no text** (a scan) or one that can't be read (damaged, encrypted) says so instead. There is no OCR.
- **An image** needs a vision model: on llama.cpp, a model with its `mmproj` set ([Engines](engines.md)). Another model refuses the request, and the engine's reason shows under the message, with Retry.
- **Encoding an image takes GPU memory** on top of the model and its context. If there isn't enough, llama.cpp's model process crashes (`CUDA error: out of memory` in `mtmd_encode`, in its log) and the reply stream stops with no ending. Jarvis reports any stream that ends without `[DONE]` or a `finish_reason` as `api.engine.replyCut`, never as an empty reply. Remedies are llama.cpp settings: a smaller `ctx-size`, `image-max-tokens`, or `no-mmproj-offload` (the image encoder on the CPU).
- **The `id`** is how the model names a file to a tool: `workspace__save_attachment` copies it into the workspace ([Files → Images and links](workspace.md#images-and-links)).
- With any image, the message's content is a list of parts (the text first, then the images); otherwise it is plain text, as before.

## Storage

Each file is a folder, `<data>/system/media/attachments/<id>/` (mode 700, files 600), written to `<id>.tmp` and renamed, so a half-written file is never found:

| File              | What                                                             |
| ----------------- | ---------------------------------------------------------------- |
| `content`         | The bytes, exactly as they came                                  |
| `attachment.json` | The `Attachment`: name (folders removed), type, size, kind, date |
| `text.txt`        | A PDF only: the text read out of it                              |

Like the voice library, these are files, not records, so they are not in the database and the model reads and writes its own folder. The backup zips the data folder, so they are included.

## Routes

All on the `authed` router.

| Route                                   | What                                                                                          |
| --------------------------------------- | --------------------------------------------------------------------------------------------- |
| `POST /assistant/attachment?name=…`     | The body is the file (raw, any `Content-Type`, up to 20 MB). `201 { success, attachment }`    |
| `GET /assistant/attachment/:id`         | The `Attachment`                                                                              |
| `GET /assistant/attachment/:id/content` | The bytes, as a download (`Content-Disposition: attachment`, `nosniff`): never shown in place |
| `DELETE /assistant/attachment/:id`      | A file taken off the message box                                                              |

`POST /assistant/conversation` and `…/:id/message` take `attachments: Id[]` (at most 10) beside `text`. Errors: `413 api.attachment.tooLarge`, `422 api.attachment.empty`, `404 api.attachment.notFound` (sending a file that isn't kept), `422 api.conversation.emptyMessage` (no text and no files).

## Client

- **The message box** is two lines high, and grows with its text. Files can be **dropped** on it (it shows "Drop files…" while they are dragged over), **pasted** into it (a screenshot, a copied file), or chosen with the **paperclip** (inside the box, on the left; the [microphone](dictation.md) is on the right). Each shows as a chip with its kind's icon, name and size, and × to take it off. A file too large, or past ten, is not taken, and a line above the box says why.
- **The transcript** shows a message's images as thumbnails, and its other files as chips, above its text. A thumbnail is fetched when it first scrolls into view (the file route needs the access token, so it is shown from an object URL, `common/attachment-images.ts`), and clicking it opens the image full size in a new tab. Clicking a chip's name saves the file.
- Code: `common/draft-files.ts` (the files on the box: upload, remove, hand over to Send), `AttachmentChip.vue`, and `send(text, { attachments })` in `common/conversation.ts`.

## Later

- **More tools that use the files**: moving or renaming one, by its `id` (saving one into the workspace is built: `workspace__save_attachment`).
- **Cleaning up** files uploaded but never sent (the tab closed with chips on the box).
- **Image previews** in the transcript, and the document viewer.
- **OCR** for scanned PDFs; Word and spreadsheet files read as text.
