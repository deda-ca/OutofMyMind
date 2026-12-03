import type { ScreenContext, ScriptRule, ScriptRun, ScriptRunKind, ScriptRunStatus, ScriptView } from '@jarvis/api';
import { t, type TranslationKey } from '../../../i18n/index.ts';

// What Assistant → Scripts shows (docs/scripts.md, The Scripts screen): a run's state and its line, a script's needs,
// the arguments typed for Run, and the screen for the bubble. No Vue here, so it can be tested on its own.

/** The screen's tabs. */
export type ScriptTab = 'scripts' | 'runs' | 'allowed';

/** Each run state's icon and its name. */
export const STATUS_LOOK: Record<ScriptRunStatus, { icon: string; theme: string; label: TranslationKey }> = {
    queued: { icon: 'fa-solid fa-hourglass-start', theme: 'fg-2', label: 'assistant.script.statusQueued' },
    running: { icon: 'fa-solid fa-circle-notch fa-spin', theme: 'fg-info', label: 'assistant.script.statusRunning' },
    done: { icon: 'fa-solid fa-check', theme: 'fg-success', label: 'assistant.script.statusDone' },
    failed: { icon: 'fa-solid fa-xmark', theme: 'fg-danger', label: 'assistant.script.statusFailed' },
    timeout: { icon: 'fa-solid fa-stopwatch', theme: 'fg-danger', label: 'assistant.script.statusTimeout' },
    output: { icon: 'fa-solid fa-file-circle-xmark', theme: 'fg-danger', label: 'assistant.script.statusOutput' },
    stopped: { icon: 'fa-solid fa-stop', theme: 'fg-warning', label: 'assistant.script.statusStopped' },
    refused: { icon: 'fa-solid fa-ban', theme: 'fg-warning', label: 'assistant.script.statusRefused' }
};

/** Each kind of run, by name. */
export const KIND_LABEL: Record<ScriptRunKind, TranslationKey> = {
    script: 'assistant.script.kindScript',
    oneoff: 'assistant.script.kindOneoff',
    command: 'assistant.script.kindCommand'
};

/** How a run was allowed, in words. */
export const APPROVAL_LABEL: Record<ScriptRun['approval']['how'], TranslationKey> = {
    none: 'assistant.script.approvalNone',
    rules: 'assistant.script.approvalRules',
    once: 'assistant.script.approvalOnce',
    always: 'assistant.script.approvalAlways',
    screen: 'assistant.script.approvalScreen'
};

/** Whether a run is waiting or running: Stop applies. */
export function isGoing(run: ScriptRun): boolean {
    return run.status === 'queued' || run.status === 'running';
}

/** "1.2 s", "48 s", "1 min 48 s"; '' when it hasn't ended. */
export function durationText(ms: number | null): string {
    if (ms === null) return '';
    if (ms < 10_000) return `${(ms / 1000).toFixed(1)} s`;
    const seconds = Math.round(ms / 1000);
    if (seconds < 60) return `${seconds} s`;
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    if (hours) return `${hours} h${minutes ? ` ${minutes} min` : ''}`;
    return `${minutes} min${seconds % 60 ? ` ${seconds % 60} s` : ''}`;
}

