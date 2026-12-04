import { isEcho, echoWords } from '../utility/echo.ts';
import { ListenPhrases } from '../utility/wake.ts';
import type { AsleepReason, Id, ListenMode, ListenPlayback, ListenSay, ListenState, PhraseUse, PlaybackAction, SpeakerTag } from '../types/index.ts';

// The rules of hands-free (docs/hands-free.md, The rules), ported from Jarvis v1's Assistant: idle until Jarvis's name is
// heard, then a conversation in which what is said is for Jarvis without its name, until a dismissal or the follow-up
// time runs out. A turn may be several phrases: words that stop mid-sentence wait a little longer for more.
//
// While Jarvis talks (Interrupting, v1's timing): 0.4 s of speech pauses it (a quick fade, never turned down and left so:
// a door or a chair is too short to do anything), and words that turn out to be its own echo let it go on at once; at the end of the phrase, a control (stop, go on,
// say that again) is done, a request stops it (its name, or anything in a conversation), and anything else lets it go on.
//
// Who is speaking (steps 4 and 5): with the owner's voice trained, only the owner, and the people they let in (a grant),
// make requests; a voice that is surely someone else is context (and lets Jarvis go on at once when it was talking); Jarvis's
// own voice heard back is ignored. A turn is its speaker's: someone else talking in its pause isn't part of it. Untrained
// (or with no voiceprint model), every voice not known counts as the owner's, as in v1. Plain logic: the caller feeds it phrases, what Jarvis says
// and times, and runs a timer to `due()`.
//
// The modes (docs/hands-free.md, Modes): in `wake` (the default) all of the above. In `button` and `hold`, Jarvis is asleep
// (the browser's microphone closed) until the button wakes it (`wake`); awake, it is in a conversation: what the owner says
// is for it without the name, and no follow-up time ends it. `sleep` (the button again) drops the turn being said and ends
// it; a dismissal ("that's all") or the safety timer (`autoSleep`, counted from the last speech) puts it to sleep too. In
// `hold`, a turn is sent only when the button is let go (`release`): the phrase under way ends at once and is sent with it.

/** What the rules need to know of the settings, in milliseconds. */
export interface ListenTimes {
    /** The pause that ended the phrase (already waited by the time its words come). */
    pause: number;
    /** The pause that ends a turn whose words stop mid-sentence. */
    pauseMid: number;
    /** How long a conversation waits for a follow-up after Jarvis stops talking. */
    followUp: number;
    /** The safety timer (`button`, `hold`): how long awake with no speech before Jarvis goes to sleep; null when it is off. */
    autoSleep?: number | null;
}

/** What the session should do. */
export type ListenAction =
    /** Send this to Jarvis: the turn's words, the phrases they were said in, and who said them. */
    | { type: 'request'; text: string; phrases: Id[]; speaker: SpeakerTag }
    /** Jarvis says a word back: "Yes?" (its name alone), "Okay." (a dismissal, a mode, a new conversation), "Meeting ended.", "Going to sleep." */
    | { type: 'say'; what: ListenSay }
    /** Jarvis went to sleep (`button`, `hold`): the browser closes the microphone. */
    | { type: 'asleep'; why: AsleepReason }
    /** Start a new conversation. */
    | { type: 'new' }
    /** Do this to what Jarvis is saying (or writing: `stop`). */
    | { type: 'playback'; action: PlaybackAction }
    /** Off the record (false), or back on (true): the transcript (docs/scribe.md). */
    | { type: 'record'; on: boolean }
    /** End the meeting going on. */
    | { type: 'endMeeting' }
    /** Yes or no to the tool asking first on this device (docs/android.md): the question is settled. */
    | { type: 'answer'; yes: boolean };

/** The turn being said: phrases for Jarvis, waiting to see if more follows. */
interface Turn {
    texts: string[];
    phrases: Id[];
    /** Who said it (its first phrase). */
    speaker: SpeakerTag;
    /** When it is sent if nothing more is said; null while a phrase is under way. */
    sendAt: number | null;
}

