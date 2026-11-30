import { onBeforeUnmount, onMounted, ref, shallowRef, watch, type Ref } from 'vue';
import type { LogLevel, LogRecord, LogStreamRecord, LogStreamStart } from '@jarvis/api';
import { api } from '../../../api/index.ts';
import { errorMessage } from '../../../api/errors.ts';

/** How long to wait before reconnecting after the stream ended or failed. */
const RETRY_MS = 2000;

/** A record as a page lists it: a key for the table, and its number in the server's buffer (null when it has none). */
export type StreamedRecord = LogStreamRecord & { key: number; seq: number | null };

/** The level per module a stream asks for (`-`: records without a module, `*`: every module). */
export type StreamLevels = Record<string, LogLevel>;

let nextKey = 0;

/** A record loaded another way (Load older), in the same shape: never live, no number. */
export function asStreamed(record: LogRecord): StreamedRecord {
    return { ...record, live: false, key: nextKey++, seq: null };
}

/**
 * The live log stream for a page (docs/logger.md, Log viewer): opens it when the page mounts and closes it when the page
 * goes; reconnects after it ends (the access token expired) or fails, from the last buffered record; and opens it again,
 * from the start, when `levels` changes. `records` is oldest first, at most `kept`; paused, new records wait.
 */
export function useLogStream(options: { levels: () => StreamLevels; kept: number }) {
    const records: Ref<StreamedRecord[]> = shallowRef([]);
    const waiting: Ref<StreamedRecord[]> = shallowRef([]);
    const paused = ref(false);
    const live = ref(false);
    const error = ref('');
    const start = ref<LogStreamStart | null>(null);
    /** Records the server skipped because this page couldn't keep up. */
    const dropped = ref(0);

    /** Where to resume: the last buffered record's number, and the server start it belongs to. Unset: replay everything. */
    let after: number | undefined;
    let since: string | undefined;
    let abort = new AbortController();
    let stopped = false;
    /** Set when the levels changed: the next connection starts over, at once. */
    let reopening = false;

    const capped = (list: StreamedRecord[]) => (list.length > options.kept ? list.slice(list.length - options.kept) : list);

    function add(record: StreamedRecord) {
        if (paused.value) waiting.value = capped([...waiting.value, record]);
        else records.value = capped([...records.value, record]);
    }

    function resume() {
        paused.value = false;
        records.value = capped([...records.value, ...waiting.value]);
        waiting.value = [];
    }

    function clear() {
        records.value = [];
        waiting.value = [];
    }

    async function run() {
        while (!stopped) {
            abort = new AbortController();
            try {
                await api.log.stream(
                    { levels: options.levels(), after, since },
                    {
                        start: (started) => {
                            live.value = true;
                            error.value = '';
                            // A first connection, new levels, or a restarted server: everything is sent again.
                            if (after === undefined || since !== started.startedAt) clear();
                            since = started.startedAt;
                            start.value = started;
                        },
                        record: (record, seq) => {
                            if (seq != null) after = seq;
                            if (record.dropped) dropped.value += record.dropped;
                            add({ ...record, key: nextKey++, seq });
                        }
                    },
                    abort.signal
                );
            } catch (err) {
                if (!abort.signal.aborted) error.value = errorMessage(err);
            }
            live.value = false;
            if (stopped) return;
            if (reopening) reopening = false;
            else await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
        }
    }

    // New levels: start over with them.
    watch(
        options.levels,
        () => {
            after = undefined;
            reopening = true;
            abort.abort();
        },
        { deep: true }
    );

    onMounted(() => void run());
    onBeforeUnmount(() => {
        stopped = true;
        abort.abort();
    });

    return { records, waiting, paused, live, error, start, dropped, resume, clear };
}
