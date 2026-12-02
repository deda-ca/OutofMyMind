import { reactive } from 'vue';
import type { MeetingMark } from '@jarvis/api';
import { api } from './api/index.ts';
import { onTranscriptEvent } from './alerts.ts';

// Whether Jarvis is writing the transcripts (docs/scribe.md): on the record, or off until the next day. One state for the
// app, shown by the hands-free ear and on Transcripts, kept up to date by the event stream.

export const scribe = reactive({ on: true, offUntil: null as string | null, meeting: null as MeetingMark | null, loaded: false });

let watching = false;

/** Reads the state from the server (a failure leaves it as it was). */
export async function loadRecord(): Promise<void> {
    try {
        Object.assign(scribe, await api.transcript.recordState(), { loaded: true });
    } catch {
        // Shown as it was; the next event reads it again.
    }
}

/** The state, read once and then kept up to date (a mark, or a change of the list, reads it again). */
export function useScribe(): typeof scribe {
    if (!watching) {
        watching = true;
        void loadRecord();
        onTranscriptEvent((transcript, item) => {
            if (transcript === null || item?.type === 'mark' || item?.type === 'meeting') void loadRecord();
        });
    }
    return scribe;
}

/** Off the record (until the next day), or back on. */
export async function setRecord(on: boolean): Promise<void> {
    Object.assign(scribe, await api.transcript.record(on), { loaded: true });
}
