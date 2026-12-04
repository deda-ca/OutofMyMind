import z from 'zod';
import { SCREEN_ACTION_ARG_NAME, SCREEN_ACTION_ARG_TYPES, SCREEN_ACTION_ARGS_MAX, SCREEN_ACTION_ID, SCREEN_ACTION_RESULT_MAX, SCREEN_ACTIONS_MAX, type ScreenAction } from '@jarvis/shared';
import { IdSchema } from './common.ts';

// What the user has open as they talk to Jarvis (docs/bubble.md, Step 1): the app and screen, what is selected, and a
// short text of what is shown. A message sent from the bubble carries it; the model reads it as a `<screen>` block.

/** The longest `view`, in characters. */
export const SCREEN_VIEW_MAX = 8_000;
/** The most items `selected` lists. */
export const SCREEN_SELECTED_MAX = 50;

/** One selected thing: its kind (the record's domain: `todo`), the id its tools take, and its name. */
export const ScreenItemSchema = z.object({
    kind: z.string().trim().min(1).max(40),
    _id: IdSchema,
    label: z.string().trim().max(300)
});

export type ScreenItem = z.infer<typeof ScreenItemSchema>;

/** One argument of a page's action (docs/bubble.md, Step 5): its type, a few words, and whether it may be left out. */
export const ScreenActionArgSchema = z.object({
    type: z.enum(SCREEN_ACTION_ARG_TYPES),
    about: z.string().trim().max(120),
    optional: z.boolean().optional()
});

/** Something that can be done on the page, as the model is offered it: its id, a few words, and its arguments by name. */
export const ScreenActionSchema = z.object({
    id: z.string().regex(SCREEN_ACTION_ID),
    about: z.string().trim().min(1).max(200),
    args: z
        .record(z.string().regex(SCREEN_ACTION_ARG_NAME), ScreenActionArgSchema)
        .refine((args) => Object.keys(args).length <= SCREEN_ACTION_ARGS_MAX, { message: `At most ${SCREEN_ACTION_ARGS_MAX} arguments.` })
        .optional()
}) satisfies z.ZodType<ScreenAction>;

/** The screen a message was sent from. */
export const ScreenContextSchema = z.object({
    /** The app, by its domain: `todo`. */
    app: z.string().trim().min(1).max(40),
    /** What the screen is, in words: "To-do › Home". */
    title: z.string().trim().max(200),
    /** What is selected; absent or empty: nothing. */
    selected: z.array(ScreenItemSchema).max(SCREEN_SELECTED_MAX).optional(),
    /** What is on the screen, as short text the page writes. */
    view: z.string().max(SCREEN_VIEW_MAX).optional(),
    /** What can be done on the page (docs/bubble.md, Step 5): offered as `screen__act` in the reply to this message only. */
    actions: z
        .array(ScreenActionSchema)
        .max(SCREEN_ACTIONS_MAX)
        .refine((actions) => new Set(actions.map((action) => action.id)).size === actions.length, { message: 'Each action once.' })
        .optional()
});

export type ScreenContext = z.infer<typeof ScreenContextSchema>;

/** How long a `screen__act` call waits for the tab to run it (docs/bubble.md, Step 5): then the model is told it wasn't done. */
export const SCREEN_ACTION_WAIT_MS = 15_000;

/** The tab's answer to a `screen__act` call: what was done, or why it wasn't. */
export const ScreenActionOutcomeSchema = z.union([z.object({ result: z.string().max(SCREEN_ACTION_RESULT_MAX) }), z.object({ error: z.string().min(1).max(SCREEN_ACTION_RESULT_MAX) })]);

export type ScreenActionOutcome = z.infer<typeof ScreenActionOutcomeSchema>;

/** A value in a `<screen>` tag's attribute. */
function attribute(value: string): string {
    return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/\n/g, ' ');
}

/** "todo 123: Buy milk". */
function itemLine(item: ScreenItem): string {
    return `${item.kind} ${item._id}: ${item.label}`;
}

/**
 * The screen as the model reads it (docs/bubble.md, What the model reads). The latest message's is in full: a line
 * saying what it is, the selection and the view. An earlier message's is one short element, its selection in an attribute.
 */
export function screenBlock(screen: ScreenContext, latest: boolean): string {
    const open = `<screen app="${attribute(screen.app)}" title="${attribute(screen.title)}"`;
    const selected = screen.selected ?? [];
    if (!latest) return `${open}${selected.length ? ` selected="${attribute(selected.map(itemLine).join('; '))}"` : ''}/>`;
    const lines = [
        `${open}>`,
        '[What the user has open in Jarvis as they say this. "This", "it", "these" and "here" mean what is selected, or else what is on the screen. Use the ids with your tools.]'
    ];
    if (selected.length) lines.push('Selected:', ...selected.map((item) => `- ${itemLine(item)}`));
    else lines.push('Selected: nothing');
    if (screen.view?.trim()) lines.push('On screen:', screen.view.trim());
    lines.push('</screen>');
    return lines.join('\n');
}
