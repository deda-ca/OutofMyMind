import { EFFORTS, TEMPERATURE_MAX, TEMPERATURE_MIN, type Effort } from '@jarvis/api';

// Effort and temperature (docs/effort-and-sampling.md): the values the pickers offer, and how they are shown and read.

export { EFFORTS };

/** The temperatures the conversation's picker offers. */
export const TEMPERATURE_STEPS = [0, 0.2, 0.4, 0.6, 0.7, 0.8, 1, 1.2, 1.5, 2];

/** The temperatures a picker offers: the steps, and `own` (the one set) in its place when it is another. */
export function temperatureChoices(own: number | null): number[] {
    return own === null || TEMPERATURE_STEPS.includes(own) ? TEMPERATURE_STEPS : [...TEMPERATURE_STEPS, own].sort((a, b) => a - b);
}

/** The i18n key of each effort level's name. */
const EFFORT_KEYS = {
    off: 'assistant.tuning.levelOff',
    low: 'assistant.tuning.levelLow',
    medium: 'assistant.tuning.levelMedium',
    high: 'assistant.tuning.levelHigh',
    max: 'assistant.tuning.levelMax'
} as const satisfies Record<Effort, string>;

/** The i18n key of an effort level's name. */
export function effortKey(effort: Effort): (typeof EFFORT_KEYS)[Effort] {
    return EFFORT_KEYS[effort];
}

/** A temperature as shown: at most two decimals, no trailing zeros (0.7, 1, 1.25). */
export function formatTemperature(value: number): string {
    return String(Math.round(value * 100) / 100);
}

/** A temperature typed in a box (a number box gives a number, or '' when empty): a number from 0 to 2, else null. */
export function parseTemperature(input: string | number): number | null {
    if (String(input).trim() === '') return null;
    const value = Number(input);
    return Number.isFinite(value) && value >= TEMPERATURE_MIN && value <= TEMPERATURE_MAX ? value : null;
}

/** Whether text is an effort level. */
export function isEffort(text: string): text is Effort {
    return (EFFORTS as readonly string[]).includes(text);
}
