// A reading, as the Jarvis bubble shows it (docs/bubble.md, Step 4): how far its ring is filled, and whether its title
// chip shows (not on the reading's own page). No Vue here, so it can be tested.
import type { ReadPosition } from './read-aloud.ts';

/** How much of the ring is filled, 0 to 1: the sentences read, the one being read counted. Null when there is nothing to count. */
export function ringProgress(position: ReadPosition | null): number | null {
    if (!position || position.sentences <= 0) return null;
    return Math.min(1, Math.max(0, (position.sentence + 1) / position.sentences));
}

/** A route as far as `onItsPage` needs it. */
export interface RouteAt {
    path: string;
    name?: string | symbol | null | undefined;
    params?: Record<string, unknown>;
}

/**
 * The reading's page (`target`, its source's route resolved) is the one open (`here`). A route with no params names a
 * screen, not one text (a reply in a conversation not saved yet): any page of that screen.
 */
export function onItsPage(target: RouteAt, here: RouteAt): boolean {
    return target.path === here.path || (target.name != null && target.name === here.name && Object.keys(target.params ?? {}).length === 0);
}