/** This much speech while Jarvis talks pauses it (v1's barge-in time). */
export const PAUSE_AFTER_MS = 400;
/** What Jarvis said this long ago still counts for its echo. */
const SAID_MS = 60_000;
/** A word or two heard is its echo only if Jarvis said them this recently. */
const RECENT_MS = 15_000;
/** After Jarvis stops, what is heard is still checked for its echo for this long (a room echoes, the last sentence trails). */
const TAIL_MS = 3000;
/** Someone else talking this long after the owner's last request means the owner is talking with them: Jarvis waits for its name (v1's). */
const OWNER_STILL_TALKING_MS = 30_000;

/** The default (English) phrases, for rules made without settings (tests). */
const DEFAULT_LISTEN_PHRASES = new ListenPhrases();

/** A phrase whose speaker isn't known (no voiceprint): treated as the owner's. */
export const UNKNOWN_SPEAKER: SpeakerTag = { who: 'unknown', person: null, owner: null, match: null, jarvis: null, short: true };

/** The voice may make requests: the owner's (or not known, which counts as theirs), or a person's the owner let in. */
function allowed(speaker: SpeakerTag): boolean {
    return speaker.who === 'owner' || speaker.who === 'unknown' || (speaker.who === 'person' && speaker.person?.granted === true);
}

/** The voice surely may not make requests: Jarvis's own, or someone's not let in, said long enough to tell. */
function notOwner(speaker: SpeakerTag): boolean {
    return speaker.who === 'jarvis' || (!allowed(speaker) && !speaker.short);
}

/** Whose turn a phrase is: the owner's (or a voice not told), or a person's. */
function whose(speaker: SpeakerTag): string {
    return speaker.who === 'person' ? `person:${speaker.person?._id}` : 'owner';
}

export class ListenRules {
    private readonly times: () => ListenTimes;
    /** The phrases it acts on (`listen.phrases`): a getter, as the settings can change. */
    private readonly phrases: () => ListenPhrases;
    private state: ListenState = 'idle';
    /** Follow-ups off: every request needs the name. */
    private nameOnly = false;
    /** A meeting is going on (docs/scribe.md): Jarvis answers nothing, its name included, but a tap on the bubble. */
    private meeting = false;
    /** A reply is being written (nothing may be heard of it yet). */
    private writing = false;
    /** What is being said: nothing, something, or something held. */
    private playback: ListenPlayback = 'idle';
    /** A request was just sent and the browser hasn't said what it is doing since. */
    private waiting = false;
    /** What the phrase under way did to Jarvis talking: started over it (nothing done yet), paused it, or let it go on (its echo, or not the owner). */
    private interrupting: 'none' | 'over' | 'paused' | 'echo' | 'released' = 'none';
    /** When the owner's last request was sent. */
    private lastRequestAt = -Infinity;
    /** The next phrase is for Jarvis without its name (the bubble was tapped). */
    private addressedNext = false;
    private turn: Turn | null = null;
    private followUpEndsAt: number | null = null;
    /** What Jarvis said lately, for its echo. */
    private said: { text: string; at: number }[] = [];
    /** When Jarvis last stopped talking. */
    private quietSince = -Infinity;
    /** How a conversation starts and ends. */
    private mode: ListenMode = 'wake';
    /** Woken by the button (`button`, `hold`); in `wake` mode it is always listening. */
    private awake = false;
    /** Let go in `hold` while a phrase was under way: the turn is sent when the phrases started have ended. */
    private finishing = false;
    /** Phrases started whose end the rules haven't had yet (their words are on their way). */
    private pending = 0;
    /** The last speech, or the last time Jarvis was busy, or woken: the safety timer counts from it. */
    private lastActiveAt = -Infinity;
    /** A tool asks first on this device and waits (docs/android.md): a yes or a no from the owner answers it. */
    private askingNow = false;

    constructor(times: () => ListenTimes, phrases: () => ListenPhrases = () => DEFAULT_LISTEN_PHRASES) {
        this.times = times;
        this.phrases = phrases;
    }

    /** Where things stand, for the browser. In `wake` mode it is always awake (the microphone open). */
    snapshot(): { state: ListenState; nameOnly: boolean; followUpEndsAt: number | null; mode: ListenMode; awake: boolean } {
        return { state: this.state, nameOnly: this.nameOnly, followUpEndsAt: this.followUpEndsAt, mode: this.mode, awake: this.listening() };
    }

