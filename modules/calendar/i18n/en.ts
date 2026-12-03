// The Calendar module's text (docs/modules.md, Its text): the client puts it under `module.calendar`. English only, as the rest.

export default {
    noAccounts: 'No account yet: add one to modules.calendar.accounts in the configuration (a connected Google account, or iCloud, Fastmail or any CalDAV server with a password).',
    accountReady: '{account}: {calendars}',
    accountFinding: '{account}: looking up its calendars…',
    accountFailed: '{account}: {error}',
    calendarMissing: '{account}: no calendar “{calendar}” (modules.calendar.accounts → calendars).',
    defaultMissing: 'The default calendar “{calendar}” isn’t among the calendars found (modules.calendar.default).'
} as const;
