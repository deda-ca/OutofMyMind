// A settings change in words (docs/setup-by-talking.md, What asks, and what you read): built by the code from the change
// itself, never from the model's words, for the ask ("Change Hands-free: pause 700ms → 1s") and the answer ("Changed …").
// Pure: the settings model works out what changes, this only says it.

/** One setting to set, by its path (`listen.pause`, `plugins.weather.home`); `null` puts it back to its default. */
export interface SettingChange {
    path: string;
    value: unknown;
}

/** One setting as a change makes it: as written before and after (`undefined`: not written, so its default). */
export interface SettingDiff {
    path: string;
    /** The part's name, for a person: "Hands-free", "Weather". */
    part: string;
    /** The setting within its part, as written: `pause`, `autoSleep.after`. */
    field: string;
    before: unknown;
    after: unknown;
    /** Its default, as written, when it has one. */
    default?: unknown;
}

/** A plugin turned on or off by a change, with what it does (its description). */
export interface PluginSwitch {
    id: string;
    name: string;
    on: boolean;
    description: string;
}

/** How long one value may be in words. */
const VALUE_MAX = 60;
/** How long a plugin's "what it does" may be. */
const CLAUSE_MAX = 90;

/** A value as written, for a person: a string as it is, anything else as JSON; cut when long. */
export function valueText(value: unknown): string {
    let text: string;
    if (value === undefined) text = 'unset';
    else if (typeof value === 'string') text = value === '' ? '(empty)' : value;
    else text = JSON.stringify(value) ?? String(value);
    return text.length > VALUE_MAX ? `${text.slice(0, VALUE_MAX - 1)}…` : text;
}

/** A setting's key in words: `followUp` → `follow up`, `autoSleep.after` → `auto sleep after`. */
export function fieldWords(field: string): string {
    return field
        .split('.')
        .map((part) => part.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase())
        .join(' ');
}

/** What a setting is, before or after: as written, or its default when it isn't. */
function shown(value: unknown, fallback: unknown): string {
    if (value !== undefined) return valueText(value);
    return fallback === undefined ? 'default' : valueText(fallback);
}

/** The first clause of a description, for "what it reaches": up to a colon, a bracket, a comma or a full stop. */
export function firstClause(description: string): string {
    const cut = description.split(/[:(,.;]| — /)[0]!.trim();
    const clause = cut.length > CLAUSE_MAX ? `${cut.slice(0, CLAUSE_MAX - 1)}…` : cut;
    // "Your email accounts" → "your email accounts", but not "Jarvis’s own" or "DuckDuckGo": a plain word only.
    const word = clause.split(/\s/)[0]!;
    return /^[A-Z][a-z]+$/.test(word) && word !== 'Jarvis' ? clause[0]!.toLowerCase() + clause.slice(1) : clause;
}

/** Names as a person lists them: "Mail", "Mail and Calendar", "Mail, Calendar and Contacts". */
export function listWords(names: readonly string[]): string {
    if (names.length <= 1) return names[0] ?? '';
    return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/**
 * A change in words, a line per part: `ask` for the question ("Change Hands-free: pause 700ms → 1s; follow up 30s →
 * 1min", "Turn on Mail and Calendar (…)"), `done` for the answer ("Changed …", "Turned on …"). A setting set to what it
 * already is is left out; nothing left: empty.
 */
export function diffLines(diffs: readonly SettingDiff[], switches: readonly PluginSwitch[], mood: 'ask' | 'done'): string[] {
    const lines: string[] = [];
    const parts = new Map<string, string[]>();
    for (const diff of diffs) {
        if (JSON.stringify(diff.before) === JSON.stringify(diff.after)) continue;
        const words = diff.field ? `${fieldWords(diff.field)} ` : '';
        const list = parts.get(diff.part) ?? [];
        list.push(`${words}${shown(diff.before, diff.default)} → ${shown(diff.after, diff.default)}`);
        parts.set(diff.part, list);
    }
    for (const [part, changes] of parts) lines.push(`${mood === 'ask' ? 'Change' : 'Changed'} ${part}: ${changes.join('; ')}`);
    for (const on of [true, false]) {
        const group = switches.filter((item) => item.on === on);
        if (!group.length) continue;
        const verb = on ? (mood === 'ask' ? 'Turn on' : 'Turned on') : mood === 'ask' ? 'Turn off' : 'Turned off';
        const line = `${verb} ${listWords(group.map((item) => item.name))}`;
        if (mood === 'done') {
            lines.push(line);
            continue;
        }
        // What it reaches, or what stops, from its description: the owner reads what they allow.
        const what = group.map((item) => (group.length > 1 ? `${item.name}: ${firstClause(item.description)}` : firstClause(item.description))).join('; ');
        lines.push(`${line} (${on ? '' : 'stops: '}${what})`);
    }
    return lines;
}
