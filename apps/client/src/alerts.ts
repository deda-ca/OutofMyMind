import { computed, reactive, watch } from 'vue';
import type { LiveReply, Notification, TranscriptItem } from '@jarvis/api';

import { api } from './api/index.ts';
import { Beeper } from './beeper.ts';
import { Dictation } from './components/dictation.ts';
import { SpeechPlayer } from './components/speech-player.ts';
import { ringCommand } from './voice-commands.ts';

// The Jarvis screen's side of notifications (docs/notifications.md, The Jarvis screen): this screen keeps the app-wide
// event stream open while someone is signed in; notifications pop up (AlertStack) and are read aloud, a ringing one beeps
// until it is stopped or snoozed (here, anywhere else, or by saying "stop" or "snooze" to this screen), what came while
// no screen was open is shown "while you were away", and pages that list notifications or schedules reload when told.

/** The screen's alerts: the notifications to show now, newest last; what was missed while away; listening for "stop". */
export const alerts = reactive({
    list: [] as Notification[],
    away: [] as Notification[],
    connected: false,
    /** off: not listening; starting; on: listening for "stop" or "snooze"; blocked: the microphone isn't allowed; error. */
    listening: 'off' as 'off' | 'starting' | 'on' | 'blocked' | 'error',
    /** The last words heard while listening, to show they are. */
    heard: ''
});

/** This screen's choices, kept in this browser: read notifications aloud, and listen for "stop" while one rings. */
export const screenSettings = reactive(readSettings());

/** How many are waiting for ✓ Got it or ⏹ Stop: the menu's badge. */
export const waitingCount = computed(() => alerts.list.filter((item) => item.repeat !== null).length);

const beeper = new Beeper();
/** Whether the browser is keeping the sound off until the page is clicked. */
export const sound = beeper.state;

type Listener = () => void;
const listeners = {
    notification: new Set<Listener>(),
    schedule: new Set<Listener>(),
    script: new Set<Listener>(),
    todo: new Set<Listener>(),
    skill: new Set<Listener>(),
    memory: new Set<Listener>(),
    person: new Set<Listener>(),
    device: new Set<Listener>(),
    tool: new Set<Listener>(),
    vault: new Set<Listener>()
};

type WorkspaceListener = (path: string) => void;
const workspaceListeners = new Set<WorkspaceListener>();

/** Calls `listener` when Jarvis changes a file in the workspace, with its path there (docs/workspace.md). Returns how to stop. */
export function onWorkspaceEvent(listener: WorkspaceListener): () => void {
    workspaceListeners.add(listener);
    return () => workspaceListeners.delete(listener);
}

type TranscriptListener = (transcript: number | null, item: TranscriptItem | null) => void;
const transcriptListeners = new Set<TranscriptListener>();

/**
 * Calls `listener` when a transcript changes: a line or a mark added (`item`), or something else (null: reload);
 * `transcript` null: the list, or the record (docs/scribe.md). Returns how to stop.
 */
export function onTranscriptEvent(listener: TranscriptListener): () => void {
    transcriptListeners.add(listener);
    return () => transcriptListeners.delete(listener);
}

type LastConversationListener = (conversation: number | null) => void;
const lastConversationListeners = new Set<LastConversationListener>();

/** Calls `listener` when the conversation opened last changes, here, on another screen or on a device (docs/conversations.md). Returns how to stop. */
export function onLastConversationEvent(listener: LastConversationListener): () => void {
    lastConversationListeners.add(listener);
    return () => lastConversationListeners.delete(listener);
}

type ChangeListener = (change: number, collections: string[]) => void;
const changeListeners = new Set<ChangeListener>();

/**
 * Calls `listener` when something is changed, by you, Jarvis or an undo (docs/undo.md), with the change and its records'
 * collections: System → History and a record's history follow. Returns how to stop.
 */
export function onChangeEvent(listener: ChangeListener): () => void {
    changeListeners.add(listener);
    return () => changeListeners.delete(listener);
}

