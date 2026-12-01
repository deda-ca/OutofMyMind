import http from 'node:http';
import https from 'node:https';
import WebSocket from 'ws';

import { authHeaders, engineErrorText, sseData } from './engine.ts';

// Live transcription (docs/dictation.md, The engines): the audio streams to a speech-to-text model that writes while it
// listens, and the words come back as they are recognised. One connector per kind of engine: audio.cpp's live endpoint
// (a chunked POST answered with Server-Sent Events on the same connection), and OpenAI's Realtime API over a WebSocket
// (llama.cpp's `/v1/realtime`). Both take 16-bit little-endian mono PCM.

/** What a live transcription says as it goes. */
export interface LiveHandlers {
    /** Words recognised for good: they follow the ones before. */
    text(text: string): void;
    /** The words after those, not settled yet: they replace the last partial (empty clears it). */
    partial(text: string): void;
}

/** A live transcription in progress. */
export interface LiveTranscription {
    /** More audio. */
    write(pcm: Buffer): void;
    /** The audio has ended: the engine sends its last words, then `done` resolves. */
    end(): void;
    /** The rest of the text isn't wanted: the audio ends (properly, so the engine isn't left waiting) and nothing more is said. */
    close(): void;
    /** Resolves when the engine has sent everything; rejects with an `Error` whose message is the engine's reason. */
    done: Promise<void>;
}

/** Where a live transcription goes, and how. */
export interface LiveTarget {
    /** The engine's base URL (no `/v1`). */
    url: string;
    apiKey?: string;
    /** The model id, as the engine knows it. */
    model: string;
    /** The audio's sample rate. */
    rate: number;
    /** More query parameters (audio.cpp: `language`, `prompt`). */
    options?: Record<string, string | number | boolean>;
}

/** How long a closed transcription may go on finishing before its connection is cut. */
const CLOSE_GRACE_MS = 30_000;

/** A promise and the functions that settle it, once. */
function settle(): { done: Promise<void>; resolve: () => void; reject: (reason: string) => void; settled: () => boolean } {
    let state = false;
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const done = new Promise<void>((yes, no) => {
        resolve = yes;
        reject = no;
    });
    // Nobody may be waiting yet: a failure is still caught by whoever awaits `done` later.
    done.catch(() => undefined);
    return {
        done,
        resolve: () => {
            if (state) return;
            state = true;
            resolve();
        },
        reject: (reason) => {
            if (state) return;
            state = true;
            reject(new Error(reason || 'The engine gave no reason.'));
        },
        settled: () => state
    };
}

/**
 * Turns audio.cpp's live events into text and partials. `transcript.text.delta` is text for good;
 * `transcript.text.partial` is the whole provisional hypothesis (models that revise), so what it repeats of the text
 * already sent is taken off. `transcript.text.done` ends it, and gives what the deltas didn't (a model that only writes at
 * the end). Returns `'done'` at the end, an error's message on `error`, else null.
 */
export function audiocppEvent(json: unknown, state: { committed: string; partial: boolean }, handlers: LiveHandlers): 'done' | { error: string } | null {
    const event = json as { type?: unknown; delta?: unknown; text?: unknown; error?: unknown };
    switch (event?.type) {
        case 'transcript.text.delta': {
            if (typeof event.delta !== 'string' || event.delta === '') return null;
            if (state.partial) {
                state.partial = false;
                handlers.partial('');
            }
            state.committed += event.delta;
            handlers.text(event.delta);
            return null;
        }
        case 'transcript.text.partial': {
            if (typeof event.text !== 'string') return null;
            const rest = event.text.startsWith(state.committed) ? event.text.slice(state.committed.length) : event.text;
            state.partial = rest !== '';
            handlers.partial(rest);
            return null;
        }
        case 'transcript.text.done': {
            if (state.partial) {
                state.partial = false;
                handlers.partial('');
            }
            if (typeof event.text === 'string' && event.text.startsWith(state.committed) && event.text.length > state.committed.length) {
                const rest = event.text.slice(state.committed.length);
                state.committed = event.text;
                handlers.text(rest);
            }
            return 'done';
        }
        case 'error':
            return { error: engineErrorText(JSON.stringify(event)) };
        default:
            return null;
    }
}

/**
 * audio.cpp: `POST /v1/audio/transcriptions/live`, the PCM as a chunked body, the words back as Server-Sent Events while
 * it is still being sent. Ending the body (the terminating chunk) is the end of the audio; audio.cpp refuses a body that
 * is cut off instead, so `close()` ends it too, then lets the answer finish unheard.
 */
