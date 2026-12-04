import type { Bridge, FromPage, PhoneMessage, PhoneQuestion, PhoneRinging, ShellActivity, ShellConnection, ShellState, ToPage } from './bridge.ts';

/**
 * What the `/android` page shows, built from the shell's messages one at a time (docs/android.md, The screen and the
 * bridge). The page is a view of the shell: it holds nothing until the shell speaks, and a message the shell sends again
 * (on `state?`) puts it back as it was.
 */
export interface AndroidView {
    /** No shell on this page (a normal browser), waiting for its first message, or here. */
    shell: 'none' | 'waiting' | 'here';
    connection: ShellConnection;
    /** The microphone open (a press woke Jarvis). */
    awake: boolean;
    activity: ShellActivity;
    /** Someone is talking (the ring). */
    speech: boolean;
    /** The words of the phrase being said, so far. */
    hearing: string;
    /** The request Jarvis heard, until its reply is in the conversation. */
    heard: string;
    /** The reply as written so far. */
    reply: string;
    replyDone: boolean;
    /** The conversation's name; null: a new one to come. */
    title: string | null;
    messages: PhoneMessage[];
    ask: PhoneQuestion | null;
    warnings: { id: number; key: string; params: Record<string, string | number> }[];
    /** Something the shell says is wrong (its own words, or a key). */
    problem: string | null;
    /** The newer app's version (or '' when the shell didn't say which), null: none. */
    update: string | null;
    /** The app's own version. */
    version: string | null;
    /** This phone's name on AI → Devices. */
    device: string | null;
    ringing: PhoneRinging | null;
}

/** What the big button shows. */
export type AndroidPhase = 'connecting' | 'removed' | 'asleep' | 'listening' | 'thinking' | 'speaking';

/** At most this many warnings at once; the page takes each down after `WARNING_MS`. */
export const WARNING_LIMIT = 3;
export const WARNING_MS = 6000;

let warningId = 0;

export function initialView(hasShell: boolean): AndroidView {
    return {
        shell: hasShell ? 'waiting' : 'none',
        connection: 'connecting',
        awake: false,
        activity: 'idle',
        speech: false,
        hearing: '',
        heard: '',
        reply: '',
        replyDone: true,
        title: null,
        messages: [],
        ask: null,
        warnings: [],
        problem: null,
        update: null,
        version: null,
        device: null,
        ringing: null
    };
}

/** When the reply is over (written, and not being said), Jarvis is listening again if awake. */
function settle(view: AndroidView): void {
    if (view.activity !== 'speaking') view.activity = view.awake ? 'listening' : 'idle';
}

function warn(view: AndroidView, key: string, params: Record<string, string | number> | undefined): void {
    view.warnings = [...view.warnings, { id: ++warningId, key, params: params ?? {} }].slice(-WARNING_LIMIT);
}

function setConversation(view: AndroidView, title: string | null, messages: PhoneMessage[]): void {
    view.title = title || null;
    view.messages = messages;
    // The finished reply is in the conversation now: the words heard and the reply give way to it.
    if (view.replyDone) {
        view.reply = '';
        view.heard = '';
    }
}

function updateVersion(update: ShellState['update']): string | null {
    if (!update) return null;
    if (typeof update === 'string') return update;
    if (typeof update === 'object' && typeof update.version === 'string') return update.version;
    return '';
}

function applyShell(view: AndroidView, state: ShellState): void {
    if (state.connection) view.connection = state.connection;
    if (typeof state.awake === 'boolean') view.awake = state.awake;
    if (state.activity) view.activity = state.activity;
    if (state.hearing !== undefined) view.hearing = state.hearing ?? '';
    if (state.heard !== undefined) view.heard = state.heard ?? '';
    if (state.reply !== undefined) view.reply = state.reply ?? '';
    if (state.conversation !== undefined) {
        const conversation = state.conversation;
        setConversation(view, conversation?.name ?? conversation?.title ?? null, conversation?.messages ?? []);
    }
    if (state.ask !== undefined) view.ask = state.ask;
    if (state.problem !== undefined) view.problem = state.problem || null;
    if (state.update !== undefined) view.update = updateVersion(state.update);
    if (state.version !== undefined) view.version = state.version || null;
    if (state.ringing !== undefined) view.ringing = state.ringing ? (state.ringing === true ? {} : state.ringing) : null;
}

