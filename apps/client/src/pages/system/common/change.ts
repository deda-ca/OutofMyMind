import { ApiError, type ChangeApp, type ChangeBy, type ChangeRecordView, type ChangeSummary } from '@jarvis/api';
import { t, type TranslationKey } from '../../../i18n/index.ts';

// Undo and System → History, in words (docs/undo.md, What a change is called): a change as the screens say it, from the
// line the server gives (its first record, the verb, the fields, how many more), and the parts of the History screen
// that aren't the page: days, times, a record's fields before and after, and a refused undo's later change.

/** A title is cut to this many characters in a line. */
const TITLE_MAX = 60;
/** A value is cut to this many characters in the detail. */
const VALUE_MAX = 300;
/** Fields that change with any other and say nothing: left out of a record added or deleted. */
const QUIET_FIELDS = new Set(['_id', 'createdAt', 'updatedAt', 'history']);

/** Each app's label on the filter, and its screen (a record's link). */
export const CHANGE_APP_SCREENS: Record<ChangeApp, { label: TranslationKey; route: string }> = {
    todo: { label: 'menu.item.todo', route: 'assistant-todo' },
    schedule: { label: 'menu.item.schedule', route: 'assistant-schedule' },
    script: { label: 'menu.item.script', route: 'assistant-script' },
    conversation: { label: 'menu.item.conversation', route: 'assistant-conversation' },
    transcript: { label: 'menu.item.transcript', route: 'assistant-transcript' },
    reading: { label: 'menu.item.reading', route: 'assistant-reading' },
    memory: { label: 'menu.item.memory', route: 'ai-memory' },
    person: { label: 'menu.item.person', route: 'ai-person' },
    agent: { label: 'menu.item.agent', route: 'ai-agent' },
    tool: { label: 'menu.item.tool', route: 'ai-tool' },
    skill: { label: 'menu.item.skill', route: 'ai-skill' },
    engine: { label: 'menu.item.engine', route: 'ai-engine' },
    settings: { label: 'menu.item.config', route: 'system-config' },
    // Records has no screen yet (docs/records.md, step 8): its records are seen in Database.
    record: { label: 'undo.app.record', route: 'system-database' },
    // Views has no screen yet (docs/a2ui.md, step 7): a view is seen in Database.
    view: { label: 'undo.app.view', route: 'system-database' },
    workspace: { label: 'menu.item.workspace', route: 'assistant-workspace' }
};

