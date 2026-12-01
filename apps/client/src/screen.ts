import { onBeforeUnmount, onMounted, shallowRef } from 'vue';
import { SCREEN_SELECTED_MAX, SCREEN_VIEW_MAX, type ScreenContext } from '@jarvis/api';

// What the page open shows, for the bubble (docs/bubble.md, How it works): a page says what it is, what is selected and
// what is on it, and the bubble sends that with a message, so "mark it done" means the to-do selected. One page at a
// time: the one showing.

/** Describes the page as it is now; null when there is nothing to say (still loading). Reads reactive state, so a `computed` follows it. */
export type DescribeScreen = () => ScreenContext | null;

const current = shallowRef<DescribeScreen | null>(null);

/** In a page's setup: it describes the screen while it is shown. */
export function useScreen(describe: DescribeScreen): void {
    onMounted(() => (current.value = describe));
    onBeforeUnmount(() => {
        if (current.value === describe) current.value = null;
    });
}

/** The screen as it is now, within the server's limits; undefined when the page says nothing (or none does). */
export function currentScreen(): ScreenContext | undefined {
    const screen = current.value?.();
    return screen ? fitScreen(screen) : undefined;
}

/** A screen cut to what the server takes: the view and the selection. */
export function fitScreen(screen: ScreenContext): ScreenContext {
    const view = screen.view && screen.view.length > SCREEN_VIEW_MAX ? `${screen.view.slice(0, SCREEN_VIEW_MAX - 1)}…` : screen.view;
    return {
        app: screen.app,
        title: screen.title.slice(0, 200),
        ...(screen.selected?.length ? { selected: screen.selected.slice(0, SCREEN_SELECTED_MAX).map((item) => ({ ...item, label: item.label.slice(0, 300) })) } : {}),
        ...(view ? { view } : {})
    };
}

/** "To-do › Home · Buy milk": the screen in one line, as a message shows it (📍). */
export function screenLine(screen: ScreenContext): string {
    const selected = (screen.selected ?? []).map((item) => item.label).join(', ');
    return selected ? `${screen.title} · ${selected}` : screen.title;
}
