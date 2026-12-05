/**
 * Reading display JSON's tags for the screen (docs/ledger-viewer.md, A record): a `$date` as a local time, a `$bigint`
 * as its number, `$bytes` as its size and first bytes in hex, a `$masked` value as its type, a `$cut` string with how
 * much more there was. Plain functions, tested on their own.
 */
import type { Shown } from '../api/index.ts';
import type { Translate } from './text.ts';

export type Kind = 'null' | 'string' | 'number' | 'boolean' | 'array' | 'object' | 'date' | 'bigint' | 'bytes' | 'map' | 'set' | 'regex' | 'special' | 'undefined' | 'literal' | 'masked' | 'cut';

const TAG_KINDS: Record<string, Kind> = {
    $date: 'date',
    $bigint: 'bigint',
    $bytes: 'bytes',
    $map: 'map',
    $set: 'set',
    $regex: 'regex',
    $number: 'special',
    $undefined: 'undefined',
    $literal: 'literal',
    $masked: 'masked',
    $cut: 'cut'
};

export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The tag of a tagged value: an object whose first key is a tag (the viewer's tags carry a second field). */
export function tagOf(value: unknown): string | null {
    if (!isRecord(value)) return null;
    const keys = Object.keys(value);
    if (!keys.length || !(keys[0] in TAG_KINDS)) return null;
    if (keys.length === 1) return keys[0];
    // `$bytes` with its `size`, `$masked` with its `length` or `size`, `$cut` with `more`.
    const extra = keys.slice(1);
    const allowed: Record<string, string[]> = { $bytes: ['size'], $masked: ['length', 'size'], $cut: ['more'] };
    return extra.every((key) => allowed[keys[0]]?.includes(key)) ? keys[0] : null;
}

export function kindOf(value: Shown): Kind {
    if (value === null || value === undefined) return 'null';
    if (Array.isArray(value)) return 'array';
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return typeof value as Kind;
    const tag = tagOf(value);
    return tag ? TAG_KINDS[tag] : 'object';
}

/** The children of a value that has them: an object's fields, an array's or a set's items, a map's entries, a literal's fields. */
export function childrenOf(value: Shown): { key: string; value: Shown }[] | null {
    const kind = kindOf(value);
    if (kind === 'array') return (value as Shown[]).map((item, index) => ({ key: String(index), value: item }));
    if (kind === 'object') return Object.entries(value as Record<string, Shown>).map(([key, item]) => ({ key, value: item }));
    // A literal is a plain object that looks like a tag: its fields, never read as the tag.
    if (kind === 'literal') return Object.entries((value as { $literal: Record<string, Shown> }).$literal ?? {}).map(([key, item]) => ({ key, value: item }));
    if (kind === 'set') return ((value as { $set: Shown[] }).$set ?? []).map((item, index) => ({ key: String(index), value: item }));
    if (kind === 'map') return ((value as { $map: [Shown, Shown][] }).$map ?? []).map(([key, item]) => ({ key: leafText(key).text, value: item }));
    return null;
}

/** Bytes in base64 as hex, the first `max` of them, two digits each, a space between. */
export function hexOf(base64: string, max: number): string {
    const binary = atob(base64);
    const out: string[] = [];
    for (let k = 0; k < Math.min(binary.length, max); k++) out.push(binary.charCodeAt(k).toString(16).padStart(2, '0'));
    return out.join(' ');
}

/** A size in bytes, for a person: 512 B, 1.5 KB, 2.4 MB. */
export function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let value = bytes / 1024;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit++;
    }
    return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

export function formatNumber(value: number): string {
    return value.toLocaleString('en');
}

/** A time (ISO) in local time, to the second: `2026-12-04 15:12:03`. */
export function formatTime(iso: string | null | undefined): string {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export interface Leaf {
    text: string;
    kind: Kind;
    /** Shown on hover: a date's ISO text. */
    title?: string;
    /** A small badge after it: the tag's name. */
    badge?: string;
}

/** A value with no children, as text (a container gives its size). Masked and cut values need `t`. */
export function leafText(value: Shown, t?: Translate): Leaf {
    const kind = kindOf(value);
    const tagged = value as Record<string, unknown>;
    switch (kind) {
        case 'null':
            return { text: 'null', kind };
        case 'string':
            return { text: JSON.stringify(value), kind };
        case 'number':
        case 'boolean':
            return { text: String(value), kind };
        case 'date': {
            const iso = tagged.$date as string | null;
            return { text: iso ? formatTime(iso) : 'Invalid Date', kind, title: iso ?? undefined, badge: 'date' };
        }
        case 'bigint':
            return { text: String(tagged.$bigint), kind, badge: 'bigint' };
        case 'special':
            return { text: String(tagged.$number), kind, badge: 'number' };
        case 'undefined':
            return { text: 'undefined', kind };
        case 'regex': {
            const [source, flags] = (tagged.$regex as [string, string]) ?? ['', ''];
            return { text: `/${source}/${flags}`, kind, badge: 'regex' };
        }
        case 'bytes': {
            const size = (tagged.size as number | undefined) ?? atob(String(tagged.$bytes)).length;
            const hex = hexOf(String(tagged.$bytes), 64);
            return { text: `${formatBytes(size)}${hex ? `  ${hex}${size > 64 ? ' …' : ''}` : ''}`, kind, badge: 'bytes' };
        }
        case 'masked': {
            const type = String(tagged.$masked);
            const masked = t ? t('json.masked') : 'masked';
            const length = typeof tagged.length === 'number' ? (t ? t('json.maskedLength', { length: tagged.length }) : `${tagged.length} characters`) : '';
            return { text: length ? `${masked} (${length})` : masked, kind, badge: type };
        }
        case 'cut': {
            const more = typeof tagged.more === 'number' ? tagged.more : 0;
            return { text: `${JSON.stringify(tagged.$cut)} ${t ? t('json.more', { count: formatNumber(more) }) : `+ ${formatNumber(more)} more`}`, kind };
        }
        case 'array':
            return { text: `[${(value as unknown[]).length}]`, kind };
        case 'set':
            return { text: `{${((tagged.$set as unknown[]) ?? []).length}}`, kind, badge: 'set' };
        case 'map':
            return { text: `{${((tagged.$map as unknown[]) ?? []).length}}`, kind, badge: 'map' };
        default:
            return { text: `{${Object.keys(kind === 'literal' ? (tagged.$literal as object) : tagged).length}}`, kind };
    }
}

/** Whether a value opens to children on the screen. */
export function isContainer(value: Shown): boolean {
    const kind = kindOf(value);
    return kind === 'array' || kind === 'object' || kind === 'literal' || kind === 'set' || kind === 'map';
}
