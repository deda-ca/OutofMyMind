import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type Reading, type ReadingSummary } from '@jarvis/api';
import {
    SENTENCE_SAVE_MS,
    TEXT_SAVE_MS,
    createReadingStore,
    createSentenceSaver,
    readingKey,
    previewOf,
    readingLabel,
    readingStats,
    zoomStep,
    type ReadingApi
} from '../src/pages/app/common/reading.ts';
import type { SpokenWords } from '../src/components/spoken-words.ts';

const at = '2026-11-30T14:00:00.000Z';
const reading = (id: number, text = 'One. Two. Three.', sentence = 0): Reading => ({ _id: id, title: '', text, sentence, createdAt: at, updatedAt: at });
const summary = (id: number, extra: Partial<ReadingSummary> = {}): ReadingSummary => ({ _id: id, title: '', pinned: false, preview: 'One. Two.', length: 9, createdAt: at, updatedAt: at, ...extra });

/** A fake `api.reading` that records its calls. */
function fakeApi(stored: Reading[] = [reading(1)]) {
    const calls: [string, ...unknown[]][] = [];
    let nextId = 100;
    const api = {
        list: vi.fn(async () => stored.map((item) => summary(item._id))),
        get: vi.fn(async (id: number) => {
            calls.push(['get', id]);
            const found = stored.find((item) => item._id === id);
            if (!found) throw new ApiError(404, 'api.reading.notFound');
            return structuredClone(found);
        }),
        create: vi.fn(async (input = {}) => {
            calls.push(['create', input]);
            return { success: true as const, _id: nextId++ };
        }),
        update: vi.fn(async (id: number, input: unknown) => {
            calls.push(['update', id, input]);
            return { success: true as const };
        }),
        delete: vi.fn(async (id: number) => {
            calls.push(['delete', id]);
            return { success: true as const };
        })
    } satisfies ReadingApi;
    return { api, calls };
}

afterEach(() => vi.useRealTimers());

describe('helpers', () => {
    it('names a text by its title, else its start', () => {
        expect(readingLabel({ title: 'Mine', preview: 'Start' })).toBe('Mine');
        expect(readingLabel({ title: '', preview: 'Start' })).toBe('Start');
        expect(previewOf('  Line one\n\nline two  ')).toBe('Line one line two');
        expect(previewOf('word '.repeat(50))).toHaveLength(120);
    });

    it('steps the zoom within its sizes', () => {
        expect(zoomStep(1, 1)).toBe(1.15);
        expect(zoomStep(1, -1)).toBe(0.85);
        expect(zoomStep(0.85, -1)).toBe(0.85);
        expect(zoomStep(2.8, 1)).toBe(2.8);
        expect(zoomStep(1.2, 0)).toBe(1.15);
    });

    it('tells where reading is: the sentence, how far, and the time left', () => {
        const spoken: SpokenWords = { words: Array.from({ length: 320 }, () => 'word'), spaced: [], starts: [0, 160, 240] };
        expect(readingStats(spoken, 1)).toEqual({ sentences: 3, words: 320, sentence: 2, percent: 50, minutesLeft: 1 });
        expect(readingStats(spoken, 1, 2).minutesLeft).toBe(0.5);
        expect(readingStats(spoken, 9).sentence).toBe(3);
        expect(readingStats(undefined, 0)).toEqual({ sentences: 0, words: 0, sentence: 0, percent: 0, minutesLeft: 0 });
    });
});

