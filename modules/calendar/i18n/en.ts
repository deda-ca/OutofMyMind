// The Calendar module's text (docs/modules.md, Its text): the client puts it under `module.calendar`. English only, as the rest.

export default {
    noAccounts: 'No account yet: add one on System → Vault (Google, iCloud, Fastmail, or any CalDAV server).',
    accountReady: '{account}: {calendars}',
    accountFinding: '{account}: looking up its calendars…',
    accountFailed: '{account}: {error}',
    locked: '{account}: waiting for the Vault to be unlocked (System → Vault); reminders resume then.',
    configIgnored: 'modules.calendar.accounts → {account} is in the Vault now (as {by}) and ignored here: delete it from the config file, and its password line from .env.',
    calendarMissing: '{account}: no calendar “{calendar}” (its calendars to use, on System → Vault, or modules.calendar.accounts).',
    defaultMissing: 'The default calendar “{calendar}” isn’t among the calendars found (modules.calendar.default).',
    tryCalendars: 'Calendar: {count} calendars found: {calendars}.',
    tryFailed: 'Calendar: {error}',
    tryNoServer: 'Calendar needs a CalDAV address.',
    choiceCalendars: 'Calendars to use',
    choiceCalendarsAll: 'None ticked: all of them.',
    choiceRemind: 'Calendars that give reminders',
    choiceRemindNone: 'None ticked: no reminders.'
} as const;
