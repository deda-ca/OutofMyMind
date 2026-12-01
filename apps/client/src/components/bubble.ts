// The bubble's place on the screen (docs/bubble.md, Using it): where it was dragged, kept as a share of the room it has
// across and down, so it stays in the same corner when the window changes size; and which side of it its panel opens on.
// No Vue here, so it can be tested.

/** The bubble's width and height, in px. */
export const BUBBLE_SIZE = 56;
/** The gap kept between the bubble and the window's edges, in px. */
export const BUBBLE_MARGIN = 12;
/** Pointer travel, in px, past which a press is a drag rather than a tap. */
export const DRAG_SLOP = 6;

/** Where the bubble is: 0 (left, top) to 1 (right, bottom) of the room it has. */
export interface BubblePlace {
    x: number;
    y: number;
}

/** At first: at the right, a little below the middle (clear of the message box and the floating player at the bottom). */
export const DEFAULT_PLACE: BubblePlace = { x: 1, y: 0.6 };

const clamp = (value: number) => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);

/** A place read back from storage; the default when it isn't one. */
export function parsePlace(saved: string | null): BubblePlace {
    try {
        const value = JSON.parse(saved ?? '') as Partial<BubblePlace>;
        if (typeof value.x === 'number' && typeof value.y === 'number') return { x: clamp(value.x), y: clamp(value.y) };
    } catch {
        // Not JSON: the default.
    }
    return DEFAULT_PLACE;
}

/** The room the bubble has across and down a window of `width` × `height`. */
function room(width: number, height: number): { across: number; down: number } {
    return { across: Math.max(0, width - BUBBLE_SIZE - 2 * BUBBLE_MARGIN), down: Math.max(0, height - BUBBLE_SIZE - 2 * BUBBLE_MARGIN) };
}

/** The bubble's top-left corner, in px, in a window of `width` × `height`. */
export function placeToPixels(place: BubblePlace, width: number, height: number): { left: number; top: number } {
    const { across, down } = room(width, height);
    return { left: Math.round(BUBBLE_MARGIN + place.x * across), top: Math.round(BUBBLE_MARGIN + place.y * down) };
}

/** The place of a bubble whose top-left corner is at `left`, `top` (where it was dragged to), kept inside the window. */
export function pixelsToPlace(left: number, top: number, width: number, height: number): BubblePlace {
    const { across, down } = room(width, height);
    return { x: across ? clamp((left - BUBBLE_MARGIN) / across) : 1, y: down ? clamp((top - BUBBLE_MARGIN) / down) : 1 };
}

/**
 * Where something opened from the bubble goes (its panel, what it heard), as CSS for a fixed box: on the side of the
 * window with more room, lined up with the bubble's edge. Over to the left when the bubble is on the right, and above it
 * when it is in the lower half.
 */
export function besideBubble(left: number, top: number, width: number, height: number, gap = 8): Record<string, string> {
    const style: Record<string, string> = {};
    if (left + BUBBLE_SIZE / 2 > width / 2) style.right = `${Math.max(BUBBLE_MARGIN, width - left - BUBBLE_SIZE)}px`;
    else style.left = `${Math.max(BUBBLE_MARGIN, left)}px`;
    if (top + BUBBLE_SIZE / 2 > height / 2) style.bottom = `${height - top + gap}px`;
    else style.top = `${top + BUBBLE_SIZE + gap}px`;
    return style;
}
