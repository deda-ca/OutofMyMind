import DOMPurify from 'dompurify';
import type { MermaidConfig } from 'mermaid';
import { t } from '../i18n/index.ts';
import type { Theme } from '../theme.ts';

// Mermaid diagrams in Markdown (docs/conversations.md, Markdown): `markdown.ts` leaves a closed ```mermaid block as a
// placeholder holding its code, `<div class="md-mermaid">`, and `MarkdownText` hands each one here to draw.
//
// - Mermaid is loaded only when a diagram first shows (its own chunks, never in the main bundle).
// - It draws with `securityLevel: 'strict'`, labels as plain SVG text (no HTML in `foreignObject`), system fonts, and
//   no icon packs: nothing is fetched. A diagram can't change those with its own `%%{init}%%` (`secure`).
// - Its SVG is cleaned again here (`sanitizeSvg`): no scripts, handlers, `foreignObject`, `use` or images, and no link
//   or `url()` out of the drawing.
// - A diagram that can't be drawn keeps its code, with a short note why; never Mermaid's own error picture.
// - Each source is drawn once per theme; a page re-rendering its text puts the same drawing back.

/** Mermaid's draw of a source: its cleaned SVG, or why it couldn't. */
export type Drawing = { svg: string } | { error: string };

/** Fonts on this computer only (Bootstrap's stack): no web fonts. */
const FONTS = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", "Noto Sans", "Liberation Sans", Arial, sans-serif';
const CACHE_SIZE = 100;

/** Mermaid's settings for a theme. */
export function mermaidConfig(theme: Theme): MermaidConfig {
    return {
        startOnLoad: false,
        securityLevel: 'strict',
        suppressErrorRendering: true,
        theme: theme === 'dark' ? 'dark' : 'default',
        fontFamily: FONTS,
        themeVariables: { fontFamily: FONTS },
        htmlLabels: false,
        flowchart: { htmlLabels: false },
        // These two draw their text in a foreignObject by default.
        journey: { textPlacement: 'tspan' },
        timeline: { textPlacement: 'tspan' },
        // Mermaid's own, then what a diagram's `%%{init}%%` or front matter may not change here.
        secure: [
            'secure',
            'securityLevel',
            'startOnLoad',
            'maxTextSize',
            'suppressErrorRendering',
            'maxEdges',
            'htmlLabels',
            'textPlacement',
            'fontFamily',
            'altFontFamily',
            'themeCSS',
            'dompurifyConfig'
        ]
    };
}

/** `url(…)` to anything but a part of the same drawing (`url(#arrow)`). */
const OUTSIDE_URL = /url\(\s*(?!['"]?#)[^)]*\)/gi;

/** CSS with nothing that could fetch: no `@import`, no `url()` but to the drawing's own parts. */
function cleanCss(css: string): string {
    return css.replace(/@import[^;]*;?/gi, '').replace(OUTSIDE_URL, 'none');
}

/** Its own instance, so these hooks don't change DOMPurify anywhere else. */
const purify = DOMPurify(window);
purify.addHook('uponSanitizeElement', (node, data) => {
    if (data.tagName === 'style' && node.textContent) node.textContent = cleanCss(node.textContent);
});
purify.addHook('afterSanitizeAttributes', (node) => {
    for (const { name, value } of [...node.attributes]) {
        if ((name === 'href' || name === 'xlink:href') && !value.startsWith('#')) node.removeAttribute(name);
        else if (/url\(/i.test(value)) node.setAttribute(name, cleanCss(value));
    }
});

const PURIFY_OPTIONS = {
    USE_PROFILES: { svg: true, svgFilters: true },
    ADD_ATTR: ['role'],
    // DOMPurify already leaves out `script`, `foreignObject` and `use` from SVG; these could load a file.
    FORBID_TAGS: ['foreignObject', 'image', 'feImage']
};

/** Mermaid's SVG as safe to put on the page (see the top of this file). */
export function sanitizeSvg(svg: string): string {
    return purify.sanitize(svg, PURIFY_OPTIONS);
}

/** Mermaid's error in a line: where it failed and what it expected, not its picture of the source. */
export function shortMessage(error: unknown): string {
    const text = (error instanceof Error ? error.message : String(error)).trim();
    const lines = text
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line && !/^[-.^\s]*\^$/.test(line));
    const message = lines.length > 2 ? `${lines[0]} ${lines[lines.length - 1]}` : lines.join(' ');
    return message.length > 200 ? `${message.slice(0, 199)}…` : message;
}

type Mermaid = typeof import('mermaid').default;
let loading: Promise<Mermaid> | null = null;
/** Mermaid, loaded once: its own chunks, fetched from this server the first time a diagram shows. */
function load(): Promise<Mermaid> {
    return (loading ??= import('mermaid').then((module) => module.default));
}

/** Each source's drawing, by theme (`dark\0source`), newest last. */
const drawings = new Map<string, Promise<Drawing>>();
/** One draw at a time: Mermaid's settings are global, and each draw sets the theme. */
let queue: Promise<unknown> = Promise.resolve();
let count = 0;

/** The drawing of `source` in `theme`: drawn once, then kept. */
export function drawing(source: string, theme: Theme): Promise<Drawing> {
    const key = `${theme}\u0000${source}`;
    let found = drawings.get(key);
    if (!found) {
        found = queue.then(() => draw(source, theme));
        queue = found.catch(() => undefined);
        drawings.set(key, found);
        if (drawings.size > CACHE_SIZE) drawings.delete(drawings.keys().next().value!);
    }
    return found;
}

async function draw(source: string, theme: Theme): Promise<Drawing> {
    try {
        const mermaid = await load();
        mermaid.initialize(mermaidConfig(theme));
        const { svg } = await mermaid.render(`md-mermaid-${++count}`, source);
        return { svg: sanitizeSvg(svg) };
    } catch (error) {
        return { error: shortMessage(error) };
    }
}

/**
 * Draws a placeholder (`<div class="md-mermaid">` with the code in it) in `theme`: its code becomes the diagram, or
 * stays, with a note, when it can't be drawn. Again for another theme; nothing to do when already drawn in this one.
 */
export async function drawDiagram(holder: HTMLElement, theme: Theme): Promise<void> {
    if (holder.dataset.theme === theme) return;
    holder.dataset.theme = theme;
    const source = (holder.dataset.source ??= holder.querySelector('code')?.textContent ?? '');
    const result = await drawing(source, theme);
    if (holder.dataset.theme !== theme) return;
    if ('svg' in result) {
        holder.innerHTML = result.svg;
        holder.classList.add('is-drawn');
        // Not shrunk past a readable size: a wider one scrolls sideways.
        const width = holder.querySelector('svg')?.viewBox.baseVal?.width;
        if (width) holder.querySelector('svg')!.style.minWidth = `min(${width}px, 30rem)`;
        return;
    }
    holder.classList.add('is-failed');
    let note = holder.querySelector<HTMLElement>('.md-mermaid-error');
    if (!note) {
        note = holder.ownerDocument.createElement('p');
        note.className = 'md-mermaid-error';
        holder.append(note);
    }
    note.textContent = t('ui.markdown.diagramError', { message: result.error });
}
