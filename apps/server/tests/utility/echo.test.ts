import { describe, expect, it } from 'vitest';
import { isEcho } from '../../src/utility/echo.ts';

// Jarvis's own voice heard back (docs/hands-free.md, Interrupting).

const SAID = 'The weather today is sunny, with a light breeze from the west. Tomorrow it will rain in the afternoon.';

describe('echo', () => {
    it('is its words in a row, even with a word heard wrong', () => {
        expect(isEcho('with a light breeze from the west', SAID, SAID)).toBe(true);
        expect(isEcho('Tomorrow it will rain in the after noon', SAID, SAID)).toBe(true);
    });

    it('is not someone saying other things, even with common words', () => {
        expect(isEcho('Jarvis, what is the weather in the west tomorrow?', SAID, SAID)).toBe(false);
        expect(isEcho('Can you pass the salt please', SAID, SAID)).toBe(false);
    });

    it('a word or two is its echo only if just said', () => {
        expect(isEcho('the afternoon', SAID, 'Tomorrow it will rain in the afternoon.')).toBe(true);
        expect(isEcho('Stop.', SAID, SAID)).toBe(false);
        expect(isEcho('Stop.', 'Stop the timer?', 'Stop the timer?')).toBe(true);
    });

    it('nothing said is no echo', () => {
        expect(isEcho('hello there friend', '', '')).toBe(false);
        expect(isEcho('', SAID, SAID)).toBe(false);
    });
});