type ReplyListener = (reply: LiveReply) => void;
const replyListeners = new Set<ReplyListener>();

/** Calls `listener` as a reply written for a device goes (docs/android.md): the screen showing its conversation shows it live. Returns how to stop. */
export function onReplyEvent(listener: ReplyListener): () => void {
    replyListeners.add(listener);
    return () => replyListeners.delete(listener);
}

type ModuleListener = (module: string, name: string, data: Record<string, unknown>) => void;
const moduleListeners = new Set<ModuleListener>();

/** Calls `listener` when a module tells the screens something (the browser's `handoff`); returns how to stop. */
export function onModuleEvent(listener: ModuleListener): () => void {
    moduleListeners.add(listener);
    return () => moduleListeners.delete(listener);
}

/** Calls `listener` when notifications (or schedules, or to-dos) change; returns how to stop. For pages that list them. */
export function onScreenEvent(type: 'notification' | 'schedule' | 'script' | 'todo' | 'skill' | 'memory' | 'person' | 'device' | 'tool' | 'vault', listener: Listener): () => void {
    listeners[type].add(listener);
    return () => listeners[type].delete(listener);
}

/** Whether a notification is shown: being sent or waiting for ✓ Got it (a one-off, until it is closed here). */
function shown(notification: Notification): boolean {
    return notification.status === 'sending' || notification.status === 'waiting';
}

/**
 * A notification from the stream, applied to the alerts: shown or updated while it is being sent or waiting, removed
 * once it ended or was snoozed. `chime` says whether it is new, or a reminder sent again (a ringing one beeps instead);
 * `fresh`, whether it just appeared (it is read aloud then).
 */
export function applyNotification(list: Notification[], notification: Notification): { list: Notification[]; chime: boolean; fresh: boolean } {
    const at = list.findIndex((item) => item._id === notification._id);
    if (!shown(notification)) return { list: at < 0 ? list : list.filter((item) => item._id !== notification._id), chime: false, fresh: false };
    if (at < 0) return { list: [...list, notification], chime: !notification.ring, fresh: true };
    const before = list[at]!;
    const next = [...list];
    next[at] = notification;
    const again = notification.sends.length > before.sends.length;
    return { list: next, chime: !notification.ring && again, fresh: false };
}

/** Whether any alert is ringing: a timer or alarm still waiting for ⏹ Stop. */
export function isRinging(list: Notification[]): boolean {
    return list.some((item) => item.ring && shown(item));
}

/** What is said for a notification: its title, then its text. */
export function spokenText(notification: Notification): string {
    const title = notification.title.replace(/^[^\p{L}\p{N}]+/u, '').trim();
    return title && title !== notification.text ? `${title}. ${notification.text}` : notification.text;
}

function apply(notification: Notification): void {
    const { list, chime, fresh } = applyNotification(alerts.list, notification);
    alerts.list = list;
    if (chime) beeper.chime();
    if (fresh && screenSettings.speak) void say(spokenText(notification));
    sounds();
    for (const listener of listeners.notification) listener();
}

/** Beeps while something rings, unless Jarvis is speaking; listens for "stop" while it rings. */
function sounds(): void {
    const ringing = isRinging(alerts.list);
    beeper.ringing(ringing && !speaking);
    if (ringing && screenSettings.listen) void listen();
    else hear.stop();
}

/** Closes an alert on this screen only (a one-off reminder: nothing to acknowledge). */
export function closeAlert(id: number): void {
    alerts.list = alerts.list.filter((item) => item._id !== id);
    sounds();
}

/** ⏹ Stop or ✓ Got it: acknowledged everywhere. The stream then tells every screen. */
export async function acknowledgeAlert(id: number): Promise<void> {
    closeAlert(id);
    await api.notification.acknowledge(id);
}

/** 💤 Snooze: it comes again after `minutes`, or its own snooze length, everywhere. */
export async function snoozeAlert(id: number, minutes?: number): Promise<void> {
    closeAlert(id);
    await api.notification.snooze(id, minutes);
}

