import { formatDate, formatNumber, textOf, toDate, type EvalContext } from './functions.ts';

// Jarvis's own components' arithmetic and words (docs/a2ui.md, Jarvis's catalog): how a Table's or a Stat's value is
// written, how rows are grouped by day, week or month, and a group's totals; and a Chart's series and its Mermaid source.

/** How a value is written. */
export type ValueFormat = 'text' | 'number' | 'date' | 'time' | 'datetime' | 'minutes';

type Where = Pick<EvalContext, 'locale' | 'timeZone'>;

/** A value written as `format` says; nothing is empty. */
export function formatValue(value: unknown, format: ValueFormat | undefined, where: Where): string {
    if (value === undefined || value === null || value === '') return '';
    switch (format) {
        case 'number':
            return typeof value === 'number' ? formatNumber(value, where) : textOf(value);
        case 'minutes': {
            const minutes = Number(value);
            if (!Number.isFinite(minutes)) return textOf(value);
            const hours = Math.floor(minutes / 60);
            const rest = Math.round(minutes % 60);
            return hours ? `${hours}h ${String(rest).padStart(2, '0')}m` : `${rest}m`;
        }
        case 'date':
            return toDate(value) ? formatDate(value, 'EEE d MMM yyyy', where) : textOf(value);
        case 'time':
            return toDate(value) ? formatDate(value, 'HH:mm', where) : textOf(value);
        case 'datetime':
            return toDate(value) ? formatDate(value, 'EEE d MMM, HH:mm', where) : textOf(value);
        default:
            return Array.isArray(value) ? value.map((item) => textOf(item)).join(', ') : textOf(value);
    }
}

/** How rows are grouped: by a date's day, week (from Monday) or month, or by the value. */
export type GroupBy = 'day' | 'week' | 'month' | 'value';

/** The group a value falls in: a key that sorts (`2026-12-04`, `2026-W1201`, `2026-12`), and its words. */
export function groupOf(value: unknown, by: GroupBy, where: Where): { key: string; label: string } {
    if (by === 'value') {
        const text = formatValue(value, 'text', where);
        return { key: text, label: text };
    }
    const date = toDate(value);
    if (!date) return { key: '', label: '' };
    const day = formatDate(date, 'yyyy-MM-dd', where);
    if (by === 'day') return { key: day, label: formatDate(date, 'EEE d MMM', where) };
    if (by === 'month') return { key: day.slice(0, 7), label: formatDate(date, 'MMMM yyyy', where) };
    // The week's Monday, in the reader's time zone.
    const [year, month, dom] = day.split('-').map(Number);
    const noon = new Date(Date.UTC(year!, month! - 1, dom!, 12));
    const back = (noon.getUTCDay() + 6) % 7;
    const monday = new Date(noon.getTime() - back * 86_400_000);
    return { key: `W${monday.toISOString().slice(0, 10)}`, label: `Week of ${formatDate(monday, 'd MMM', { ...where, timeZone: 'UTC' })}` };
}

/** A total of some values: the numbers among them added, averaged, the least, the most, or how many there are. */
export function total(values: readonly unknown[], kind: 'sum' | 'avg' | 'min' | 'max' | 'count' | 'last'): number | null {
    if (kind === 'count') return values.filter((value) => value !== undefined && value !== null && value !== '').length;
    const numbers = values.map((value) => (typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN)).filter(Number.isFinite);
    if (numbers.length === 0) return null;
    switch (kind) {
        case 'sum':
            return numbers.reduce((sum, n) => sum + n, 0);
        case 'avg':
            return numbers.reduce((sum, n) => sum + n, 0) / numbers.length;
        case 'min':
            return Math.min(...numbers);
        case 'max':
            return Math.max(...numbers);
        case 'last':
            return numbers.at(-1)!;
    }
}

/** A Table's rows grouped: each group's key, words and rows (with their place in the list, for their actions), in order. */
export function groupRows(
    rows: readonly Record<string, unknown>[],
    groupBy: { field: string; by?: GroupBy; order?: 'asc' | 'desc' } | undefined,
    where: Where
): { key: string; label: string; rows: { row: Record<string, unknown>; index: number }[] }[] {
    const indexed = rows.map((row, index) => ({ row, index }));
    if (!groupBy) return [{ key: '', label: '', rows: indexed }];
    const groups = new Map<string, { key: string; label: string; rows: { row: Record<string, unknown>; index: number }[] }>();
    for (const entry of indexed) {
        const { key, label } = groupOf(entry.row?.[groupBy.field], groupBy.by ?? 'value', where);
        const group = groups.get(key) ?? { key, label, rows: [] };
        group.rows.push(entry);
        groups.set(key, group);
    }
    const order = groupBy.order ?? 'desc';
    return [...groups.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0) * (order === 'desc' ? -1 : 1));
}

