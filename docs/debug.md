# Debug

**System → Debug** (`/system/debug`) shows each request Jarvis sends to a model and the model's answer, exactly as the server sends and receives them, live. It is for watching and debugging what the model is given (the system prompt, the history, the tools) and what it answers, token by token. It is v1's Debug tab, rebuilt: v1 sent the traffic over the Live tab's voice connection, so nothing showed until "Start listening" was pressed; here the page has a stream of its own.

**Nothing is kept.** Requests are copied only while a Debug page is open with **Capture** on; with none listening the server copies nothing and a reply costs nothing more. The page keeps what it was sent in memory, at most 100 exchanges, until **Clear** or the page is left. Nothing goes to the log or to disk.

## On screen

- **Capture** (a switch in the header, remembered in this browser as `jarvis.debug.capture`): on, the page opens the stream and shows what is asked from then on; off, it closes it. **Live** / **Reconnecting…** says whether the stream is open. **Clear** empties the list.
- **The list**, newest first: one row per request. Its number, time, engine and model, status (Waiting…, `200`, `HTTP 500`, Stopped, No answer, Failed), the time to the first byte and in all, how many messages and tools it had, and the last user message on one line.
- **A row opens** to its parts, each opened on its own:
    - **System prompt**: the system messages' text.
    - **Messages**: each with its role; tool calls with their arguments; tool results with the call's id.
    - **Tools offered**: their names.
    - **Reply**: read back from the raw stream: the thinking, the text, the tool calls (arguments as JSON), the finish reason, and the engine's counts (`usage`, llama.cpp's `timings`). An error the engine sent shows too.
    - **Request (HTTP and JSON)**: the request line, headers and the whole JSON body, with **Copy**.
    - **Response (HTTP and raw stream)**: the status, headers and the body as received (the Server-Sent Events of a streamed reply), with **Copy**.
- A reply that failed says why above its parts, as the conversation would (an engine that couldn't be reached, nothing for too long).

**What is changed on the way:** API keys and tokens in headers show as `(hidden)`. A data URL longer than 256 characters (an image or a file sent to a vision model) shows as its type and size, `[image/jpeg, 240 KB]`, so one photo doesn't swamp the page. A response is cut at 4 MB (a long reply with its thinking), and says so. Everything else is as sent.

## How

```mermaid
flowchart LR
    C[ConversationModel] --> E[EngineModel.chat]
    E -- begin / answered / received / end --> D[DebugModel]
    D -- request, response --> R[GET /system/debug/stream] --> P[DebugPage]
    E -- POST /v1/chat/completions --> L[engine]
```

- **One place.** Every reply (conversations, tool rounds, schedules, agents, meeting minutes) is one `EngineModel.chat` call, which is the one `fetch` to `/v1/chat/completions`. It asks `DebugModel.begin(...)` for an exchange, which is null when no page listens; with one, it reports the answer's status and headers, copies the body as it streams through (`debugCopy`), and ends it: `done` when the reply is all in (before the context size is asked, so it isn't timed), else `stopped` (the user, or a newer request), `noAnswer` (nothing for too long) or `failed`, with the error's i18n key and values.
- **The model** (`models/debug.ts`, domain `debug`, area `system`) holds the pages listening, at most `DEBUG_STREAMS` (3), and publishes `request` when a request starts and `response` once it ended. It keeps nothing. On shutdown it ends their streams.
- **The route** `GET /system/debug/stream` (authed): Server-Sent Events, `start`, then `request` and `response` events, a keepalive comment every 15 s. It ends when the access token expires and the page reconnects (after 2 s). `429 api.debug.busy` past three pages. Like the other streams it is read with `fetch` (`api.debug.stream`), since EventSource can't send the token.
- **The page** (`pages/system/DebugPage.vue`); its logic is in `common/debug.ts` (`useDebugStream`, `parseReply`, the list).

## Later

- Other requests to the engines: speech (`/v1/audio/speech`), transcription, `/props` and health checks. Only replies are captured.
- The [gateway](engines.md) (other apps using the engines through Jarvis): a proxy of its own, not `EngineModel.chat`.
- Which part of Jarvis asked (a conversation, a schedule, the minutes): the messages usually say.
- The answer as it streams (the row fills while the model writes); now it comes once it ended.
