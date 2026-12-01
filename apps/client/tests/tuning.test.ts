import { describe, expect, it } from 'vitest';
import { TEMPERATURE_STEPS, formatTemperature, isEffort, parseTemperature, temperatureChoices } from '../src/pages/assistant/common/tuning.ts';

describe('temperatureChoices', () => {
    it('offers the steps when none is set or the one set is a step', () => {
        expect(temperatureChoices(null)).toEqual(TEMPERATURE_STEPS);
        expect(temperatureChoices(0.7)).toEqual(TEMPERATURE_STEPS);
    });

    it('adds the one set, in its place, when it is not a step', () => {
        const choices = temperatureChoices(0.9);
        expect(choices).toContain(0.9);
        expect(choices.indexOf(0.9)).toBe(choices.indexOf(0.8) + 1);
        expect(TEMPERATURE_STEPS).not.toContain(0.9);
    });
});

describe('formatTemperature and parseTemperature', () => {
    it('shows at most two decimals', () => {
        expect(formatTemperature(0.7)).toBe('0.7');
        expect(formatTemperature(1)).toBe('1');
        expect(formatTemperature(1.256)).toBe('1.26');
    });

    it('reads a number from 0 to 2, else null', () => {
        expect(parseTemperature('0.5')).toBe(0.5);
        expect(parseTemperature('')).toBeNull();
        expect(parseTemperature('3')).toBeNull();
    });
});

describe('isEffort', () => {
    it('knows the levels', () => {
        expect(isEffort('high')).toBe(true);
        expect(isEffort('extreme')).toBe(false);
    });
});