    /** The mode now. */
    get listenMode(): ListenMode {
        return this.mode;
    }

    /** Asleep in `button` or `hold`: the microphone is closed, and nothing heard counts. */
    get closed(): boolean {
        return !this.listening();
    }

    /** When `tick` must be called next; null: nothing is waiting. */
    due(): number | null {
        const times = [this.turn?.sendAt ?? null, this.followUpEndsAt, this.sleepAt()].filter((at): at is number => at !== null);
        return times.length ? Math.min(...times) : null;
    }

    /** Time passed: a turn nobody went on with is sent, a conversation nobody followed up ends, Jarvis left awake goes to sleep. */
    tick(now: number): ListenAction[] {
        const actions: ListenAction[] = [];
        if (this.turn?.sendAt !== null && this.turn?.sendAt !== undefined && now >= this.turn.sendAt) actions.push(this.send(now));
        if (this.followUpEndsAt !== null && now >= this.followUpEndsAt && !this.turn) {
            this.followUpEndsAt = null;
            this.state = 'idle';
        }
        const sleepAt = this.sleepAt();
        if (sleepAt !== null && now >= sleepAt) actions.push({ type: 'say', what: 'sleeping' }, ...this.sleep('timer'));
        return actions;
    }

    /**
     * The mode: this device's choice, or `listen.mode`. A change ends the conversation; in `button` and `hold` Jarvis starts
     * asleep. Returns whether it changed.
     */
    setMode(mode: ListenMode): boolean {
        if (mode === this.mode) return false;
        this.mode = mode;
        this.awake = false;
        this.finishing = false;
        this.endConversation();
        return true;
    }

    /**
     * The button was pressed to wake Jarvis (`button`), or is held (`hold`): a conversation starts, and the safety timer
     * counts from now. In `wake` mode it means what a tap on the bubble does: the next phrase is for Jarvis.
     */
    wake(now: number): void {
        if (this.mode === 'wake') return this.addressed();
        if (this.awake) return;
        this.awake = true;
        this.finishing = false;
        this.state = 'conversation';
        this.followUpEndsAt = null;
        this.lastActiveAt = now;
    }

    /**
     * Jarvis goes to sleep (`button`, `hold`): the turn being said is dropped and the conversation ends. Pressed again, a
     * dismissal, or the safety timer. Nothing in `wake` mode, or when it is asleep already.
     */
    sleep(why: AsleepReason): ListenAction[] {
        if (this.mode === 'wake' || !this.awake) return [];
        this.awake = false;
        this.finishing = false;
        this.endConversation();
        return [{ type: 'asleep', why }];
    }

    /**
     * Let go (`hold`): the turn is sent now, without waiting for a pause; with a phrase still under way (its words on their
     * way), when it has ended. Jarvis is asleep from now on. Nothing in the other modes.
     */
    release(now: number): ListenAction[] {
        if (this.mode !== 'hold' || !this.awake) return [];
        this.awake = false;
        if (this.pending > 0) {
            this.finishing = true;
            return [{ type: 'asleep', why: 'pressed' }];
        }
        return [...this.finish(now), { type: 'asleep', why: 'pressed' }];
    }

    /**
     * Someone started talking: a turn waiting for more waits for this phrase's words. Jarvis talking goes on as it is until
     * `hearing` finds enough speech (a noise is too short to touch it).
     */
    phraseStarted(): void {
        this.pending++;
        if (this.turn) this.turn.sendAt = null;
        if (this.playback === 'playing' && this.interrupting === 'none') this.interrupting = 'over';
    }

    /** The phrase under way was dropped (too little speech: a door, a chair). Jarvis was never touched by it. Let go in `hold`, the turn goes now. */
    phraseDropped(now = 0): ListenAction[] {
        this.pending = Math.max(0, this.pending - 1);
        if (this.interrupting === 'over') this.interrupting = 'none';
        return this.finishing && this.pending === 0 ? this.finish(now) : [];
    }

