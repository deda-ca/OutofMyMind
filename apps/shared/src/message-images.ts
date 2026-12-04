// Workspace images in a conversation's messages (docs/workspace.md, In a conversation). One rule for the client, which
// shows them, and the server, which pushes them to the phone (docs/android.md, Images): an image whose src is a path is a
// file in the workspace, read from its top, as Jarvis links what it saved (`![Soup](recipes/images/soup.jpg)`).

/** The images shown, by extension, and their types. Not SVG: it can carry a script. */
export const WORKSPACE_IMAGE_TYPES: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    avif: 'image/avif',
    bmp: 'image/bmp'
};

/**
 * The workspace file an image's src in a message names, or null: from the top of the workspace (`/x` and `./x` too),
 * the `?query` and `#part` dropped, `%20` read as a space. Null for an address (`https:`, `data:`, `//host`), a path
 * that goes above the workspace (`..`), or a file that isn't an image.
 */
export function messageImagePath(src: string): string | null {
    if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('//')) return null;
    let target = src.replace(/[?#].*$/, '');
    try {
        target = decodeURIComponent(target);
    } catch {
        // Not encoded: as it is.
    }
    const parts: string[] = [];
    for (const part of target.replace(/\\/g, '/').split('/')) {
        if (part === '' || part === '.') continue;
        if (part === '..') {
            if (!parts.length) return null;
            parts.pop();
        } else parts.push(part);
    }
    const name = parts.at(-1) ?? '';
    const dot = name.lastIndexOf('.');
    if (dot <= 0 || !(name.slice(dot + 1).toLowerCase() in WORKSPACE_IMAGE_TYPES)) return null;
    return parts.join('/');
}

/**
 * The workspace images a message's Markdown shows (`![alt](src)`, `![alt](<src> "title")`), each once, in order. A plain
 * reading of the text, not a Markdown parser: an image quoted in code counts too, which only sends one not shown. Only a
 * whole one: a reply still being written may stop in the middle of its src.
 */
export function messageImagePaths(text: string): string[] {
    const paths = new Set<string>();
    for (const match of text.matchAll(/!\[[^\]]*\]\(\s*(?:<([^>]*)>|([^\s)]+))(?:\s+[^)]*)?\)/g)) {
        const path = messageImagePath(match[1] ?? match[2] ?? '');
        if (path) paths.add(path);
    }
    return [...paths];
}
