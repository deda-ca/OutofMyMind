import type { Id } from './common.ts';
import type { SpeakerTag } from './person.ts';
import type { HeardLine, MessageSpeaker, MessageVoice } from './conversation.ts';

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
     */
    | { type: 'state'; state: ListenState; nameOnly: boolean; followUpEndsAt: number | null; mode: ListenMode; awake: boolean; key: string }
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
    | { type: 'error'; key: string; params: Record<string, string | number> };
