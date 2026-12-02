import type { Id } from './common.ts';

// Hands-free (docs/hands-free.md): the microphone stays open over a WebSocket, and Jarvis decides what is said to it. The
// audio is the dictation socket's (16 kHz mono 16-bit PCM, binary); the rest is these messages.

/** Idle: listening for the name. Conversation: what is said is for Jarvis without it. */
export type ListenState = 'idle' | 'conversation';

/** What a phrase was: part of a request, a command handled by the rules, words not for Jarvis, or nothing to act on. */
export type PhraseUse = 'request' | 'command' | 'context' | 'ignored';

/** A text message from the browser. */
export type ListenClientMessage =
    /** Jarvis is writing or saying something (true), or has stopped (false): nothing heard meanwhile is acted on. */
    | { type: 'busy'; busy: boolean }
    /** The bubble was tapped: the next phrase is for Jarvis without its name. */
    | { type: 'addressed' }
    /** Hands-free off: the phrase under way ends, then the socket closes. */
    | { type: 'stop' };

/** A message to the browser. */
export type ListenServerMessage =
    /** Listening, with this speech-to-text model (`engine/model`). */
    | { type: 'ready'; model: string }
    /** Where things stand: idle or in a conversation, follow-ups off, and when the conversation ends unless followed up. */
    | { type: 'state'; state: ListenState; nameOnly: boolean; followUpEndsAt: number | null }
    /** Someone started (true) or stopped (false) talking. */
    | { type: 'speech'; on: boolean }
    /** The words of the phrase being said, so far (all of them, each time). */
    | { type: 'hearing'; text: string }
    /** A phrase ended: its words and what it was; its recording's id when it is kept. */
    | { type: 'heard'; text: string; use: PhraseUse; recording: Id | null }
    /** Send this to Jarvis, as a message: the words, and the recordings they were said in. */
    | { type: 'request'; text: string; recordings: Id[] }
    /** Say a word back: `yes` ("Yes?") or `okay` ("Okay."). */
    | { type: 'say'; what: 'yes' | 'okay' }
    /** Start a new conversation. */
    | { type: 'new' }
    /** Something went wrong with one phrase; listening goes on. An i18n key and its params. */
    | { type: 'warning'; key: string; params: Record<string, string | number> }
    /** It failed: an i18n key and its params. The socket closes. */
    | { type: 'error'; key: string; params: Record<string, string | number> };
