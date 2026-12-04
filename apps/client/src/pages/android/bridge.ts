import type { DeviceMessage, DeviceMessageFromServer, Id, ListenMessage } from '@jarvis/api';

/**
 * The bridge between the `/android` page and Jarvis for Android's shell, which holds the socket (docs/android.md, The shell
 * as built). Inside the app's WebView the shell gives the page a `jarvis` object (`WebViewCompat.addWebMessageListener`):
 * the page posts JSON strings to it, and reads the shell's in its `onmessage`. Opened in a normal browser there is none.
 */

/** The shell's link to Jarvis: opening (or reopening), open, or the phone removed on AI → Devices (pair again). */
export type ShellConnection = 'connecting' | 'connected' | 'removed';

/** What Jarvis is doing, as the shell's notification says it. */
export type ShellActivity = 'idle' | 'listening' | 'thinking' | 'speaking';

/**
 * A message of the conversation as the page shows it: the socket's, with the phone it was said on. The shell passes on
 * only the name (`{ name }`), or null when the message wasn't said on a phone, so the server's `{ id, name }` is loosened.
 */
export interface PhoneMessage extends Omit<DeviceMessage, 'device'> {
    device?: { name: string } | null;
}

/** The conversation the phone talks into (the last opened), with its last messages. */
export interface PhoneConversation {
    id: Id;
    title: string;
    messages: PhoneMessage[];
}

/** A question from a tool that asks first, until it is answered. */
export interface PhoneQuestion {
    id: string;
    text: string;
}

/** A timer or alarm ringing on the phone now. */
export interface PhoneRinging {
    id: string;
    kind: 'timer' | 'alarm';
    title: string;
}

/**
 * The shell's state (docs/android.md, The shell as built: the `shell` message): every field in every message, posted on
 * `state?` and whenever a field changes. `problem` is a `warning` or `error` key from the server, or the shell's own
 * English words; `update` is the newer app's version name; `version` this app's.
 */
export interface ShellState {
    type: 'shell';
    connection: ShellConnection;
    awake: boolean;
    activity: ShellActivity;
    hearing: string;
    heard: string;
    reply: string;
    conversation: PhoneConversation | null;
    ask: PhoneQuestion | null;
    problem: string | null;
    update: string | null;
    version: string;
    ringing: PhoneRinging | null;
}

/** What the page reads: the socket's messages as the server sent them, and the shell's state. */
export type ToPage = ListenMessage | DeviceMessageFromServer | ShellState;

/**
 * What the page sends the shell. `press` is the button (the shell stops Jarvis speaking at once, else wakes or sleeps);
 * `control`, `new` and `answer` go on to the socket as they are; `alert` stops or snoozes the alarm ringing; `update`
 * starts the update; `turnOff` stops the shell; `state?` asks for the shell's state (and the conversation) now.
 */
export type FromPage =
    | { type: 'press' }
    | { type: 'control'; action: 'stop' | 'continue' | 'repeat' }
    | { type: 'new' }
    | { type: 'answer'; id: string; yes: boolean }
    | { type: 'alert'; id: string; action: 'stop' | 'snooze' }
    | { type: 'turnOff' }
    | { type: 'update' }
    | { type: 'state?' };

/** One place that posts and receives. */
export interface Bridge {
    send(message: FromPage): void;
    /** Calls `handler` with each message the shell sends, parsed. Returns a function that stops listening. */
    listen(handler: (message: ToPage) => void): () => void;
}

/** The object the shell puts on the page (a `JsReplyProxy`-like listener object). */
interface ShellObject {
    postMessage(data: string): void;
    onmessage: ((event: { data: unknown }) => void) | null;
}

/** A message from the shell, parsed: anything that isn't JSON with a string `type` is dropped. */
export function parseMessage(data: unknown): ToPage | null {
    let value: unknown = data;
    if (typeof data === 'string') {
        try {
            value = JSON.parse(data);
        } catch {
            return null;
        }
    }
    if (!value || typeof value !== 'object' || typeof (value as { type?: unknown }).type !== 'string') return null;
    return value as ToPage;
}

/** The shell's bridge on this page, or null when the page isn't in the app (a normal browser). */
export function shellBridge(scope: object = globalThis): Bridge | null {
    const shell = (scope as { jarvis?: unknown }).jarvis as ShellObject | undefined;
    if (!shell || typeof shell.postMessage !== 'function') return null;
    return {
        send: (message) => shell.postMessage(JSON.stringify(message)),
        listen(handler) {
            shell.onmessage = (event) => {
                const message = parseMessage(event.data);
                if (message) handler(message);
            };
            return () => {
                shell.onmessage = null;
            };
        }
    };
}

/** A stand-in for the shell, for tests: what the page sent, and `receive` to play the shell's messages to it. */
export interface FakeBridge extends Bridge {
    sent: FromPage[];
    receive(message: ToPage | string): void;
}

export function fakeBridge(): FakeBridge {
    let handler: ((message: ToPage) => void) | null = null;
    const sent: FromPage[] = [];
    return {
        sent,
        send: (message) => void sent.push(message),
        listen(next) {
            handler = next;
            return () => {
                handler = null;
            };
        },
        receive(data) {
            const message = parseMessage(data);
            if (message && handler) handler(message);
        }
    };
}