/** A Chart's series: one x label per point, and each y field's values, grouped as asked. */
export interface ChartSeries {
    labels: string[];
    series: { name: string; values: number[] }[];
}

/** The points of a chart from its rows: sorted by x, grouped by day, week or month when asked. */
export function chartSeries(
    rows: readonly Record<string, unknown>[],
    chart: { kind: 'line' | 'bar' | 'pie'; x: string; y: string | string[]; groupBy?: { by: 'day' | 'week' | 'month'; value?: 'sum' | 'avg' | 'last' } },
    where: Where
): ChartSeries {
    const fields = [chart.y].flat();
    const isDate = rows.some((row) => typeof row?.[chart.x] === 'string' && toDate(row[chart.x]) !== null && /\d{4}-\d{2}-\d{2}/.test(String(row[chart.x])));
    if (chart.groupBy) {
        const groups = groupRows(rows, { field: chart.x, by: chart.groupBy.by, order: 'asc' }, where);
        return {
            labels: groups.map((group) => group.label),
            series: fields.map((field) => ({
                name: field,
                values: groups.map(
                    (group) =>
                        total(
                            group.rows.map((entry) => entry.row[field]),
                            chart.groupBy!.value ?? 'sum'
                        ) ?? 0
                )
            }))
        };
    }
    if (chart.kind === 'pie') {
        // A slice per value of x, added up.
        const slices = new Map<string, number>();
        for (const row of rows) {
            const label = formatValue(row?.[chart.x], 'text', where) || '—';
            slices.set(label, (slices.get(label) ?? 0) + (total([row?.[fields[0]!]], 'sum') ?? 0));
        }
        return { labels: [...slices.keys()], series: [{ name: fields[0]!, values: [...slices.values()] }] };
    }
    const sorted = [...rows].sort((a, b) => {
        const left = isDate ? (toDate(a?.[chart.x])?.getTime() ?? 0) : Number(a?.[chart.x]);
        const right = isDate ? (toDate(b?.[chart.x])?.getTime() ?? 0) : Number(b?.[chart.x]);
        return Number.isFinite(left) && Number.isFinite(right) ? left - right : 0;
    });
    return {
        labels: sorted.map((row) => (isDate ? formatDate(row[chart.x], 'd MMM', where) : formatValue(row?.[chart.x], 'text', where))),
        series: fields.map((field) => ({ name: field, values: sorted.map((row) => total([row?.[field]], 'sum') ?? 0) }))
    };
}

/** A label inside Mermaid's quotes: no quotes, no line breaks, no markup, cut short. */
function label(text: string): string {
    const clean = text
        .replace(/["`\\]/g, "'")
        .replace(/[<>{}[\]#;]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return clean.length > 40 ? `${clean.slice(0, 39)}…` : clean || '—';
}

/** A number for Mermaid: plain digits, rounded. */
function number(value: number): string {
    return Number.isFinite(value) ? String(Math.round(value * 100) / 100) : '0';
}

/**
 * A chart's Mermaid source (docs/a2ui.md, Chart: drawn by Mermaid): `xychart-beta` with an x-axis and a `line` or `bar`
 * per series, or `pie` with a slice per label. Only numbers and escaped labels: the agent can't put anything else in it.
 */
export function chartSource(chart: { kind: 'line' | 'bar' | 'pie'; label?: string; unit?: string }, data: ChartSeries): string {
    if (chart.kind === 'pie') {
        const values = data.series[0]?.values ?? [];
        const lines = [`pie${chart.label ? ` title ${label(chart.label)}` : ''}`];
        data.labels.forEach((name, i) => lines.push(`    "${label(name)}" : ${number(Math.max(0, values[i] ?? 0))}`));
        return lines.join('\n');
    }
    const lines = ['xychart-beta'];
    if (chart.label) lines.push(`    title "${label(chart.label)}"`);
    lines.push(`    x-axis [${data.labels.map((name) => `"${label(name)}"`).join(', ')}]`);
    if (chart.unit) lines.push(`    y-axis "${label(chart.unit)}"`);
    for (const series of data.series) lines.push(`    ${chart.kind} [${series.values.map(number).join(', ')}]`);
    return lines.join('\n');
}