    /**
     * The phrase under way, each frame and as its words come: its words so far, and how much of it is speech. While Jarvis
     * talks, enough speech pauses it, unless the words so far are its own; paused, words that turn out to be its own echo
     * let it go on at once.
     */
    hearing(text: string, speechMs: number, now: number): ListenAction[] {
        const echo = echoWords(text).length > 0 && this.echo(text, now);
        if (this.interrupting === 'over' && speechMs >= PAUSE_AFTER_MS && !echo) {
            this.interrupting = 'paused';
            return [{ type: 'playback', action: 'pause' }];
        }
        if (this.interrupting === 'paused' && echo && echoWords(text).length >= 3) {
            this.interrupting = 'echo';
            return [{ type: 'playback', action: 'resume' }];
        }
        return [];
    }

    /** Jarvis is paused by the phrase under way: whose voice it is decides whether it goes on (`early`). */
    get holding(): boolean {
        return this.interrupting === 'paused';
    }

    /** Who is talking over Jarvis, from the first second of the phrase: not the owner (or its own voice) lets it go on at once. */
    early(speaker: SpeakerTag): ListenAction[] {
        if (this.interrupting !== 'paused' || !notOwner(speaker)) return [];
        this.interrupting = 'released';
        return [{ type: 'playback', action: 'resume' }];
    }

    /** The bubble was tapped: the next phrase is for Jarvis, whatever it says. */
    addressed(): void {
        this.addressedNext = true;
    }

    /**
     * The model ended the conversation (`people__dismiss`: "I'm not talking to you"): Jarvis waits for its name again, and a
     * turn being said is dropped. Returns whether there was a conversation to end.
     */
    dismiss(): boolean {
        const was = this.state === 'conversation' || this.turn !== null;
        this.state = 'idle';
        this.followUpEndsAt = null;
        this.turn = null;
        this.addressedNext = false;
        return was;
    }

    /**
     * A meeting started or ended. Starting one ends the conversation (Jarvis is quiet until it ends); after it, hands-free
     * is as it was (its mode kept).
     */
    setMeeting(on: boolean): void {
        if (on === this.meeting) return;
        this.meeting = on;
        if (on) {
            this.state = 'idle';
            this.followUpEndsAt = null;
        }
    }

    /** A tool is asking first, said aloud on this device, or no longer (answered, here or on a screen). */
    asking(on: boolean): void {
        this.askingNow = on;
    }

    /** Jarvis says this (a sentence of a reply, or of a text read aloud), for its echo. */
    saying(text: string, now: number): void {
        this.said = [...this.said.filter((item) => now - item.at < SAID_MS), { text, at: now }];
    }

    /** What the browser is doing: writing a reply, and saying something (or holding it). Done: the follow-up time starts. */
    setActivity(writing: boolean, playback: ListenPlayback, now: number): void {
        const wasBusy = this.busy() || this.waiting;
        if (this.playback === 'playing' && playback !== 'playing') this.quietSince = now;
        this.writing = writing;
        this.playback = playback;
        this.waiting = false;
        // Nothing to turn back up: what the phrase under way does at its end is about nothing.
        if (playback === 'idle') this.interrupting = 'none';
        if (wasBusy && !this.busy()) this.lastActiveAt = now;
        if (this.busy()) this.followUpEndsAt = null;
        else if (wasBusy && this.state === 'conversation' && !this.turn && this.mode === 'wake') this.followUpEndsAt = now + this.times().followUp;
    }

    /** A phrase ended, with its words (empty: nothing was made out) and who said it. Returns what it was, and what to do. */
    phrase(id: Id, text: string, now: number, speaker: SpeakerTag = UNKNOWN_SPEAKER): { use: PhraseUse; actions: ListenAction[] } {
        this.pending = Math.max(0, this.pending - 1);
        this.lastActiveAt = now;
        // Asleep (`button`, `hold`): what was said as it went to sleep is dropped.
        if (!this.listening() && !this.finishing) return { use: 'ignored', actions: [] };
        const result = this.heard(id, text, now, speaker);
        if (this.finishing && this.pending === 0) return { use: result.use, actions: [...result.actions, ...this.finish(now)] };
        return result;
    }

