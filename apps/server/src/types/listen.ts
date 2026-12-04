import type { Id } from './common.ts';
import type { SpeakerTag } from './person.ts';
import type { HeardLine, MessageDevice, MessageSpeaker, MessageVoice } from './conversation.ts';

// Hands-free (docs/hands-free.md): the microphone stays open over a WebSocket, and Jarvis decides what is said to it. The
// audio is the dictation socket's (16 kHz mono 16-bit PCM, binary); the rest is these messages.

/** Idle: listening for the name. Conversation: what is said is for Jarvis without it. */
export type ListenState = 'idle' | 'conversation';

/**
 * How a conversation starts and ends (docs/hands-free.md, Modes): by Jarvis's name (`wake`); by a button pressed to wake
 * it and pressed again to put it to sleep (`button`); or held while you speak (`hold`). Asleep in `button` and `hold`, the
 * microphone is closed.
 */
export const LISTEN_MODES = ['wake', 'button', 'hold'] as const;
export type ListenMode = (typeof LISTEN_MODES)[number];

/** Why Jarvis went to sleep: the button, a dismissal ("that's all"), or the safety timer. */
export type AsleepReason = 'pressed' | 'dismissed' | 'timer';

/**
 * What Jarvis is doing for a paired device, on its `state` (docs/android.md, The socket, for the phone): asleep with nothing
 * under way (`idle`), awake and waiting for words (`listening`), writing a reply with nothing yet said of it (`thinking`),
 * or saying something, from its first `say` begin until the phone has played it all (`speaking`).
 */
export type DeviceActivity = 'idle' | 'listening' | 'thinking' | 'speaking';

/** What is being said in the browser: nothing, something, or something held (paused). */
export type ListenPlayback = 'idle' | 'playing' | 'paused';

/**
 * What to do to what Jarvis is saying: pause it, with a quick fade (someone talked over it, or said "stop"), or go on; stop
 * it, and the reply being written (a new request); say the last reply again. It is never turned down and left playing.
 */
export type PlaybackAction = 'pause' | 'resume' | 'stop' | 'repeat';

/** What a phrase was: part of a request, a command handled by the rules, words not for Jarvis, or nothing to act on. */
export type PhraseUse = 'request' | 'command' | 'context' | 'ignored';

/** A word Jarvis says back. */
export type ListenSay = 'yes' | 'okay' | 'ended' | 'sleeping';

/** Speech Jarvis sends a device (docs/android.md, The socket, for the phone): 24 kHz mono 16-bit little-endian PCM. */
export const DEVICE_SPEECH_RATE = 24_000;
/** The speech in one binary message to a device: 100 ms (4,800 bytes). */
export const DEVICE_SPEECH_CHUNK_MS = 100;
/** The last messages of the conversation a device is sent (`welcome`, `conversation`), and the longest text of each. */
export const DEVICE_MESSAGES = 10;
export const DEVICE_MESSAGE_TEXT_MAX = 600;
/**
 * The largest workspace image a device is sent (docs/android.md, Images), in bytes as it is on disk (a third more as
 * base64): a larger one is sent as `missing`.
 */
export const DEVICE_IMAGE_MAX_BYTES = 3 * 1024 * 1024;

/** A message of the conversation, as a device shows it: who, the text (Markdown), cut for a phone, and the device it was said on, if any. */
export interface DeviceMessage {
    id: Id;
    role: 'user' | 'assistant';
    text: string;
    device?: MessageDevice;
}

/** The conversation a device talks into (the last opened): its id and its name (the first message, cut, while it has none). */
export interface DeviceConversation {
    id: Id;
    title: string;
}

/**
 * What a phone's notification is (docs/android.md, Notifications): a timer or an alarm (it rings), a reminder, or any
 * other message (a task's answer, a script's, the model's, Jarvis's own).
 */
export type DeviceAlertKind = 'timer' | 'alarm' | 'reminder' | 'message';

