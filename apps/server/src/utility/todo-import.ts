// Bringing a v1 to-do file over (docs/todos.md, Bringing v1's lists over). v1 kept each list as Markdown that the
// model wrote by its To-do skill:
//
//   # To-do
//   ## Home
//   - [ ] Call Orkin (877-819-5061) · added 2026-11-09 16:00 · [P1] · due 2026-11-20
//     - [ ] A sub-task · added 2026-11-09 16:00
//     - a line of notes
//   - [x] Cut down tree · added 2026-11-09 16:00 · done 2026-11-09 16:29
//
// Read as it was written, with what drifted: `DUE:2026-11-30` in the text, `[P1]` anywhere in the line.

/** P1 this week, P2 this month, P3 someday: v1's priorities, which also meant time. */
const PRIORITIES = { '1': 'high', '2': 'normal', '3': 'low' } as const;

/** One to-do read from the file. */
export interface ImportedTodo {
    /** Its heading's place in `headings`; null: before any heading. */
    heading: number | null;
    title: string;
    notes: string;
    steps: { title: string; done: boolean }[];
    priority: 'high' | 'normal' | 'low';
    due: string | null;
    done: boolean;
    createdAt: Date | null;
    doneAt: Date | null;
}

export interface ImportedList {
    /** From the `# ` title ("To Do - JustWash" → "JustWash"); null when there is none. */
    name: string | null;
    headings: string[];
    todos: ImportedTodo[];
}

const CHECKBOX = /^(\s*)[-*+]\s+\[([ xX])\]\s+(.*)$/;
const BULLET = /^(\s*)[-*+]\s+(.*)$/;

/** A v1 to-do file → its name, headings and to-dos. Lines it doesn't know are left out. */
export function parseV1Todo(markdown: string, titleMax = 200): ImportedList {
    const out: ImportedList = { name: null, headings: [], todos: [] };
    let heading: number | null = null;
    let last: ImportedTodo | null = null;
    for (const raw of markdown.split(/\r?\n/)) {
        const line = raw.replace(/\s+$/, '');
        if (!line.trim()) continue;
        const title = /^#\s+(.+)$/.exec(line);
        if (title) {
            out.name ??= listName(title[1]!);
            continue;
        }
        const section = /^#{2,6}\s+(.+)$/.exec(line);
        if (section) {
            out.headings.push(section[1]!.trim());
            heading = out.headings.length - 1;
            last = null;
            continue;
        }
        const box = CHECKBOX.exec(line);
        if (box) {
            const item = readLine(box[3]!);
            const done = box[2]!.toLowerCase() === 'x';
            if (box[1]!.length > 0 && last) {
                if (last.steps.length < 50) last.steps.push({ title: item.title.slice(0, titleMax), done });
                continue;
            }
            last = {
                heading,
                title: item.title.slice(0, titleMax),
                notes: [item.title.length > titleMax ? item.title.slice(titleMax) : '', item.note].filter(Boolean).join('\n'),
                steps: [],
                priority: item.priority,
                due: item.due,
                done,
                createdAt: item.added,
                doneAt: done ? item.doneAt : null
            };
            out.todos.push(last);
            continue;
        }
        // An indented line under a to-do that isn't a box: a note.
        const bullet = BULLET.exec(line);
        const indented = /^\s+\S/.test(line);
        if (last && indented) last.notes = [last.notes, (bullet ? bullet[2]! : line).trim()].filter(Boolean).join('\n');
    }
    return out;
}

/** "To Do - JustWash" → "JustWash"; "To-do" stays. */
function listName(title: string): string {
    const name = title
        .trim()
        .replace(/^to[\s-]?do\s*[-–—:]\s*/i, '')
        .trim();
    return name || title.trim();
}

/** A to-do's line: its title without the stamps, and what the stamps said. */
function readLine(text: string): { title: string; note: string; priority: ImportedTodo['priority']; due: string | null; added: Date | null; doneAt: Date | null } {
    let priority: ImportedTodo['priority'] = 'normal';
    let due: string | null = null;
    let added: Date | null = null;
    let doneAt: Date | null = null;
    let note = '';
    const kept: string[] = [];
    for (const part of text.split(/\s+·\s+/)) {
        let p = part.trim();
        // A note after a stamp: "done 2026-11-09 20:00 — took about 45 minutes".
        const after = /^((?:added|done|due)\s+\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?)\s+[—–-]\s+(.+)$/i.exec(p);
        if (after) {
            p = after[1]!;
            note = after[2]!.trim();
        }
        const tag = /^\[?P([123])\]?$/i.exec(p);
        const stamp = /^(added|done|due)\s+(\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}):(\d{2}))?$/i.exec(p);
        if (tag) priority = PRIORITIES[tag[1] as '1' | '2' | '3'];
        else if (stamp) {
            const [, kind, day, h, m] = stamp;
            if (kind!.toLowerCase() === 'due') due = day!;
            else {
                const [y, mo, d] = day!.split('-').map(Number);
                const at = new Date(y!, mo! - 1, d!, Number(h ?? 0), Number(m ?? 0));
                if (kind!.toLowerCase() === 'added') added = at;
                else doneAt = at;
            }
        } else kept.push(p);
    }
    let title = kept.join(' · ');
    const inline = /\[P([123])\]/i.exec(title);
    if (inline) {
        priority = PRIORITIES[inline[1] as '1' | '2' | '3'];
        title = title.replace(inline[0], '');
    }
    const dueTag = /\bDUE:(\d{4}-\d{2}-\d{2})\b/.exec(title);
    if (dueTag) {
        due ??= dueTag[1]!;
        title = title.replace(dueTag[0], '');
    }
    title = title
        .replace(/\s+/g, ' ')
        .replace(/^[\s—–:-]+/, '')
        .trim();
    return { title: title || text.trim(), note, priority, due, added, doneAt };
}
