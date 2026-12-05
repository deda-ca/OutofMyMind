import { describe, expect, it, vi } from 'vitest';
import { ApiError, type Memory, type MemoryListView, type MemoryVersion } from '@jarvis/api';
import {
    budgetPercent,
    createMemoryStore,
    draftMode,
    expired,
    groupMemories,
    isRule,
    memoryBody,
    memoryDraft,
    memoryScreen,
    syncEditor,
    todayDay,
    topicsOf,
    type MemoryScreenApi
} from '../src/pages/assistant/common/memory.ts';

const memory = (id: number, extra: Partial<Memory> = {}): Memory => ({
    _id: id,
    text: `Memory ${id}`,
    kind: 'fact',
    topic: '',
    mode: 'recall',
    agents: [],
    until: null,
    enabled: true,
    source: { by: 'user' },
    deletedAt: null,
    createdAt: '2026-12-01T12:00:00.000Z',
    updatedAt: '2026-12-01T12:00:00.000Z',
    ...extra
});

const view = (memories: Memory[] = [memory(1)], extra: Partial<MemoryListView> = {}): MemoryListView => ({
    memories,
    deleted: [],
    budget: { used: 10, limit: 3000, facts: 'inject', notSent: [], leftOut: [], expired: [] },
    ...extra
});

const fakeApi = (over: Partial<MemoryScreenApi> = {}): MemoryScreenApi => ({
    list: vi.fn(async () => view()),
    create: vi.fn(async () => ({ success: true as const, _id: 9 })),
    update: vi.fn(async () => ({ success: true as const })),
    delete: vi.fn(async () => ({ success: true as const })),
    restore: vi.fn(async () => ({ success: true as const })),
    history: vi.fn(async () => ({ versions: [] })),
    ...over
});

describe('drafts', () => {
    it('shows a memory with its kind’s own mode as that, so a new kind brings its mode', () => {
        expect(memoryDraft(memory(1, { kind: 'preference', mode: 'always' })).mode).toBe('');
        expect(memoryDraft(memory(1, { kind: 'fact', mode: 'always' })).mode).toBe('always');
        expect(draftMode({ kind: 'instruction', mode: '' })).toBe('always');
        expect(draftMode({ kind: 'context', mode: '' })).toBe('recall');
        expect(draftMode({ kind: 'context', mode: 'always' })).toBe('always');
    });

    it('sends trimmed text, the mode the kind or the user chose, and no end as null', () => {
        const draft = { ...memoryDraft(), text: '  My wife is Lisa. ', topic: ' family ', until: '' };
        expect(memoryBody(draft)).toEqual({ text: 'My wife is Lisa.', kind: 'fact', topic: 'family', mode: 'recall', agents: [], until: null, enabled: true });
        expect(memoryBody({ ...draft, kind: 'instruction', until: '2026-12-31' })).toMatchObject({ kind: 'instruction', mode: 'always', until: '2026-12-31' });
    });

    it('edits a copy: changing the draft leaves the memory as it was', () => {
        const original = memory(1, { agents: [4] });
        const draft = memoryDraft(original);
        draft.agents.push(5);
        expect(original.agents).toEqual([4]);
    });
});

describe('the list', () => {
    const list = [
        memory(1, { text: 'My wife is Lisa.', topic: 'family' }),
        memory(2, { text: 'Never email without asking.', kind: 'instruction', mode: 'always' }),
        memory(3, { text: 'We use MongoDB.', kind: 'decision', topic: 'JustWash' }),
        memory(4, { text: 'My sister is Ana.', topic: 'family' }),
        memory(5, { text: 'Use tabs.', kind: 'preference', mode: 'always', topic: 'code' })
    ];

    it('groups by topic: none first, then by name, keeping the order inside a group', () => {
        expect(groupMemories(list, { kind: '', search: '' }).map((group) => [group.topic, group.memories.map((item) => item._id)])).toEqual([
            ['', [2]],
            ['code', [5]],
            ['family', [1, 4]],
            ['JustWash', [3]]
        ]);
    });

    it('filters by kind and by every word, in the text or the topic', () => {
        expect(groupMemories(list, { kind: 'decision', search: '' }).flatMap((group) => group.memories.map((item) => item._id))).toEqual([3]);
        expect(groupMemories(list, { kind: '', search: 'justwash mongodb' }).flatMap((group) => group.memories.map((item) => item._id))).toEqual([3]);
        expect(groupMemories(list, { kind: '', search: 'family sister' }).flatMap((group) => group.memories.map((item) => item._id))).toEqual([4]);
        expect(groupMemories(list, { kind: '', search: 'nothing' })).toEqual([]);
    });

    it('knows its topics, rules, expiry and budget', () => {
        expect(topicsOf(list)).toEqual(['code', 'family', 'JustWash']);
        expect(isRule(list[1]!)).toBe(true);
        expect(isRule(list[0]!)).toBe(false);
        expect(isRule(memory(9, { kind: 'preference', mode: 'recall' }))).toBe(false);
        expect(expired({ until: '2026-12-01' }, '2026-12-02')).toBe(true);
        expect(expired({ until: '2026-12-02' }, '2026-12-02')).toBe(false);
        expect(expired({ until: null }, '2026-12-02')).toBe(false);
        expect(todayDay(new Date(2026, 11, 2))).toBe('2026-12-02');
        expect(budgetPercent({ used: 750, limit: 3000 })).toBe(25);
        expect(budgetPercent({ used: 9000, limit: 3000 })).toBe(100);
    });
});

