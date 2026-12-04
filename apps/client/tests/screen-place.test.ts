import { describe, expect, it } from 'vitest';
import type { ToolCallView } from '@jarvis/api';
import { MENU_SCREENS, menuScreenName } from '@jarvis/shared';
import { openedPlace, placeRoute, readPlace } from '../src/screen-place.ts';
import { SECTIONS } from '../src/pages/sections.ts';

// Opening places (docs/bubble.md, Step 3): a screen__open call's place, read as the server checks it, and its route.

const call = (over: Partial<ToolCallView> = {}): ToolCallView => ({
    id: 'call_1',
    round: 1,
    at: 0,
    provider: 'screen',
    tool: 'open',
    args: '{"place":"todo","list":3}',
    result: 'Opened: the to-do list Home.',
    isError: false,
    durationMs: 1,
    providerName: 'Screen',
    providerIcon: '🧭',
    status: 'done',
    ...over
});

describe('readPlace', () => {
    it('reads each kind of place', () => {
        expect(readPlace('{"place":"todo","list":3}')).toEqual({ place: 'todo', list: 3 });
        expect(readPlace('{"place":"todo"}')).toEqual({ place: 'todo' });
        expect(readPlace('{"place":"file","path":"lists/shopping"}')).toEqual({ place: 'file', path: 'lists/shopping.md' });
        expect(readPlace('{"place":"conversation","id":12}')).toEqual({ place: 'conversation', id: 12 });
        expect(readPlace('{"place":" system-log "}')).toEqual({ place: 'system-log' });
    });

    it('refuses what isn’t a place', () => {
        expect(readPlace('nonsense')).toBeNull();
        expect(readPlace('{"place":"file"}')).toBeNull();
        expect(readPlace('{"place":"conversation","id":"12"}')).toBeNull();
        expect(readPlace('{"place":"schedules"}')).toBeNull();
    });
});

describe('openedPlace', () => {
    it('is the place of a screen__open call that ended without an error, and nothing for any other', () => {
        expect(openedPlace(call())).toEqual({ place: 'todo', list: 3 });
        expect(openedPlace(call({ status: 'running' }))).toBeNull();
        expect(openedPlace(call({ isError: true }))).toBeNull();
        expect(openedPlace(call({ provider: 'workspace', tool: 'read' }))).toBeNull();
    });
});

describe('placeRoute', () => {
    it('turns a place into the route that shows it', () => {
        expect(placeRoute({ place: 'todo', list: 3 }, null)).toEqual({ name: 'assistant-todo', params: { id: '3' } });
        expect(placeRoute({ place: 'todo' }, null)).toEqual({ name: 'assistant-todo' });
        expect(placeRoute({ place: 'file', path: 'lists/shopping.md' }, null)).toEqual({ name: 'assistant-workspace', query: { path: 'lists/shopping.md' } });
        expect(placeRoute({ place: 'conversation', id: 12 }, 4)).toEqual({ name: 'assistant-conversation', params: { id: '12' } });
        expect(placeRoute({ place: 'assistant-schedule' }, 4)).toEqual({ name: 'assistant-schedule' });
    });

    it('opens Conversations on the conversation the bubble talks into, not a new one', () => {
        expect(placeRoute({ place: 'assistant-conversation' }, 4)).toEqual({ name: 'assistant-conversation', params: { id: '4' } });
        expect(placeRoute({ place: 'assistant-conversation' }, null)).toEqual({ name: 'assistant-conversation' });
    });

    it('has a route for every menu screen: the menu is built from the same list', () => {
        const routes = SECTIONS.flatMap((section) => section.items.map((item) => item.name));
        expect(routes).toEqual(MENU_SCREENS.map(menuScreenName));
    });
});
