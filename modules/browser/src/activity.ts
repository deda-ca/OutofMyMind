// What Jarvis did in the browser (docs/browser.md, Seeing it): the last actions, for the Browser panel. The log has them
// all; this keeps the latest in memory, from this start.

/** One thing Jarvis did: "Opened https://…", "Clicked button “Search”". */
export interface ActivityItem {
    /** When, ISO. */
    at: string;
    text: string;
}

/** How many it keeps. */
const ACTIVITY_MAX = 50;

export class Activity {
    private items: ActivityItem[] = [];
    private readonly listeners = new Set<(items: ActivityItem[]) => void>();
    private readonly now: () => Date;

    constructor(now: () => Date = () => new Date()) {
        this.now = now;
    }

    public add(text: string): void {
        this.items = [...this.items, { at: this.now().toISOString(), text: text.slice(0, 300) }].slice(-ACTIVITY_MAX);
        for (const listener of this.listeners) listener(this.items);
    }

    /** The latest, oldest first. */
    public list(): ActivityItem[] {
        return this.items;
    }

    /** Calls `listener` with the list after each action; returns how to stop. */
    public onAdd(listener: (items: ActivityItem[]) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }
}
