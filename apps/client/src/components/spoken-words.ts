import { LONG_SENTENCE, cellJoin, sentenceEnds } from '@jarvis/shared';

// A text on screen as it is read aloud (docs/read-aloud.md): its words, each in a span to highlight, cut into sentences
// by the rules the server speaks by (`sentenceEnds`, in `@jarvis/shared`). Code blocks are not read, as the server
// doesn't speak them; a table row is a line, its cells said with a comma between, as the server says a row.

/** The words of a text, in order, and where its sentences start. Plain data: the reader works on indexes only. */
export interface SpokenWords {
    /** Each word as shown. */
    words: string[];
    /** Whether a space comes before each word (`**bold**,` is two words with none between). */
    spaced: boolean[];
    /** The index of each sentence's first word, in order (the first is 0). Empty when there are no words. */
    starts: number[];
    /** Whether each word starts a table cell after another in its row: said after a comma (`cellJoin`). Absent: none does. */
    cells?: boolean[];
}

/** The spans on screen: each word's, and the space after each word (null when none follows), to highlight. */
export interface WordSpans {
    words: HTMLElement[];
    spaces: (HTMLElement | null)[];
}

/** Each of these starts a sentence; a line break does too, as a line end does for the server. A table row is one line. */
const BLOCK = 'p,li,h1,h2,h3,h4,h5,h6,blockquote,dt,dd,figcaption,tr';
/** A table cell: the words of a row's next cell follow a comma. */
const CELL = 'td,th';
/** Not read: code, and Mermaid diagrams (their code or their drawing). */
const SKIP = 'pre,script,style,.md-mermaid';
/** A sentence never runs past this (the speech route takes 500 characters). */
const HARD_LIMIT = 450;

/**
 * Wraps each word under `root` in a span (`data-word` is its index) and the white space after it in another, then cuts
 * the words into sentences. Run it again after the HTML changes; spans of an earlier run are taken out first.
 */
export function wrapWords(root: HTMLElement): { spoken: SpokenWords; spans: WordSpans } {
    for (const span of root.querySelectorAll('span[data-word], span[data-space]')) span.replaceWith(...span.childNodes);
    root.normalize();

    // The text to read, and where lines break: each text node with its block, in order.
    const pieces: { node: Text; block: Element | null; cell: Element | null; broken: boolean }[] = [];
    const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
        acceptNode: (node) => (node instanceof Element && node.matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
    });
    let broken = false;
    while (walker.nextNode()) {
        const node = walker.currentNode;
        if (node instanceof Element) {
            if (node.tagName === 'BR') broken = true;
            continue;
        }
        if (!node.nodeValue?.trim()) continue;
        const parent = node.parentElement;
        pieces.push({ node: node as Text, block: parent?.closest(BLOCK) ?? null, cell: parent?.closest(CELL) ?? null, broken });
        broken = false;
    }

    const spoken: SpokenWords = { words: [], spaced: [], starts: [], cells: [] };
    const spans: WordSpans = { words: [], spaces: [] };
    /** Where a new sentence must start (a new block or a line break), by word index. */
    const lineStarts = new Set<number>();
    let block: Element | null | undefined;
    let cell: Element | null = null;
    let pendingSpace = false;
    for (const piece of pieces) {
        /** This piece starts a line, and has no word yet: white space before its first word belongs to no sentence. */
        let lineStart = false;
        /** This piece starts a cell after another in its row: its first word follows a comma. */
        let cellStart = false;
        if (piece.block !== block || piece.broken) {
            lineStarts.add(spoken.words.length);
            block = piece.block;
            pendingSpace = false;
            lineStart = true;
        } else if (piece.cell && piece.cell !== cell) cellStart = true;
        cell = piece.cell;
        const fragment = root.ownerDocument.createDocumentFragment();
        for (const token of piece.node.nodeValue!.split(/(\s+)/)) {
            if (!token) continue;
            if (/^\s+$/.test(token)) {
                const last = spans.words.length - 1;
                // White space after a word in the same line: its own span, highlighted with the sentence.
                if (last >= 0 && spans.spaces[last] === null && !lineStart) {
                    const space = span(root, 'data-space', token);
                    spans.spaces[last] = space;
                    fragment.append(space);
                } else fragment.append(token);
                pendingSpace = true;
                continue;
            }
            const word = span(root, 'data-word', token);
            word.dataset.word = String(spoken.words.length);
            spoken.spaced.push(pendingSpace || cellStart);
            spoken.cells!.push(cellStart);
            spoken.words.push(token);
            spans.words.push(word);
            spans.spaces.push(null);
            fragment.append(word);
            pendingSpace = false;
            lineStart = false;
            cellStart = false;
        }
        piece.node.replaceWith(fragment);
    }
    spoken.starts = cutSentences(spoken, lineStarts);
    return { spoken, spans };
}