/** What ran, in a line: the script and its arguments, a command's line, or a one-off's first line. */
export function runLine(run: ScriptRun, max = 120): string {
    let text: string;
    if (run.kind === 'script') text = [run.script, ...run.args].join(' ');
    else if (run.kind === 'command') text = run.code ?? '';
    else text = (run.code ?? '').split('\n').find((line) => line.trim() && !line.trim().startsWith('//')) ?? '';
    text = text.replace(/\s+/g, ' ').trim();
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Who started a run: you on this screen, a conversation, or a schedule. */
export function byText(run: ScriptRun): string {
    if (run.by.kind === 'screen') return t('assistant.script.byScreen');
    if (run.by.kind === 'schedule') return t('assistant.script.bySchedule', { id: run.by.id ?? '' });
    return t('assistant.script.byConversation');
}

/** How many files a run created, changed and deleted. */
export function changeCount(run: ScriptRun): number {
    return run.changes.created.length + run.changes.changed.length + run.changes.deleted.length + run.changes.inPlace.length;
}

/** Whether Undo can still bring the folders back as they were before the run. */
export function canUndo(run: ScriptRun): boolean {
    return run.undo.kept && !run.undo.undoneAt && !isGoing(run) && changeCount(run) > 0;
}

/** The runs of one kind (null: every run), as the list gives them (newest first). */
export function filterRuns(runs: ScriptRun[], kind: ScriptRunKind | null): ScriptRun[] {
    return kind ? runs.filter((run) => run.kind === kind) : runs;
}

/** A script's needs, each with whether it is allowed: "ffmpeg ✓", "network ✗", for its line on the screen. */
export function needsList(script: ScriptView): { key: string; text: string; allowed: boolean; icon: string }[] {
    const items = script.needs.programs.map((program) => ({ key: `p:${program}`, text: program, allowed: !script.missing.programs.includes(program), icon: 'fa-solid fa-gear' }));
    if (script.needs.network) items.push({ key: 'network', text: t('assistant.script.network'), allowed: !script.missing.network, icon: 'fa-solid fa-globe' });
    return items;
}

/** "30 min · 256 MB": a script's time and memory limits. */
export function limitsText(script: ScriptView): string {
    return `${durationText(script.needs.timeoutMs)} · ${script.needs.memoryMb} MB`;
}

/** Whether Run needs your OK first: a program or the network without a rule (the dialog, with Always ticked). */
export function needsOk(script: ScriptView): boolean {
    return script.missing.programs.length > 0 || script.missing.network;
}

/**
 * The arguments typed in Run's boxes, as the run takes them: trimmed, the empty optional ones at the end dropped. The
 * first argument that is needed and empty, by name, when one is.
 */
export function runArgs(script: ScriptView, values: Record<string, string>): { args: string[]; missing: string | null } {
    const args = script.args.map((arg) => (values[arg.name] ?? '').trim());
    const missing = script.args.find((arg, index) => !arg.optional && !args[index]);
    if (missing) return { args: [], missing: missing.name };
    while (args.length && !args.at(-1)) args.pop();
    return { args, missing: null };
}

/** A rule in a line: "ffmpeg", "curl, with the network", "site-check's network". */
export function ruleText(rule: ScriptRule): string {
    if (rule.kind === 'script') return t('assistant.script.ruleScript', { name: rule.name });
    return rule.network ? t('assistant.script.ruleProgramNetwork', { name: rule.name }) : rule.name;
}

/** Where a rule was given: on this screen, or in a conversation. */
export function ruleWhere(rule: ScriptRule): string {
    return rule.by.kind === 'screen' ? t('assistant.script.byScreen') : t('assistant.script.byConversation');
}

/** The screen, for the bubble (docs/bubble.md): the tab, the scripts or runs on it, what is selected. */
export function scriptScreen(tab: ScriptTab, scripts: ScriptView[], runs: ScriptRun[], selected: ScriptView | null, run: ScriptRun | null): ScreenContext {
    const lines: string[] = [];
    if (tab === 'scripts') {
        if (selected) lines.push(`Selected script: ${selected.name} (${selected.path}; the Scripts tools take its name).`, selected.description, '');
        lines.push(`Scripts: ${scripts.length}.`);
        for (const script of scripts) {
            const last = script.running ? 'running now' : script.last ? `last run ${script.last.status}` : 'never run';
            lines.push(`- ${script.name}: ${script.description.split('\n')[0] ?? ''} (${last})`);
        }
    } else if (tab === 'runs') {
        if (run) lines.push(`Selected run: ${run._id}, ${run.kind} "${runLine(run, 200)}", ${run.status}.`, '');
        lines.push(`Runs, newest first:`);
        for (const item of runs.slice(0, 30)) lines.push(`- run ${item._id}: ${item.kind} "${runLine(item, 80)}", ${item.status}`);
    } else {
        lines.push('The allowed folders and the rules you gave with Always. Only you add or remove them, here.');
    }
    const title = [t('menu.item.script'), t(TAB_LABEL[tab]), ...(tab === 'scripts' && selected ? [selected.name] : []), ...(tab === 'runs' && run ? [String(run._id)] : [])].join(' › ');
    // A script is named by its name in the view (the tools take its name; a selection needs an id); a run by its id.
    const picked = tab === 'runs' && run ? [{ kind: 'run', _id: run._id, label: runLine(run, 80) }] : [];
    return { app: 'script', title, ...(picked.length ? { selected: picked } : {}), view: lines.join('\n').slice(0, 2000) };
}

/** Each tab's name. */
export const TAB_LABEL: Record<ScriptTab, TranslationKey> = {
    scripts: 'assistant.script.tabScripts',
    runs: 'assistant.script.tabRuns',
    allowed: 'assistant.script.tabAllowed'
};
