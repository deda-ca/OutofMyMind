import { describe, expect, it } from 'vitest';
import { addText, caret, edited, moveCursor, setPartial, startDictation, type DictationText } from '../src/pages/assistant/common/dictation-text.ts';

// Where dictated words go (docs/dictation.md, Using it).

/** The text with `|` where the next words go. */
const shown = (state: DictationText) => `${state.text.slice(0, state.at)}|${state.text.slice(state.at)}`;
const say = (state: DictationText, ...pieces: string[]) => pieces.reduce(addText, state);

describe('dictation text', () => {
    it('types the words at the cursor, as they come, with the spaces a word needs', () => {
        let state = startDictation('', 0);
        state = say(state, ' Hello', ' there', '.');
        expect(shown(state)).toBe('Hello there.|');
        expect(caret(state)).toBe(12);
    });

    it('goes in the middle of a text: a space before after a word, and after when a word follows', () => {
        expect(shown(say(startDictation('Buy milk today', 8), ' and bread'))).toBe('Buy milk and bread| today');
        expect(shown(say(startDictation('Buy milktoday', 8), 'and bread'))).toBe('Buy milk and bread| today');
        // Punctuation clings to the word before it.
        expect(shown(say(startDictation('Hello', 5), ', world'))).toBe('Hello, world|');
        // At the start of a line, no space.
        expect(shown(say(startDictation('Notes:\n', 7), ' first'))).toBe('Notes:\nfirst|');
    });

    it('shows a partial in place, replaced by the next and taken off by text for good', () => {
        let state = say(startDictation('', 0), 'Hello');
        state = setPartial(state, ' wor');
        expect(state.text).toBe('Hello wor');
        state = setPartial(state, ' world');
        expect(state.text).toBe('Hello world');
        expect(caret(state)).toBe(11);
        state = addText(state, ' world.');
        expect(shown(state)).toBe('Hello world.|');
        expect(state.partial).toBe(0);
        expect(setPartial(state, '').text).toBe('Hello world.');
    });

    it('a cursor moved during a sentence waits for its end; the next sentence starts there', () => {
        let state = say(startDictation('Intro. End.', 6), ' First');
        expect(shown(state)).toBe('Intro. First| End.');
        // The cursor goes to the very end while "First …" is being said.
        state = moveCursor(state, state.text.length);
        expect(caret(state)).toBe(state.text.length);
        state = say(state, ' part');
        expect(shown(state)).toBe('Intro. First part| End.');
        state = say(state, ' done.');
        // The sentence finished where it was; the cursor is now at the end.
        expect(shown(state)).toBe('Intro. First part done. End.|');
        state = say(state, ' Second.');
        expect(shown(state)).toBe('Intro. First part done. End. Second.|');
    });

    it('a cursor moved between sentences takes the next words at once, and moving back to the words changes nothing', () => {
        let state = say(startDictation('', 0), 'One.');
        state = moveCursor(state, 0);
        expect(shown(say(state, ' Zero.'))).toBe('Zero.| One.');

        let busy = say(startDictation('', 0), 'Still going');
        busy = moveCursor(busy, 0);
        busy = moveCursor(busy, busy.at);
        expect(busy.next).toBeNull();
        expect(shown(say(busy, ' on'))).toBe('Still going on|');
    });

    it('keeps a waiting cursor in place across a partial before it', () => {
        let state = say(startDictation('Tail', 0), 'Head');
        expect(shown(state)).toBe('Head| Tail');
        state = moveCursor(state, state.text.length);
        state = setPartial(state, ' still');
        expect(state.text).toBe('Head still Tail');
        expect(caret(state)).toBe(state.text.length);
    });
});

describe('typing while it listens', () => {
    it('what is said next goes after what was typed, at the cursor', () => {
        let state = say(startDictation('', 0), 'Hello');
        state = edited(state, 'Hello there', 11);
        expect(shown(state)).toBe('Hello there|');
        expect(shown(say(state, ' friend.'))).toBe('Hello there friend.|');
    });

    it('a fix earlier in the text moves the next words to the cursor; clicking back at the end moves them back', () => {
        let state = say(startDictation('', 0), 'Hello wrld');
        // Fixes the word, the cursor right after it.
        state = edited(state, 'Hello world', 10);
        expect(shown(state)).toBe('Hello worl|d');
        // Back to the end of the text (a click), then talks on.
        state = moveCursor(state, state.text.length);
        expect(shown(say(state, ' again.'))).toBe('Hello world again.|');
    });

    it('takes out the words not settled yet when the edit left them alone, and keeps them when it touched them', () => {
        const partial = setPartial(say(startDictation('', 0), 'Hello'), ' wor');
        expect(partial.text).toBe('Hello wor');
        // Typed before them: they go, the cursor stays after what was typed.
        const before = edited(partial, '!Hello wor', 1);
        expect(before).toMatchObject({ text: '!Hello', at: 1, partial: 0 });
        // Typed after them.
        expect(edited(partial, 'Hello worX', 10)).toMatchObject({ text: 'HelloX', at: 6, partial: 0 });
        // Typed inside them: they are the user's text now.
        expect(edited(partial, 'Hello wxr', 8)).toMatchObject({ text: 'Hello wxr', at: 8, partial: 0 });
    });

    it('deleting words and a text that did not change are handled', () => {
        const state = say(startDictation('', 0), 'One two three');
        expect(edited(state, 'One two ', 8)).toMatchObject({ text: 'One two ', at: 8 });
        expect(edited(state, state.text, 3)).toBe(state);
        expect(shown(say(edited(state, '', 0), 'Fresh start'))).toBe('Fresh start|');
    });
});
