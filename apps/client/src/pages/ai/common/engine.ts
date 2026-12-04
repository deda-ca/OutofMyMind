import type { EngineLogView, EngineModelInfo, EngineStatus, EngineView } from '@jarvis/api';
import type { TranslationKey } from '../../../i18n/index.ts';

// The Engines screen's logic (docs/engines.md, Client: AI → Engines), kept out of the page so it can be tested.

/** How often the list refreshes while the screen is open. */
export const LIST_POLL_MS = 2000;
/** How often an open log is read for more. */
export const LOG_POLL_MS = 1000;
/** The most of a log kept on screen, in characters; older lines are dropped. */
export const LOG_KEEP_CHARS = 200_000;

export const STATUS_LABELS: Record<EngineStatus, TranslationKey> = {
    stopped: 'ai.engine.statusStopped',
    starting: 'ai.engine.statusStarting',
    running: 'ai.engine.statusRunning',
    stopping: 'ai.engine.statusStopping',
    failed: 'ai.engine.statusFailed',
    unreachable: 'ai.engine.statusUnreachable'
};

export const STATUS_THEMES: Record<EngineStatus, string> = {
    stopped: 'theme-secondary',
    starting: 'theme-info',
    running: 'theme-success',
    stopping: 'theme-info',
    failed: 'theme-danger',
    unreachable: 'theme-warning'
};

export const MODEL_STATE_LABELS: Record<NonNullable<EngineModelInfo['state']>, TranslationKey> = {
    loaded: 'ai.engine.modelLoaded',
    loading: 'ai.engine.modelLoading',
    unloaded: 'ai.engine.modelUnloaded',
    failed: 'ai.engine.modelFailed'
};

export const TASK_LABELS: Record<NonNullable<EngineModelInfo['task']>, TranslationKey> = {
    chat: 'ai.engine.taskChat',
    stt: 'ai.engine.taskStt',
    tts: 'ai.engine.taskTts'
};

/** A model's state as a dot: filled green when loaded, an empty circle when not. */
export const STATE_ICONS: Record<NonNullable<EngineModelInfo['state']>, string> = {
    loaded: 'fa-solid fa-circle fg-success',
    loading: 'fa-solid fa-circle fg-success fa-fade',
    unloaded: 'fa-regular fa-circle fg-3',
    failed: 'fa-solid fa-circle fg-danger'
};

/** What a model is for, as an icon (the label stays as its title). */
export const TASK_ICONS: Record<NonNullable<EngineModelInfo['task']>, string> = {
    chat: 'fa-solid fa-comment',
    stt: 'fa-solid fa-microphone',
    tts: 'fa-solid fa-volume-high'
};

/** Whether Start applies: Jarvis runs it, it is on, and it isn't up or on its way. */
export function canStart(engine: Pick<EngineView, 'managed' | 'status' | 'enabled'>): boolean {
    return engine.managed && engine.enabled && (engine.status === 'stopped' || engine.status === 'failed');
}

/** Whether Stop applies. */
export function canStop(engine: Pick<EngineView, 'managed' | 'status'>): boolean {
    return engine.managed && (engine.status === 'starting' || engine.status === 'running');
}

/** The log on screen after a read: started over on `reset`, else added to; then cut to its last `keep` characters, at a line. */
export function appendLog(shown: string, read: EngineLogView, keep = LOG_KEEP_CHARS): string {
    const text = read.reset ? read.text : shown + read.text;
    if (text.length <= keep) return text;
    const cut = text.slice(text.length - keep);
    const newline = cut.indexOf('\n');
    return newline < 0 ? cut : cut.slice(newline + 1);
}

export type LogLevel = 'error' | 'warn' | null;

/** The log split into lines, each with its level: llama.cpp's letter after the timestamp (E, W; I is plain). A line without one takes the previous line's level. */
export function logLines(text: string): { text: string; level: LogLevel }[] {
    let level: LogLevel = null;
    return text.split('\n').map((line, i, all) => {
        const letter = /^(?:\[\d+\]\s+)?[\d.]+\s+([A-Z])\s/.exec(line)?.[1];
        if (letter) level = letter === 'E' ? 'error' : letter === 'W' ? 'warn' : null;
        return { text: i < all.length - 1 ? line + '\n' : line, level };
    });
}

/** How long an engine has run, as hours and minutes (days when long), or null when it isn't running. */
export function runningFor(startedAt: string | null, now: number = Date.now()): { days: number; hours: number; minutes: number } | null {
    if (!startedAt) return null;
    const seconds = Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000));
    return { days: Math.floor(seconds / 86_400), hours: Math.floor((seconds % 86_400) / 3600), minutes: Math.floor((seconds % 3600) / 60) };
}
