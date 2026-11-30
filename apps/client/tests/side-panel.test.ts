import { describe, expect, it } from 'vitest';
import { OPEN_KEY, readOpen, writeOpen } from '../src/components/side-panel.ts';

function memory() {
    const data = new Map<string, string>();
    return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) };
}

describe('side panel', () => {
    it('is open until the person closes it, and remembers that', () => {
        const storage = memory();
        expect(readOpen(storage)).toBe(true);
        writeOpen(false, storage);
        expect(storage.getItem(OPEN_KEY)).toBe('false');
        expect(readOpen(storage)).toBe(false);
        writeOpen(true, storage);
        expect(readOpen(storage)).toBe(true);
    });

    it('stays open when storage is blocked', () => {
        const blocked = {
            getItem: (): string => {
                throw new Error('blocked');
            },
            setItem: (): void => {
                throw new Error('blocked');
            }
        };
        expect(readOpen(blocked)).toBe(true);
        expect(() => writeOpen(false, blocked)).not.toThrow();
        expect(readOpen(null)).toBe(true);
    });
});
