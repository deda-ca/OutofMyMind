// Messages as formatted text: Markdown (GitHub style, single line breaks kept) turned into HTML by marked, then cleaned by
// DOMPurify, since a reply can quote anything it read (a web page, a file) and marked passes raw HTML through.
//
// - Scripts, event handlers, `javascript:` links, styles, forms and embedded content are removed.
// - Links open in a new tab, without access to this page.
// - Nothing is loaded from elsewhere: an image becomes a link to it, and media and SVG are removed (this is a private,
//   local assistant).
//
// The transcript re-renders often, so results are cached.

import DOMPurify from 'dompurify';
import { Marked } from 'marked';

const CACHE_SIZE = 300;
const cache = new Map<string, string>();

function escapeHtml(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Its own instance, so its options don't change marked anywhere else. A Markdown image is written as a link to it. */
const marked = new Marked({
    gfm: true,
    breaks: true,
    async: false,
    renderer: {
        image({ href, text }) {
            return `<a href="${escapeHtml(href)}">${escapeHtml(text || href)}</a>`;
        }
    }
});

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

/** A message's text as safe HTML. */
export function renderMarkdown(text: string): string {
    const hit = cache.get(text);
    if (hit !== undefined) return hit;
    const html = purify.sanitize(marked.parse(text) as string, PURIFY_OPTIONS);
    cache.set(text, html);
    if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
    return html;
}
