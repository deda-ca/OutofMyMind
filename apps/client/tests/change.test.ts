import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type ChangeListener, type ChangeSummary } from '@jarvis/api';

import { changeDays, changeText, dayRange, dayText, fieldRows, laterOf, undoChange, undoKind, valueText } from '../src/pages/system/common/change.ts';
import { createUndoToast, UNDO_TOAST_ERROR_MS, UNDO_TOAST_MS, type UndoToastApi } from '../src/undo-toast.ts';
import { errorMessage } from '../src/api/errors.ts';

// Undo on the screens (docs/undo.md): a change in words, System → History's days and fields, and the Undo toast.

function summary(id: number, extra: Partial<ChangeSummary> = {}): ChangeSummary {
    return {
        id,
        at: '2026-12-04T15:12:00.000Z',
        by: 'owner',
        line: { verb: 'ticked', noun: 'todo', title: 'Buy milk', fields: ['done'], more: [] },
        records: 1,
        app: 'todo',
        undoable: true,
        purge: false,
        ...extra
    };
}

afterEach(() => {
    vi.useRealTimers();
});

describe('a change in words', () => {
    it('says the verb, the noun and the title; the fields of a change; how many more', () => {
        expect(changeText(summary(1))).toBe('Ticked the to-do “Buy milk”');
        expect(changeText(summary(1, { line: { verb: 'changed', noun: 'todoList', title: 'Shop', fields: ['name'], more: [] } }))).toBe('Changed the to-do list “Shop” (name)');
        expect(changeText(summary(1, { line: { verb: 'deleted', noun: 'todoList', title: 'Groceries', fields: [], more: [{ noun: 'todo', count: 12 }] } }))).toBe(
            'Deleted the to-do list “Groceries” and 12 to-dos'
        );
        expect(changeText(summary(1, { line: { verb: 'added', noun: 'person', title: '', fields: [], more: [{ noun: 'voiceClip', count: 1 }] } }))).toBe('Added the person and 1 voice clip');
        expect(changeText(summary(1, { records: 2, purge: true, line: { verb: 'purged', noun: 'memory', title: '', fields: [], more: [] } }))).toBe('Purged 2 memories');
    });

    it('an undo says what it took back; undoing it is Redo', () => {
        const undid = summary(2, { undoes: 1, line: { verb: 'ticked', noun: 'todo', title: 'Buy milk', fields: [], more: [], undo: 'undid' } });
        expect(changeText(undid)).toBe('Undid: ticked the to-do “Buy milk”');
        expect(undoKind(undid)).toBe('redo');
        const redid = summary(3, { undoes: 2, line: { ...undid.line, undo: 'redid' } });
        expect(changeText(redid)).toBe('Redid: ticked the to-do “Buy milk”');
        expect(undoKind(redid)).toBe('undo');
        expect(undoKind(summary(1))).toBe('undo');
    });

    it('cuts a long title', () => {
        const text = changeText(summary(1, { line: { verb: 'added', noun: 'memory', title: 'x'.repeat(200), fields: [], more: [] } }));
        expect(text.length).toBeLessThan(100);
        expect(text).toMatch(/…”$/);
    });
});

