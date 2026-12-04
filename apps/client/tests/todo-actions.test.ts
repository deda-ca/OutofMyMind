import { describe, expect, it } from 'vitest';
import { todoViewActions, type TodoSection, type TodoViewControls } from '../src/pages/assistant/common/todo-actions.ts';

// The To-do screen's actions for Jarvis (docs/bubble.md, Step 5): folding and showing done to-dos, as the page's buttons do.

/** Controls over a set of folds and of done to-dos shown, as the page keeps them. */
function controls(): TodoViewControls & { foldedKeys: Set<string>; doneKeys: Set<string> } {
    const foldedKeys = new Set<string>();
    const doneKeys = new Set<string>();
    return {
        foldedKeys,
        doneKeys,
        folded: (key) => foldedKeys.has(key),
        fold: (keys, fold) => keys.forEach((key) => (fold ? foldedKeys.add(key) : foldedKeys.delete(key))),
        doneShown: (key) => doneKeys.has(key),
        showDone: (keys, show) => keys.forEach((key) => (show ? doneKeys.add(key) : doneKeys.delete(key)))
    };
}

const list: TodoSection[] = [
    { key: '1:top', heading: null, name: 'No heading', folds: false, done: 1 },
    { key: '1:3', heading: 3, name: 'Groceries', folds: true, done: 2 },
    { key: '1:4', heading: 4, name: 'Work', folds: true, done: 0 }
];

const run = async (actions: ReturnType<typeof todoViewActions>, id: string, args: Record<string, unknown> = {}) => actions.find((action) => action.id === id)!.run(args);

describe('todoViewActions', () => {
    it('folds a list’s headings, all or one by its id, and names the headings when one isn’t there', async () => {
        const view = controls();
        const actions = todoViewActions(list, false, view);
        expect(actions.map((action) => action.id)).toEqual(['fold-all', 'unfold-all', 'fold', 'unfold', 'show-done', 'hide-done']);
        expect(await run(actions, 'fold', { heading: 3 })).toBe('Folded Groceries.');
        expect(await run(actions, 'fold-all')).toBe('Folded 1 heading.');
        expect([...view.foldedKeys]).toEqual(['1:3', '1:4']);
        expect(await run(actions, 'unfold-all')).toBe('Unfolded 2 headings.');
        expect(await run(actions, 'unfold', { heading: 4 })).toBe('Work was unfolded already.');
        await expect(run(actions, 'fold', { heading: 9 })).rejects.toThrow('There is no heading 9 on the screen. The headings: Groceries (3), Work (4).');
    });

    it('shows the done to-dos of a heading, or of every heading', async () => {
        const view = controls();
        const actions = todoViewActions(list, false, view);
        expect(await run(actions, 'show-done', { heading: 3 })).toBe('Showing 2 done to-dos.');
        expect([...view.doneKeys]).toEqual(['1:3']);
        expect(await run(actions, 'show-done')).toBe('Showing 3 done to-dos.');
        expect([...view.doneKeys].sort()).toEqual(['1:3', '1:top']);
        expect(await run(actions, 'hide-done')).toBe('The done to-dos are hidden.');
        expect(view.doneKeys.size).toBe(0);
    });

    it('folds the master’s parts by name, and offers only what the screen has', async () => {
        const view = controls();
        const parts: TodoSection[] = [
            { key: 'master:today', part: 'today', name: 'Today', folds: true, done: 0 },
            { key: 'master:later', part: 'later', name: 'Later', folds: true, done: 0 }
        ];
        const actions = todoViewActions(parts, true, view);
        expect(actions.map((action) => action.id)).toEqual(['fold-all', 'unfold-all', 'fold', 'unfold']);
        expect(actions.find((action) => action.id === 'fold')!.args).toEqual({ part: { type: 'string', about: 'the part: today, later' } });
        expect(await run(actions, 'fold', { part: 'later' })).toBe('Folded Later.');
        expect(todoViewActions([{ key: '2:top', heading: null, name: 'No heading', folds: false, done: 0 }], false, view)).toEqual([]);
    });
});
