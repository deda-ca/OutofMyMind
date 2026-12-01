// Where dictated words go in the message box (docs/dictation.md, Using it): at the cursor, as they are said. Moving the
// cursor while a sentence is being said lets that sentence finish where it was; the next one starts at the new place.
// Plain functions of the text, so the rules are tested apart from the page.

/** The message box while it is dictated into. Positions are in `text`, which includes the partial. */
export interface DictationText {
    text: string;
    /** Where the next words go: just after the last ones. */
    at: number;
    /** The words not settled yet (a model that revises), shown at `at`: their length in `text`, with any space added. */
    partial: number;
    /** A sentence is under way at `at`: a cursor moved now waits for its end. */
    midSentence: boolean;
    /** Where the cursor was moved to while a sentence was being said, in the text without the partial; null: none. */
    next: number | null;
    /**
     * The next words follow the model's own last words, at the same place: they go in as the model sent them. A model
     * sends pieces of words ("ad", "d those"), each with its own spaces, so a space added between pieces would split
     * words. False where the words first meet other text: the start, a moved cursor, an edit.
     */
    joined: boolean;
}

/** Ends a sentence: `.`, `!`, `?` or `…` (perhaps closed by a quote or bracket), or a line end. */
const SENTENCE_END = /(?:[.!?…]["'”’)\]]*|\n)\s*$/;
/** Punctuation that follows a word with no space. */
const CLINGS = /^[.,!?;:…%)\]}'’”]/;
/** A sentence's end right before, and a new sentence starting: a model that writes in windows may leave out the space. */
const ENDS_SENTENCE = /[.!?…]["'”’)\]]*$/;
const STARTS_SENTENCE = /^\p{Lu}/u;

/** Dictation starts with the cursor at `cursor` (clamped to the text). */
export function startDictation(text: string, cursor: number): DictationText {
    return { text, at: Math.max(0, Math.min(cursor, text.length)), partial: 0, midSentence: false, next: null, joined: false };
}

/**
 * `words` as they go in at `at` of `text`. No space at the start of the text or a line, or after one (a model's pieces may
 * both bring one). Where they meet other text (not `joined`): a space before them when they follow a word (unless they
 * start with punctuation). Following the model's own words (`joined`): as sent, but for a sentence after a sentence's end.
 * A space after them when a word follows. Returns what to insert and how much of it is before `at`'s next position (the
 * space after isn't: the next words go before it).
 */
function spaced(text: string, at: number, words: string, joined: boolean): { insert: string; advance: number } {
    const before = text[at - 1];
    const after = text[at];
    // Some models put two spaces after a sentence (Nemotron: "done.  So").
    let insert = words.replace(/ {2,}/g, ' ');
    if (before === undefined || /\s/.test(before)) insert = insert.replace(/^[ \t]+/, '');
    else if (joined) {
        if (STARTS_SENTENCE.test(insert) && ENDS_SENTENCE.test(text.slice(0, at))) insert = ` ${insert}`;
    } else if (!/^\s/.test(insert) && !CLINGS.test(insert)) insert = ` ${insert}`;
    const advance = insert.length;
    if (after !== undefined && !/\s/.test(after) && insert !== '' && !/\s$/.test(insert) && !CLINGS.test(after)) insert += ' ';
    return { insert, advance };
}

/** The text without the partial. */
function settled(state: DictationText): DictationText {
    if (state.partial === 0) return state;
    return { ...state, text: state.text.slice(0, state.at) + state.text.slice(state.at + state.partial), partial: 0 };
}

/**
 * Words recognised for good: in at `at` (in place of the partial). When they end a sentence and the cursor was moved
 * meanwhile, the next words go there.
 */
export function addText(state: DictationText, words: string): DictationText {
    const base = settled(state);
    const { insert, advance } = spaced(base.text, base.at, words, base.joined);
    if (insert === '') return base;
    const text = base.text.slice(0, base.at) + insert + base.text.slice(base.at);
    let next = base.next;
    // The place the cursor moved to is after these words: it moves with the text.
    if (next !== null && next >= base.at) next += insert.length;
    const at = base.at + advance;
    const ended = SENTENCE_END.test(words);
    if (ended && next !== null) return { text, at: next, partial: 0, midSentence: false, next: null, joined: false };
    return { text, at, partial: 0, midSentence: !ended, next, joined: true };
}

/** The words after those, not settled yet: shown at `at`, in place of the last partial (empty: none). */
export function setPartial(state: DictationText, words: string): DictationText {
    const base = settled(state);
    if (words.trim() === '') return base;
    const { insert } = spaced(base.text, base.at, words, base.joined);
    return { ...base, text: base.text.slice(0, base.at) + insert + base.text.slice(base.at), partial: insert.length };
}

/**
 * The cursor was moved to `cursor` (a click, an arrow key). Between sentences the next words go there at once; during one,
 * once it ends. Back at `at` (or in the partial): nothing changes.
 */
export function moveCursor(state: DictationText, cursor: number): DictationText {
    const end = state.at + state.partial;
    if (cursor >= state.at && cursor <= end) return state.next === null ? state : { ...state, next: null };
    // In the text without the partial.
    const place = Math.max(0, cursor > end ? cursor - state.partial : cursor);
    if (!state.midSentence) {
        const base = settled(state);
        const at = Math.min(place, base.text.length);
        return { ...base, at, next: null, joined: base.joined && at === base.at };
    }
    return { ...state, next: place };
}

/**
 * The user typed, pasted or deleted while listening: `text` is the box now and `cursor` where the cursor is. What is said
 * next goes at the cursor, so they can pause, fix something, and talk on from there. The words not settled yet (a model
 * that revises) are taken out when the edit left them alone, since the model sends them again; when it touched them, they
 * stay as the user left them.
 */
export function edited(state: DictationText, text: string, cursor: number): DictationText {
    if (text === state.text) return state;
    const before = state.text;
    // The ends of the text the edit left alone.
    const most = Math.min(before.length, text.length);
    let start = 0;
    while (start < most && before[start] === text[start]) start++;
    let end = 0;
    while (end < most - start && before[before.length - 1 - end] === text[text.length - 1 - end]) end++;
    const oldEnd = before.length - end;
    const from = state.at;
    const to = state.at + state.partial;

    let next = text;
    let place = cursor;
    if (state.partial > 0 && (oldEnd <= from || start >= to)) {
        const partialAt = oldEnd <= from ? from + (text.length - before.length) : from;
        next = text.slice(0, partialAt) + text.slice(partialAt + state.partial);
        if (place > partialAt) place = Math.max(partialAt, place - state.partial);
    }
    return { text: next, at: Math.max(0, Math.min(place, next.length)), partial: 0, midSentence: false, next: null, joined: false };
}

/** Where the textarea's cursor goes after a change: after the words, or where the user moved it while it waits there. */
export function caret(state: DictationText): number {
    if (state.next === null) return state.at + state.partial;
    return state.next > state.at ? state.next + state.partial : state.next;
}

/** What `placeCaret` needs of a text box. */
export interface CaretBox {
    value: string;
    scrollTop: number;
    readonly scrollHeight: number;
    setSelectionRange(start: number, end: number): void;
}

/**
 * Puts the cursor at `at` after the box's text changed, and scrolls the box to its end when the cursor is at the end, so the
 * words being said stay in view as they pass the box's bottom. (A browser doesn't scroll for a cursor set in code; with the
 * cursor moved into the middle, the box stays where it is.)
 */
export function placeCaret(box: CaretBox, at: number): void {
    box.setSelectionRange(at, at);
    if (at >= box.value.length) box.scrollTop = box.scrollHeight;
}
