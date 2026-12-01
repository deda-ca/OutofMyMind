import { describe, expect, it } from 'vitest';
import { BUBBLE_MARGIN, BUBBLE_SIZE, DEFAULT_PLACE, besideBubble, parsePlace, pixelsToPlace, placeToPixels } from '../src/components/bubble.ts';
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
