import { ref } from 'vue';

/** Saved color theme. Bootstrap reads it from `data-bs-theme` on the document. */
const THEME_KEY = 'jarvis.theme';

export type Theme = 'light' | 'dark';

/** The active theme. Templates that read it re-render when it changes. */
export const theme = ref<Theme>('light');

function apply(value: Theme): void {
    if (typeof document !== 'undefined') document.documentElement.setAttribute('data-bs-theme', value);
}

function persist(value: Theme): void {
    theme.value = value;
    try {
        localStorage.setItem(THEME_KEY, value);
    } catch {
        // Private browsing can refuse storage. The choice still applies for this page.
    }
    apply(value);
}

/** Apply the theme saved in this browser, or light. */
export function restoreTheme(): void {
    let saved: string | null = null;
    try {
        saved = localStorage.getItem(THEME_KEY);
    } catch {
        saved = null;
    }
    persist(saved === 'dark' ? 'dark' : 'light');
}

/** Switch between light and dark and remember the choice. */
export function toggleTheme(): void {
    persist(theme.value === 'dark' ? 'light' : 'dark');
}

/** Show a theme on this page without saving it as the choice (the `/android` page is always dark); `restoreTheme()` puts the choice back. */
export function showTheme(value: Theme): void {
    theme.value = value;
    apply(value);
}
