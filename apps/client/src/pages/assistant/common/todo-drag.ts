import { ref } from 'vue';
import type { Id } from '@jarvis/api';

// Dragging on the To-do screen (docs/todos.md, Dragging): to-dos within a heading, to another heading or list, headings
// within a list, the lists in the panel, and the cards on the Now board. Plain HTML5 drag and drop, nothing loaded: what
// is dragged is kept here (the browser's own data can't be read until the drop), and where it would land is worked out
// from the pointer. The server places it (the list's sort still rules); the screen sends where it was dropped. Every
// drag has a way without the mouse: Alt and the arrows, and the Move menus.

/** What is being dragged. */
export type TodoDragged = { kind: 'todo'; id: Id; listId: Id; headingId: Id | null } | { kind: 'heading'; id: Id; listId: Id } | { kind: 'list'; id: Id };

/** The type the drag carries, so a drop from elsewhere (a file, text) is told apart. */
export const DRAG_TYPE = 'application/x-jarvis-todo';

/** What is being dragged now; null when nothing is. */
export const dragged = ref<TodoDragged | null>(null);

/** Where a drop would land: before or after the element with this key. Shown as a line. */
export const dropAt = ref<{ key: string; side: 'before' | 'after' } | null>(null);

/** Starts a drag: kept here, and named in the browser's data so the drop is ours. */
export function startDrag(event: DragEvent, item: TodoDragged): void {
    dragged.value = item;
    if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(item));
    }
}

/** Ends a drag, dropped or not. */
export function endDrag(): void {
    dragged.value = null;
    dropAt.value = null;
}

/** The half of an element the pointer is in, from top to bottom (or left to right when `across`). */
export function dropSide(event: Pick<DragEvent, 'clientX' | 'clientY'>, rect: Pick<DOMRect, 'top' | 'height' | 'left' | 'width'>, across = false): 'before' | 'after' {
    return across ? (event.clientX < rect.left + rect.width / 2 ? 'before' : 'after') : event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
}

/**
 * Marks where a drop would land over an element (`key`), when `accepts` takes what is dragged: the event is let through
 * (`preventDefault`, so the drop comes), and the line shown. Returns whether it accepts.
 */
export function overItem(event: DragEvent, key: string, accepts: (item: TodoDragged) => boolean, across = false): boolean {
    const item = dragged.value;
    if (!item || !accepts(item)) return false;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    const side = dropSide(event, (event.currentTarget as HTMLElement).getBoundingClientRect(), across);
    if (dropAt.value?.key !== key || dropAt.value.side !== side) dropAt.value = { key, side };
    return true;
}

/** Lets a drop come on a place that has no line of its own (an empty heading, a column, a list in the panel). */
export function overPlace(event: DragEvent, key: string, accepts: (item: TodoDragged) => boolean): boolean {
    const item = dragged.value;
    if (!item || !accepts(item)) return false;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    if (dropAt.value?.key !== key) dropAt.value = { key, side: 'after' };
    return true;
}

/** The line's class on an element: `drop-before` or `drop-after` while a drop would land there. */
export function dropClass(key: string): string | undefined {
    return dropAt.value?.key === key ? `drop-${dropAt.value.side}` : undefined;
}

/**
 * The place a drop means, as the server counts it: how many of `items` (as shown, in order) come before the drop point,
 * leaving out the one dragged and those that don't count (a to-do ticked just now, struck through in its place).
 * `target`: the item it was dropped on (and on which side), or null for the end.
 */
export function dropIndex(items: readonly { id: Id; counts?: boolean }[], draggedId: Id, target: { id: Id; side: 'before' | 'after' } | null): number {
    const at = target ? items.findIndex((item) => item.id === target.id) : -1;
    const point = at < 0 ? items.length : target!.side === 'before' ? at : at + 1;
    return items.slice(0, point).filter((item) => item.id !== draggedId && item.counts !== false).length;
}

/** The place one step up (`by` -1) or down (+1) from where `id` is among `ids`, as the server counts it; null at an end. */
export function stepIndex(ids: readonly Id[], id: Id, by: -1 | 1): number | null {
    const at = ids.indexOf(id);
    if (at < 0) return null;
    const next = at + by;
    return next < 0 || next >= ids.length ? null : next;
}

/** `ids` with `id` taken out and put back at `index` (of the others): a heading's or a list's new order, as shown. */
export function moved<T>(items: readonly T[], item: T, index: number): T[] {
    const others = items.filter((one) => one !== item);
    others.splice(Math.max(0, Math.min(index, others.length)), 0, item);
    return others;
}
