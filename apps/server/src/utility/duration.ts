const MS_PER_UNIT: Record<string, number> = {
    ms: 1,
    s: 1000,
    sec: 1000,
    secs: 1000,
    second: 1000,
    seconds: 1000,
    m: 60_000,
    min: 60_000,
    mins: 60_000,
    minute: 60_000,
    minutes: 60_000,
    h: 3_600_000,
    hr: 3_600_000,
    hrs: 3_600_000,
    hour: 3_600_000,
    hours: 3_600_000,
    d: 86_400_000,
    day: 86_400_000,
    days: 86_400_000,
    w: 604_800_000,
    week: 604_800_000,
    weeks: 604_800_000
};

/**
 * Parse a duration such as "10min", "30d", "1.5h" or "500ms" into milliseconds. Units are case-insensitive;
 * a number without a unit is seconds.
 */
export function parseDuration(duration: string): number {
    const match = /^(\d+(?:\.\d+)?)\s*([a-z]*)$/i.exec(duration.trim());
    const multiplier = match ? (match[2] === '' ? 1000 : MS_PER_UNIT[match[2].toLowerCase()]) : undefined;
    if (!match || multiplier === undefined) throw new Error(`Invalid duration: "${duration}" (expected e.g. "10min", "30d", "1h")`);
    return Math.round(Number(match[1]) * multiplier);
}

/** This function takes a duration and returns the date from 'now' that this duration will expire at.  */
export function expiresIn(duration: number | string, now: number = Date.now()): Date {
    return new Date(now + (typeof duration === 'number' ? duration : parseDuration(duration)));
}
