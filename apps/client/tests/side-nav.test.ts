import { describe, expect, it } from 'vitest';
import { SECTIONS } from '../src/pages/sections.ts';
import { groupBadge, readCollapsed, shownItems, toggleCollapsed, writeCollapsed } from '../src/components/side-nav.ts';
import { has } from '../src/i18n/index.ts';

function memory() {
    const data = new Map<string, string>();
    return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) };
}

describe('side nav', () => {
    it('toggles a collapsed group', () => {
        expect(toggleCollapsed([], 'a')).toEqual(['a']);
        expect(toggleCollapsed(['a', 'b'], 'a')).toEqual(['b']);
    });

    it('remembers the collapsed groups per menu', () => {
        const storage = memory();
        writeCollapsed('one', ['a'], storage);
        expect(readCollapsed('one', storage)).toEqual(['a']);
        expect(readCollapsed('two', storage)).toEqual([]);
    });

    it('shows only the open page when a group is collapsed', () => {
        const section = SECTIONS[0]!;
        expect(shownItems(section, false, null)).toHaveLength(section.items.length);
        expect(shownItems(section, true, section.items[1]!.name).map((item) => item.name)).toEqual([section.items[1]!.name]);
        expect(groupBadge(section)).toBe(0);
    });
});

describe('sections', () => {
    it('has unique route names and translated labels', () => {
        const items = SECTIONS.flatMap((section) => section.items);
        expect(new Set(items.map((item) => item.name)).size).toBe(items.length);
        for (const section of SECTIONS) expect(has(section.header)).toBe(true);
        for (const item of items) {
            expect(has(item.label)).toBe(true);
            expect(has(item.description)).toBe(true);
        }
    });
});

describe('section paths', () => {
    it('builds each route from its area and domain', () => {
        for (const section of SECTIONS) {
            for (const item of section.items) {
                expect(item.name).toBe(`${section.area}-${item.domain}`);
                expect(item.path).toBe(`/${section.area}/${item.domain}`);
            }
        }
        expect(SECTIONS.flatMap((section) => section.items.map((item) => item.path))).toContain('/assistant/conversation');
    });
});
