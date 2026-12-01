// What is said to a ringing Jarvis screen (docs/notifications.md, Stopping it by voice): "stop", "I'm up", "snooze",
// "snooze for ten minutes". Ported from v1's detectAlarmCommand. It only listens while something rings, so with the
// beeping in the background a word is enough: "stop" or "snooze" anywhere in what was heard.

/** What to do with what is ringing: stop it, or snooze it (for `minutes`, or its own length when null). */
export type RingCommand = { action: 'stop' } | { action: 'snooze'; minutes: number | null };

const NUMBERS: Record<string, number> = {
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
    fifteen: 15,
    twenty: 20,
    thirty: 30,
    forty: 40,
    sixty: 60
};

/** Whole sayings that stop it. */
const STOP =
    /^(stop|stop it|stop that|stop the (alarm|timer|ringing|beeping)|turn (it|that|the alarm|the timer) off|turn off the (alarm|timer)|dismiss|dismiss it|off|ok|okay|enough|i'm up|im up|i am up|i'm awake|i am awake|quiet|be quiet|cancel it|cancel the (alarm|timer)|got it|thank you)$/;

/** "Stop", "Jarvis, stop the alarm", "I'm up", "snooze", "snooze for five minutes" → what to do; null for anything else. */
export function ringCommand(text: string): RingCommand | null {
    const said = text
        .toLowerCase()
        .replace(/[^a-z0-9' ]+/g, ' ')
        .replace(/\b(hey |ok |okay )?jarvis\b/g, ' ')
        .replace(/\b(please|thanks)\b/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!said) return null;
    if (/\bsnooze\b/.test(said)) {
        const amount = /\b(\d+|[a-z]+) (?:more )?minutes?\b/.exec(said);
        const minutes = amount ? Number(amount[1]) || NUMBERS[amount[1]!] || null : null;
        return { action: 'snooze', minutes: minutes && minutes <= 1440 ? minutes : null };
    }
    if (STOP.test(said) || /\bstop\b/.test(said)) return { action: 'stop' };
    return null;
}
