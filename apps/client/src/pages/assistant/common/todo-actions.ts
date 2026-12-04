import type { Id } from '@jarvis/api';
import type { ScreenActionArg } from '@jarvis/shared';
import type { PageAction } from '../../../screen.ts';

// The To-do screen's actions for Jarvis (docs/bubble.md, Step 5): folding headings (or the master's parts) and showing a
// heading's done to-dos, as the page's own buttons do. Only the view changes: ticking, moving and the list's sort are the
// To-do tools'. The page adds selecting and the text size (`page-actions.ts`).

/** A part of the screen: a list's heading (its id; null: the to-dos under no heading) or a part of the master (its name). */
export interface TodoSection {
    /** The page's key for its fold and its done to-dos. */
    key: string;
    heading?: Id | null;
    part?: string;
    /** Its name, as the screen shows it. */
    name: string;
    /** Whether it folds (the to-dos under no heading don't). */
    folds: boolean;
    /** How many done to-dos it hides. */
    done: number;
}

/** What the actions do on the page. */
export interface TodoViewControls {
    folded(key: string): boolean;
    fold(keys: string[], fold: boolean): void;
    doneShown(key: string): boolean;
    showDone(keys: string[], show: boolean): void;
}

/** The actions for what is on the screen now: `master` names parts, a list headings. */
export function todoViewActions(sections: TodoSection[], master: boolean, controls: TodoViewControls): PageAction[] {
    const folding = sections.filter((section) => section.folds);
    const what = master ? 'part' : 'heading';
    const named = (count: number) => `${count} ${what}${count === 1 ? '' : 's'}`;
    /** The section an action's argument names, or an error listing them. */
    const find = (args: Record<string, unknown>): TodoSection => {
        const wanted = args[what];
        const found = folding.find((section) => (master ? section.part === wanted : section.heading === wanted));
        if (found) return found;
        const list = folding.map((section) => (master ? section.part : `${section.name} (${section.heading})`)).join(', ');
        throw new Error(`There is no ${what} ${String(wanted)} on the screen. The ${what}s: ${list || 'none'}.`);
    };
    const arg: Record<string, ScreenActionArg> = master
        ? { part: { type: 'string', about: `the part: ${folding.map((section) => section.part).join(', ')}` } }
        : { heading: { type: 'number', about: 'the heading’s id' } };
    const actions: PageAction[] = [];
    if (folding.length) {
        const foldAll = (fold: boolean) => {
            const keys = folding.filter((section) => controls.folded(section.key) !== fold).map((section) => section.key);
            controls.fold(keys, fold);
            return keys.length ? `${fold ? 'Folded' : 'Unfolded'} ${named(keys.length)}.` : `Every ${what} was ${fold ? 'folded' : 'unfolded'} already.`;
        };
        const foldOne = (args: Record<string, unknown>, fold: boolean) => {
            const section = find(args);
            if (controls.folded(section.key) === fold) return `${section.name} was ${fold ? 'folded' : 'unfolded'} already.`;
            controls.fold([section.key], fold);
            return `${fold ? 'Folded' : 'Unfolded'} ${section.name}.`;
        };
        actions.push(
            { id: 'fold-all', about: `Folds every ${what}, so only their names show.`, run: () => foldAll(true) },
            { id: 'unfold-all', about: `Unfolds every ${what}.`, run: () => foldAll(false) },
            { id: 'fold', about: `Folds one ${what}.`, args: arg, run: (args) => foldOne(args, true) },
            { id: 'unfold', about: `Unfolds one ${what}.`, args: arg, run: (args) => foldOne(args, false) }
        );
    }
    const withDone = sections.filter((section) => section.done > 0);
    if (!master && withDone.length) {
        const showDone = (args: Record<string, unknown>, show: boolean) => {
            const chosen = args.heading === undefined ? withDone : [find(args)];
            const keys = chosen.filter((section) => section.done > 0 && controls.doneShown(section.key) !== show).map((section) => section.key);
            controls.showDone(keys, show);
            const count = chosen.reduce((sum, section) => sum + section.done, 0);
            return show ? `Showing ${count} done to-do${count === 1 ? '' : 's'}.` : 'The done to-dos are hidden.';
        };
        const optional: Record<string, ScreenActionArg> = { heading: { type: 'number', about: 'the heading’s id; none: every heading', optional: true } };
        actions.push(
            { id: 'show-done', about: 'Shows the done to-dos, hidden under each heading.', args: optional, run: (args) => showDone(args, true) },
            { id: 'hide-done', about: 'Hides the done to-dos again.', args: optional, run: (args) => showDone(args, false) }
        );
    }
    return actions;
}
