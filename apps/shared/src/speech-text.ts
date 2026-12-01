// Where sentences end, and what of a sentence is said (docs/engines.md, Jarvis speaks; docs/read-aloud.md). The server
// cuts a reply into sentences with these as it streams; the client cuts what it reads aloud with them, so a sentence
// highlighted on screen is the sentence spoken.

/** Words ending in `.` that don't end a sentence. */
const ABBREVIATIONS = new Set(['e.g', 'i.e', 'etc', 'vs', 'mr', 'mrs', 'ms', 'dr', 'st', 'jr', 'sr', 'prof', 'approx', 'inc', 'ltd', 'no', 'fig', 'cf', 'al']);

/** A sentence longer than this with no end yet is cut at a comma or a space, so speech isn't held up. */
export const LONG_SENTENCE = 300;

/**
 * Where sentences end in `text`: the index just after each end (its punctuation and closing quotes, before the spaces).
 * An end is `.`, `!`, `?` or `…` followed by white space, except after an abbreviation or a single letter (`e.g.`, `J.`).
 * Numbers such as `3.5` never cut, since no space follows the point.
 */
export function sentenceEnds(text: string): number[] {
    const ends: number[] = [];
    for (const match of text.matchAll(/([.!?…]+)(["'”’)\]]*)(?=\s)/g)) {
        const at = match.index;
        if (match[1] === '.') {
            const word =
                /(\S+)$/
                    .exec(text.slice(0, at))?.[1]
                    ?.toLowerCase()
                    .replace(/^[("'“‘[]+/, '') ?? '';
            if (ABBREVIATIONS.has(word) || /^\p{L}$/u.test(word)) continue;
        }
        ends.push(at + match[0].length);
    }
    return ends;
}

/**
 * What goes between two cells of a table row read as one sentence, after a cell ending with `previous`: a comma, so
 * the voice pauses, unless the cell already ends with punctuation.
 */
export function cellJoin(previous: string): string {
    return /[.,;:!?…]["'”’)\]]*$/.test(previous) ? ' ' : ', ';
}

/**
 * A sentence as it should be heard: no Markdown marks (headings, list bullets, quotes, emphasis, code ticks), links and
 * images as their text, no bare URLs, HTML tags or emoji. Empty when nothing is left to say.
 */
export function speakable(markdown: string): string {
    const text = markdown
        .replace(/^\s*(#{1,6}|>+|[-*+]|\d+[.)])\s+/, '')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/https?:\/\/\S+/g, '')
        .replace(/<[^>]+>/g, '')
        .replace(/`+/g, '')
        .replace(/\*+|~~|(?<!\w)_+|_+(?!\w)/g, '')
        .replace(/\p{Extended_Pictographic}️?/gu, '')
        .replace(/\s+/g, ' ')
        .trim();
    return /[\p{L}\p{N}]/u.test(text) ? text : '';
}