function cut(text: string, max: number): string {
    const flat = text.replace(/\s+/g, ' ').trim();
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** What a change did, as a sentence starting with a capital: "Ticked the to-do “Buy milk”", "Undid: deleted the to-do list “Groceries” and 12 to-dos". */
export function changeText(change: Pick<ChangeSummary, 'line' | 'records'> & Partial<Pick<ChangeSummary, 'via' | 'outside' | 'trashed'>>): string {
    const line = change.line;
    let text: string;
    if (line.verb === 'purged') {
        text = t('undo.line.purged', { count: change.records, nouns: nounText(line, change.records) });
    } else {
        const verb = t(`undo.verb.${line.verb}` as TranslationKey);
        const noun = nounText(line, 1);
        const title = cut(line.title, TITLE_MAX);
        text = title ? t('undo.line.named', { verb, noun, title }) : t('undo.line.unnamed', { verb, noun });
        if (line.verb === 'changed' && line.fields.length) text = t('undo.line.fields', { line: text, fields: line.fields.join(', ') });
        if (line.to) text = t('undo.line.to', { line: text, to: cut(line.to, TITLE_MAX) });
        if (line.more.length) text = t('undo.line.more', { line: text, more: line.more.map((item) => t('undo.line.count', { count: item.count, nouns: nounText(item, item.count) })).join(', ') });
    }
    // A view's button made it: "added the meal “Apple” (Meals)" (docs/a2ui.md, Its buttons).
    if (change.via?.name) text = t('undo.line.via', { line: text, view: change.via.name });
    if (change.outside) text = t('undo.line.outside', { line: text });
    if (change.trashed) text = t('undo.line.trashed', { line: text });
    if (line.undo) text = t(line.undo === 'undid' ? 'undo.line.undid' : 'undo.line.redid', { line: text });
    return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A noun's words, one or many: a `user.*` collection's own (the owner's words, shown as they are), else the catalog's. */
function nounText(item: { noun: ChangeSummary['line']['noun']; nounText?: [string, string] }, count: number): string {
    if (item.nounText) return item.nounText[count === 1 ? 0 : 1];
    return t(`undo.${count === 1 ? 'noun' : 'nouns'}.${item.noun}` as TranslationKey);
}

/** Who made a change: You, Jarvis, Server. */
export function whoText(by: ChangeBy): string {
    return t(`undo.by.${by}` as TranslationKey);
}

/** Undoing an undo is Redo; anything else, Undo. */
export function undoKind(change: Pick<ChangeSummary, 'line'>): 'undo' | 'redo' {
    return change.line.undo === 'undid' ? 'redo' : 'undo';
}

/** A local day, `YYYY-MM-DD`. */
export function dayOf(at: string | Date): string {
    const date = new Date(at);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** A change's time of day: 15:12. */
export function timeText(at: string): string {
    return new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

/** A day's heading: Today, Yesterday, or the date. */
export function dayText(day: string, now = new Date()): string {
    if (day === dayOf(now)) return t('system.change.today');
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (day === dayOf(yesterday)) return t('system.change.yesterday');
    const [year, month, date] = day.split('-').map(Number);
    return new Date(year!, month! - 1, date!).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

/** Changes, newest first, grouped by their local day. */
export function changeDays<T extends Pick<ChangeSummary, 'at'>>(changes: T[]): { day: string; changes: T[] }[] {
    const days: { day: string; changes: T[] }[] = [];
    for (const change of changes) {
        const day = dayOf(change.at);
        const last = days.at(-1);
        if (last?.day === day) last.changes.push(change);
        else days.push({ day, changes: [change] });
    }
    return days;
}

/** A local day (`YYYY-MM-DD`) as the times the list is asked between. */
export function dayRange(day: string): { since: string; until: string } {
    const [year, month, date] = day.split('-').map(Number);
    const start = new Date(year!, month! - 1, date!);
    const end = new Date(year!, month! - 1, date! + 1);
    return { since: start.toISOString(), until: new Date(end.getTime() - 1).toISOString() };
}

/** A field's value in the detail: text as it is, anything else as JSON, cut; none for a missing one. */
export function valueText(value: unknown): string {
    if (value === undefined || value === null) return t('system.change.none');
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    return text.length > VALUE_MAX ? `${text.slice(0, VALUE_MAX - 1)}…` : text;
}

/** A record's fields before and after the change: those it changed, or every field of one added or deleted. */
export function fieldRows(item: Pick<ChangeRecordView, 'fields' | 'before' | 'after'>): { field: string; before: unknown; after: unknown }[] {
    const before = (item.before ?? {}) as Record<string, unknown>;
    const after = (item.after ?? {}) as Record<string, unknown>;
    const fields = item.fields.length ? item.fields : Object.keys(item.after ?? item.before ?? {}).filter((field) => !QUIET_FIELDS.has(field));
    return fields.map((field) => ({ field, before: before[field], after: after[field] }));
}

/** A refused undo's later change (`409 api.change.changedSince`), which Undo both undoes first; null for any other error. */
export function laterOf(error: unknown): ChangeSummary | null {
    if (!(error instanceof ApiError) || error.key !== 'api.change.changedSince') return null;
    const later = (error.data as { later?: ChangeSummary } | undefined)?.later;
    return later ?? null;
}

/** What an undo came to: the error ('' when it was done), and the later change Undo both may undo first (one by you or Jarvis). */
export interface UndoOutcome {
    error: string;
    later: ChangeSummary | null;
}

/** Undoes a change (Redo: an undo), with `later` undone first for Undo both. Never throws: a refusal is its words. */
export async function undoChange(undo: (id: number) => Promise<unknown>, id: number, later: ChangeSummary | null = null, describe: (error: unknown) => string): Promise<UndoOutcome> {
    try {
        if (later) await undo(later.id);
        await undo(id);
        return { error: '', later: null };
    } catch (error) {
        const found = laterOf(error);
        return { error: describe(error), later: found?.undoable ? found : null };
    }
}
