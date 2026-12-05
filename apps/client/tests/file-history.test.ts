import { describe, expect, it } from 'vitest';
import { lineDiff } from '../src/pages/assistant/common/file-history.ts';

describe('a file version’s diff', () => {
    it('is the lines added and removed, none for the same text', () => {
        expect(lineDiff('a\nb\nc\n', 'a\nb\nc\n')).toEqual([]);
        expect(lineDiff('a\nb\nc\n', 'a\nB\nc\n')).toEqual([
            { kind: 'same', text: 'a' },
            { kind: 'removed', text: 'b' },
            { kind: 'added', text: 'B' },
            { kind: 'same', text: 'c' }
        ]);
        // A new file: every line added.
        expect(lineDiff('', 'one\ntwo')).toEqual([
            { kind: 'added', text: 'one' },
            { kind: 'added', text: 'two' }
        ]);
    });

    it('folds a long run of unchanged lines, keeping those next to a change', () => {
        const before = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join('\n') + '\n';
        const after = before.replace('line 10\n', 'line ten\n');
        expect(lineDiff(before, after, 2)).toEqual([
            { kind: 'fold', count: 7 },
            { kind: 'same', text: 'line 8' },
            { kind: 'same', text: 'line 9' },
            { kind: 'removed', text: 'line 10' },
            { kind: 'added', text: 'line ten' },
            { kind: 'same', text: 'line 11' },
            { kind: 'same', text: 'line 12' },
            { kind: 'fold', count: 8 }
        ]);
    });
});