describe('createReadingStore', () => {
    it('opens a text, and a missing one says why', async () => {
        const { api } = fakeApi();
        const store = createReadingStore(api);
        await store.open(1);
        expect(store.state.reading?._id).toBe(1);
        expect(store.state.text).toBe('One. Two. Three.');
        await store.open(5);
        expect(store.state.reading).toBeNull();
        expect(store.state.error).not.toBe('');
    });

    it('creates a new text once, from the first keystrokes, then saves later ones to it', async () => {
        vi.useFakeTimers();
        const { api, calls } = fakeApi();
        const created: number[] = [];
        const store = createReadingStore(api, { created: (id) => created.push(id) });
        await store.open(null);
        store.edit('H');
        store.edit('Hello.');
        await vi.advanceTimersByTimeAsync(TEXT_SAVE_MS);
        store.edit('Hello. More.');
        await vi.advanceTimersByTimeAsync(TEXT_SAVE_MS);
        expect(calls).toEqual([
            ['create', { text: 'Hello.' }],
            ['update', 100, { text: 'Hello. More.' }]
        ]);
        expect(created).toEqual([100]);
        expect(store.state.list[0]).toMatchObject({ _id: 100, preview: 'Hello. More.' });
        expect(store.state.dirty).toBe(false);
    });

    it('does not create a second text when a save comes while the first is being made', async () => {
        vi.useFakeTimers();
        const { api, calls } = fakeApi();
        let finish!: () => void;
        api.create.mockImplementationOnce(async (input) => {
            calls.push(['create', input]);
            await new Promise<void>((resolve) => (finish = resolve));
            return { success: true as const, _id: 100 };
        });
        const store = createReadingStore(api);
        await store.open(null);
        store.edit('One.');
        await vi.advanceTimersByTimeAsync(TEXT_SAVE_MS);
        store.edit('One. Two.');
        await vi.advanceTimersByTimeAsync(TEXT_SAVE_MS);
        finish();
        await store.flush();
        expect(calls).toEqual([
            ['create', { text: 'One.' }],
            ['update', 100, { text: 'One. Two.' }]
        ]);
    });

    it('saves where reading is a little later, at once when asked, and before opening another', async () => {
        vi.useFakeTimers();
        const { api, calls } = fakeApi([reading(1), reading(2)]);
        const store = createReadingStore(api);
        await store.open(1);
        store.setSentence(1);
        store.setSentence(2);
        expect(calls.filter((call) => call[0] === 'update')).toEqual([]);
        await vi.advanceTimersByTimeAsync(SENTENCE_SAVE_MS);
        store.setSentence(0, true);
        await store.flush();
        store.setSentence(1);
        await store.open(2);
        expect(calls.filter((call) => call[0] !== 'get')).toEqual([
            ['update', 1, { sentence: 2 }],
            ['update', 1, { sentence: 0 }],
            ['update', 1, { sentence: 1 }]
        ]);
    });

    it('keeps where reading is in one saver, so a page that comes back saves after the reading that went on', async () => {
        vi.useFakeTimers();
        const { api, calls } = fakeApi([reading(1)]);
        const sentences = createSentenceSaver(api);
        const left = createReadingStore(api, {}, sentences);
        await left.open(1);
        // The page was left; the reading goes on and says where it is.
        void sentences.set(1, 4);
        const back = createReadingStore(api, {}, sentences);
        await back.open(1);
        back.setSentence(0, true);
        await back.flush();
        await vi.advanceTimersByTimeAsync(SENTENCE_SAVE_MS);
        // One line of saves: the reading's place first, the page's after it, so the page's stays.
        expect(calls.filter((call) => call[0] === 'update')).toEqual([
            ['update', 1, { sentence: 4 }],
            ['update', 1, { sentence: 0 }]
        ]);
        expect(readingKey(1)).toBe('reading:1');
        expect(readingKey(null)).toBe('reading:new');
    });

    it('pins a text to the top of the list, and unpins it back to its place', async () => {
        const { api, calls } = fakeApi([reading(1), reading(2)]);
        api.list.mockResolvedValue([summary(2, { updatedAt: '2026-11-30T15:00:00.000Z' }), summary(1)]);
        const store = createReadingStore(api);
        await store.loadList();
        await store.setPinned(1, true);
        expect(store.state.list.map((item) => [item._id, item.pinned])).toEqual([
            [1, true],
            [2, false]
        ]);
        await store.setPinned(1, false);
        expect(store.state.list.map((item) => item._id)).toEqual([2, 1]);
        expect(calls).toEqual([
            ['update', 1, { pinned: true }],
            ['update', 1, { pinned: false }]
        ]);
    });

    it('renames and deletes, dropping a save waiting for a deleted text', async () => {
        vi.useFakeTimers();
        const { api, calls } = fakeApi();
        const store = createReadingStore(api);
        await store.loadList();
        await store.open(1);
        await store.rename(1, '  Chapter one ');
        expect(store.state.reading?.title).toBe('Chapter one');
        expect(store.state.list[0]?.title).toBe('Chapter one');
        store.setSentence(2);
        expect(await store.remove(1)).toBe(true);
        await vi.advanceTimersByTimeAsync(SENTENCE_SAVE_MS);
        expect(calls.filter((call) => call[0] !== 'get')).toEqual([
            ['update', 1, { title: 'Chapter one' }],
            ['delete', 1]
        ]);
        expect(store.state.list).toEqual([]);
    });
});
