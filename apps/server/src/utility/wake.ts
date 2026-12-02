// What a phrase says to Jarvis (docs/hands-free.md, The rules): its name, a dismissal, a new conversation, the name-only
// mode, and whether the words so far end a turn. Matched in code on the words heard, never by the model, so they are fast
// and always work. Transcripts vary in case and punctuation ("Jarvis,", "jarvis?"). Ported from Jarvis v1's wake.ts and
// controls.ts.

/** The name, and how live transcription sometimes hears it. */
const NAME = /\b(jarvis|jervis|javis)\b/i;
const NAME_ALL = /\b(jarvis|jervis|javis)\b/gi;

/** Words that, with the name, mean "you can go" ("thanks, Jarvis"). */
const DISMISS_WITH_NAME = [
    /\b(thanks|thank you|cheers)\b[\s,.!]*(jarvis)?[\s,.!]*$/i,
    /\b(that'?s all|that is all|that'?ll be all|goodbye|bye|good night|dismissed)\b/i,
    /\bjarvis\b[\s,.!]*(go to sleep|sleep|stop listening|that'?s all|you can go|dismissed)\b/i,
    /\b(go to sleep|stop listening|you can go)\b/i
];

/** In a conversation, these end it without the name. */
const DISMISS_ALONE =
    /^[\s,.!]*(ok(ay)?[\s,.!]*)?(thanks|thank you)?[\s,.!]*(that'?s all|that is all|that'?ll be all|goodbye|bye|never ?mind|stop listening|go to sleep|dismissed|i'?m done|we'?re done)[\s,.!]*$/i;

/** One space between words, the ends trimmed, and the name spelled as the rules expect. */
function normalise(text: string): string {
    return text.trim().replace(/\s+/g, ' ').replace(NAME_ALL, 'Jarvis');
}

/** Lower case, apostrophes straight, the name and the words around it taken out, only letters and spaces: for the short commands. */
function bare(text: string, extra?: RegExp): string {
    let words = normalise(text)
        .toLowerCase()
        .replace(/[’']/g, "'")
        .replace(/\b(hey |ok |okay )?jarvis\b/g, ' ');
    if (extra) words = words.replace(extra, ' ');
    return words
        .replace(/[^a-z' ]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/** The phrase says Jarvis's name. */
export function hasName(text: string): boolean {
    return NAME.test(text);
}

/** The phrase without the name ("Jarvis, what time is it?" → "what time is it?"). */
export function withoutName(text: string): string {
    return normalise(text)
        .replace(/\b(hey|hi|ok|okay)?[\s,]*jarvis\b[\s,.!?]*/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/** Just "Jarvis" (or "Hey Jarvis"), with nothing asked. */
export function isNameOnly(text: string): boolean {
    return hasName(text) && withoutName(text).replace(/[^\p{L}\p{N}]/gu, '').length === 0;
}

/**
 * The phrase dismisses Jarvis. Idle: only with the name ("thanks, Jarvis"). In a conversation: also the short phrases alone
 * ("that's all"). A dismissal is short and asks nothing: "Jarvis, thanks for the reminder, what's next?" is a request.
 */
export function isDismissal(text: string, inConversation: boolean): boolean {
    const said = normalise(text);
    if (inConversation && DISMISS_ALONE.test(said)) return true;
    if (!hasName(said)) return false;
    if (said.includes('?') || withoutName(said).split(' ').length > 6) return false;
    return DISMISS_WITH_NAME.some((pattern) => pattern.test(said));
}

/** "Jarvis, new conversation", "start over": a new conversation. */
export function isNewConversation(text: string): boolean {
    const said = bare(text, /\b(please|now)\b/g);
    if (!said || said.split(' ').length > 7) return false;
    return /^((let's |let us |can we |can you )?(start|begin|open|make|create) )?(a )?(new|fresh) (session|conversation|chat)$/.test(said) || /^(let's )?start (over|afresh|fresh)$/.test(said);
}

/**
 * "Jarvis, only when I say your name" → `name-only` (no follow-ups: every request needs the name); "normal mode", "listen
 * for follow-ups again" → `follow-ups`; anything else null.
 */
export function listenMode(text: string): 'name-only' | 'follow-ups' | null {
    const said = bare(text, /\b(please|now|from now on|for now)\b/g);
    if (!said || said.split(' ').length > 10) return null;
    if (
        /^(only (answer |respond |listen )?(when|if) i (say|use|call) your name|(use )?wake word only|wake word mode|name only( mode)?|only when called|stand by|standby|wait (until|till) i (say|call) your name)$/.test(
            said
        )
    )
        return 'name-only';
    if (/^(normal mode|back to normal|follow ups on|(you can )?listen (for follow ups )?again|(turn )?follow ups (back )?on|end wake word( only)?( mode)?)$/.test(said)) return 'follow-ups';
    return null;
}

/** Words that leave a sentence open: the speaker is still thinking. */
const OPEN_ENDING = /\b(and|or|but|so|because|then|um+|uh+|er+|erm|like|the|a|an|to|of|with|for|if|that|which|is|are|i|my|your)$/i;

/**
 * The words so far end a turn: they finish a sentence (`.`, `?`, `!`, perhaps closed by a quote) and don't stop on a word
 * that leaves it open. Otherwise the speaker may go on after a pause to think (`pauseMid`).
 */
export function endsTurn(text: string): boolean {
    const said = text.trim();
    if (!/[.?!…]["'”’)\]]*$/.test(said)) return false;
    return !OPEN_ENDING.test(said.replace(/[.?!…"'”’)\]]+$/, '').trim());
}

/** A spoken control of what Jarvis is saying: stop (it can go on), go on, or say it again. */
export type Control = 'stop' | 'continue' | 'repeat';

const CONTROLS: [Control, RegExp][] = [
    [
        'stop',
        /^(stop|stop (it|that|talking|there|please)|please stop|quiet|be quiet|quiet please|silence|shush|hush|shut up|enough|that'?s enough|ok(ay)? that'?s enough|pause|wait|wait a (second|sec|moment|minute)|hold on|hang on|one (second|sec|moment))$/
    ],
    ['continue', /^(continue|please continue|go on|go ahead|keep going|carry on|resume|proceed|keep talking|you can (continue|go on)|ok(ay)? (continue|go on|go ahead)|and then)$/],
    [
        'repeat',
        /^(repeat|repeat (that|it|please)|please repeat|say (that|it) again|can you (repeat that|say that again)|come again|pardon|pardon me|what was that|what did you say|one more time|again)$/
    ]
];

/** The control a short phrase is ("stop", "Jarvis, say that again"), or null. The name, "please", "okay" and punctuation don't count. */
export function control(text: string): Control | null {
    const said = bare(text);
    if (!said || said.split(' ').length > 6) return null;
    for (const [name, pattern] of CONTROLS) if (pattern.test(said)) return name;
    return null;
}
