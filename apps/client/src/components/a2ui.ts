import type { DrawDiagram, RenderMarkdown, Translate } from '@jarvis/a2ui/vue';

import { t, type TranslationKey } from '../i18n/index.ts';
import { renderMarkdown } from '../markdown.ts';
import { theme } from '../theme.ts';
import { drawing } from './mermaid-diagrams.ts';

// What Jarvis gives the A2UI renderer (docs/a2ui.md, The renderer): its text, from en.ts's `a2ui` (the package's own,
// mounted as it ships); its Markdown, without links (images and HTML are already refused); and its Mermaid, for a Chart.

/** The renderer's text: `table.total` is `a2ui.table.total`. */
export const a2uiText: Translate = (key, params) => t(`a2ui.${key}` as TranslationKey, params);

/** A surface's Markdown as safe HTML, links left as their text: a surface can't send anyone anywhere. */
export const a2uiMarkdown: RenderMarkdown = (text) => renderMarkdown(text).replace(/<a\b[^>]*>|<\/a>/gi, '');

/** A Chart's Mermaid source drawn in the theme now, as Markdown's diagrams are (loaded only when needed, nothing fetched). */
export const a2uiDiagram: DrawDiagram = (source) => drawing(source, theme.value);