/** What the phone's ⏹ Stop, 💤 Snooze and ✓ Got it send (`alert`). */
export type DeviceAlertAction = 'stop' | 'snooze' | 'ack';

/**
 * A timer or alarm due in the next day, for the phone to set ahead as an exact alarm (`upcoming`). `id` is the same as
 * the `notify` of that ringing will carry: `s:<schedule>:<due, epoch ms>` (docs/android.md, The socket, for the phone).
 */
export interface DeviceUpcomingAlarm {
    id: string;
    kind: 'timer' | 'alarm';
    title: string;
    /** When it rings: epoch ms. */
    at: number;
}

/** What a paired device sends on the listen socket besides the browser's messages (docs/android.md, The socket, for the phone). */
export type DeviceClientMessage =
    /** Sent when the socket opens: the app's (or firmware's) version, and whether it sends only speech (a satellite). Answered with `welcome`. */
    | { type: 'hello'; app?: string; firmware?: string; gated?: boolean }
    /** What its player is doing with the speech it was sent. */
    | { type: 'playback'; state: ListenPlayback }
    /**
     * A press while Jarvis speaks, or a control of the page's: `stop` stops what is said and the reply being written for good
     * (unlike the phrase "stop", which holds it); `continue` and `repeat` as the phrases "go on" and "say that again".
     */
    | { type: 'control'; action: 'stop' | 'continue' | 'repeat' }
    /** New: a new conversation, the last opened everywhere. */
    | { type: 'new' }
    /** The answer to `ask`: yes or no. */
    | { type: 'answer'; id: string; yes: boolean }
    /** Send the conversation again (`conversation`): the page opened. */
    | { type: 'conversation' }
    /** ⏹ Stop, 💤 Snooze or ✓ Got it pressed on the phone, for a `notify` or `upcoming` id (the `android` channel). */
    | { type: 'alert'; id: string; action: DeviceAlertAction };

/** A text message from the browser. */
export type ListenClientMessage =
    /** What the browser is doing: writing a reply, and saying something (or holding it). Sent when it changes. */
    | { type: 'activity'; writing: boolean; playback: ListenPlayback }
    /**
     * A sentence Jarvis is about to say (a reply, or a text read aloud): its echo is known for what it is. A reply's
     * (`reply`) is a line of the transcript too (docs/scribe.md).
     */
    | { type: 'saying'; text: string; reply?: boolean }
    /** The bubble was tapped: the next phrase is for Jarvis without its name. */
    | { type: 'addressed' }
    /** Hands-free off: the phrase under way ends, then the socket closes. */
    | { type: 'stop' }
    /** The mode this device chose (it overrides `listen.mode`); sent when the socket opens and when it changes. */
    | { type: 'mode'; mode: ListenMode }
    /** The button was pressed to wake Jarvis (`button`), or is held (`hold`). In `wake` mode, as `addressed`. */
    | { type: 'wake' }
    /** Pressed again (`button`): the phrase under way is dropped, and the conversation ends. */
    | { type: 'sleep' }
    /** Let go (`hold`): the phrase under way ends now and the turn is sent. */
    | { type: 'release' };

