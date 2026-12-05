import { reactive } from 'vue';
import type { ChangeListener, ChangeSummary } from '@jarvis/api';

import { api } from './api/index.ts';
import { errorMessage } from './api/errors.ts';
import { undoChange } from './pages/system/common/change.ts';

// The Undo toast (docs/undo.md, After a change on a screen): each change made on a screen answers with its id (the
// `Jarvis-Change` header), and the toast says what it did, with Undo, for a few seconds. An undo is a change too, so
// after Undo the toast says what was undone, with Redo. Undo never asks; a refused one says why, and offers Undo both.

/** How long the toast stays, and after a refusal. */
export const UNDO_TOAST_MS = 6_000;
export const UNDO_TOAST_ERROR_MS = 12_000;

/** What the toast needs of the API client. */
export interface UndoToastApi {
    on(name: 'change', listener: ChangeListener): void;
    off(name: 'change', listener: ChangeListener): void;
    change: { get(id: number): Promise<ChangeSummary>; undo(id: number): Promise<ChangeSummary> };
}

export interface UndoToastState {
    /** The change shown; null: no toast. */
    change: ChangeSummary | null;
    busy: boolean;
    error: string;
    /** A refused undo's later change: Undo both undoes it first. */
    later: ChangeSummary | null;
}

export function createUndoToast(client: UndoToastApi) {
    const state = reactive<UndoToastState>({ change: null, busy: false, error: '', later: null });
    let timer: ReturnType<typeof setTimeout> | null = null;
    /** The latest change heard: an answer for an older one is dropped. */
    let heardLast = 0;

    function clear(): void {
        if (timer) clearTimeout(timer);
        timer = null;
    }

    /** Hides the toast after `ms`. */
    function hideIn(ms: number): void {
        clear();
        timer = setTimeout(close, ms);
    }

    function close(): void {
        clear();
        state.change = null;
        state.error = '';
        state.later = null;
    }

    /** A call changed something: show its last change. Reading it failed: no toast (it is a convenience). */
    async function heard(changes: number[]): Promise<void> {
        const id = changes.at(-1);
        if (id === undefined) return;
        heardLast = id;
        try {
            const change = await client.change.get(id);
            if (heardLast !== id) return;
            state.change = change;
            state.error = '';
            state.later = null;
            hideIn(UNDO_TOAST_MS);
        } catch {
            // Nothing shown.
        }
    }
    const listener: ChangeListener = (changes) => void heard(changes);

    /** Undo (or Redo) the change shown; `both`: its later change first. The undo's own answer shows it, with Redo. */
    async function undo(both = false): Promise<void> {
        const change = state.change;
        if (!change || state.busy) return;
        const later = state.later;
        state.busy = true;
        state.error = '';
        clear();
        const outcome = await undoChange((id) => client.change.undo(id), change.id, both ? later : null, errorMessage);
        state.busy = false;
        if (!outcome.error) return;
        // The toast may show the undo by now; the refusal is about the change it showed.
        state.change = change;
        state.error = outcome.error;
        state.later = outcome.later;
        hideIn(UNDO_TOAST_ERROR_MS);
    }

    /** The pointer is on the toast: it stays; off it, it goes after a while. */
    function hold(on: boolean): void {
        if (!state.change) return;
        if (on) clear();
        else hideIn(state.error ? UNDO_TOAST_ERROR_MS : UNDO_TOAST_MS);
    }

    return {
        state,
        undo,
        hold,
        close,
        start: () => client.on('change', listener),
        stop: () => {
            client.off('change', listener);
            close();
        }
    };
}

/** The app's toast, over the app's API client. */
export const undoToast = createUndoToast(api);
