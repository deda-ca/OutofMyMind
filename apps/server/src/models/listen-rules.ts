import { endsTurn, hasName, isDismissal, isNameOnly, isNewConversation, listenMode } from '../utility/wake.ts';
import type { Id, ListenState, PhraseUse } from '../types/index.ts';

// The rules of hands-free (docs/hands-free.md, The rules), ported from Jarvis v1's Assistant: idle until Jarvis's name is
// heard, then a conversation in which what is said is for Jarvis without its name, until a dismissal or the follow-up
// time runs out. A turn may be several phrases: words that stop mid-sentence wait a little longer for more. Plain logic:
// the caller feeds it phrases and times, and runs a timer to `due()`.

/** What the rules need to know of the settings, in milliseconds. */
export interface ListenTimes {
    /** The pause that ended the phrase (already waited by the time its words come). */
    pause: number;
    /** The pause that ends a turn whose words stop mid-sentence. */
    pauseMid: number;
    /** How long a conversation waits for a follow-up after Jarvis stops talking. */
    followUp: number;
}

/** What the session should do. */
export type ListenAction =
    /** Send this to Jarvis: the turn's words, and the phrases they were said in. */
    | { type: 'request'; text: string; phrases: Id[] }
    /** Jarvis says a word back: "Yes?" (its name alone) or "Okay." (a dismissal, a mode, a new conversation). */
    | { type: 'say'; what: 'yes' | 'okay' }
    /** Start a new conversation. */
    | { type: 'new' };

/** The turn being said: phrases for Jarvis, waiting to see if more follows. */
interface Turn {
    texts: string[];
    phrases: Id[];
    /** When it is sent if nothing more is said; null while a phrase is under way. */
    sendAt: number | null;
}

export class ListenRules {
    private readonly times: () => ListenTimes;
    private state: ListenState = 'idle';
    /** Follow-ups off: every request needs the name. */
    private nameOnly = false;
    /** Jarvis is writing or saying something (the browser says), or a request was just sent and the browser hasn't said yet. */
    private busy = false;
    private waiting = false;
    /** The next phrase is for Jarvis without its name (the bubble was tapped). */
    private addressedNext = false;
    private turn: Turn | null = null;
    private followUpEndsAt: number | null = null;

    constructor(times: () => ListenTimes) {
        this.times = times;
    }

    /** Where things stand, for the browser. */
    snapshot(): { state: ListenState; nameOnly: boolean; followUpEndsAt: number | null } {
        return { state: this.state, nameOnly: this.nameOnly, followUpEndsAt: this.followUpEndsAt };
    }

    /** When `tick` must be called next; null: nothing is waiting. */
    due(): number | null {
        const times = [this.turn?.sendAt ?? null, this.followUpEndsAt].filter((at): at is number => at !== null);
        return times.length ? Math.min(...times) : null;
    }

    /** Time passed: a turn nobody went on with is sent, a conversation nobody followed up ends. */
    tick(now: number): ListenAction[] {
        const actions: ListenAction[] = [];
        if (this.turn?.sendAt !== null && this.turn?.sendAt !== undefined && now >= this.turn.sendAt) actions.push(this.send());
        if (this.followUpEndsAt !== null && now >= this.followUpEndsAt && !this.turn) {
            this.followUpEndsAt = null;
            this.state = 'idle';
        }
        return actions;
    }

    /** Someone started talking: a turn waiting for more waits for this phrase's words. */
    phraseStarted(): void {
        if (this.turn) this.turn.sendAt = null;
    }

    /** The bubble was tapped: the next phrase is for Jarvis, whatever it says. */
    addressed(): void {
        this.addressedNext = true;
    }

    /** Jarvis started or stopped writing or talking (the browser says). Stopped: the follow-up time starts. */
    setBusy(busy: boolean, now: number): void {
        this.busy = busy;
        if (busy) {
            this.followUpEndsAt = null;
            return;
        }
        this.waiting = false;
        if (this.state === 'conversation' && !this.turn) this.followUpEndsAt = now + this.times().followUp;
    }

    /** A phrase ended, with its words (empty: nothing was made out). Returns what it was, and what to do. */
    phrase(id: Id, text: string, now: number): { use: PhraseUse; actions: ListenAction[] } {
        const words = text.trim();
        if (this.turn) {
            // The turn goes on: what follows a pause to think is part of it, name or not.
            if (words) {
                this.turn.texts.push(words);
                this.turn.phrases.push(id);
            }
            return { use: words ? 'request' : 'ignored', actions: this.settle(now) };
        }
        if (!words) return { use: 'ignored', actions: [] };
        // Jarvis is talking: what is heard may be its own voice. Interrupting it comes later (step 3).
        if (this.busy || this.waiting) return { use: 'ignored', actions: [] };

        const addressed = this.addressedNext || hasName(words);
        this.addressedNext = false;
        const inConversation = this.state === 'conversation';
        const forJarvis = addressed || (inConversation && !this.nameOnly);

        if (inConversation && isDismissal(words, true)) {
            this.state = 'idle';
            this.followUpEndsAt = null;
            return { use: 'command', actions: [{ type: 'say', what: 'okay' }] };
        }
        if (!forJarvis || isDismissal(words, false)) return { use: 'context', actions: [] };

        const mode = listenMode(words);
        if (mode) {
            this.nameOnly = mode === 'name-only';
            return { use: 'command', actions: [{ type: 'say', what: 'okay' }, ...this.converse(now)] };
        }
        if (isNewConversation(words)) return { use: 'command', actions: [{ type: 'new' }, { type: 'say', what: 'okay' }, ...this.converse(now)] };
        if (isNameOnly(words)) return { use: 'command', actions: [{ type: 'say', what: 'yes' }, ...this.converse(now)] };

        this.state = 'conversation';
        this.followUpEndsAt = null;
        this.turn = { texts: [words], phrases: [id], sendAt: null };
        return { use: 'request', actions: this.settle(now) };
    }

    /** In a conversation, waiting for what comes next. */
    private converse(now: number): ListenAction[] {
        this.state = 'conversation';
        this.followUpEndsAt = now + this.times().followUp;
        return [];
    }

    /** The turn so far: sent if its words end it, else it waits for the rest of the mid-sentence pause. */
    private settle(now: number): ListenAction[] {
        const turn = this.turn!;
        if (endsTurn(turn.texts.join(' '))) return [this.send()];
        const { pause, pauseMid } = this.times();
        turn.sendAt = now + Math.max(0, pauseMid - pause);
        return [];
    }

    private send(): ListenAction {
        const turn = this.turn!;
        this.turn = null;
        this.waiting = true;
        this.followUpEndsAt = null;
        return { type: 'request', text: turn.texts.join(' '), phrases: turn.phrases };
    }
}
