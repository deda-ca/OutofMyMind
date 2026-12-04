// Messages as formatted text: Markdown (GitHub style, single line breaks kept) turned into HTML by marked, then cleaned by
// DOMPurify, since a reply can quote anything it read (a web page, a file) and marked passes raw HTML through.
//
// - Scripts, event handlers, `javascript:` links, styles, forms and embedded content are removed.
// - Links open in a new tab, without access to this page.
// - A task (`- [ ] eggs`) shows a box: a span, since forms are removed. In a file it can be ticked (docs/workspace.md).
// - Nothing is loaded from elsewhere: an image on the web becomes a link to it, and media and SVG are removed (this is a
//   private, local assistant). An image at a path can be left as a placeholder for the page to fill with a workspace
//   image it fetches itself (`localImages`, docs/workspace.md); raw `<img>` is always removed.
// - A ```mermaid block, once closed, is a placeholder holding its code, `<div class="md-mermaid">`, which the page draws
//   as a diagram (components/mermaid-diagrams.ts). Until then, or if it can't be drawn, it reads as code. The drawing
//   is sanitized there; SVG in the text itself stays removed.
//
// The transcript re-renders often, so results are cached.

import DOMPurify from 'dompurify';
import { Marked } from 'marked';

const CACHE_SIZE = 300;
const cache = new Map<string, string>();

function escapeHtml(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** An image as a link to it: nothing is loaded from elsewhere. */
function imageLink(href: string, text: string): string {
    return `<a href="${escapeHtml(href)}">${escapeHtml(text || href)}</a>`;
}

/**
 * A fenced block whose closing fence has been written: `raw` ends with a line of the opening fence's mark, at least as
 * long. An unclosed fence (a reply still being written) runs to the end of the text, and stays code until it is closed.
 */
export function isClosedFence(raw: string): boolean {
    const lines = raw.replace(/\n+$/, '').split('\n');
    const open = /^\s*(`{3,}|~{3,})/.exec(lines[0]!)?.[1];
    if (!open || lines.length < 2) return false;
    const close = /^\s*(`{3,}|~{3,})\s*$/.exec(lines[lines.length - 1]!)?.[1];
    return close !== undefined && close[0] === open[0] && close.length >= open.length;
}

/** A path, not an address: no scheme (`https:`, `data:`), not `//host`. */
export function isLocalPath(href: string): boolean {
    return href !== '' && !/^[a-z][a-z0-9+.-]*:/i.test(href) && !href.startsWith('//');
}

/**
 * A task's box (`- [ ]`, `- [x]`): a span, as `<input>` is removed. `tickable`: it can be focused, and the page ticks
 * it (in a file, docs/workspace.md); else it only shows.
 */
function taskBox(checked: boolean, tickable: boolean): string {
    return `<span class="md-task" role="checkbox" aria-checked="${checked}"${tickable ? ' tabindex="0"' : ' aria-disabled="true"'}></span> `;
}

/**
 * Its own instance, so its options don't change marked anywhere else. A Markdown image is written as a link to it, but
 * with `localImages` an image at a path is left as an empty placeholder, `<span class="md-image" data-src="…">`, which
 * the page fills with the image it fetches itself (docs/workspace.md); an image on the web is still a link. `tickable`:
 * a task's box can be ticked (in a file: the page changes its line).
 */
function markedFor(localImages: boolean, tickable: boolean): Marked {
    return new Marked({
        gfm: true,
        breaks: true,
        async: false,
        renderer: {
            image({ href, text }) {
                if (!localImages || !isLocalPath(href)) return imageLink(href, text);
                return `<span class="md-image" data-src="${escapeHtml(href)}" role="img" aria-label="${escapeHtml(text || href)}"></span>`;
            },
            checkbox({ checked }) {
                return taskBox(checked, tickable);
            },
            code({ text, lang, raw }) {
                if (lang?.trim().toLowerCase() !== 'mermaid' || !isClosedFence(raw)) return false;
                return `<div class="md-mermaid"><pre><code class="language-mermaid">${escapeHtml(text)}</code></pre></div>\n`;
            }
        }
    });
}

/** A message; a message whose page shows workspace images (docs/workspace.md, In a conversation); a file in the workspace. */
const marked = markedFor(false, false);
const markedMessageImages = markedFor(true, false);
const markedFile = markedFor(true, true);

/** Its own instance, so the link hook doesn't change DOMPurify anywhere else. */
const purify = DOMPurify(window);
purify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A' && node.hasAttribute('href')) {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
    }
});

const PURIFY_OPTIONS = {
    // HTML only: no SVG or MathML, which can load or run things of their own.
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'img', 'picture', 'source', 'video', 'audio', 'track', 'iframe', 'object', 'embed'],
    FORBID_ATTR: ['style', 'srcset', 'background', 'poster']
};

/**
 * A message's text as safe HTML. `localImages`: images at a path become placeholders (see `markedFor`). `file`: a file's
 * text (docs/workspace.md): images at a path become placeholders, and tasks can be ticked.
 */
export function renderMarkdown(text: string, options: { localImages?: boolean; file?: boolean } = {}): string {
    const instance = options.file ? markedFile : options.localImages ? markedMessageImages : marked;
    const key = options.file ? `\u0000file\u0000${text}` : options.localImages ? `\u0000images\u0000${text}` : text;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    const html = purify.sanitize(instance.parse(text) as string, PURIFY_OPTIONS);
    cache.set(key, html);
    if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
    return html;
}
