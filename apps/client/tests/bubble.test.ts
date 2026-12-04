import { describe, expect, it } from 'vitest';
import {
    ARC_RADIUS,
    BUBBLE_MARGIN,
    BUBBLE_SIZE,
    DEFAULT_PLACE,
    SNAP_DISTANCE,
    arcOffsets,
    besideBubble,
    chipBeside,
    facing,
    parsePlace,
    pixelsToPlace,
    placeToPixels,
    snapToEdge
} from '../src/components/bubble.ts';
import { onItsPage, ringProgress } from '../src/components/bubble-reading.ts';
import { fitScreen, screenLine } from '../src/screen.ts';

// The bubble's place on the screen, and the screen it sends (docs/bubble.md).

describe('where the bubble is', () => {
    it('reads a saved place back, and falls back to the default', () => {
        expect(parsePlace('{"x":0.25,"y":0.5}')).toEqual({ x: 0.25, y: 0.5 });
        expect(parsePlace('{"x":4,"y":-1}')).toEqual({ x: 1, y: 0 });
        expect(parsePlace(null)).toEqual(DEFAULT_PLACE);
        expect(parsePlace('nonsense')).toEqual(DEFAULT_PLACE);
        expect(parsePlace('{"x":"a"}')).toEqual(DEFAULT_PLACE);
    });

    it('turns a place into pixels and back, inside the window', () => {
        expect(placeToPixels({ x: 0, y: 0 }, 1000, 800)).toEqual({ left: BUBBLE_MARGIN, top: BUBBLE_MARGIN });
        expect(placeToPixels({ x: 1, y: 1 }, 1000, 800)).toEqual({ left: 1000 - BUBBLE_SIZE - BUBBLE_MARGIN, top: 800 - BUBBLE_SIZE - BUBBLE_MARGIN });
        const place = pixelsToPlace(400, 300, 1000, 800);
        expect(placeToPixels(place, 1000, 800)).toEqual({ left: 400, top: 300 });
        // Dragged past the edge: kept inside.
        expect(pixelsToPlace(-50, 5000, 1000, 800)).toEqual({ x: 0, y: 1 });
    });

    it('keeps its corner when the window changes size', () => {
        const place = pixelsToPlace(1000 - BUBBLE_SIZE - BUBBLE_MARGIN, BUBBLE_MARGIN, 1000, 800);
        expect(placeToPixels(place, 600, 900)).toEqual({ left: 600 - BUBBLE_SIZE - BUBBLE_MARGIN, top: BUBBLE_MARGIN });
    });

    it('opens its panel on the side with more room', () => {
        // Bottom right: to the left and above.
        expect(besideBubble(900, 700, 1000, 800)).toEqual({ right: `${1000 - 900 - BUBBLE_SIZE}px`, bottom: `${800 - 700 + 8}px` });
        // Top left: to the right and below.
        expect(besideBubble(20, 30, 1000, 800)).toEqual({ left: '20px', top: `${30 + BUBBLE_SIZE + 8}px` });
    });
});

describe('snapping to an edge', () => {
    const right = 1000 - BUBBLE_SIZE - BUBBLE_MARGIN;
    const bottom = 800 - BUBBLE_SIZE - BUBBLE_MARGIN;

    it('goes against an edge it was let go near', () => {
        expect(snapToEdge(right - SNAP_DISTANCE + 1, 300, 1000, 800)).toEqual({ left: right, top: 300 });
        expect(snapToEdge(BUBBLE_MARGIN + 20, 300, 1000, 800)).toEqual({ left: BUBBLE_MARGIN, top: 300 });
        expect(snapToEdge(400, bottom - 10, 1000, 800)).toEqual({ left: 400, top: bottom });
    });

    it('goes into a corner it was let go near', () => {
        expect(snapToEdge(right - 5, BUBBLE_MARGIN + 30, 1000, 800)).toEqual({ left: right, top: BUBBLE_MARGIN });
    });

    it('stays where it was let go away from the edges, and inside the window', () => {
        expect(snapToEdge(400, 300, 1000, 800)).toEqual({ left: 400, top: 300 });
        expect(snapToEdge(-80, 5000, 1000, 800)).toEqual({ left: BUBBLE_MARGIN, top: bottom });
    });

    it('on a narrow phone, picks the nearer edge', () => {
        // 375 wide: the room across is 375 - 56 - 24 = 295 px.
        expect(snapToEdge(60, 300, 375, 700).left).toBe(BUBBLE_MARGIN);
        expect(snapToEdge(270, 300, 375, 700).left).toBe(375 - BUBBLE_SIZE - BUBBLE_MARGIN);
    });
});

