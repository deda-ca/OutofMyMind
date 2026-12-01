import { reactive } from 'vue';
import type { ApiClient, Id, Reading, ReadingSummary } from '@jarvis/api';
import { errorMessage } from '../../../api/errors.ts';
import type { SpokenWords } from '../../../components/spoken-words.ts';

// Applications → Read aloud (docs/reading.md): the texts kept to read aloud, the one open, and saving it as it is edited
// and read. No Vue components here, so it can be tested with a fake API.

/** The calls this screen makes: `api.reading`. */
export type ReadingApi = ApiClient['reading'];

/** The longest text the server keeps, in characters. */
export const READING_TEXT_MAX = 500_000;

/** How long after the last keystroke the text is saved. */
export const TEXT_SAVE_MS = 800;
/** How long after the sentence moves on where reading is saved (it is saved at once on pause, stop and leaving). */
export const SENTENCE_SAVE_MS = 5000;
/** Words a minute at speed 1, to tell how long a text takes to read. */
export const WORDS_PER_MINUTE = 160;

/** A text, to the app's reader: its id, or `new` before it is saved. */
export function readingKey(id: Id | null): string {
    return `reading:${id ?? 'new'}`;
}

/** The text sizes offered: A− and A+ step through them. */
export const ZOOMS = [0.85, 1, 1.15, 1.3, 1.5, 1.75, 2, 2.4, 2.8];

/** The zoom one step from `zoom` (`step` -1 or 1), within `ZOOMS`. */
export function zoomStep(zoom: number, step: number): number {
    const nearest = ZOOMS.reduce((best, item, index) => (Math.abs(item - zoom) < Math.abs(ZOOMS[best]! - zoom) ? index : best), 0);
    return ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, nearest + step))]!;
}

/** A text's name in the list and the header: its title, else its start; empty when it has neither. */
export function readingLabel(reading: Pick<ReadingSummary, 'title' | 'preview'>): string {
    return reading.title || reading.preview;
}

/** The list's order, as the server sends it: pinned first, then the most recently changed. */
export function sortReadings(list: ReadingSummary[]): ReadingSummary[] {
    return [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt) || b._id - a._id);
}

