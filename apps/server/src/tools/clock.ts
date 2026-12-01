import z from 'zod';

import { BuiltInProvider, ToolFailure, defineTool, type Tool } from './tool.ts';

/** A date written as YYYY-MM-DD. */
const DateText = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected a date as YYYY-MM-DD');

/** Midnight UTC of a YYYY-MM-DD date; throws when it isn't a real day (2026-02-30). */
function utcDay(text: string): number {
    const [year, month, day] = text.split('-').map(Number) as [number, number, number];
    const time = Date.UTC(year, month - 1, day);
    const back = new Date(time);
    if (back.getUTCFullYear() !== year || back.getUTCMonth() !== month - 1 || back.getUTCDate() !== day) throw new ToolFailure(`${text} is not a day of the calendar.`);
    return time;
}

/**
 * 🕰️ Clock (docs/tools.md, Built-in tools): the exact time here or in another time zone, and the days between two
 * dates. The system prompt has the date already; this is for what small models get wrong.
 */
export class ClockProvider extends BuiltInProvider {
    readonly id = 'clock';
    readonly name = 'Clock';
    readonly icon = '🕰️';
    readonly description = 'The exact time, here or in another time zone, and the days between two dates.';
    readonly instructions = 'Use clock__now for the current time (here or elsewhere) and clock__days_between to count days; don’t work them out yourself.';
    private readonly now: () => Date;

    /** `now` is for tests. */
    constructor(now: () => Date = () => new Date()) {
        super();
        this.now = now;
    }

    protected makeTools(): Tool[] {
        return [
            defineTool({
                name: 'now',
                effect: 'read',
                description: 'The current date and time. Without a time zone, this machine’s local time.',
                args: z.object({
                    timeZone: z.string().max(60).optional().describe('An IANA time zone, e.g. "Europe/Paris" or "America/Vancouver". Leave it out for local time.')
                }),
                run: async ({ timeZone }) => {
                    let format: Intl.DateTimeFormat;
                    try {
                        format = new Intl.DateTimeFormat('en-GB', { timeZone, dateStyle: 'full', timeStyle: 'long' });
                    } catch {
                        throw new ToolFailure(`"${timeZone}" is not a time zone. Use an IANA name, e.g. "Asia/Tokyo".`);
                    }
                    const zone = format.resolvedOptions().timeZone;
                    return `${format.format(this.now())} (${zone})`;
                }
            }),
            defineTool({
                name: 'days_between',
                effect: 'read',
                description: 'The number of days from one date to another (negative when the second is earlier), and the weekday of each.',
                args: z.object({
                    from: DateText.describe('The first date, YYYY-MM-DD.'),
                    to: DateText.describe('The second date, YYYY-MM-DD.')
                }),
                run: async ({ from, to }) => {
                    const days = Math.round((utcDay(to) - utcDay(from)) / 86_400_000);
                    const weekday = (text: string) => new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: 'UTC' }).format(utcDay(text));
                    return `${days} day${Math.abs(days) === 1 ? '' : 's'} from ${from} (${weekday(from)}) to ${to} (${weekday(to)}).`;
                }
            })
        ];
    }
}
