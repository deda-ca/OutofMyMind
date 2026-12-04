// When the Jarvis bubble's arc of reading buttons is open (docs/bubble.md, Step 4): while a mouse is over the bubble
// (and a moment after it leaves, to cross to a button), or after a long press on a touch screen until a touch elsewhere.
import { onMounted, onUnmounted, ref, watch, type Ref } from 'vue';
import type { BubbleReading } from './reading.ts';

const LONG_PRESS_MS = 500;
/** How long the arc stays once the mouse has left it, so it can cross the gap between the bubble and a button. */
const HOVER_LEAVE_MS = 400;

export function useArcOpen(bubble: Readonly<Ref<HTMLElement | null>>, reading: BubbleReading) {
    const open = ref(false);
    let longPress: ReturnType<typeof setTimeout> | null = null;
    let hoverLeave: ReturnType<typeof setTimeout> | null = null;
    /** The press opened the arc: the click that ends it isn't a tap. */
    let pressedLong = false;

    function clearPress(): void {
        if (longPress) clearTimeout(longPress);
        longPress = null;
    }

    /** A press on the bubble began: on a touch screen, held long enough it opens the arc. */
    function pressed(event: PointerEvent): void {
        clearPress();
        pressedLong = false;
        if (event.pointerType === 'mouse' || !reading.source) return;
        longPress = setTimeout(() => {
            longPress = null;
            pressedLong = true;
            open.value = true;
        }, LONG_PRESS_MS);
    }

    /** The click ending a press was the long press's: true once, and then it is a tap again. */
    function tookClick(): boolean {
        const took = pressedLong;
        pressedLong = false;
        return took;
    }

    function hover(event: PointerEvent, over: boolean): void {
        if (event.pointerType !== 'mouse') return;
        if (hoverLeave) clearTimeout(hoverLeave);
        hoverLeave = null;
        if (over) open.value = reading.source !== null;
        else hoverLeave = setTimeout(() => (open.value = false), HOVER_LEAVE_MS);
    }

    function outside(event: PointerEvent): void {
        if (open.value && !(event.target instanceof Node && bubble.value?.contains(event.target))) open.value = false;
    }

    watch(
        () => reading.source,
        (now) => {
            if (!now) open.value = false;
        }
    );
    onMounted(() => window.addEventListener('pointerdown', outside));
    onUnmounted(() => {
        window.removeEventListener('pointerdown', outside);
        clearPress();
        if (hoverLeave) clearTimeout(hoverLeave);
    });

    return { open, pressed, cancelPress: clearPress, tookClick, hover };
}