/** The start of a text, on one line, as the server makes the preview (for a text open here, before the list has it). */
export function previewOf(text: string, max = 120): string {
    const flat = text
        .slice(0, max * 4)
        .replace(/\s+/g, ' ')
        .trim();
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Where reading is in a text, for the line under the player. */
export interface ReadingStats {
    sentences: number;
    words: number;
    /** The sentence being read or to be read, from 1; 0 when there are none. */
    sentence: number;
    /** How far through, 0 to 100, by words. */
    percent: number;
    /** Minutes of reading left from that sentence, at `speed`. */
    minutesLeft: number;
}

/** The stats of a text on screen, reading at sentence `sentence` (from 0) at `speed`. */
export function readingStats(spoken: SpokenWords | undefined, sentence: number, speed = 1): ReadingStats {
    const words = spoken?.words.length ?? 0;
    const sentences = spoken?.starts.length ?? 0;
    if (!spoken || !sentences) return { sentences: 0, words: 0, sentence: 0, percent: 0, minutesLeft: 0 };
    const at = Math.max(0, Math.min(sentence, sentences - 1));
    const done = spoken.starts[at]!;
    return {
        sentences,
        words,
        sentence: at + 1,
        percent: Math.round((done / words) * 100),
        minutesLeft: (words - done) / (WORDS_PER_MINUTE * speed)
    };
}

/**
 * Keeps where reading is in each text: a little later (`SENTENCE_SAVE_MS`), or at once with `now`, one save at a time
 * and in order. One for the app (the page makes it in its module), because a reading goes on after the page is left and
 * its store with it, and the page that comes back must not race it.
 */
export function createSentenceSaver(api: Pick<ReadingApi, 'update'>, hooks: { failed?(error: unknown): void } = {}) {
    const pending = new Map<Id, number>();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let saving: Promise<void> = Promise.resolve();

    /** Reading is at sentence `sentence` of text `id`. */
    function set(id: Id, sentence: number, now = false): Promise<void> {
        pending.set(id, sentence);
        if (now) return flush();
        timer ??= setTimeout(() => void flush(), SENTENCE_SAVE_MS);
        return saving;
    }

    /** Saves what waits, now. Resolves when it (and any save before it) is done. */
    function flush(): Promise<void> {
        if (timer) clearTimeout(timer);
        timer = null;
        const batch = [...pending];
        pending.clear();
        for (const [id, sentence] of batch) {
            saving = saving.then(async () => {
                try {
                    await api.update(id, { sentence });
                } catch (error) {
                    hooks.failed?.(error);
                }
            });
        }
        return saving;
    }

    /** Text `id` was deleted: nothing waits for it any more. */
    function forget(id: Id): void {
        pending.delete(id);
    }

    return { set, flush, forget };
}

export type SentenceSaver = ReturnType<typeof createSentenceSaver>;

export interface ReadingHooks {
    /** A new text was saved (its first keystrokes): the page shows its id in the URL. */
    created?(id: Id): void;
}

export type ReadingStore = ReturnType<typeof createReadingStore>;

/**
 * One screen's state. Made by the page when it opens, so leaving the page leaves nothing behind but where reading is,
 * which `sentences` keeps (shared with the reading, which may go on after the page is left).
 */
export function createReadingStore(api: ReadingApi, hooks: ReadingHooks = {}, sentences: SentenceSaver = createSentenceSaver(api)) {
    const state = reactive({
        /** The most recently changed first. */
        list: [] as ReadingSummary[],
        listError: '',
        /** The open text; null: a new one, saved with its first keystrokes. */
        reading: null as Reading | null,
        /** The text being edited or shown: the open one's, or a new one's before it is saved. */
        text: '',
        loading: false,
        /** Opening or saving failed. */
        error: '',
        /** Changes are waiting to be saved, or being saved. */
        dirty: false
    });

    /** Bumped each time another text is opened, so an answer for the one before is ignored. */
    let openToken = 0;
    /** The text waiting to be saved, for which text (null: a new one). */
    let pending: { id: Id | null; text?: string } | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    /** The saves in line: one at a time, in order, so a new text is created once. */
    let saving: Promise<void> = Promise.resolve();
    /** The new text made by the first save of the open (new) text: later saves queued for it as new change it instead. */
    let created: Id | null = null;

    async function loadList(): Promise<void> {
        try {
            state.list = await api.list();
            state.listError = '';
        } catch (error) {
            state.listError = errorMessage(error);
        }
    }

    /** Opens text `id`, or a new one (null). What waits to be saved for the one before is saved first. */
    async function open(id: Id | null): Promise<void> {
        if (id !== null && state.reading?._id === id) return;
        await flush();
        created = null;
        const token = ++openToken;
        state.error = '';
        if (id === null) {
            state.reading = null;
            state.text = '';
            return;
        }
        state.loading = true;
        try {
            const reading = await api.get(id);
            if (token !== openToken) return;
            state.reading = reading;
            state.text = reading.text;
        } catch (error) {
            if (token !== openToken) return;
            state.reading = null;
            state.text = '';
            state.error = errorMessage(error);
        } finally {
            if (token === openToken) state.loading = false;
        }
    }

    /** The text was edited: saved shortly after the last change (a new text is created then). Reading starts again from the top. */
    function edit(text: string): void {
        state.text = text;
        if (state.reading) {
            // The server reads a changed text from the top: a place waiting to be saved would undo that.
            state.reading.sentence = 0;
            sentences.forget(state.reading._id);
        }
        queue({ text }, TEXT_SAVE_MS);
    }

    /** Reading moved to sentence `sentence` of the open text: saved a little later, or at once with `now`. */
    function setSentence(sentence: number, now = false): void {
        const reading = state.reading;
        if (!reading) return;
        const moved = reading.sentence !== sentence;
        reading.sentence = sentence;
        if (moved || now) void sentences.set(reading._id, sentence, now);
    }

    /** The text waits to be saved for the open text, and is saved after `delay`. */
    function queue(change: { text: string }, delay: number): void {
        const id = state.reading?._id ?? null;
        if (pending && pending.id !== id) void flush();
        pending = { ...(pending ?? { id }), ...change };
        state.dirty = true;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => void flush(), delay);
    }

    /** Saves what waits, the text and where reading is, now. Resolves when it (and any save before it) is done. */
    function flush(): Promise<void> {
        if (timer) clearTimeout(timer);
        timer = null;
        const change = pending;
        pending = null;
        if (change) saving = saving.then(() => save(change));
        return Promise.all([saving, sentences.flush()]).then(() => undefined);
    }

    async function save(queued: { id: Id | null; text?: string }): Promise<void> {
        const change = { ...queued, id: queued.id ?? created };
        try {
            if (change.id === null) {
                // A new text: made once, with what was typed. Later keystrokes are queued against its id.
                if (!change.text?.trim()) return;
                const { _id } = await api.create({ text: change.text });
                created = _id;
                const now = new Date().toISOString();
                const reading: Reading = { _id, title: '', text: change.text, sentence: 0, createdAt: now, updatedAt: now };
                if (state.reading === null) {
                    state.reading = reading;
                    if (pending?.id === null) pending.id = _id;
                    hooks.created?.(_id);
                }
                upsert(reading);
            } else {
                const { id, ...input } = change;
                await api.update(id, input);
                if (input.text !== undefined) upsert({ _id: id, title: state.list.find((item) => item._id === id)?.title ?? '', text: input.text, updatedAt: new Date().toISOString() });
            }
            if (!pending) state.dirty = false;
            state.error = '';
        } catch (error) {
            state.error = errorMessage(error);
        }
    }

    /** Puts a text saved here at the top of the list, as the server would. */
    function upsert(reading: Pick<Reading, '_id' | 'title' | 'text' | 'updatedAt'>): void {
        const before = state.list.find((item) => item._id === reading._id);
        const summary: ReadingSummary = {
            _id: reading._id,
            title: reading.title,
            pinned: before?.pinned ?? false,
            preview: previewOf(reading.text),
            length: reading.text.length,
            createdAt: before?.createdAt ?? reading.updatedAt,
            updatedAt: reading.updatedAt
        };
        state.list = sortReadings([summary, ...state.list.filter((item) => item._id !== reading._id)]);
    }

    async function rename(id: Id, title: string): Promise<void> {
        try {
            await api.update(id, { title: title.trim() });
            const now = new Date().toISOString();
            const item = state.list.find((entry) => entry._id === id);
            if (item) state.list = sortReadings([{ ...item, title: title.trim(), updatedAt: now }, ...state.list.filter((entry) => entry._id !== id)]);
            if (state.reading?._id === id) state.reading.title = title.trim();
            state.error = '';
        } catch (error) {
            state.error = errorMessage(error);
        }
    }

    /** Pins text `id` to the top of the list, or unpins it. */
    async function setPinned(id: Id, pinned: boolean): Promise<void> {
        try {
            await api.update(id, { pinned });
            state.list = sortReadings(state.list.map((item) => (item._id === id ? { ...item, pinned } : item)));
            state.error = '';
        } catch (error) {
            state.error = errorMessage(error);
        }
    }

    /** Deletes text `id`. True when it was the open one (the page then opens a new one). */
    async function remove(id: Id): Promise<boolean> {
        sentences.forget(id);
        if (pending?.id === id) {
            pending = null;
            if (timer) clearTimeout(timer);
            timer = null;
        }
        try {
            await api.delete(id);
            state.list = state.list.filter((item) => item._id !== id);
            state.error = '';
            return state.reading?._id === id;
        } catch (error) {
            state.error = errorMessage(error);
            return false;
        }
    }

    return { state, loadList, open, edit, setSentence, flush, rename, setPinned, remove };
}
