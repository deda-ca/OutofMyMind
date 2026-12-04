import { describe, expect, it } from 'vitest';
import { MENU_AREAS, MENU_SCREENS, menuScreenName, menuScreensOn, placeFilePath, screenActionProblem, type ScreenAction } from '../index.ts';

// The menu's screens and the places screen__open opens (docs/bubble.md, Step 3), shared by the server and the client.

describe('the menu screens', () => {
    it('are named <area>-<domain>, each once, in a known area', () => {
        const names = MENU_SCREENS.map(menuScreenName);
        expect(names).toContain('assistant-schedule');
        expect(new Set(names).size).toBe(names.length);
        expect(MENU_SCREENS.every((screen) => (MENU_AREAS as readonly string[]).includes(screen.area))).toBe(true);
    });

    it('leave out a module’s screen while it is off', () => {
        expect(menuScreensOn(new Set()).map(menuScreenName)).not.toContain('assistant-browser');
        expect(menuScreensOn(new Set(['browser'])).map(menuScreenName)).toContain('assistant-browser');
    });
});

describe('placeFilePath', () => {
    it('writes a file’s path as the Workspace screen names it, adding .md without an extension', () => {
        expect(placeFilePath(' shopping ')).toBe('shopping.md');
        expect(placeFilePath('lists\\shopping')).toBe('lists/shopping.md');
        expect(placeFilePath('./recipes/soup.md')).toBe('recipes/soup.md');
        expect(placeFilePath('photos/cat.jpg')).toBe('photos/cat.jpg');
        expect(placeFilePath('v1.2/notes')).toBe('v1.2/notes.md');
    });
});

describe('screenActionProblem', () => {
    const fold: ScreenAction = { id: 'fold', about: 'Folds a heading.', args: { heading: { type: 'number', about: 'its id' }, all: { type: 'boolean', about: 'every one', optional: true } } };

    it('takes arguments that fit, an optional one left out', () => {
        expect(screenActionProblem(fold, { heading: 3 })).toBeNull();
        expect(screenActionProblem(fold, { heading: 3, all: true })).toBeNull();
        expect(screenActionProblem({ id: 'fold-all', about: 'Folds all.' }, {})).toBeNull();
    });

    it('names what is missing, of the wrong type, or not taken', () => {
        expect(screenActionProblem(fold, {})).toBe('fold needs heading (number: its id).');
        expect(screenActionProblem(fold, { heading: '3' })).toBe("fold's heading must be a number (its id).");
        expect(screenActionProblem(fold, { heading: 3, list: 1 })).toBe('fold takes heading, all, not list.');
        expect(screenActionProblem({ id: 'fold-all', about: 'Folds all.' }, { heading: 1 })).toBe('fold-all takes no arguments, not heading.');
    });
});
