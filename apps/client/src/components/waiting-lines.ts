import type { ToolCallView, VoiceWait, VoiceWaitStages } from '@jarvis/api';

// Waiting lines (docs/voices.md): while a spoken reply hasn't started, Jarvis says short lines that grow more sorry the
// longer it waits, and name the tool it waits on. Two clocks: the model thinking (from the request, or a tool finishing)
// and a tool running (from its start), each with three stages and then a line every so often (`ai.voice.wait`). A line
// is never said over another sound, nor within `GAP_MS` of the last; once the reply is heard, they stop until a tool
// starts. Plain logic: the caller gives it the times, the words, and how to say them.

/** What is waited on. */
export type WaitKind = 'thinking' | 'tool';
/** The stages of a wait, in order; `every` comes again. */
export type WaitStage = 'first' | 'second' | 'third' | 'every';

/** The times until the settings are loaded: `ai.voice.wait`'s defaults. */
export const DEFAULT_WAIT: VoiceWait = {
    thinking: { first: 4000, second: 8000, third: 15_000, every: 20_000 },
    tool: { first: 2000, second: 6000, third: 10_000, every: 20_000 }
};

/** The least time between two lines. */
export const GAP_MS = 4000;
/** How often a line held by a sound (or the gap) is tried again. */
const RETRY_MS = 500;

export interface WaitingLinesOptions {
    /** The times now (`ai.voice.wait`). */
    times(): VoiceWait;
    /** The words of the next line for this wait and stage; `tool` names the tool group. */
    line(kind: WaitKind, stage: WaitStage, tool: string | null): string;
    /** The line said into the reply being followed: false when it can't be any more (the reply isn't followed). */
    say(text: string, current: () => boolean): Promise<void>;
    /** The reply is still followed by the reader, so a line can be heard. */
    open(): boolean;
    /** Something is being said now: a line, or the reply. */
    sounding(): boolean;
    now?(): number;
}

interface Wait {
    kind: WaitKind;
    since: number;
    tool: string | null;
    /** How many of its stages (first, second, third) were said. */
    said: number;
    /** When the next `every` line is due, once one was said. */
    everyAt: number | null;
}

/** A wait's stages as times from its start: the three set ones (0 is none), in order. */
function stagesOf(times: VoiceWaitStages): { stage: WaitStage; at: number }[] {
    return (['first', 'second', 'third'] as const).filter((stage) => times[stage] > 0).map((stage) => ({ stage, at: times[stage] }));
}

export class WaitingLines {
    private readonly options: WaitingLinesOptions;
    private readonly now: () => number;
    private wait: Wait | null = null;
    private active = false;
    private lastLineAt = -Infinity;
    private timer: ReturnType<typeof setTimeout> | null = null;
    /** The tool calls seen, by id, with whether they were running. */
    private calls = new Map<string, boolean>();

    constructor(options: WaitingLinesOptions) {
        this.options = options;
        this.now = options.now ?? (() => Date.now());
    }

    /** A spoken request was sent: the model thinks. */
    start(): void {
        this.end();
        this.active = true;
        this.begin('thinking', null);
    }

    /** The reply's tool calls, as they start and end: a tool starting is a wait on it; the last one ending, the model thinks again. */
    tools(calls: readonly ToolCallView[]): void {
        if (!this.active) return;
        let started: ToolCallView | null = null;
        let ended = false;
        for (const call of calls) {
            const key = `${call.round}:${call.id}`;
            const running = call.status === 'running';
            const before = this.calls.get(key);
            if (before === undefined && running) started = call;
            if (before === true && !running) ended = true;
            this.calls.set(key, running);
        }
        if (started) this.begin('tool', started.providerName || started.provider || started.tool);
        else if (ended && ![...this.calls.values()].some(Boolean)) this.begin('thinking', null);
    }

    /** The reply is being heard: no line until a tool starts. */
    answered(): void {
        this.wait = null;
        this.clear();
    }

