import type { RouteLocationRaw } from 'vue-router';
import type { Id, ToolCallView } from '@jarvis/api';
import { MENU_SCREENS, SCREEN_OPEN_TOOL, SCREEN_PROVIDER_ID, menuScreenName, placeFilePath, type MenuScreenName, type ScreenPlace } from '@jarvis/shared';

// Opening places (docs/bubble.md, Step 3): Jarvis's `screen__open` checks a place on the server; the bubble, which follows
// the reply's tool calls, turns the place into a route and opens it, in this tab only.

/** The menu screens' route names. */
const SCREEN_NAMES: ReadonlySet<string> = new Set(MENU_SCREENS.map(menuScreenName));

/** A whole number above 0, as the server's check takes it. */
function isId(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/** A `screen__open` call's arguments (JSON text) as a place, read as the server checks them; null when they aren't one. */
export function readPlace(args: string): ScreenPlace | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(args);
    } catch {
        return null;
    }
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { place, list, path, id } = parsed as Record<string, unknown>;
    const kind = typeof place === 'string' ? place.trim() : '';
    if (kind === 'todo') return isId(list) ? { place: 'todo', list } : { place: 'todo' };
    if (kind === 'file') return typeof path === 'string' && path.trim() ? { place: 'file', path: placeFilePath(path) } : null;
    if (kind === 'conversation') return isId(id) ? { place: 'conversation', id } : null;
    return SCREEN_NAMES.has(kind) ? { place: kind as MenuScreenName } : null;
}

/** The place a `screen__open` call opened, once it has ended without an error; null for any other call. */
export function openedPlace(call: ToolCallView): ScreenPlace | null {
    if (call.provider !== SCREEN_PROVIDER_ID || call.tool !== SCREEN_OPEN_TOOL || call.status !== 'done' || call.isError) return null;
    return readPlace(call.args);
}

/**
 * Where a place is in the app. `conversation`: the one the bubble talks into, which the Conversations screen opens on
 * (without it, the screen would start a new one).
 */
export function placeRoute(place: ScreenPlace, conversation: Id | null): RouteLocationRaw {
    switch (place.place) {
        case 'todo':
            return place.list !== undefined ? { name: 'assistant-todo', params: { id: String(place.list) } } : { name: 'assistant-todo' };
        case 'file':
            return { name: 'assistant-workspace', query: { path: place.path } };
        case 'conversation':
            return { name: 'assistant-conversation', params: { id: String(place.id) } };
        case 'assistant-conversation':
            return conversation !== null ? { name: 'assistant-conversation', params: { id: String(conversation) } } : { name: 'assistant-conversation' };
        default:
            return { name: place.place };
    }
}
