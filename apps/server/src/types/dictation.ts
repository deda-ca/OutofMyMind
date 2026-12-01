import type { Id } from './common.ts';

// Dictation (docs/dictation.md): the audio of what the user says streams over a WebSocket to Jarvis, which passes it to a
// speech-to-text model that writes while it listens, sends the words back as they come, and keeps the audio as a recording.

/** The audio's sample rate: 16 kHz mono 16-bit little-endian PCM, what every speech-to-text model here wants. */
export const DICTATION_SAMPLE_RATE = 16_000;

/** The largest binary message: the browser sends 100 ms (3,200 bytes) at a time. */
export const DICTATION_FRAME_MAX = 64 * 1024;

/** The longest dictation: then it ends as a `stop` would. */
export const DICTATION_MAX_MS = 60 * 60_000;

/** The WebSocket subprotocol the client asks for, and the server answers with. */
export const DICTATION_PROTOCOL = 'jarvis';

/** The prefix of the protocol that carries the access token: `bearer.<jwt>` (a browser can't set `Authorization` on a WebSocket). */
export const DICTATION_TOKEN_PREFIX = 'bearer.';

/** A text message from the browser. Audio comes as binary messages. */
export type DictationClientMessage = { type: 'stop' };

/** A message to the browser. */
export type DictationServerMessage =
    /** Listening: the recording's id, and the model (`engine/model`). */
    | { type: 'ready'; id: Id; model: string }
    /** Words recognised for good: append them. */
    | { type: 'text'; text: string }
    /** The words after those, not settled yet: they replace the last partial (empty clears it). */
    | { type: 'partial'; text: string }
    /** It failed: an i18n key and its params, as an `AppError`. The socket closes. */
    | { type: 'error'; key: string; params: Record<string, string | number> }
    /** All the text is sent. The socket closes. */
    | { type: 'done' };
