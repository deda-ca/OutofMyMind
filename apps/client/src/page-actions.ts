import { nextTick } from 'vue';
import type { Id } from '@jarvis/api';
import type { PageAction } from './screen.ts';

// Actions more than one page has (docs/bubble.md, Step 5): the text size, and selecting a record by its id. Each page
// adds them to its screen's `actions`, from what its own buttons already do.

/** `text-bigger` and `text-smaller`: A+ and A− (`useTextSize`'s `setZoom`). */
export function textSizeActions(setZoom: (step: number) => void): PageAction[] {
    return [
        {
            id: 'text-bigger',
            about: 'Makes the text bigger (A+).',
            run: () => {
                setZoom(1);
                return 'The text is bigger.';
            }
        },
        {
            id: 'text-smaller',
            about: 'Makes the text smaller (A−).',
            run: () => {
                setZoom(-1);
                return 'The text is smaller.';
            }
        }
    ];
}

/**
 * `select` a record by its id (the argument named for its kind: `{ todo: 5 }`), as a click on it does, and `unselect`.
 * `select` gets the record (null: none), and shows it (unfolds, scrolls).
 */
export function selectActions<Item extends { _id: Id }>(kind: string, items: Item[], name: (item: Item) => string, select: (item: Item | null) => void): PageAction[] {
    return [
        {
            id: 'select',
            about: `Selects a ${kind} on the screen, as a click on it does, and scrolls to it.`,
            args: { [kind]: { type: 'number', about: `the ${kind}’s id` } },
            run: (args) => {
                const item = items.find((one) => one._id === args[kind]);
                if (!item) throw new Error(`There is no ${kind} ${String(args[kind])} on the screen.`);
                select(item);
                return `Selected ${name(item)} (${kind} ${item._id}).`;
            }
        },
        {
            id: 'unselect',
            about: 'Clears the selection.',
            run: () => {
                select(null);
                return 'Nothing is selected.';
            }
        }
    ];
}

/** Scrolls the element `selector` finds into view, once the page has drawn it. */
export function scrollToShown(selector: string): void {
    void nextTick(() => document.querySelector(selector)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
}
