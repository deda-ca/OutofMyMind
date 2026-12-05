import { diffLines } from 'diff';

// A file's History on Assistant → Workspace (docs/ledger-db.md, The workspace's history): what a version changed, as
// lines added and removed, made when it is shown (nothing about it is stored). `diff` (jsdiff) does the work: a small,
// well-known library with nothing of its own to load.

/** Lines kept around a change, before and after; a longer run of unchanged lines is folded. */
export const DIFF_CONTEXT = 3;

/** One line of a diff: added, removed, the same, or a fold of `count` unchanged lines. */
export type DiffRow = { kind: 'added' | 'removed' | 'same'; text: string } | { kind: 'fold'; count: number };

/**
 * The lines `after` changed from `before`, with `context` unchanged lines around each change and the rest folded. Two
 * texts the same: none.
 */
export function lineDiff(before: string, after: string, context = DIFF_CONTEXT): DiffRow[] {
    const rows: DiffRow[] = [];
    const parts = diffLines(before, after);
    if (parts.every((part) => !part.added && !part.removed)) return [];
    parts.forEach((part, index) => {
        const lines = part.value.replace(/\n$/, '').split('\n');
        if (part.added || part.removed) {
            for (const text of lines) rows.push({ kind: part.added ? 'added' : 'removed', text });
            return;
        }
        // Unchanged: the lines next to a change are kept, the rest folded.
        const head = index > 0 ? context : 0;
        const tail = index < parts.length - 1 ? context : 0;
        if (lines.length <= head + tail + 1) {
            for (const text of lines) rows.push({ kind: 'same', text });
            return;
        }
        for (const text of lines.slice(0, head)) rows.push({ kind: 'same', text });
        rows.push({ kind: 'fold', count: lines.length - head - tail });
        for (const text of lines.slice(lines.length - tail)) rows.push({ kind: 'same', text });
    });
    return rows;
}
