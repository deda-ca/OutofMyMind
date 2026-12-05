import { describe, expect, it } from 'vitest';

import { diffLines, fieldWords, firstClause, listWords, valueText } from '../../src/utility/settings-diff.ts';

// A settings change in words (docs/setup-by-talking.md, What asks, and what you read): built from the change, never the
// model's words.

const MAIL = 'Your email accounts through IMAP and SMTP, added on System → Vault (an app password): search, read.';
const CALENDAR = 'Your calendars over CalDAV, from the accounts on System → Vault.';
const TELEGRAM = 'Talk to Jarvis from your phone through your own Telegram bot (made with @BotFather), by text or voice note.';

describe('the settings diff', () => {
    it('says each part’s settings, old to new, as written, the default when one wasn’t written', () => {
        const lines = diffLines(
            [
                { path: 'listen.pause', part: 'Hands-free', field: 'pause', before: undefined, after: '1s', default: '700ms' },
                { path: 'listen.followUp', part: 'Hands-free', field: 'followUp', before: '30s', after: '1min', default: '30s' },
                { path: 'plugins.weather.home', part: 'Weather', field: 'home', before: '', after: 'Ottawa, Ontario, Canada', default: '' },
                { path: 'listen.keep', part: 'Hands-free', field: 'keep', before: 'all', after: 'all' }
            ],
            [],
            'ask'
        );
        expect(lines).toEqual(['Change Hands-free: pause 700ms → 1s; follow up 30s → 1min', 'Change Weather: home (empty) → Ottawa, Ontario, Canada']);
    });

    it('says a setting put back to its default, and a JSON value', () => {
        expect(
            diffLines(
                [
                    { path: 'listen.pause', part: 'Hands-free', field: 'pause', before: '1s', after: undefined, default: '700ms' },
                    { path: 'listen.phrases.wake', part: 'Hands-free', field: 'phrases.wake', before: undefined, after: ['jarvis', 'hey jarvis'] }
                ],
                [],
                'done'
            )
        ).toEqual(['Changed Hands-free: pause 1s → 700ms; phrases wake default → ["jarvis","hey jarvis"]']);
    });

    it('says the plugins turned on, with what they reach, and those turned off, with what stops', () => {
        expect(
            diffLines(
                [],
                [
                    { id: 'mail', name: 'Mail', on: true, description: MAIL },
                    { id: 'calendar', name: 'Calendar', on: true, description: CALENDAR },
                    { id: 'telegram', name: 'Telegram', on: false, description: TELEGRAM }
                ],
                'ask'
            )
        ).toEqual([
            'Turn on Mail and Calendar (Mail: your email accounts through IMAP and SMTP; Calendar: your calendars over CalDAV)',
            'Turn off Telegram (stops: talk to Jarvis from your phone through your own Telegram bot)'
        ]);
        expect(diffLines([], [{ id: 'mail', name: 'Mail', on: true, description: MAIL }], 'done')).toEqual(['Turned on Mail']);
    });

    it('has words for keys, values, lists and clauses', () => {
        expect(fieldWords('autoSleep.after')).toBe('auto sleep after');
        expect(valueText('x'.repeat(80))).toHaveLength(60);
        expect(valueText(3)).toBe('3');
        expect(valueText(undefined)).toBe('unset');
        expect(listWords(['Mail', 'Calendar', 'Contacts'])).toBe('Mail, Calendar and Contacts');
        expect(listWords(['Mail'])).toBe('Mail');
        expect(firstClause('Jarvis’s own Chromium, downloaded')).toBe('Jarvis’s own Chromium');
        expect(firstClause('DuckDuckGo search: pages')).toBe('DuckDuckGo search');
    });
});
