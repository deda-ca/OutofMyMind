/** Dot-separated keys for messages shaped as namespace, domain, then leaf. */
export type ThreeLevelKeys<T> = {
    [N in keyof T]: {
        [D in keyof T[N]]: `${Extract<N, string>}.${Extract<D, string>}.${Extract<keyof T[N][D] & string, string>}`;
    }[keyof T[N]];
}[keyof T];

export type LocaleTree = Record<string, Record<string, Record<string, string>>>;

/** A translator for one set of catalogs. `t` reads `namespace.domain.leaf`. */
export function createI18n<TMessages extends Record<string, LocaleTree>>(messages: TMessages, defaultLocale: keyof TMessages & string) {
    type Locale = keyof TMessages & string;
    type Keys = ThreeLevelKeys<TMessages[Locale]>;

    let locale: Locale = defaultLocale;

    function lookup(current: Locale, key: string): string | undefined {
        const parts = key.split('.');
        if (parts.length !== 3) return undefined;
        const [namespace, domain, leaf] = parts;
        const value = messages[current]?.[namespace]?.[domain]?.[leaf];
        return typeof value === 'string' ? value : undefined;
    }

    function has(key: string): key is Keys {
        return lookup(defaultLocale, key) != null;
    }

    function t(key: Keys, vars?: Record<string, string | number>): string {
        return tIn(locale, key, vars);
    }

    /** `t` in the given locale, whatever the current one is. */
    function tIn(current: Locale, key: Keys, vars?: Record<string, string | number>): string {
        const parts = String(key).split('.');
        if (parts.length !== 3) {
            console.warn(`[i18n] Key "${key}" is not namespace.domain.leaf`);
            return String(key);
        }

        const found = lookup(current, key) ?? lookup(defaultLocale, key);
        if (found == null) {
            console.warn(`[i18n] Missing key "${key}"`);
            return String(key);
        }
        let text = found;

        if (vars) {
            const expected = new Set(text.match(/\{(\w+)\}/g)?.map((match) => match.slice(1, -1)) ?? []);
            for (const name of expected) {
                if (!(name in vars)) console.warn(`[i18n] Missing param "{${name}}" for key "${key}"`);
            }
            for (const name in vars) {
                if (!expected.has(name)) console.warn(`[i18n] Unexpected param "${name}" for key "${key}"`);
                // A function replacement keeps `$` in the value as text.
                text = text.replaceAll(`{${name}}`, () => String(vars[name]));
            }
        }

        return text;
    }

    return {
        t,
        tIn,
        has,
        setLocale(next: Locale) {
            locale = next;
        },
        getLocale(): Locale {
            return locale;
        }
    };
}