/** Take one message from the shell. Unknown messages are ignored. */
export function applyMessage(view: AndroidView, message: ToPage): void {
    view.shell = 'here';
    switch (message.type) {
        case 'shell':
            applyShell(view, message);
            return;
        case 'welcome':
            view.connection = 'connected';
            view.device = message.device.name;
            view.awake = message.awake;
            if (!message.awake && view.activity === 'listening') view.activity = 'idle';
            setConversation(view, message.conversation?.title ?? null, message.messages);
            return;
        case 'state':
            view.awake = message.awake;
            if (message.awake && view.activity === 'idle') view.activity = 'listening';
            if (!message.awake && view.activity === 'listening') view.activity = 'idle';
            return;
        case 'asleep':
            view.awake = false;
            view.speech = false;
            view.hearing = '';
            if (view.activity === 'listening') view.activity = 'idle';
            return;
        case 'speech':
            view.speech = message.on;
            return;
        case 'hearing':
            view.hearing = message.text;
            return;
        case 'heard':
            view.hearing = '';
            if (message.use === 'request') {
                view.heard = message.text;
                view.reply = '';
                view.replyDone = false;
                view.activity = 'thinking';
            }
            return;
        case 'reply':
            view.reply = message.text;
            view.replyDone = message.done;
            if (message.done) settle(view);
            else if (view.activity !== 'speaking') view.activity = 'thinking';
            return;
        case 'say':
            if ('begin' in message) view.activity = 'speaking';
            return;
        case 'playback':
            // The server stopped what is being said: the reply is over too, unless it is still being written.
            if (message.action === 'stop' && view.activity === 'speaking') {
                view.activity = 'idle';
                if (view.replyDone) settle(view);
                else view.activity = 'thinking';
            }
            return;
        case 'conversation':
            setConversation(view, message.conversation?.title ?? null, message.messages);
            return;
        case 'ask':
            view.ask = { id: message.id, text: message.text };
            return;
        case 'answered':
            if (view.ask?.id === message.id) view.ask = null;
            return;
        case 'warning':
        case 'error':
            warn(view, message.key, message.params);
            return;
        default:
            return;
    }
}

/** What the big button shows now. */
export function phaseOf(view: AndroidView): AndroidPhase {
    if (view.connection === 'removed') return 'removed';
    if (view.activity === 'speaking') return 'speaking';
    if (view.activity === 'thinking') return 'thinking';
    if (view.shell !== 'here' || view.connection === 'connecting') return 'connecting';
    return view.awake ? 'listening' : 'asleep';
}

/** What a tap on the big button sends: stop Jarvis while it speaks, else the press (wake or sleep). None once removed. */
export function tapMessage(view: AndroidView): FromPage | null {
    const phase = phaseOf(view);
    if (phase === 'removed') return null;
    if (phase === 'speaking') return { type: 'control', action: 'stop' };
    return { type: 'press' };
}

/**
 * Ties a view to the shell: every message it sends goes into the view, and the page asks for the state at once (the shell
 * answers with it and the conversation). Without a shell the view says so. Returns a function that stops listening.
 */
export function connect(view: AndroidView, bridge: Bridge | null): () => void {
    if (!bridge) {
        view.shell = 'none';
        return () => undefined;
    }
    view.shell = 'waiting';
    const stop = bridge.listen((message) => applyMessage(view, message));
    bridge.send({ type: 'state?' });
    return stop;
}
