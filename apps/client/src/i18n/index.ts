import { ref } from 'vue';
import { createI18n, type ThreeLevelKeys } from './i18n.ts';
import en from './en.ts';

// Add a catalog (fr.ts, es.ts) here and in LOCALES, and the language menu appears. A missing key falls back to English.
const messages = { en };
const i18n = createI18n(messages, 'en');

/** Locales offered in the language menu, with their native names. The menu shows when there are two or more. */
export const LOCALES = [{ id: 'en', name: 'English' }] as const;

export type LocaleId = (typeof LOCALES)[number]['id'];
export type TranslationKey = ThreeLevelKeys<typeof en>;

const STORAGE_KEY = 'jarvis.locale';

/** Current locale. Templates that read it re-render when it changes. */
export const locale = ref<LocaleId>(i18n.getLocale() as LocaleId);

function persist(id: LocaleId): void {
    i18n.setLocale(id);
    locale.value = id;
    try {
        localStorage.setItem(STORAGE_KEY, id);
    } catch {
        // Private browsing can refuse storage. The choice still applies for this page.
    }
    if (typeof document !== 'undefined') document.documentElement.lang = id;
}

/** Apply the locale saved in this browser, or the default. */
export function restoreLocale(): void {
    let saved: string | null = null;
    try {
        saved = localStorage.getItem(STORAGE_KEY);
    } catch {
        saved = null;
    }
    persist(LOCALES.find((item) => item.id === saved)?.id ?? 'en');
}

/** Switch the language and remember the choice. */
export function setLocale(id: LocaleId): void {
    persist(id);
}

/** True when the English catalog has this key. */
export function has(key: string): key is TranslationKey {
    return i18n.has(key);
}

/** Translate a key, substituting `{name}` placeholders from vars. */
export function t(key: TranslationKey, vars?: Record<string, string | number>): string {
    // Reading the ref ties Vue templates to locale changes.
    void locale.value;
    return i18n.t(key, vars);
}
