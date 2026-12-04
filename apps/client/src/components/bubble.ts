// The bubble's place on the screen (docs/bubble.md, Using it): where it was dragged, kept as a share of the room it has
// across and down, so it stays in the same corner when the window changes size; the edge it snaps to when let go near
// one; and which side of it its panel, its title chip and its arc of buttons open on. No Vue here, so it can be tested.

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

/** Let go this close to an edge of its room, in px, it goes to that edge. */
export const SNAP_DISTANCE = 48;

/** At first: at the right, a little below the middle (clear of the message box at the bottom). */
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

/** Where a bubble let go at `left`, `top` comes to rest: inside the window, and against an edge (or two, in a corner) it is near. */
export function snapToEdge(left: number, top: number, width: number, height: number): { left: number; top: number } {
    const snap = (at: number, max: number) => {
        const low = BUBBLE_MARGIN;
        const high = Math.max(low, max - BUBBLE_SIZE - BUBBLE_MARGIN);
        const inside = Math.min(high, Math.max(low, at));
        if (inside - low <= SNAP_DISTANCE && inside - low <= high - inside) return low;
        if (high - inside <= SNAP_DISTANCE) return high;
        return inside;
    };
    return { left: snap(left, width), top: snap(top, height) };
}

/**
 * Which way things open from the bubble, in degrees (0 right, 90 down: the screen's way round): away from the edges it
 * is near, towards the middle of the window. In the middle third both ways: up.
 */
export function facing(left: number, top: number, width: number, height: number): number {
    const side = (at: number, size: number) => {
        const middle = at + BUBBLE_SIZE / 2;
        return middle < size / 3 ? 1 : middle > (2 * size) / 3 ? -1 : 0;
    };
    const across = side(left, width);
    const down = side(top, height);
    if (!across && !down) return -90;
    return Math.round((Math.atan2(down, across) * 180) / Math.PI);
}

/** How far the arc's buttons are from the bubble's middle, in px, and the arc they spread over, in degrees. */
export const ARC_RADIUS = 66;
export const ARC_SPAN = 120;

/** The middles of `count` buttons spread along an arc round the bubble, facing `toward` (degrees), from the bubble's middle in px. */
export function arcOffsets(count: number, toward: number, radius = ARC_RADIUS, span = ARC_SPAN): { x: number; y: number }[] {
    return Array.from({ length: count }, (_, index) => {
        const angle = ((toward - span / 2 + (count > 1 ? (span * index) / (count - 1) : span / 2)) * Math.PI) / 180;
        return { x: Math.round(Math.cos(angle) * radius), y: Math.round(Math.sin(angle) * radius) };
    });
}

/** The reading's title chip: beside the bubble, on the side away from the window's nearer edge, level with its middle. */
export function chipBeside(left: number, top: number, width: number, gap = 10): Record<string, string> {
    const style: Record<string, string> = { top: `${top + BUBBLE_SIZE / 2}px` };
    if (left + BUBBLE_SIZE / 2 > width / 2) style.right = `${width - left + gap}px`;
    else style.left = `${left + BUBBLE_SIZE + gap}px`;
    return style;
}