describe('the arc of buttons', () => {
    it('opens away from the edges it is near', () => {
        // Against the right edge, halfway down: to the left.
        expect(facing(1000 - BUBBLE_SIZE - BUBBLE_MARGIN, 400, 1000, 800)).toBe(180);
        // Against the left edge: to the right.
        expect(facing(BUBBLE_MARGIN, 400, 1000, 800)).toBe(0);
        // In the bottom right corner: up and to the left.
        expect(facing(900, 700, 1000, 800)).toBe(-135);
        // Top middle: down. In the middle: up.
        expect(facing(470, BUBBLE_MARGIN, 1000, 800)).toBe(90);
        expect(facing(470, 370, 1000, 800)).toBe(-90);
    });

    it('spreads its buttons evenly along an arc, facing that way', () => {
        const left = arcOffsets(4, 180);
        expect(left).toHaveLength(4);
        for (const { x, y } of left) {
            expect(x).toBeLessThan(0);
            expect(Math.round(Math.hypot(x, y))).toBeGreaterThanOrEqual(ARC_RADIUS - 1);
        }
        // Symmetric round the way it faces.
        expect(left[0]!.x).toBe(left[3]!.x);
        expect(left[0]!.y).toBe(-left[3]!.y);
        expect(arcOffsets(1, 0)).toEqual([{ x: ARC_RADIUS, y: 0 }]);
    });

    it('fits in the window from a corner of a phone screen', () => {
        for (const [left, top] of [
            [BUBBLE_MARGIN, BUBBLE_MARGIN],
            [375 - BUBBLE_SIZE - BUBBLE_MARGIN, 667 - BUBBLE_SIZE - BUBBLE_MARGIN],
            [375 - BUBBLE_SIZE - BUBBLE_MARGIN, BUBBLE_MARGIN]
        ] as const) {
            const centre = { x: left + BUBBLE_SIZE / 2, y: top + BUBBLE_SIZE / 2 };
            for (const { x, y } of arcOffsets(4, facing(left, top, 375, 667))) {
                // Each button is 36 px across.
                expect(centre.x + x - 18).toBeGreaterThanOrEqual(0);
                expect(centre.x + x + 18).toBeLessThanOrEqual(375);
                expect(centre.y + y - 18).toBeGreaterThanOrEqual(0);
                expect(centre.y + y + 18).toBeLessThanOrEqual(667);
            }
        }
    });
});

describe('a reading, round the bubble', () => {
    it('fills the ring as the sentences go by', () => {
        expect(ringProgress(null)).toBeNull();
        expect(ringProgress({ sentence: 0, sentences: 0 })).toBeNull();
        expect(ringProgress({ sentence: 0, sentences: 4 })).toBe(0.25);
        expect(ringProgress({ sentence: 11, sentences: 80 })).toBe(0.15);
        expect(ringProgress({ sentence: 3, sentences: 4 })).toBe(1);
        expect(ringProgress({ sentence: 9, sentences: 4 })).toBe(1);
    });

    it("shows the title chip only off the reading's own page", () => {
        const text = { path: '/app/reading/3', name: 'app-reading', params: { id: '3' } };
        expect(onItsPage(text, { path: '/app/reading/3', name: 'app-reading' })).toBe(true);
        expect(onItsPage(text, { path: '/app/reading/4', name: 'app-reading' })).toBe(false);
        expect(onItsPage(text, { path: '/assistant/todo', name: 'assistant-todo' })).toBe(false);
        // A route with no params names a screen: any page of it (a reply in a conversation not saved yet).
        const screen = { path: '/assistant/conversation', name: 'assistant-conversation', params: {} };
        expect(onItsPage(screen, { path: '/assistant/conversation/12', name: 'assistant-conversation' })).toBe(true);
        expect(onItsPage(screen, { path: '/app/reading/3', name: 'app-reading' })).toBe(false);
    });

    it('puts the chip beside the bubble, away from the nearer side', () => {
        expect(chipBeside(900, 400, 1000)).toEqual({ top: `${400 + BUBBLE_SIZE / 2}px`, right: `${1000 - 900 + 10}px` });
        expect(chipBeside(12, 100, 1000)).toEqual({ top: `${100 + BUBBLE_SIZE / 2}px`, left: `${12 + BUBBLE_SIZE + 10}px` });
    });
});

describe('the screen it sends', () => {
    it('cuts the view and the selection to what the server takes', () => {
        const selected = Array.from({ length: 60 }, (_, index) => ({ kind: 'todo', _id: index + 1, label: 'x'.repeat(400) }));
        const screen = fitScreen({ app: 'todo', title: 'To-do › Home', selected, view: 'v'.repeat(9000) });
        expect(screen.view).toHaveLength(8000);
        expect(screen.view?.endsWith('…')).toBe(true);
        expect(screen.selected).toHaveLength(50);
        expect(screen.selected?.[0]?.label).toHaveLength(300);
        expect(fitScreen({ app: 'todo', title: 'T', selected: [], view: '' })).toEqual({ app: 'todo', title: 'T' });
    });

    it('says the screen in one line', () => {
        expect(screenLine({ app: 'todo', title: 'To-do › Home', selected: [{ kind: 'todo', _id: 5, label: 'Buy milk' }] })).toBe('To-do › Home · Buy milk');
        expect(screenLine({ app: 'todo', title: 'To-do › Home' })).toBe('To-do › Home');
    });
});
