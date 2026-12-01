import { ref, type Ref } from 'vue';
import { moveItem } from './llama-preset.ts';

/**
 * Reordering the models list of a models dialog by dragging (or Alt + arrow keys on a focused row). The picked model stays
 * picked wherever it lands. The order is the order saved in the file, so it is the order the engine lists them in.
 */
export function useModelOrder<T>(models: Ref<T[]>, picked: Ref<'global' | number>, onMoved: () => void) {
    const dragFrom = ref<number | null>(null);
    const dragOver = ref<number | null>(null);

    function move(from: number, to: number) {
        const pickedIndex = picked.value;
        if (!moveItem(models.value, from, to)) return;
        if (typeof pickedIndex === 'number') {
            if (pickedIndex === from) picked.value = to;
            else if (from < pickedIndex && pickedIndex <= to) picked.value = pickedIndex - 1;
            else if (to <= pickedIndex && pickedIndex < from) picked.value = pickedIndex + 1;
        }
        onMoved();
    }

    function dragStart(event: DragEvent, index: number) {
        const transfer = event.dataTransfer;
        if (!transfer) return;
        transfer.effectAllowed = 'move';
        // Firefox starts a drag only when something is set.
        transfer.setData('text/plain', String(index));
        dragFrom.value = index;
    }

    function dragEnd() {
        dragFrom.value = null;
        dragOver.value = null;
    }

    /** Only a row of this list being dragged is accepted (not text or a file dragged in from elsewhere). */
    function dragHover(event: DragEvent, index: number) {
        if (dragFrom.value === null) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
        dragOver.value = index;
    }

    function drop(event: DragEvent, index: number) {
        if (dragFrom.value === null) return;
        event.preventDefault();
        move(dragFrom.value, index);
        dragEnd();
    }

    /** Alt + Up or Down on a focused row moves it a place. */
    function keyMove(event: KeyboardEvent, index: number) {
        if (!event.altKey) return;
        const to = event.key === 'ArrowUp' ? index - 1 : event.key === 'ArrowDown' ? index + 1 : null;
        if (to === null) return;
        event.preventDefault();
        move(index, to);
    }

    /** The classes of a row while it is dragged or a drop line shows above or below it. */
    function rowClass(index: number) {
        return {
            'model-dragging': dragFrom.value === index,
            'model-drop-above': dragFrom.value !== null && dragOver.value === index && dragFrom.value > index,
            'model-drop-below': dragFrom.value !== null && dragOver.value === index && dragFrom.value < index
        };
    }

    return { dragStart, dragEnd, dragHover, drop, keyMove, rowClass };
}
