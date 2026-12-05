import basalt from '@jarvis/plugin-basalt/i18n';
import browser from '@jarvis/plugin-browser/i18n';
import calendar from '@jarvis/plugin-calendar/i18n';
import contacts from '@jarvis/plugin-contacts/i18n';
import mail from '@jarvis/plugin-mail/i18n';
import telegram from '@jarvis/plugin-telegram/i18n';
import weather from '@jarvis/plugin-weather/i18n';
import web from '@jarvis/plugin-web/i18n';

// The plugins' own English (docs/plugins.md, Its text), for what the server tells the model in words: a card's notices, an
// account's try, a secret's label (docs/setup-by-talking.md). The screens read the same text through `t()`.

const TEXT: Record<string, Readonly<Record<string, string>>> = { basalt, browser, calendar, contacts, mail, telegram, weather, web };

/**
 * A plugin's text by its i18n key (`plugin.mail.tryInbox`), its `{name}` placeholders filled from `params`. Null when the
 * key isn't a plugin's: the caller says it another way.
 */
export function pluginText(key: string, params: Readonly<Record<string, string | number>> = {}): string | null {
    const match = /^plugin\.([a-z0-9-]+)\.([A-Za-z0-9]+)$/.exec(key);
    const text = match ? TEXT[match[1]!]?.[match[2]!] : undefined;
    if (typeof text !== 'string') return null;
    return text.replace(/\{([A-Za-z0-9]+)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole));
}