/**
 * A plain text's words and sentences, cut as `wrapWords` cuts the same text on screen (a line break starts a sentence):
 * for a text that is no page to be read from, such as what is in the message box, read back before it is sent.
 */
export function plainSpokenWords(text: string): SpokenWords {
    const spoken: SpokenWords = { words: [], spaced: [], starts: [] };
    const lineStarts = new Set<number>();
    for (const line of text.split(/\r?\n/)) {
        const found = line.split(/\s+/).filter(Boolean);
        if (found.length === 0) continue;
        lineStarts.add(spoken.words.length);
        found.forEach((word, index) => {
            spoken.words.push(word);
            spoken.spaced.push(index > 0);
        });
    }
    spoken.starts = cutSentences(spoken, lineStarts);
    return spoken;
}

function span(root: HTMLElement, attribute: string, text: string): HTMLElement {
    const element = root.ownerDocument.createElement('span');
    element.setAttribute(attribute, '');
    element.textContent = text;
    return element;
}

/** The text of words `from` to `to` (not included), spaced as on screen; table cells with a comma between. */
export function wordsText(spoken: SpokenWords, from: number, to: number): string {
    let text = '';
    for (let index = from; index < to; index++) text += (index > from ? gap(spoken, index, text) : '') + spoken.words[index];
    return text;
}

/** What comes before word `index` after `text`: a comma at a table cell, else a space if there is one on screen. */
function gap(spoken: SpokenWords, index: number, text: string): string {
    return spoken.cells?.[index] ? cellJoin(text) : spoken.spaced[index] ? ' ' : '';
}

/**
 * Where each sentence starts: at each line start, and after each sentence end in a line. A sentence with no end that runs
 * past `LONG_SENTENCE` is cut after a word ending in a comma (or `;`, `:`, a dash, or a table cell), and past `HARD_LIMIT`
 * anywhere.
 */
function cutSentences(spoken: SpokenWords, lineStarts: Set<number>): number[] {
    const starts: number[] = [];
    const lines = [...lineStarts].sort((a, b) => a - b);
    for (let line = 0; line < lines.length; line++) {
        const from = lines[line]!;
        const to = lines[line + 1] ?? spoken.words.length;
        if (from >= to) continue;
        // Each word's end, in the line's text.
        const ends = new Set(sentenceEnds(`${wordsText(spoken, from, to)} `));
        /** The line's text to the current word's end, and where the sentence starts in it. */
        let text = '';
        let sentenceAt = 0;
        starts.push(from);
        for (let index = from; index + 1 < to; index++) {
            text += (index > from ? gap(spoken, index, text) : '') + spoken.words[index]!;
            const at = text.length;
            const length = at - sentenceAt;
            if (ends.has(at) || (length > LONG_SENTENCE && (/[,;:—–]$/.test(spoken.words[index]!) || spoken.cells?.[index + 1])) || length > HARD_LIMIT) {
                starts.push(index + 1);
                sentenceAt = at;
            }
        }
    }
    return starts;
}

/** The sentence word `word` is in. */
export function sentenceOf(spoken: SpokenWords, word: number): number {
    let low = 0;
    let high = spoken.starts.length - 1;
    while (low < high) {
        const middle = (low + high + 1) >> 1;
        if (spoken.starts[middle]! <= word) low = middle;
        else high = middle - 1;
    }
    return low;
}

/** Sentence `sentence`'s words: its first, and the one after its last. */
export function sentenceWords(spoken: SpokenWords, sentence: number): [number, number] {
    return [spoken.starts[sentence] ?? spoken.words.length, spoken.starts[sentence + 1] ?? spoken.words.length];
}
