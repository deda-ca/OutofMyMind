import { WEB_LABEL, wrapWeb } from '@jarvis/plugin';

// What the model reads of a page (docs/browser.md, The tools): Playwright's AI snapshot (its elements, with refs to act
// on) or its text, in parts that fit a result, wrapped as web text.

/** Characters of a page per result: a result is cut at 8,000 (`TOOL_RESULT_MAX`). */
export const PART_CHARS = 6000;

/** An element as the snapshot names it: `button "Place order"`. */
export interface Element {
    role: string;
    name: string;
}

/** The element a ref names in a snapshot (`- button "Place order" [ref=e9]`), or null when the snapshot has no such ref. */
export function elementOf(snapshot: string, ref: string): Element | null {
    const escaped = ref.replace(/[^a-z0-9]/gi, '');
    const line = snapshot.split('\n').find((item) => item.includes(`[ref=${escaped}]`));
    if (!line) return null;
    const match = /^\s*-\s*([a-z]+)(?:\s+"((?:[^"\\]|\\.)*)")?/i.exec(line);
    if (!match) return null;
    return { role: match[1]!, name: (match[2] ?? '').replace(/\\"/g, '"') };
}

/** An element as a person reads it: `button “Place order”`. */
export function describeElement(element: Element | null, ref: string): string {
    if (!element) return ref;
    return element.name ? `${element.role} “${element.name}”` : element.role;
}

/**
 * The lines with `find` in them (any case), each with the lines it sits under (its parents, by indent), so a match keeps
 * its context and its ref. Up to `max` matches.
 */
export function findLines(text: string, find: string, max = 60): { text: string; matches: number } {
    const lines = text.split('\n');
    const needle = find.toLowerCase();
    const keep = new Set<number>();
    let matches = 0;
    for (let index = 0; index < lines.length && matches < max; index++) {
        if (!lines[index]!.toLowerCase().includes(needle)) continue;
        matches++;
        keep.add(index);
        // Its parents: each earlier line less indented than the last kept.
        let indent = indentOf(lines[index]!);
        for (let up = index - 1; up >= 0 && indent > 0; up--) {
            const level = indentOf(lines[up]!);
            if (level < indent) {
                keep.add(up);
                indent = level;
            }
        }
    }
    return {
        text: [...keep]
            .sort((a, b) => a - b)
            .map((index) => lines[index])
            .join('\n'),
        matches
    };
}

function indentOf(line: string): number {
    return line.length - line.trimStart().length;
}

/** Where a part from `start` ends: at most `size` characters later, at a line break when there is one near. */
export function partEnd(text: string, start: number, size = PART_CHARS): number {
    let end = Math.min(text.length, start + size);
    if (end < text.length) {
        const breakAt = text.lastIndexOf('\n', end);
        if (breakAt > start + size / 2) end = breakAt;
    }
    return end;
}

/** A page as the model reads it. */
export interface PageView {
    title: string;
    url: string;
    /** Its elements (the snapshot) or its text, all of it: a part is taken from `start`. */
    body: string;
    kind: 'elements' | 'text';
    /** What `find` kept, when it was given. */
    find?: { query: string; matches: number };
    /** A line before the page: what the tool did ("Clicked button “Search”."). */
    did?: string;
    /** Dialogs dismissed since the last result. */
    dialogs?: string[];
}

/** A part of the page, from `start`, wrapped as web text, with how to get the next. */
export function describe(view: PageView, start = 0): string {
    const total = view.body.length;
    const inside = [`Page: ${view.title || '(no title)'}`, `Address: ${view.url}`];
    for (const dialog of view.dialogs ?? []) inside.push(`Dismissed a dialog (${dialog})`);
    if (view.find) inside.push(view.find.matches ? `Lines with “${view.find.query}”: ${view.find.matches}` : `Nothing on the page has “${view.find.query}”.`);
    inside.push('');
    let next = '';
    if (total === 0) inside.push(view.find ? '' : view.kind === 'elements' ? '(The page has no elements.)' : '(The page has no text.)');
    else if (start >= total) inside.push(`(That is past the end: it has ${total.toLocaleString('en')} characters.)`);
    else {
        const end = partEnd(view.body, start);
        inside.push(view.body.slice(start, end).trimEnd());
        if (end < total)
            next = `[Characters ${start.toLocaleString('en')}–${end.toLocaleString('en')} of ${total.toLocaleString('en')}. The next: browser__read with as=${view.kind} and start=${end}, or find to look for something.]`;
        else if (start > 0) next = '[The end of the page.]';
    }
    return [...(view.did ? [view.did] : []), WEB_LABEL, wrapWeb(inside.join('\n').trimEnd(), view.url), ...(next ? [next] : [])].join('\n');
}