/** A message to the browser. */
export type ListenServerMessage =
    /** Listening, with this speech-to-text model (`engine/model`). */
    | { type: 'ready'; model: string }
    /**
     * Where things stand: idle or in a conversation, follow-ups off, when the conversation ends unless followed up; the
     * mode, awake or asleep (always awake in `wake` mode, where the microphone stays open), and the key that is the button.
     * To a paired device, also what Jarvis is doing for it (`activity`), sent again whenever that changes.
     */
    | { type: 'state'; state: ListenState; nameOnly: boolean; followUpEndsAt: number | null; mode: ListenMode; awake: boolean; key: string; activity?: DeviceActivity }
    /** Jarvis went to sleep (`button`, `hold`): the browser plays the falling chime and closes the microphone. */
    | { type: 'asleep'; why: AsleepReason }
    /** Someone started (true) or stopped (false) talking. */
    | { type: 'speech'; on: boolean }
    /** The words of the phrase being said, so far (all of them, each time). */
    | { type: 'hearing'; text: string }
    /** A phrase ended: its words, what it was, and who said it (null: not told); its recording's id when it is kept. */
    | { type: 'heard'; text: string; use: PhraseUse; recording: Id | null; speaker: SpeakerTag | null }
    /**
     * Send this to Jarvis, as a message: the words, the recordings they were said in, who said them when not the owner (a
     * person let in), and what others said since the last request.
     */
    | { type: 'request'; text: string; recordings: Id[]; speaker?: MessageSpeaker; voice?: MessageVoice; heard: HeardLine[] }
    /** Say a word back: `yes` ("Yes?"), `okay` ("Okay."), `ended` ("Meeting ended."), `sleeping` ("Going to sleep."). */
    | { type: 'say'; what: ListenSay }
    /** Start a new conversation. */
    | { type: 'new' }
    /** Do this to what Jarvis is saying (and, for `stop`, the reply being written). */
    | { type: 'playback'; action: PlaybackAction }
    /** Something went wrong with one phrase; listening goes on. An i18n key and its params. */
    | { type: 'warning'; key: string; params: Record<string, string | number> }
    /** It failed: an i18n key and its params. The socket closes. */
    | { type: 'error'; key: string; params: Record<string, string | number> }
    // To a paired device only (docs/android.md, The socket, for the phone).
    /** The answer to `hello`: the device, the mode, awake or asleep, the newest app on the server, and the conversation. */
    | { type: 'welcome'; device: { id: Id; name: string }; mode: ListenMode; awake: boolean; appVersion: string | null; conversation: DeviceConversation | null; messages: DeviceMessage[] }
    /** The conversation it talks into, and its last messages: on `conversation`, when the last opened changes, and after each reply. */
    | { type: 'conversation'; conversation: DeviceConversation | null; messages: DeviceMessage[] }
    /** The reply being written, all of it so far; `done` once it has ended (saved, stopped or failed). */
    | { type: 'reply'; conversation: Id; text: string; done: boolean }
    /** A sentence's speech starts (its binary messages follow), or has all been sent. */
    | { type: 'say'; begin: { seq: number; text: string } }
    | { type: 'say'; end: { seq: number } }
    /** A tool asks first (docs/tools.md): the question, said aloud too; answered with `answer` or by voice. */
    | { type: 'ask'; id: string; text: string }
    /** The question is settled, here or on a screen: yes, no, or null (no answer in time, or the reply stopped). */
    | { type: 'answered'; id: string; yes: boolean | null }
    /**
     * A workspace image the messages or the reply show (docs/android.md, Images): its type and bytes (base64), after the
     * message that shows it; once a connection, again once it changed, and all again on `conversation` (the page opened).
     */
    | { type: 'image'; path: string; mime: string; data: string }
    /** One that can't be shown: not there, not an image, or past `DEVICE_IMAGE_MAX_BYTES`. */
    | { type: 'image'; path: string; missing: true }
    // The `android` notification channel (docs/notifications.md): to the phones that said hello.
    /** A notification to show, or to ring (`ring`); sent again with each repeat, and on reconnecting while it waits. */
    | { type: 'notify'; id: string; kind: DeviceAlertKind; title: string; text: string; ring: boolean; ack: boolean; snooze: number | null; at: number }
    /** It ended or was snoozed anywhere (acknowledged, stopped, snoozed, cancelled, expired): take it down. */
    | { type: 'finished'; id: string }
    /** The timers and alarms due in the next day, soonest first: the phone sets each ahead and cancels the ones gone. */
    | { type: 'upcoming'; alarms: DeviceUpcomingAlarm[] };
