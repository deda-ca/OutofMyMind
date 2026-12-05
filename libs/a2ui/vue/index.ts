/**
 * `@jarvis/a2ui`'s Vue renderer (docs/a2ui.md, The renderer): `A2uiSurface` draws a surface in Bootstrap 6's markup.
 * The host loads Vue, Bootstrap and Font Awesome, and passes its text (`t`), its Markdown and its chart drawing.
 */
export { default as A2uiSurface } from './A2uiSurface.vue';
export { ownText, type DrawDiagram, type RenderMarkdown, type Translate } from './context.ts';
export { ICON_CLASSES, iconClass } from './icons.ts';
