import { has, t } from '../../i18n/index.ts';
import type { PushedImage } from './phone-images.ts';
import type { Bridge, FromPage, PhoneConversation, PhoneQuestion, PhoneRinging, ShellActivity, ShellConnection, ShellState, ToPage } from './bridge.ts';

/**
 * What the `/android` page shows, built from the shell's messages one at a time (docs/android.md, The page as built). The
 * shell's `shell` message is the state: each one replaces it whole. The socket's own messages, which the shell passes on
 * too, add only what `shell` doesn't carry (someone talking, the phone's name); before the first `shell` (or from a shell
 * that never sends one) they build the state themselves, as a fallback.
 */
export interface AndroidView {
    /** No shell on this page (a normal browser), waiting for its first message, or here. */
    shell: 'none' | 'waiting' | 'here';
    /** A `shell` message has come: from now on it is the state. */
    fromShell: boolean;
    connection: ShellConnection;
    /** The microphone open (a press woke Jarvis). */
    awake: boolean;
    activity: ShellActivity;
    /** Someone is talking (the ring). */
    speech: boolean;
    /** The words of the phrase being said, so far. */
    hearing: string;
    /** The last phrase heard. */
    heard: string;
    /** The reply as written so far. */
    reply: string;
    /** The fallback's: the reply has ended. */
    replyDone: boolean;
    /** The conversation (the last opened); null: a new one to come. */
    conversation: PhoneConversation | null;
    ask: PhoneQuestion | null;
    /** What went wrong: a key from the server with its params, or the shell's own words (as the key, with none). */
    problem: PageProblem | null;
    /** The newer app's version name, null: none. */
    update: string | null;
    /** The app's own version. */
    version: string | null;
    /** This phone's name on AI → Devices (from `welcome`). */
    device: string | null;
    ringing: PhoneRinging | null;
}

/** A problem as the page keeps it: the server's `warning` or `error` whole (its params fill in the text), or the shell's words. */
export interface PageProblem {
    key: string;
    params: Record<string, string | number>;
}

/** What the big button shows. */
export type AndroidPhase = 'connecting' | 'removed' | 'asleep' | 'listening' | 'thinking' | 'speaking';

export function initialView(hasShell: boolean): AndroidView {
    return {
        shell: hasShell ? 'waiting' : 'none',
        fromShell: false,
        connection: 'connecting',
        awake: false,
        activity: 'idle',
        speech: false,
        hearing: '',
        heard: '',
        reply: '',
        replyDone: true,
        conversation: null,
        ask: null,
        problem: null,
        update: null,
        version: null,
        device: null,
        ringing: null
    };
}

/** The shell's state, whole: every field replaced (one it left out, against the contract, is emptied). */
function applyShell(view: AndroidView, state: ShellState): void {
    view.fromShell = true;
    view.connection = state.connection ?? 'connecting';
    view.awake = state.awake === true;
    view.activity = state.activity ?? 'idle';
    view.hearing = state.hearing ?? '';
    view.heard = state.heard ?? '';
    view.reply = state.reply ?? '';
    view.conversation = state.conversation ?? null;
    view.ask = state.ask ?? null;
    // The shell keeps only the key: the same problem keeps the params the socket's message brought.
    if (!state.problem) view.problem = null;
    else if (view.problem?.key !== state.problem) view.problem = { key: state.problem, params: {} };
    view.update = state.update || null;
    view.version = state.version || null;
    view.ringing = state.ringing ?? null;
}

/** The fallback's: when the reply is over (written, and not being said), Jarvis is listening again if awake. */
function settle(view: AndroidView): void {
    if (view.activity !== 'speaking') view.activity = view.awake ? 'listening' : 'idle';
}