    /** A phrase, as the rules take it. */
    private heard(id: Id, text: string, now: number, speaker: SpeakerTag): { use: PhraseUse; actions: ListenAction[] } {
        const words = text.trim();
        // Someone else talking while the speaker pauses to think isn't part of their turn (a short phrase's voice is a guess).
        if (this.turn && (notOwner(speaker) || (!speaker.short && speaker.who !== 'unknown' && whose(speaker) !== whose(this.turn.speaker))))
            return { use: speaker.who === 'jarvis' ? 'ignored' : 'context', actions: [] };
        if (this.turn) {
            // The turn goes on: what follows a pause to think is part of it, name or not.
            if (words) {
                this.turn.texts.push(words);
                this.turn.phrases.push(id);
            }
            return { use: words ? 'request' : 'ignored', actions: this.settle(now) };
        }
        const interrupted = this.interrupting;
        this.interrupting = 'none';
        /** What Jarvis was doing goes on as it was. */
        const goOn: ListenAction[] = interrupted === 'paused' ? [{ type: 'playback', action: 'resume' }] : [];
        if (interrupted === 'echo') return { use: 'ignored', actions: [] };
        if (!words) return { use: 'ignored', actions: goOn };
        // Jarvis's own voice heard back.
        if (speaker.who === 'jarvis') return { use: 'ignored', actions: goOn };
        // A tool asks first on this device: yes or no from a voice that may ask answers it. Before the echo check: the
        // question itself says "yes or no", and a bare "yes" heard just after it is the answer, not its echo.
        if (this.askingNow && allowed(speaker)) {
            const yes = this.phrases().answer(words);
            if (yes !== null) {
                this.askingNow = false;
                return { use: 'command', actions: [...goOn, { type: 'answer', yes }] };
            }
        }
        const sounding = this.playback !== 'idle' || interrupted !== 'none';
        if ((sounding || now - this.quietSince < TAIL_MS) && this.echo(words, now)) return { use: 'ignored', actions: goOn };

        // Stop, go on, say that again: while Jarvis talks, or holds; stop also while it writes.
        const asked = this.phrases().control(words);
        if (asked && !notOwner(speaker) && (sounding || (asked === 'stop' && this.writing))) {
            if (asked === 'stop') return { use: 'command', actions: [{ type: 'playback', action: this.playback === 'idle' && interrupted === 'none' ? 'stop' : 'pause' }] };
            if (asked === 'continue') return { use: 'command', actions: [{ type: 'playback', action: 'resume' }] };
            return { use: 'command', actions: [{ type: 'playback', action: 'repeat' }] };
        }

        const tapped = this.addressedNext;
        const addressed = tapped || this.phrases().hasName(words);
        this.addressedNext = false;
        // A request was just sent: what comes before the browser says what it is doing is likely Jarvis.
        if (this.waiting) return { use: 'ignored', actions: goOn };
        // Someone else (not let in): context, never a request. Joining in well after the owner's last request, they are talking together now.
        if (!allowed(speaker)) {
            if (this.mode === 'wake' && this.state === 'conversation' && !speaker.short && now - this.lastRequestAt > OWNER_STILL_TALKING_MS) {
                this.state = 'idle';
                this.followUpEndsAt = null;
            }
            return { use: 'context', actions: goOn };
        }
        // Off the record, back on: the owner's, with or without the name, whatever Jarvis is doing.
        const record = this.phrases().record(words);
        if (record && (speaker.who === 'owner' || speaker.who === 'unknown')) return { use: 'command', actions: [...goOn, { type: 'record', on: record === 'on' }, { type: 'say', what: 'okay' }] };
        // In a meeting, Jarvis answers nothing but "end the meeting" (and a tap on the bubble, which goes on as a request).
        if (this.meeting && !tapped) {
            if (this.phrases().isMeetingEnd(words)) return { use: 'command', actions: [...goOn, { type: 'endMeeting' }, { type: 'say', what: 'ended' }] };
            return { use: 'context', actions: goOn };
        }
        /** What the phrase stops first, when it is for Jarvis: what it is saying, or writing. */
        let first: ListenAction[] = [];
        if (this.playback === 'playing' || interrupted !== 'none') {
            // While it talks, a request (not its echo, checked above) stops it: its name, or anything in a conversation.
            // Idle (a text read aloud), only its name.
            if (!addressed && (!this.conversing() || this.nameOnly)) return { use: 'context', actions: goOn };
            first = [{ type: 'playback', action: 'stop' }];
        }

        const inConversation = this.conversing();
        const forJarvis = addressed || (inConversation && !this.nameOnly);
        if (forJarvis && this.writing && first.length === 0) first = [{ type: 'playback', action: 'stop' }];

        if (inConversation && this.phrases().isDismissal(words, true)) {
            const asleep = this.sleep('dismissed');
            this.state = 'idle';
            this.followUpEndsAt = null;
            return { use: 'command', actions: [...first, { type: 'say', what: 'okay' }, ...asleep] };
        }
        if (!forJarvis || this.phrases().isDismissal(words, false)) return { use: 'context', actions: first.length ? first : goOn };

        const mode = this.phrases().listenMode(words);
        if (mode) {
            this.nameOnly = mode === 'name-only';
            return { use: 'command', actions: [...first, { type: 'say', what: 'okay' }, ...this.converse(now)] };
        }
        if (this.phrases().isNewConversation(words)) return { use: 'command', actions: [...first, { type: 'new' }, { type: 'say', what: 'okay' }, ...this.converse(now)] };
        if (this.phrases().isNameOnly(words)) return { use: 'command', actions: [...first, { type: 'say', what: 'yes' }, ...this.converse(now)] };

        this.state = 'conversation';
        this.followUpEndsAt = null;
        this.turn = { texts: [words], phrases: [id], speaker, sendAt: null };
        return { use: 'request', actions: [...first, ...this.settle(now)] };
    }