/** Closes "while you were away", on every screen. */
export async function clearAway(): Promise<void> {
    alerts.away = [];
    await api.notification.clearAway();
}

/** Lets the browser play sound: called from a click (browsers keep audio off until the page is used). */
export function enableSound(): void {
    beeper.unlock();
    player.unlock();
}

// ------------------------------------------------------------------ reading aloud

const player = new SpeechPlayer();
/** Jarvis is reading a notification aloud: the beeping waits, and what the microphone hears is ignored. */
let speaking = false;
let speech: Promise<void> = Promise.resolve();

/** Reads a text in Jarvis's voice, after what is being read; quietly nothing when there is no voice. */
function say(text: string): Promise<void> {
    speech = speech.then(async () => {
        try {
            // Sound not allowed yet (no click on the page): the pop-up says so; nothing is read.
            if (beeper.state.blocked) return;
            const spoken = await api.voice.speak(text);
            speaking = true;
            sounds();
            const clip = player.play(spoken);
            // Never longer than the clip (and a little): a player the browser holds silent can't hold up the beeping.
            if (clip) await Promise.race([clip.ended, new Promise((resolve) => setTimeout(resolve, (clip.end - player.now()) * 1000 + 1500))]);
        } catch {
            // No speech model, or it failed: the pop-up and the beeping are still there.
        } finally {
            // A moment for the room to go quiet before listening again.
            await new Promise((resolve) => setTimeout(resolve, 400));
            speaking = false;
            sounds();
        }
    });
    return speech;
}

// ------------------------------------------------------------------ stopping it by voice

/** Listens for "stop" and "snooze" while something rings, through the same speech-to-text as dictation. */
class RingListener {
    private dictation: Dictation | null = null;
    private restart: ReturnType<typeof setTimeout> | null = null;

    /** Starts listening, if it isn't. */
    async start(): Promise<void> {
        if (this.dictation || alerts.listening === 'blocked') return;
        const dictation = new Dictation(
            { open: () => api.dictation.open() },
            {
                ready: () => (alerts.listening = 'on'),
                text: (text) => this.heard(text),
                partial: (text) => this.heard(text),
                ended: (error) => {
                    if (this.dictation !== dictation) return;
                    this.dictation = null;
                    if (error) alerts.listening = /micro/i.test(error) ? 'blocked' : 'error';
                    else if (alerts.listening !== 'blocked') alerts.listening = 'off';
                    // Cut off while still ringing (not refused): listen again shortly.
                    if (alerts.listening !== 'blocked' && isRinging(alerts.list) && screenSettings.listen) this.restart = setTimeout(() => void listen(), 2000);
                }
            }
        );
        this.dictation = dictation;
        alerts.listening = 'starting';
        alerts.heard = '';
        await dictation.start();
    }

    /** Stops listening. */
    stop(): void {
        if (this.restart) clearTimeout(this.restart);
        this.restart = null;
        const dictation = this.dictation;
        this.dictation = null;
        dictation?.cancel();
        if (alerts.listening !== 'blocked') alerts.listening = 'off';
        alerts.heard = '';
    }

    /** Words heard: "stop" stops everything ringing; "snooze" snoozes it. Jarvis's own voice is ignored. */
    private heard(text: string): void {
        if (!text.trim()) return;
        alerts.heard = text.trim();
        if (speaking) return;
        const command = ringCommand(text);
        if (!command) return;
        const ringing = alerts.list.filter((item) => item.ring && shown(item));
        this.stop();
        for (const item of ringing) {
            if (command.action === 'stop') void acknowledgeAlert(item._id).catch(() => undefined);
            else void snoozeAlert(item._id, command.minutes ?? undefined).catch(() => undefined);
        }
    }
}

const hear = new RingListener();

/**
 * Listens for "stop" while something rings. Starts on its own when the microphone is already allowed for this site;
 * otherwise the ringing pop-up's "Listen" button calls it (a click, so the browser may ask).
 */