/** The fallback: the socket's messages alone, before (or without) the shell's state. */
function applySocket(view: AndroidView, message: Exclude<ToPage, ShellState>): void {
    switch (message.type) {
        case 'welcome':
            view.connection = 'connected';
            view.awake = message.awake;
            if (!message.awake && view.activity === 'listening') view.activity = 'idle';
            view.conversation = message.conversation ? { ...message.conversation, messages: message.messages } : null;
            return;
        case 'state': {
            view.awake = message.awake;
            // The server's activity, once it sends one.
            const activity = (message as { activity?: ShellActivity }).activity;
            if (activity) view.activity = activity;
            else if (message.awake && view.activity === 'idle') view.activity = 'listening';
            else if (!message.awake && view.activity === 'listening') view.activity = 'idle';
            return;
        }
        case 'asleep':
            view.awake = false;
            view.hearing = '';
            if (view.activity === 'listening') view.activity = 'idle';
            return;
        case 'hearing':
            view.hearing = message.text;
            return;
        case 'heard':
            view.hearing = '';
            view.heard = message.text;
            view.problem = null;
            if (message.use === 'request') {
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
            if (message.action === 'stop' && view.activity === 'speaking') {
                if (view.replyDone) {
                    view.activity = 'idle';
                    settle(view);
                } else view.activity = 'thinking';
            }
            return;
        case 'conversation':
            view.conversation = message.conversation ? { ...message.conversation, messages: message.messages } : null;
            return;
        case 'ask':
            view.ask = { id: message.id, text: message.text };
            return;
        case 'answered':
            if (view.ask?.id === message.id) view.ask = null;
            return;
        default:
            return;
    }
}

/** Take one message from the shell. Unknown messages are ignored. */
export function applyMessage(view: AndroidView, message: ToPage): void {
    view.shell = 'here';
    if (message.type === 'shell') return applyShell(view, message);
    // What `shell` doesn't carry, taken whichever way.
    if (message.type === 'speech') view.speech = message.on;
    if (message.type === 'asleep') view.speech = false;
    if (message.type === 'welcome') view.device = message.device.name;
    // Always from the socket's message, which has the params ("{name} is not running." needs the engine's name).
    if (message.type === 'warning' || message.type === 'error') view.problem = { key: message.key, params: message.params ?? {} };
    if (!view.fromShell) applySocket(view, message);
}

/** A problem as shown: a key the catalog knows through `t()` with its params, else the shell's own words as they are. */
export function problemText(problem: PageProblem | string): string {
    const { key, params } = typeof problem === 'string' ? { key: problem, params: {} } : problem;
    return has(key) ? t(key, params) : key;
}

/** What the big button shows now. */
export function phaseOf(view: AndroidView): AndroidPhase {
    if (view.connection === 'removed') return 'removed';
    if (view.activity === 'speaking') return 'speaking';
    if (view.activity === 'thinking') return 'thinking';
    if (view.shell !== 'here' || view.connection === 'connecting') return 'connecting';
    return view.awake ? 'listening' : 'asleep';
}

/** What a tap on the big button sends: the press (the shell stops Jarvis speaking at once, else wakes or sleeps). None once removed. */
export function tapMessage(view: AndroidView): FromPage | null {
    return phaseOf(view) === 'removed' ? null : { type: 'press' };
}

/** The text cut by the server ("…" at its end) as the start of the whole text. */
function sameText(cut: string, whole: string): boolean {
    const start = cut.trim().replace(/…$/, '').trimEnd();
    return start.length > 0 && whole.trim().startsWith(start);
}

/**
 * The words to show under the button: the phrase being said, the last heard, and the reply, until the conversation has
 * them as its last messages (then they are shown there, once).
 */
export function wordsOf(view: AndroidView): { hearing: string; heard: string; reply: string } {
    const messages = view.conversation?.messages ?? [];
    const last = messages.at(-1);
    const replySaved = !!view.reply && last?.role === 'assistant' && sameText(last.text, view.reply);
    // A request saved without its reply yet; once the reply is saved, the words heard go with it.
    const heardSaved = !!view.heard && last?.role === 'user' && sameText(last.text, view.heard);
    return { hearing: view.hearing, heard: heardSaved || replySaved ? '' : view.heard, reply: replySaved ? '' : view.reply };
}

/**
 * Ties a view to the shell: every message it sends goes into the view, the workspace images the server pushes to `images`
 * (docs/android.md, Images), and the page asks for the state at once (the shell answers with it and the conversation).
 * Without a shell the view says so. Returns a function that stops listening.
 */
export function connect(view: AndroidView, bridge: Bridge | null, images?: { receive(image: PushedImage): void }): () => void {
    if (!bridge) {
        view.shell = 'none';
        return () => undefined;
    }
    view.shell = 'waiting';
    const stop = bridge.listen((message) => {
        if (message.type === 'image') images?.receive(message);
        applyMessage(view, message);
    });
    bridge.send({ type: 'state?' });
    return stop;
}
