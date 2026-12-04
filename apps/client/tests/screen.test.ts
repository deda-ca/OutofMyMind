import { describe, expect, it } from 'vitest';
import { currentScreen, routeScreen, screenShown } from '../src/screen.ts';

describe('routeScreen', () => {
    it('names the screen from the route, so a page that says nothing still sends one', () => {
        expect(routeScreen('assistant-conversation', 'Conversations')).toEqual({ app: 'conversation', title: 'Conversations' });
        expect(routeScreen('system-log', '')).toEqual({ app: 'log', title: 'log' });
        expect(routeScreen('not-found', 'Not found')).toEqual({ app: 'found', title: 'Not found' });
    });

    it('gives nothing without a route name', () => {
        expect(routeScreen(undefined, 'x')).toBeUndefined();
        expect(routeScreen('', 'x')).toBeUndefined();
        expect(routeScreen(Symbol('page'), 'x')).toBeUndefined();
    });
});

describe('currentScreen', () => {
    it('falls back to the screen given when no page describes itself', () => {
        expect(currentScreen()).toBeUndefined();
        expect(currentScreen({ app: 'conversation', title: 'Conversations' })).toEqual({ app: 'conversation', title: 'Conversations' });
    });
});

describe('screenShown', () => {
    it('hides the 📍 line of a message typed in Conversations, and shows the rest', () => {
        expect(screenShown(undefined)).toBe(false);
        expect(screenShown({ app: 'conversation', title: 'Conversations' })).toBe(false);
        expect(screenShown({ app: 'todo', title: 'To-do › Home' })).toBe(true);
        expect(screenShown({ app: 'workspace', title: 'Files' })).toBe(true);
    });
});
