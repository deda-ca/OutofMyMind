// Jarvis's own voice, heard back (docs/hands-free.md, Interrupting): the microphone hears the speakers, and the browser's
// echo cancellation doesn't always take it out. A phrase whose words are the words Jarvis was saying is its echo, not
// someone talking. Matched on words: lower case, letters and digits.

/** The words of a text, for matching. */
export function echoWords(text: string): string[] {
    return text
        .toLowerCase()
        .replace(/[’']/g, '')
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean);
}

/** The most words of `heard`, in a row, that are also in a row in `said`. */
function longestRun(heard: string[], said: string[]): number {
    let best = 0;
    let previous = new Array<number>(said.length + 1).fill(0);
    for (let i = 1; i <= heard.length; i++) {
        const row = new Array<number>(said.length + 1).fill(0);
        for (let j = 1; j <= said.length; j++) {
            if (heard[i - 1] === said[j - 1]) {
                row[j] = previous[j - 1]! + 1;
                if (row[j]! > best) best = row[j]!;
            }
        }
        previous = row;
    }
    return best;
}

/**
 * The phrase is Jarvis's echo: at least half its words (and three) are Jarvis's words in a row, or, for a phrase of one or
 * two words, they all are and were said just now (`recent`). `said`: what Jarvis said lately, `recent`: in the last moments.
 */
export function isEcho(heard: string, said: string, recent: string): boolean {
    const words = echoWords(heard);
    if (words.length === 0) return false;
    if (words.length <= 2) {
        const now = new Set(echoWords(recent));
        return words.every((word) => now.has(word));
    }
    // Transcription differs a little from the text (a word missed or heard wrong), so half of it in a row is enough.
    const saidWords = echoWords(said);
    if (saidWords.length === 0) return false;
    return longestRun(words, saidWords) >= Math.max(3, Math.ceil(words.length * 0.5));
}
