// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { plainSpokenWords, sentenceOf, sentenceWords, wordsText, wrapWords } from '../src/components/spoken-words.ts';

function wrapped(html: string) {
    const root = document.createElement('div');
    root.innerHTML = html;
    return { root, ...wrapWords(root) };
}

/** Each sentence's text. */
function sentences(html: string): string[] {
    const { spoken } = wrapped(html);
    return spoken.starts.map((_, index) => wordsText(spoken, ...sentenceWords(spoken, index)));
}

describe('wrapWords', () => {
    it('puts each word in a span numbered in order, and the space after it in another, leaving the text as it was', () => {
        const { root, spoken, spans } = wrapped('<p>Hello <strong>bold</strong>, world.</p>');
        expect(root.textContent).toBe('Hello bold, world.');
        expect(spoken.words).toEqual(['Hello', 'bold', ',', 'world.']);
        expect(spoken.spaced).toEqual([false, true, false, true]);
        expect(spans.words.map((span) => span.dataset.word)).toEqual(['0', '1', '2', '3']);
        expect(spans.spaces.map((space) => space?.textContent ?? null)).toEqual([' ', null, ' ', null]);
        expect(wordsText(spoken, 0, 4)).toBe('Hello bold, world.');
    });

    it('cuts sentences where the server does, and at each block and line break', () => {
        expect(sentences('<p>Hi there! Is it 3.5 kg? Yes, e.g. this one.</p><ul><li>First item</li><li>Second</li></ul><p>One<br>Two</p>')).toEqual([
            'Hi there!',
            'Is it 3.5 kg?',
            'Yes, e.g. this one.',
            'First item',
            'Second',
            'One',
            'Two'
        ]);
    });

    it('leaves out code blocks, which are not read', () => {
        const { spoken } = wrapped('<p>Run it:</p><pre><code>npm test</code></pre><p>Done.</p>');
        expect(spoken.words).toEqual(['Run', 'it:', 'Done.']);
    });

    it('leaves out a Mermaid diagram, drawn or not: its code is a code block, as the server sees it', () => {
        const drawn =
            '<p>Flow:</p><div class="md-mermaid is-drawn"><svg><text>Start</text></svg></div><div class="md-mermaid is-failed"><pre><code>graph</code></pre><p class="md-mermaid-error">Not drawn</p></div><p>Done.</p>';
        expect(wrapped(drawn).spoken.words).toEqual(['Flow:', 'Done.']);
    });

    it('reads a table row as a line, its cells with a comma between, as the server says it', () => {
        const html =
            '<p>Prices:</p><table><thead><tr><th>Item</th><th>Cost</th></tr></thead>' +
            '<tbody><tr><td><strong>Big</strong> apple</td><td>3 dollars</td></tr><tr><td>Pear.</td><td></td><td>2</td></tr></tbody></table><p>Done.</p>';
        expect(sentences(html)).toEqual(['Prices:', 'Item, Cost', 'Big apple, 3 dollars', 'Pear.', '2', 'Done.']);
        const { root } = wrapped(html);
        // Each cell's words are in spans, to highlight.
        expect(root.querySelectorAll('td [data-word], th [data-word]')).toHaveLength(8);
    });

    it('cuts a long sentence with no end at a comma', () => {
        const long = `${'word '.repeat(70)}and then, ${'more '.repeat(20)}end`;
        const cut = sentences(`<p>${long}</p>`);
        expect(cut).toHaveLength(2);
        expect(cut[0]!.endsWith('then,')).toBe(true);
    });

    it('wraps again from scratch, as after the HTML changed', () => {
        const { root } = wrapped('<p>One two.</p>');
        const again = wrapWords(root);
        expect(again.spoken.words).toEqual(['One', 'two.']);
        expect(root.querySelectorAll('[data-word]')).toHaveLength(2);
        expect(root.querySelectorAll('[data-word] [data-word]')).toHaveLength(0);
    });

    it('finds the sentence a word is in', () => {
        const { spoken } = wrapped('<p>One two. Three four five. Six.</p>');
        expect([0, 1, 2, 4, 5].map((word) => sentenceOf(spoken, word))).toEqual([0, 0, 1, 1, 2]);
        expect(sentenceWords(spoken, 1)).toEqual([2, 5]);
    });
});

describe('plainSpokenWords', () => {
    it('cuts a plain text as the same text on screen is cut: sentences, and a line break starts one', () => {
        const spoken = plainSpokenWords('Hi there! Is it 3.5 kg?  Yes, e.g. this one.\n\nSecond line\r\nThird');
        expect(spoken.starts.map((_, index) => wordsText(spoken, ...sentenceWords(spoken, index)))).toEqual(['Hi there!', 'Is it 3.5 kg?', 'Yes, e.g. this one.', 'Second line', 'Third']);
        expect(spoken.spaced.slice(0, 3)).toEqual([false, true, true]);
        expect(plainSpokenWords('  \n ')).toEqual({ words: [], spaced: [], starts: [] });
    });
});
