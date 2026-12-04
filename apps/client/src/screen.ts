import { onBeforeUnmount, onMounted, shallowRef } from 'vue';
import { SCREEN_SELECTED_MAX, SCREEN_VIEW_MAX, type ScreenContext } from '@jarvis/api';
import { SCREEN_ACTIONS_MAX, type ScreenAction } from '@jarvis/shared';

// What the page open shows, for the bubble (docs/bubble.md, How it works): a page says what it is, what is selected and
// what is on it, and what can be done on it (Step 5), and the bubble sends that with a message, so "mark it done" means
// the to-do selected. One page at a time: the one showing.

/**
 * Something that can be done on the page, as a click would (docs/bubble.md, Step 5): only what the screen shows (folding,
 * selecting, scrolling), never data. `run` does it, in this tab, and says what it did in a few words for the model, or
 * throws an `Error` whose message the model reads ("There is no heading 12.").
 */
export interface PageAction extends ScreenAction {
    run(args: Record<string, unknown>): string | Promise<string>;
}

/** A page's screen as it describes it: with its actions, which can be run. */
export type PageScreen = Omit<ScreenContext, 'actions'> & { actions?: PageAction[] };

/**
 * Describes the page as it is now, with its actions or none; null when there is nothing to say (still loading). Reads
 * reactive state, so a `computed` follows it.
 */
export type DescribeScreen = () => PageScreen | Omit<ScreenContext, 'actions'> | null;

const current = shallowRef<DescribeScreen | null>(null);

/** In a page's setup: it describes the screen while it is shown. */
export function useScreen(describe: DescribeScreen): void {
    onMounted(() => (current.value = describe));
    onBeforeUnmount(() => {
        if (current.value === describe) current.value = null;
    });
}

/** The page showing now, as a message is sent: its actions run on it, while it is still the one showing (`pageShowing`). */
export function capturePage(): DescribeScreen | null {
    return current.value;
}

/** Whether a page captured as a message was sent is still the one showing. */
export function pageShowing(page: DescribeScreen): boolean {
    return current.value === page;
}

/**
 * The screen as it is now, within the server's limits. A page that says nothing (or none) gives `fallback`: which screen
 * it is, from the route, so a message from any page carries one and Jarvis can still open places from it (screen__open).
 */
export function currentScreen(fallback?: ScreenContext): ScreenContext | undefined {
    const screen = current.value?.() ?? fallback;
    return screen ? fitScreen(screen) : undefined;
}

/** A screen from the route alone, for a page that doesn't describe itself: `assistant-conversation` → app `conversation`, its title. */
export function routeScreen(name: unknown, title: string): ScreenContext | undefined {
    if (typeof name !== 'string' || !name) return undefined;
    const app = name.slice(name.indexOf('-') + 1).slice(0, 40) || name.slice(0, 40);
    return { app, title: title || app };
}

/** A screen cut to what the server takes: the view, the selection, and the actions (without `run`). */
export function fitScreen(screen: PageScreen | ScreenContext | Omit<ScreenContext, 'actions'>): ScreenContext {
    const actions = 'actions' in screen ? (screen.actions ?? []) : [];
    const view = screen.view && screen.view.length > SCREEN_VIEW_MAX ? `${screen.view.slice(0, SCREEN_VIEW_MAX - 1)}…` : screen.view;
    return {
        app: screen.app,
        title: screen.title.slice(0, 200),
        ...(screen.selected?.length ? { selected: screen.selected.slice(0, SCREEN_SELECTED_MAX).map((item) => ({ ...item, label: item.label.slice(0, 300) })) } : {}),
        ...(view ? { view } : {}),
        ...(actions.length ? { actions: actions.slice(0, SCREEN_ACTIONS_MAX).map(({ id, about, args }) => ({ id, about: about.slice(0, 200), ...(args ? { args } : {}) })) } : {})
    };
}

/** Whether a message's 📍 line is worth showing: not for one sent from Conversations itself, which says only that. */
export function screenShown(screen: ScreenContext | undefined): screen is ScreenContext {
    return !!screen && !(screen.app === 'conversation' && !screen.selected?.length && !screen.view);
}

/** "To-do › Home · Buy milk": the screen in one line, as a message shows it (📍). */
export function screenLine(screen: ScreenContext): string {
    const selected = (screen.selected ?? []).map((item) => item.label).join(', ');
    return selected ? `${screen.title} · ${selected}` : screen.title;
}
