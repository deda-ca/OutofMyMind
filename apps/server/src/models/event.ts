import type { Logger } from '../utility/index.ts';

// The app-wide event stream (docs/notifications.md, The Jarvis screen): every open Jarvis screen keeps one, and is told
// at once when something happens (a notification to show or stop, the schedules changed).

/** What a screen is told: an event's name and its data (JSON). */
export type ScreenEvent =
    | { type: 'notification'; notification: unknown }
    | { type: 'schedule' }
    | { type: 'todo' }
    /** Scripts and commands (docs/scripts.md): a run queued, started or ended, a script saved, a rule changed. */
    | { type: 'script' }
    | { type: 'skill' }
    | { type: 'memory' }
    | { type: 'person' }
    /** A device was paired, renamed or removed, or went online or offline (docs/devices.md): AI → Devices reloads. */
    | { type: 'device' }
    /** The conversation opened last changed (docs/conversations.md, The last conversation opened): null after New, or its deletion. */
    | { type: 'lastConversation'; conversation: number | null }
    /**
     * A reply written for a device (docs/android.md), as it goes: all its text, thinking and tool calls so far, `done` once
     * its text has ended. A screen showing that conversation shows it live, and can answer its tool's question.
     */
    | { type: 'reply'; conversation: number; text: string; thinking: string; tools: unknown[]; done: boolean }
    /** A tool provider's state changed (a module's download, the browser opened or closed): the Tools screen loads again. */
    | { type: 'tool' }
    /** The Vault changed: locked or unlocked, an account added, changed or deleted, or a Google sign-in started or ended (docs/vault.md). */
    | { type: 'vault' }
    /** A module told the screens something (docs/modules.md): the browser's `handoff`. */
    | { type: 'module'; module: string; name: string; data: Record<string, unknown> }
    /** Jarvis changed a file in the workspace (wrote, added to, deleted it), by its path there. */
    | { type: 'workspace'; path: string }
    /** A transcript changed: a line or a mark added to it (`item`), or something else (null: reload); `transcript` null: the list, or the record. */
    | { type: 'transcript'; transcript: number | null; item: unknown }
    | { type: 'away'; notifications: unknown[] }
    /** A change was written (docs/undo.md): its id and the collections of its records. System → History reloads. */
    | { type: 'change'; change: number; collections: string[] };

/** Sends one event to one screen. */
export type ScreenSend = (event: ScreenEvent) => void;

/** At most this many screens at once: a tab left open in many places shouldn't hold the server. */
export const MAX_SCREENS = 20;

/** What the event model receives. */
export interface EventContext {
    logger: Logger;
}

/**
 * The open screens and what they are told (domain `event`, area `system`). The route opens one per screen; the screen
 * channel and the schedules publish to all of them.
 */
export class EventModel {
    private readonly logger: Logger;
    private readonly screens = new Map<number, { send: ScreenSend; end: () => void }>();
    private nextId = 1;

    constructor(ctx: EventContext) {
        this.logger = ctx.logger;
    }

    public start(): void {
        this.logger.debug('Event model started.');
    }

    /** Ends every screen's stream: they never end on their own, and the server waits for open requests when it stops. */
    public stop(): void {
        const all = [...this.screens.values()];
        this.screens.clear();
        for (const screen of all) screen.end();
    }

    /** How many screens are open. */
    public get count(): number {
        return this.screens.size;
    }

    /** A screen opened: `send` tells it, `end` ends its stream. Returns how to close it; `null` when there are too many already. */
    public connect(send: ScreenSend, end: () => void): (() => void) | null {
        if (this.screens.size >= MAX_SCREENS) return null;
        const id = this.nextId++;
        this.screens.set(id, { send, end });
        this.logger.debug({ screens: this.screens.size }, 'A screen connected.');
        return () => {
            if (this.screens.delete(id)) this.logger.debug({ screens: this.screens.size }, 'A screen disconnected.');
        };
    }

    /** Tells every screen; a screen that fails is dropped. Returns how many were told. */
    public publish(event: ScreenEvent): number {
        let told = 0;
        for (const [id, screen] of this.screens) {
            try {
                screen.send(event);
                told++;
            } catch {
                this.screens.delete(id);
            }
        }
        return told;
    }
}