describe('System → History', () => {
    it('groups changes by their local day, and names today and yesterday', () => {
        const at = (day: number, hour: number) => new Date(2026, 11, day, hour).toISOString();
        const days = changeDays([summary(3, { at: at(4, 15) }), summary(2, { at: at(4, 9) }), summary(1, { at: at(3, 22) })]);
        expect(days.map((group) => [group.day, group.changes.map((change) => change.id)])).toEqual([
            ['2026-12-04', [3, 2]],
            ['2026-12-03', [1]]
        ]);
        const now = new Date(2026, 11, 4, 18);
        expect(dayText('2026-12-04', now)).toBe('Today');
        expect(dayText('2026-12-03', now)).toBe('Yesterday');
        expect(dayText('2026-11-30', now)).toBe('Monday, 30 November 2026');
    });

    it('asks for a day from its start to its end, in local time', () => {
        const range = dayRange('2026-12-04');
        expect(new Date(range.since).getTime()).toBe(new Date(2026, 11, 4).getTime());
        expect(new Date(range.until).getTime()).toBe(new Date(2026, 11, 5).getTime() - 1);
    });

    it('shows the fields a change changed, or every field of a record added or deleted', () => {
        expect(fieldRows({ fields: ['done'], before: { title: 'Buy milk', done: false }, after: { title: 'Buy milk', done: true } })).toEqual([{ field: 'done', before: false, after: true }]);
        expect(fieldRows({ fields: [], before: null, after: { _id: 4, title: 'Buy milk', createdAt: 'x', updatedAt: 'x' } })).toEqual([{ field: 'title', before: undefined, after: 'Buy milk' }]);
        expect(fieldRows({ fields: [], before: { _id: 4, name: 'Groceries' }, after: null })).toEqual([{ field: 'name', before: 'Groceries', after: undefined }]);
        expect(valueText(undefined)).toBe('none');
        expect(valueText('Buy milk')).toBe('Buy milk');
        expect(valueText({ a: 1 })).toBe('{"a":1}');
        expect(valueText('y'.repeat(400))).toHaveLength(300);
    });

    it('a refused undo names the later change, offered for Undo both only when it can be undone', async () => {
        const later = summary(5, { line: { verb: 'changed', noun: 'todo', title: 'Buy oat milk', fields: ['title'], more: [] } });
        const refusal = new ApiError(409, 'api.change.changedSince', { params: { title: 'Buy oat milk' }, data: { later } });
        expect(laterOf(refusal)).toEqual(later);
        expect(laterOf(new ApiError(404, 'api.change.notFound'))).toBeNull();

        const undo = vi.fn().mockRejectedValueOnce(refusal);
        const refused = await undoChange(undo, 4, null, errorMessage);
        expect(refused).toEqual({ error: '“Buy oat milk” was changed since. Undo the later change first, or undo both.', later });
        undo.mockResolvedValue(summary(6));
        expect(await undoChange(undo, 4, later, errorMessage)).toEqual({ error: '', later: null });
        expect(undo.mock.calls.map((call) => call[0])).toEqual([4, 5, 4]);

        const byServer = new ApiError(409, 'api.change.changedSince', { params: { title: 'x' }, data: { later: { ...later, by: 'system', undoable: false } } });
        expect((await undoChange(vi.fn().mockRejectedValue(byServer), 4, null, errorMessage)).later).toBeNull();
    });
});

describe('the Undo toast', () => {
    function fake(changes: Record<number, ChangeSummary>) {
        let listener: ChangeListener | null = null;
        const client: UndoToastApi = {
            on: (_name, next) => (listener = next),
            off: () => (listener = null),
            change: {
                get: vi.fn(async (id: number) => changes[id]!),
                undo: vi.fn(async (id: number) => {
                    // The undo is a change too: its answer's header tells the toast.
                    const undone = summary(id + 100, { undoes: id, line: { ...changes[id]!.line, undo: 'undid' } });
                    changes[undone.id] = undone;
                    listener?.([undone.id]);
                    return undone;
                })
            }
        };
        return { client, tell: (ids: number[]) => listener?.(ids), listening: () => listener !== null };
    }

    it('shows a change made on a screen for a few seconds; Undo shows the undo, with Redo', async () => {
        vi.useFakeTimers();
        const { client, tell, listening } = fake({ 7: summary(7) });
        const toast = createUndoToast(client);
        toast.start();
        tell([7]);
        await vi.waitFor(() => expect(toast.state.change?.id).toBe(7));

        await toast.undo();
        await vi.waitFor(() => expect(toast.state.change?.id).toBe(107));
        expect(undoKind(toast.state.change!)).toBe('redo');
        vi.advanceTimersByTime(UNDO_TOAST_MS);
        expect(toast.state.change).toBeNull();

        toast.stop();
        expect(listening()).toBe(false);
    });

    it('stays while the pointer is on it; a refusal stays longer, with Undo both', async () => {
        vi.useFakeTimers();
        const later = summary(8, { line: { verb: 'changed', noun: 'todo', title: 'Buy oat milk', fields: ['title'], more: [] } });
        const { client, tell } = fake({ 7: summary(7) });
        client.change.undo = vi.fn().mockRejectedValueOnce(new ApiError(409, 'api.change.changedSince', { params: { title: 'Buy oat milk' }, data: { later } }));
        const toast = createUndoToast(client);
        toast.start();
        tell([7]);
        await vi.waitFor(() => expect(toast.state.change?.id).toBe(7));
        toast.hold(true);
        vi.advanceTimersByTime(UNDO_TOAST_MS * 2);
        expect(toast.state.change?.id).toBe(7);
        toast.hold(false);

        await toast.undo();
        expect(toast.state.error).toMatch(/was changed since/);
        expect(toast.state.later?.id).toBe(8);
        vi.advanceTimersByTime(UNDO_TOAST_MS);
        expect(toast.state.change?.id).toBe(7);
        vi.advanceTimersByTime(UNDO_TOAST_ERROR_MS);
        expect(toast.state.change).toBeNull();
    });
});