    /** The reply ended, or was stopped: no more lines. */
    end(): void {
        this.active = false;
        this.wait = null;
        this.calls = new Map();
        this.clear();
    }

    private begin(kind: WaitKind, tool: string | null): void {
        this.wait = { kind, since: this.now(), tool, said: 0, everyAt: null };
        this.schedule();
    }

    private clear(): void {
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
    }

    /** When the wait's next line is due; null: none. */
    private due(wait: Wait): number | null {
        const times = this.options.times()[wait.kind];
        const stages = stagesOf(times);
        if (wait.said < stages.length) return wait.since + stages[wait.said]!.at;
        if (times.every <= 0) return null;
        return wait.everyAt ?? wait.since + (stages.at(-1)?.at ?? 0) + times.every;
    }

    private schedule(at?: number): void {
        this.clear();
        const wait = this.wait;
        if (!wait) return;
        const due = at ?? this.due(wait);
        if (due === null) return;
        this.timer = setTimeout(() => void this.fire(wait), Math.max(0, due - this.now()));
    }

    private async fire(wait: Wait): Promise<void> {
        this.timer = null;
        if (!this.active || this.wait !== wait || !this.options.open()) return;
        const now = this.now();
        if (this.options.sounding()) return this.schedule(now + RETRY_MS);
        if (now - this.lastLineAt < GAP_MS) return this.schedule(this.lastLineAt + GAP_MS);
        // Held past a later stage: that one is said, not the ones it passed.
        const times = this.options.times()[wait.kind];
        const stages = stagesOf(times);
        while (wait.said < stages.length - 1 && wait.since + stages[wait.said + 1]!.at <= now) wait.said++;
        const stage: WaitStage = wait.said < stages.length ? stages[wait.said]!.stage : 'every';
        if (stage === 'every') wait.everyAt = now + times.every;
        else wait.said++;
        this.lastLineAt = now;
        const text = this.options.line(wait.kind, stage, wait.tool);
        this.schedule();
        try {
            await this.options.say(text, () => this.active && this.wait === wait);
        } catch {
            // Not said: the next one may be.
        }
    }
}

/** A pool's next line: its lines go round in a shuffled order, so none comes again before the rest; a new order each time round. */
export function nextInPool(pool: string, size: number, storage: Pick<Storage, 'getItem' | 'setItem'> | null = safeStorage(), random: () => number = Math.random): number {
    if (size <= 1) return 0;
    const key = `jarvis.waiting.${pool}`;
    const bag = readBag(storage, key);
    const valid = bag !== null && Array.isArray(bag.order) && bag.order.length === size && typeof bag.at === 'number';
    let order = valid ? bag.order : shuffled(size, random);
    let at = valid ? bag.at : 0;
    if (at >= size) {
        const last = order[size - 1];
        order = shuffled(size, random);
        // A new round doesn't start with the line the last one ended on.
        if (order[0] === last) [order[0], order[1]] = [order[1]!, order[0]!];
        at = 0;
    }
    const index = order[at]!;
    try {
        storage?.setItem(key, JSON.stringify({ order, at: at + 1 }));
    } catch {
        // Not kept: the order starts again next time.
    }
    return index;
}

/** A pool's order and place, as kept; null when there is none (or it can't be read). */
function readBag(storage: Pick<Storage, 'getItem'> | null, key: string): { order: number[]; at: number } | null {
    try {
        return JSON.parse(storage?.getItem(key) ?? 'null') as { order: number[]; at: number } | null;
    } catch {
        return null;
    }
}

function shuffled(size: number, random: () => number): number[] {
    const order = Array.from({ length: size }, (_, index) => index);
    for (let index = size - 1; index > 0; index--) {
        const other = Math.floor(random() * (index + 1));
        [order[index], order[other]] = [order[other]!, order[index]!];
    }
    return order;
}

function safeStorage(): Storage | null {
    try {
        return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
        return null;
    }
}