export function audiocppLive(target: LiveTarget, handlers: LiveHandlers): LiveTranscription {
    const url = new URL(`${target.url}/v1/audio/transcriptions/live`);
    url.searchParams.set('model', target.model);
    url.searchParams.set('sample_rate', String(target.rate));
    url.searchParams.set('channels', '1');
    url.searchParams.set('sample_format', 's16le');
    for (const [key, value] of Object.entries(target.options ?? {})) url.searchParams.set(key, String(value));

    const { done, resolve, reject, settled } = settle();
    let muted = false;
    let ended = false;
    const said: LiveHandlers = { text: (text) => muted || handlers.text(text), partial: (text) => muted || handlers.partial(text) };

    const request = (url.protocol === 'https:' ? https : http).request(url, {
        method: 'POST',
        // No `Expect: 100-continue`: audio.cpp doesn't answer it (Node doesn't send it).
        headers: { 'Content-Type': 'application/octet-stream', 'Transfer-Encoding': 'chunked', Accept: 'text/event-stream', ...authHeaders(target.apiKey) },
        // An engine on another machine may use its own certificate, as the chat requests allow.
        ...(url.protocol === 'https:' ? { rejectUnauthorized: false } : {})
    });
    request.on('error', (error) => reject(error.message));
    request.on('response', (response) => {
        if (response.statusCode !== 200) {
            let body = '';
            response.setEncoding('utf8');
            response.on('data', (chunk: string) => (body += chunk));
            response.on('end', () => reject(engineErrorText(body) || `HTTP ${response.statusCode}`));
            return;
        }
        void (async () => {
            const state = { committed: '', partial: false };
            try {
                for await (const data of sseData(response)) {
                    if (data === '[DONE]') return resolve();
                    let json: unknown;
                    try {
                        json = JSON.parse(data);
                    } catch {
                        continue;
                    }
                    const result = audiocppEvent(json, state, said);
                    if (result === 'done') resolve();
                    else if (result) return reject(result.error);
                }
                if (!settled()) reject('The transcription ended before the engine said it was done.');
            } catch (error) {
                reject((error as Error).message);
            }
        })();
    });

    return {
        write: (pcm) => {
            if (!ended && !settled()) request.write(pcm);
        },
        end: () => {
            if (ended) return;
            ended = true;
            request.end();
        },
        close: () => {
            muted = true;
            if (!ended) {
                ended = true;
                request.end();
            }
            const timer = setTimeout(() => request.destroy(), CLOSE_GRACE_MS);
            timer.unref();
            void done.finally(() => clearTimeout(timer)).catch(() => undefined);
        },
        done
    };
}

/**
 * Turns an OpenAI Realtime transcription event into text. llama.cpp's live models only append
 * (`conversation.item.input_audio_transcription.delta`). Returns an error's message on `error`, else null.
 */
export function realtimeEvent(json: unknown, handlers: LiveHandlers): { error: string } | null {
    const event = json as { type?: unknown; delta?: unknown; error?: { message?: unknown } };
    if (event?.type === 'conversation.item.input_audio_transcription.delta') {
        if (typeof event.delta === 'string' && event.delta !== '') handlers.text(event.delta);
        return null;
    }
    if (event?.type === 'error') return { error: typeof event.error?.message === 'string' ? event.error.message : engineErrorText(JSON.stringify(event)) };
    return null;
}

/**
 * OpenAI's Realtime API, as llama.cpp serves it: a WebSocket to `/v1/realtime?model=<id>&intent=transcription`, the rate
 * set with `session.update`, the audio in `input_audio_buffer.append` (base64), and the end `input_audio_buffer.commit`
 * with `final: true`, after which the engine sends the last words and closes the socket.
 */
export function realtimeLive(target: LiveTarget, handlers: LiveHandlers): LiveTranscription {
    const url = new URL(`${target.url}/v1/realtime`);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('model', target.model);
    url.searchParams.set('intent', 'transcription');

    const { done, resolve, reject, settled } = settle();
    let muted = false;
    let ended = false;
    const said: LiveHandlers = { text: (text) => muted || handlers.text(text), partial: (text) => muted || handlers.partial(text) };
    // What is sent before the socket opens waits here, in order.
    const queue: string[] = [];
    const socket = new WebSocket(url, { headers: authHeaders(target.apiKey), rejectUnauthorized: false });
    const send = (event: object) => {
        const text = JSON.stringify(event);
        if (socket.readyState === WebSocket.OPEN) socket.send(text);
        else if (socket.readyState === WebSocket.CONNECTING) queue.push(text);
    };
    send({ type: 'session.update', session: { type: 'transcription', audio: { input: { format: { type: 'audio/pcm', rate: target.rate } } } } });

    socket.on('open', () => {
        for (const text of queue.splice(0)) socket.send(text);
    });
    socket.on('message', (data, isBinary) => {
        if (isBinary) return;
        let json: unknown;
        try {
            json = JSON.parse(String(data));
        } catch {
            return;
        }
        const result = realtimeEvent(json, said);
        if (result) {
            reject(result.error);
            socket.close();
        }
    });
    socket.on('error', (error) => reject(error.message));
    socket.on('close', (code, reason) => {
        // After the final commit, the engine closes once the last words are out.
        if (ended) resolve();
        else reject(`The engine closed the connection${reason.length ? `: ${String(reason)}` : ` (${code})`}.`);
    });

    return {
        write: (pcm) => {
            if (!ended && !settled()) send({ type: 'input_audio_buffer.append', audio: pcm.toString('base64') });
        },
        end: () => {
            if (ended) return;
            ended = true;
            send({ type: 'input_audio_buffer.commit', final: true });
        },
        close: () => {
            muted = true;
            ended = true;
            // Closing the socket ends the input too.
            if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
            else socket.close();
        },
        done
    };
}