    /** Jarvis is writing or talking. */
    private busy(): boolean {
        return this.writing || this.playback === 'playing';
    }

    /** Listening: always in `wake` mode; in `button` and `hold`, while awake. */
    private listening(): boolean {
        return this.mode === 'wake' || this.awake;
    }

    /** In a conversation: awake in `button` and `hold` is one. */
    private conversing(): boolean {
        return this.state === 'conversation' || (this.mode !== 'wake' && this.awake);
    }

    /** The conversation ends: idle, the turn being said dropped. */
    private endConversation(): void {
        this.state = 'idle';
        this.followUpEndsAt = null;
        this.turn = null;
        this.addressedNext = false;
    }

    /** Let go in `hold`, its phrases all ended: the turn is sent, and the conversation ends. */
    private finish(now: number): ListenAction[] {
        this.finishing = false;
        const actions = this.turn ? [this.send(now)] : [];
        this.endConversation();
        return actions;
    }

    /** When the safety timer puts Jarvis to sleep: awake in `button` or `hold`, with the timer on, and nothing going on. */
    private sleepAt(): number | null {
        const after = this.times().autoSleep ?? null;
        if (after === null || this.mode === 'wake' || !this.awake || this.pending > 0 || this.turn || this.waiting || this.busy()) return null;
        return this.lastActiveAt + after;
    }

    /** The words are what Jarvis said lately. */
    private echo(text: string, now: number): boolean {
        const said = this.said.filter((item) => now - item.at < SAID_MS);
        const recent = said.filter((item) => now - item.at < RECENT_MS);
        return isEcho(text, said.map((item) => item.text).join(' '), recent.map((item) => item.text).join(' '));
    }

    /** In a conversation, waiting for what comes next. */
    private converse(now: number): ListenAction[] {
        this.state = 'conversation';
        this.followUpEndsAt = this.mode === 'wake' ? now + this.times().followUp : null;
        return [];
    }

    /** The turn so far: sent if its words end it, else it waits for the rest of the mid-sentence pause. */
    private settle(now: number): ListenAction[] {
        const turn = this.turn!;
        // Held: the turn goes when the button is let go.
        if (this.mode === 'hold') {
            turn.sendAt = null;
            return [];
        }
        if (this.phrases().endsTurn(turn.texts.join(' '))) return [this.send(now)];
        const { pause, pauseMid } = this.times();
        turn.sendAt = now + Math.max(0, pauseMid - pause);
        return [];
    }

    private send(now: number): ListenAction {
        const turn = this.turn!;
        this.turn = null;
        this.waiting = true;
        this.lastRequestAt = now;
        this.followUpEndsAt = null;
        return { type: 'request', text: turn.texts.join(' '), phrases: turn.phrases, speaker: turn.speaker };
    }
}