describe('the dialog following the list', () => {
    it('keeps what has not changed, drops what is gone, and reloads or flags what changed', () => {
        const open = memory(1);
        expect(syncEditor(open, [1], [open], false)).toEqual({ kind: 'keep' });
        expect(syncEditor(open, [1], [memory(2)], false)).toEqual({ kind: 'gone' });
        const newer = memory(1, { text: 'New', updatedAt: '2026-12-02T12:00:00.000Z' });
        expect(syncEditor(open, [1], [newer], false)).toEqual({ kind: 'reload', memory: newer });
        expect(syncEditor(open, [1], [newer], true)).toEqual({ kind: 'outdated', memory: newer });
    });

    it('a new memory in the dialog becomes the one Jarvis saved from its draft', () => {
        expect(syncEditor(null, [1], [memory(1)], true)).toEqual({ kind: 'keep' });
        const added = memory(2);
        expect(syncEditor(null, [1], [memory(1), added], true)).toEqual({ kind: 'saved', memory: added });
        expect(syncEditor(null, [1], [memory(1), memory(2), memory(3)], true)).toEqual({ kind: 'keep' });
    });
});

describe('for Jarvis', () => {
    it('lists the memories with their ids and says which is selected', () => {
        const screen = memoryScreen([memory(1, { topic: 'family', mode: 'always', until: '2026-12-31' }), memory(2)], memory(2), null);
        expect(screen).toMatchObject({ app: 'memory', title: 'Memory', selected: [{ kind: 'memory', _id: 2, label: 'Memory 2' }] });
        expect(screen.view).toContain('Memories: 2.');
        expect(screen.view).toContain('- Memory 1 (memory 1; fact, topic family, always on, until 2026-12-31)');
    });

    it('shows a draft that is not saved whole, and the memory being edited as selected', () => {
        const draft = { ...memoryDraft(), text: 'Be brief.', kind: 'instruction' as const };
        const fresh = memoryScreen([memory(1)], null, { memory: null, draft, changed: true });
        expect(fresh.view).toContain('A new memory is open in the editor, not saved yet.');
        expect(fresh.view).toContain('Text: Be brief.\nKind: instruction\nTopic: (none)\nMode: always');
        expect(fresh.selected).toEqual([]);
        const open = memory(1);
        const editing = memoryScreen([open], null, { memory: open, draft: memoryDraft(open), changed: false });
        expect(editing.selected).toEqual([{ kind: 'memory', _id: 1, label: 'Memory 1' }]);
        expect(editing.view).not.toContain('not saved yet');
    });
});

describe('memory store', () => {
    it('loads, adds, saves, toggles, deletes and restores, reading the list again, and says why one was refused', async () => {
        const api = fakeApi();
        const store = createMemoryStore(api);
        await store.load();
        expect(store.state.memories.map((item) => item.text)).toEqual(['Memory 1']);
        expect(store.state.budget?.limit).toBe(3000);
        expect(await store.save(null, { ...memoryDraft(), text: 'My wife is Lisa.' })).toBe('');
        expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ text: 'My wife is Lisa.', kind: 'fact', mode: 'recall' }));
        expect(await store.save(1, memoryDraft(memory(1)))).toBe('');
        expect(api.update).toHaveBeenCalledWith(1, expect.objectContaining({ text: 'Memory 1' }));
        expect(await store.toggle(1, false)).toBe('');
        expect(api.update).toHaveBeenLastCalledWith(1, { enabled: false });
        expect(await store.remove(1)).toBe('');
        expect(await store.restore(1, 2)).toBe('');
        expect(api.restore).toHaveBeenCalledWith(1, 2);
        expect(api.list).toHaveBeenCalledTimes(6);

        const refused = createMemoryStore(fakeApi({ create: vi.fn(async () => Promise.reject(new ApiError(400, 'api.memory.agentNotFound'))) }));
        expect(await refused.save(null, { ...memoryDraft(), text: 'x' })).toBe('One of the agents no longer exists. Open the memory again and save.');
    });

    it('reads a memory’s history when asked, newest first, and says when it could not be read', async () => {
        const version = (n: number, action: MemoryVersion['action']): MemoryVersion => ({
            ...memory(1),
            version: n,
            at: `2026-12-0${n}T10:00:00.000Z`,
            action,
            by: 'user',
            deleted: false
        });
        const api = fakeApi({ history: vi.fn(async () => ({ versions: [version(1, 'created'), version(2, 'changed')] })) });
        const store = createMemoryStore(api);
        const read = await store.history(1);
        expect(read.versions.map((item) => [item.version, item.action])).toEqual([
            [2, 'changed'],
            [1, 'created']
        ]);
        expect(read.error).toBe('');
        expect(api.history).toHaveBeenCalledWith(1);
        const broken = createMemoryStore(fakeApi({ history: vi.fn(async () => Promise.reject(new ApiError(404, 'api.memory.notFound'))) }));
        const failed = await broken.history(1);
        expect(failed.versions).toEqual([]);
        expect(failed.error).not.toBe('');
    });

    it('keeps the deleted ones and says when the list could not be read', async () => {
        const store = createMemoryStore(fakeApi({ list: vi.fn(async () => view([], { deleted: [memory(3, { deletedAt: '2026-12-02T10:00:00.000Z' })] })) }));
        await store.load();
        expect(store.state.deleted.map((item) => item._id)).toEqual([3]);
        const broken = createMemoryStore(fakeApi({ list: vi.fn(async () => Promise.reject(new ApiError(0, 'api.error.network'))) }));
        await broken.load();
        expect(broken.state.error).not.toBe('');
        expect(broken.state.loading).toBe(false);
    });
});
