/**
 * The diff of two display-JSON values, field by field (docs/ledger-viewer.md, A record): added, removed, changed, and
 * moved (a value gone from one field and come in another, as a rename leaves it). Objects, arrays, sets, maps and
 * literals are gone into; any other value is compared whole. A masked field is "changed" by the server's word only.
 */
import type { Shown } from '../api/index.ts';
import { childrenOf, isContainer, kindOf } from './typed.ts';

export interface DiffLine {
    /** The field: `due.at`, `tags.2`. */
    path: string;
    kind: 'added' | 'removed' | 'changed' | 'moved';
    before?: Shown;
    after?: Shown;
    /** A moved value's field before. */
    from?: string;
}

export interface Diff {
    lines: DiffLine[];
    /** Fields the same in both (folded on the screen). */
    same: number;
}

function same(a: Shown, b: Shown): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}

/** `before` → `after`; `maskedChanged`: masked fields the server says differ. */
export function diff(before: Shown | undefined, after: Shown | undefined, maskedChanged: string[] = []): Diff {
    const lines: DiffLine[] = [];
    let unchanged = 0;
    const visit = (a: Shown | undefined, b: Shown | undefined, path: string) => {
        if (a === undefined && b === undefined) return;
        if (a === undefined) {
            lines.push({ path, kind: 'added', after: b });
            return;
        }
        if (b === undefined) {
            lines.push({ path, kind: 'removed', before: a });
            return;
        }
        if (path && maskedChanged.includes(path)) {
            lines.push({ path, kind: 'changed', before: a, after: b });
            return;
        }
        if (isContainer(a) && isContainer(b) && kindOf(a) === kindOf(b)) {
            const left = new Map((childrenOf(a) ?? []).map((child) => [child.key, child.value]));
            const right = new Map((childrenOf(b) ?? []).map((child) => [child.key, child.value]));
            for (const key of new Set([...left.keys(), ...right.keys()])) visit(left.get(key), right.get(key), path ? `${path}.${key}` : key);
            return;
        }
        if (same(a, b)) {
            unchanged++;
            return;
        }
        lines.push({ path, kind: 'changed', before: a, after: b });
    };
    visit(before, after, '');
    // A removed field and an added one holding the same value: moved.
    const out: DiffLine[] = [];
    const added = lines.filter((line) => line.kind === 'added');
    const taken = new Set<DiffLine>();
    for (const line of lines) {
        if (line.kind === 'removed' && line.before !== undefined && !isPlainScalarEmpty(line.before)) {
            const match = added.find((item) => !taken.has(item) && same(item.after, line.before));
            if (match) {
                taken.add(match);
                out.push({ path: match.path, kind: 'moved', from: line.path, after: match.after });
                continue;
            }
        }
        if (!taken.has(line)) out.push(line);
    }
    return { lines: out.filter((line) => !taken.has(line)), same: unchanged };
}

/** `null`, `false`, `0` and `""` are too common to say a field moved. */
function isPlainScalarEmpty(value: Shown): boolean {
    return value === null || value === false || value === 0 || value === '';
}
