import { describe, expect, it } from 'vitest';
import { sentenceEnds, speakable } from '../index.ts';

// Where sentences end and what is said of each (docs/read-aloud.md): the rules the server and the client both cut by.

describe('sentence ends', () => {
    it('ends at . ! ? … before a space, but not after an abbreviation, an initial, or inside a number', () => {
        const text = 'Hi there! Is it 3.5 kg? Yes, e.g. this one. J. Smith said so… Really.';
        expect(sentenceEnds(text).map((end) => text.slice(0, end).split(' ').at(-1))).toEqual(['there!', 'kg?', 'one.', 'so…']);
        expect(sentenceEnds('He said "Go." Then left.')).toEqual(['He said "Go."'.length]);
    });
});

describe('speakable', () => {
    it('keeps the words and drops the marks', () => {
        expect(speakable('## The **plan**')).toBe('The plan');
        expect(speakable('- Buy `milk` and _eggs_')).toBe('Buy milk and eggs');
        expect(speakable('1. See [the docs](https://x.y/z) or https://example.com now.')).toBe('See the docs or now.');
        expect(speakable('> Quoted <b>bold</b> 🎉 done')).toBe('Quoted bold done');
        expect(speakable('keep snake_case words')).toBe('keep snake_case words');
        expect(speakable('---')).toBe('');
        expect(speakable('   ')).toBe('');
    });
});