export async function listen(fromClick = false): Promise<void> {
    if (!fromClick && !(await microphoneAllowed())) {
        if (alerts.listening === 'off') alerts.listening = 'blocked';
        return;
    }
    if (fromClick && alerts.listening === 'blocked') alerts.listening = 'off';
    await hear.start();
}

/** Whether the browser lets this site use the microphone without asking. */
async function microphoneAllowed(): Promise<boolean> {
    try {
        const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
        return status.state === 'granted';
    } catch {
        return false;
    }
}

// ------------------------------------------------------------------ this screen's choices

const SETTINGS_KEY = 'jarvis.screen';

function readSettings(): { speak: boolean; listen: boolean } {
    try {
        const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') as { speak?: unknown; listen?: unknown };
        return { speak: saved.speak !== false, listen: saved.listen !== false };
    } catch {
        return { speak: true, listen: true };
    }
}

watch(screenSettings, (value) => {
    try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(value));
    } catch {
        // Private browsing can refuse storage: the choice holds until the page is closed.
    }
    sounds();
});

// ------------------------------------------------------------------ the stream

let abort: AbortController | null = null;
/** How many layouts want the stream (the app, the timer board): it stays open from one to the other. */
let users = 0;

/**
 * Opens the stream and keeps it open (reconnecting, after a growing wait on failures) until every `startAlerts` has had
 * its `stopAlerts`. Counted, so going from one layout to another keeps it open whichever runs first.
 */
export function startAlerts(): void {
    users++;
    if (abort) return;
    const controller = new AbortController();
    abort = controller;
    beeper.listen();
    void (async () => {
        let wait = 1000;
        while (!controller.signal.aborted) {
            try {
                await api.system.events(
                    {
                        // What is still open follows: start from it, so nothing stale stays up.
                        ready: () => {
                            alerts.connected = true;
                            alerts.list = alerts.list.filter((item) => item.repeat === null);
                            wait = 1000;
                        },
                        notification: apply,
                        schedule: () => {
                            for (const listener of listeners.schedule) listener();
                        },
                        script: () => {
                            for (const listener of listeners.script) listener();
                        },
                        todo: () => {
                            for (const listener of listeners.todo) listener();
                        },
                        skill: () => {
                            for (const listener of listeners.skill) listener();
                        },
                        memory: () => {
                            for (const listener of listeners.memory) listener();
                        },
                        person: () => {
                            for (const listener of listeners.person) listener();
                        },
                        device: () => {
                            for (const listener of listeners.device) listener();
                        },
                        lastConversation: (conversation) => {
                            for (const listener of lastConversationListeners) listener(conversation);
                        },
                        reply: (reply) => {
                            for (const listener of replyListeners) listener(reply);
                        },
                        tool: () => {
                            for (const listener of listeners.tool) listener();
                        },
                        vault: () => {
                            for (const listener of listeners.vault) listener();
                        },
                        module: (module, name, data) => {
                            for (const listener of moduleListeners) listener(module, name, data);
                        },
                        workspace: (path) => {
                            for (const listener of workspaceListeners) listener(path);
                        },
                        transcript: (transcript, item) => {
                            for (const listener of transcriptListeners) listener(transcript, item);
                        },
                        away: (notifications) => (alerts.away = notifications),
                        change: (change, collections) => {
                            for (const listener of changeListeners) listener(change, collections);
                        }
                    },
                    controller.signal
                );
            } catch {
                wait = Math.min(wait * 2, 30_000);
            }
            alerts.connected = false;
            if (controller.signal.aborted) break;
            await new Promise((resolve) => setTimeout(resolve, wait));
        }
    })();
}

/** Closes the stream and silences everything: signing out. */
export function stopAlerts(): void {
    users = Math.max(0, users - 1);
    if (users > 0) return;
    abort?.abort();
    abort = null;
    alerts.list = [];
    alerts.away = [];
    alerts.connected = false;
    hear.stop();
    player.stop();
    beeper.ringing(false);
    beeper.unlisten();
}
