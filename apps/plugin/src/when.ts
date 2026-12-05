// What was said about a time, to a time and back (docs/schedules.md): `@jarvis/shared`'s when.ts, which the server's
// schedules use, lent to the plugins so a plugin's tools read and say times as Schedules does (the Calendar's).
export {
    WEEKDAYS,
    WhenError,
    describeIn,
    describeRepeat,
    describeTime,
    nextAfter,
    parseDate,
    parseDue,
    parseRepeat,
    parseSpokenDuration,
    parseTime,
    parseWhen,
    type DueDay,
    type Repeat,
    type Weekday,
    type WhenInput
} from '@jarvis/shared';
