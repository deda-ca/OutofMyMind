// What a phrase says to Jarvis (docs/hands-free.md, The phrases): its name, a dismissal, a control, a new conversation,
// the name-only mode, and whether the words so far end a turn. Matched in code on the words heard, never by the model, so
// they are fast and always work. The phrases are settings (`listen.phrases`), so they can be added to, or written for
// another language; the defaults are English, ported from Jarvis v1's wake.ts and controls.ts.
//
// A phrase is matched whole, on its words: lower case, without punctuation or apostrophes ("That's all." is "thats all"),
// with the name and the filler words ("please", "okay") taken out. A listed phrase may hold choices: `(a|b)` is one of
// them, `[a|b]` one of them or nothing, and `a|b` at the top is two phrases.

/** What a list of phrases is for (`listen.phrases`). */
export interface PhraseSettings {
    /** Jarvis's name: the wake words, and how the transcription sometimes spells them. */
    names: string[];
    /** Words that don't count around a phrase ("please", "okay"). */
    fillers: string[];
    /** End a conversation, alone or with the name ("that's all"). */
    dismiss: string[];
    /** End a conversation only with the name, or with a phrase of `dismiss` ("thanks, Jarvis"). */
    dismissWithName: string[];
    /** Stop what Jarvis is saying (it can go on). */
    stop: string[];
    /** Go on from where it stopped. */
    continue: string[];
    /** Say the last reply again. */
    repeat: string[];
    /** Start a new conversation. */
    newConversation: string[];
    /** Only answer to the name: no follow-ups. */
    nameOnly: string[];
    /** Follow-ups again. */
    followUps: string[];
    /** Stop writing the transcript: off the record (docs/scribe.md), until said otherwise or the next day. */
    offRecord: string[];
    /** Write it again: back on the record. */
    onRecord: string[];
    /** End the meeting going on: the one thing said to Jarvis that it acts on during a meeting (docs/scribe.md). */
    meetingEnd: string[];
    /** A last word that leaves a sentence open: the speaker is still thinking. */
    openEndings: string[];
    /** Yes, to a tool that asks first on a device (docs/android.md): "Send it? Say yes or no." */
    yes: string[];
    /** No, to the same. */
    no: string[];
}

/** The defaults: English. */
export const DEFAULT_PHRASES: PhraseSettings = {
    names: ['jarvis', 'jervis', 'javis'],
    fillers: ['please', 'now', 'for now', 'from now on', 'ok', 'okay', 'hey', 'hi', 'oh', 'so', 'well', 'um', 'uh', 'alright', 'all right'],
    dismiss: ["that's all", 'that is all', "that'll be all", 'goodbye', 'bye', 'never mind', 'nevermind', '[you can] stop listening [to me]', 'go to sleep', 'dismissed', "i'm done", "we're done"],
    dismissWithName: ['thanks', 'thank you', 'cheers', 'good night', 'sleep', 'you can go'],
    stop: [
        'stop [it|that|talking|there]',
        'quiet',
        'be quiet',
        'silence',
        'shush',
        'hush',
        'shut up',
        "[that's] enough",
        'pause',
        'wait',
        'wait a (second|sec|moment|minute)',
        'hold on',
        'hang on',
        'one (second|sec|moment)'
    ],
    continue: ['continue', 'go on', 'go ahead', 'keep going', 'carry on', 'resume', 'proceed', 'keep talking', 'you can (continue|go on)', 'and then'],
    repeat: ['repeat [that|it]', 'say (that|it) again', 'can you (repeat that|say that again)', 'come again', 'pardon [me]', 'what was that', 'what did you say', 'one more time', 'again'],
    newConversation: ["[let's|let us|can we|can you] [start|begin|open|make|create] [a] (new|fresh) (session|conversation|chat)", "[let's] start (over|afresh|fresh)"],
    nameOnly: [
        'only [answer|respond|listen] (when|if) i (say|use|call) your name',
        '[use] wake word only',
        'wake word mode',
        'name only [mode]',
        'only when called',
        'stand by',
        'standby',
        'wait (until|till) i (say|call) your name'
    ],
    followUps: ['normal mode', 'back to normal', 'follow ups on', '[you can] listen [for follow ups] again', '[turn] follow ups [back] on', 'end wake word [only] [mode]'],
    offRecord: ["[this is|this is all|we're|we are|let's go|let us go|go] off the record", 'stop (taking|making|writing) notes', "(don't|do not) (write|take) (this|that) down"],
    onRecord: ["[we're|we are|let's go|let us go|go] [back] on the record", '(take|start taking|resume taking|start making) notes [again]', '(you can|start) (write|writing) [again]'],
    meetingEnd: [
        '(end|close|stop|finish) [the|this] meeting',
        '[the|this] meeting is (over|done|finished|closed)',
        "(that's|that is) (it|all) for (the|this) meeting",
        "(we're|we are) done with [the|this] meeting"
    ],
    openEndings: [
        'and',
        'or',
        'but',
        'so',
        'because',
        'then',
        'um',
        'umm',
        'uh',
        'uhh',
        'er',
        'erm',
        'hmm',
        'like',
        'the',
        'a',
        'an',
        'to',
        'of',
        'with',
        'for',
        'if',
        'that',
        'which',
        'is',
        'are',
        'i',
        'my',
        'your'
    ],
    yes: ['yes', 'yeah', 'yep', 'yup', 'sure', '(do|send|buy|post) it', 'go ahead', '[yes] (allow|approve) it', 'of course', 'correct', 'affirmative'],
    no: ['no', 'nope', 'nah', "(don't|do not) [do|send|buy|post] [it]", 'cancel [it]', '(deny|refuse) it', 'no way', 'negative']
};

/** The most phrases one listed phrase may stand for, once its choices are expanded. */
const EXPANSIONS_MAX = 1000;

/** Text as it is matched: lower case, apostrophes out, only letters, digits and single spaces. */
function plain(text: string): string {
    return text
        .normalize('NFKC')
        .toLowerCase()
        .replace(/['’`]/g, '')
        .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/** The words of a text, as they are matched. */
function words(text: string): string[] {
    const said = plain(text);
    return said ? said.split(' ') : [];
}

/** Where the bracket opened at `open` closes; throws when it doesn't, or closes with the other kind. */
function closing(pattern: string, open: number): number {
    const stack: string[] = [];
    for (let at = open; at < pattern.length; at++) {
        const char = pattern[at]!;
        if (char === '(' || char === '[') stack.push(char === '(' ? ')' : ']');
        else if (char === ')' || char === ']') {
            if (stack.pop() !== char) throw new Error(`"${pattern}": a "${char}" that doesn't close what was opened`);
            if (stack.length === 0) return at;
        }
    }
    throw new Error(`"${pattern}": a "${pattern[open]}" that is never closed`);
}

/** The parts of a pattern between its `|`s outside brackets. */
function choices(pattern: string): string[] {
    const parts: string[] = [];
    let depth = 0;
    let from = 0;
    for (let at = 0; at < pattern.length; at++) {
        const char = pattern[at];
        if (char === '(' || char === '[') depth++;
        else if (char === ')' || char === ']') depth--;
        else if (char === '|' && depth === 0) {
            parts.push(pattern.slice(from, at));
            from = at + 1;
        }
    }
    parts.push(pattern.slice(from));
    return parts;
}

/** Every phrase a pattern stands for ("stop [it|that]" → "stop ", "stop it", "stop that"); throws on a malformed one. */
function expand(pattern: string): string[] {
    const parts = choices(pattern);
    if (parts.length > 1) return parts.flatMap(expand);
    const open = pattern.search(/[([]/);
    const stray = pattern.search(/[)\]]/);
    if (stray >= 0 && (open < 0 || stray < open)) throw new Error(`"${pattern}": a "${pattern[stray]}" that was never opened`);
    if (open < 0) return [pattern];
    const close = closing(pattern, open);
    const options = choices(pattern.slice(open + 1, close)).flatMap(expand);
    if (pattern[open] === '[') options.push('');
    const rest = expand(pattern.slice(close + 1));
    const head = pattern.slice(0, open);
    if (options.length * rest.length > EXPANSIONS_MAX) throw new Error(`"${pattern}": stands for more than ${EXPANSIONS_MAX} phrases`);
    return options.flatMap((option) => rest.map((tail) => `${head}${option}${tail}`));
}

/** What is wrong with a listed phrase (its brackets, or too many choices), or null. For the settings' check. */
export function phraseProblem(pattern: string): string | null {
    try {
        if (!expand(pattern).some((phrase) => plain(phrase))) return `"${pattern}" has no words`;
        return null;
    } catch (error) {
        return (error as Error).message;
    }
}

/** A list of patterns as the phrases they stand for, as matched. */
function phraseSet(patterns: readonly string[]): Set<string> {
    return new Set(patterns.flatMap(expand).map(plain).filter(Boolean));
}

/** A list of patterns as word sequences, the longest first (to take out of a phrase). */
function sequences(patterns: readonly string[]): string[][] {
    return [...phraseSet(patterns)].map((phrase) => phrase.split(' ')).sort((a, b) => b.length - a.length);
}

/** The words without every one of the sequences, wherever they are. */
function without(tokens: string[], remove: string[][]): string[] {
    const out: string[] = [];
    for (let at = 0; at < tokens.length;) {
        const found = remove.find((sequence) => sequence.every((word, index) => tokens[at + index] === word));
        if (found) at += found.length;
        else out.push(tokens[at++]!);
    }
    return out;
}

/** The most words in a phrase of the set. */
function longest(set: Set<string>): number {
    return Math.max(0, ...[...set].map((phrase) => phrase.split(' ').length));
}

/** A spoken control of what Jarvis is saying: stop (it can go on), go on, or say it again. */
export type Control = 'stop' | 'continue' | 'repeat';

/** The phrases of hands-free, from the settings, ready to match. */
export class ListenPhrases {
    private readonly names: string[][];
    private readonly fillers: string[][];
    private readonly dismiss: Set<string>;
    private readonly dismissWithName: Set<string>;
    private readonly dismissWords: number;
    private readonly controls: [Control, Set<string>][];
    private readonly newConversation: Set<string>;
    private readonly nameOnly: Set<string>;
    private readonly followUps: Set<string>;
    private readonly offRecord: Set<string>;
    private readonly onRecord: Set<string>;
    private readonly meetingEnd: Set<string>;
    private readonly openEndings: Set<string>;
    private readonly yes: Set<string>;
    private readonly no: Set<string>;

    /** Throws on a malformed phrase: the settings' check (`phraseProblem`) finds them first. */
    constructor(settings: PhraseSettings = DEFAULT_PHRASES) {
        this.names = sequences(settings.names);
        this.fillers = sequences(settings.fillers);
        this.dismiss = phraseSet(settings.dismiss);
        this.dismissWithName = phraseSet(settings.dismissWithName);
        this.dismissWords = Math.max(longest(this.dismiss), longest(this.dismissWithName));
        this.controls = [
            ['stop', phraseSet(settings.stop)],
            ['continue', phraseSet(settings.continue)],
            ['repeat', phraseSet(settings.repeat)]
        ];
        this.newConversation = phraseSet(settings.newConversation);
        this.nameOnly = phraseSet(settings.nameOnly);
        this.followUps = phraseSet(settings.followUps);
        this.offRecord = phraseSet(settings.offRecord);
        this.onRecord = phraseSet(settings.onRecord);
        this.meetingEnd = phraseSet(settings.meetingEnd);
        this.openEndings = phraseSet(settings.openEndings);
        this.yes = phraseSet(settings.yes);
        this.no = phraseSet(settings.no);
    }

    /** The phrase says Jarvis's name. */
    hasName(text: string): boolean {
        const tokens = words(text);
        return without(tokens, this.names).length < tokens.length;
    }

    /** Just "Jarvis" (or "Hey Jarvis"), with nothing asked. */
    isNameOnly(text: string): boolean {
        return this.hasName(text) && this.core(text).length === 0;
    }

    /**
     * The phrase dismisses Jarvis. Idle: only with the name ("thanks, Jarvis"). In a conversation: also the phrases of
     * `dismiss` alone ("that's all"). A dismissal is only dismissals, one after another ("okay, thank you, goodbye"), and
     * asks nothing: "Jarvis, thanks for the reminder, what's next?" is a request.
     */
    isDismissal(text: string, inConversation: boolean): boolean {
        if (/[?？¿]/.test(text)) return false;
        const named = this.hasName(text);
        if (!named && !inConversation) return false;
        const tokens = this.core(text);
        if (!tokens.length) return false;
        // reach[i]: the first i words are dismissals (1: one of them a `dismiss` phrase, 0: only `dismissWithName`), -1: not.
        const reach = new Array<number>(tokens.length + 1).fill(-1);
        reach[0] = 0;
        for (let from = 0; from < tokens.length; from++) {
            if (reach[from]! < 0) continue;
            for (let length = 1; length <= this.dismissWords && from + length <= tokens.length; length++) {
                const piece = tokens.slice(from, from + length).join(' ');
                const strong = this.dismiss.has(piece);
                if (!strong && !this.dismissWithName.has(piece)) continue;
                reach[from + length] = Math.max(reach[from + length]!, strong ? 1 : reach[from]!);
            }
        }
        const end = reach[tokens.length]!;
        return named ? end >= 0 : end === 1;
    }

    /** "Jarvis, new conversation", "start over": a new conversation. */
    isNewConversation(text: string): boolean {
        return this.newConversation.has(this.core(text).join(' '));
    }

    /** "Jarvis, only when I say your name" → `name-only`; "normal mode" → `follow-ups`; anything else null. */
    listenMode(text: string): 'name-only' | 'follow-ups' | null {
        const said = this.core(text).join(' ');
        if (this.nameOnly.has(said)) return 'name-only';
        if (this.followUps.has(said)) return 'follow-ups';
        return null;
    }

    /** "Off the record" → `off`; "back on the record" → `on` (docs/scribe.md); anything else null. */
    record(text: string): 'off' | 'on' | null {
        const said = this.core(text).join(' ');
        if (this.offRecord.has(said)) return 'off';
        if (this.onRecord.has(said)) return 'on';
        return null;
    }

    /** "Jarvis, end the meeting", "the meeting is over" (docs/scribe.md). */
    isMeetingEnd(text: string): boolean {
        return this.meetingEnd.has(this.core(text).join(' '));
    }

    /**
     * The words so far end a turn: they finish a sentence (`.`, `?`, `!`, perhaps closed by a quote) and don't stop on a
     * word that leaves it open. Otherwise the speaker may go on after a pause to think (`pauseMid`).
     */
    endsTurn(text: string): boolean {
        if (!/[.?!…。？！]["'”’)\]]*$/.test(text.trim())) return false;
        const last = words(text).at(-1);
        return last !== undefined && !this.openEndings.has(last);
    }

    /** The control a phrase is ("stop", "Jarvis, say that again"), or null. The name and the fillers don't count. */
    control(text: string): Control | null {
        const said = this.core(text).join(' ');
        if (!said) return null;
        for (const [name, set] of this.controls) if (set.has(said)) return name;
        return null;
    }

    /** "Yes", "go ahead" → true; "no", "cancel it" → false; anything else null: the answer to a tool asking first on a device. */
    answer(text: string): boolean | null {
        const said = this.core(text).join(' ');
        if (!said) return null;
        if (this.yes.has(said)) return true;
        if (this.no.has(said)) return false;
        return null;
    }

    /** The phrase's words without the name and the fillers. */
    private core(text: string): string[] {
        return without(without(words(text), this.names), this.fillers);
    }
}
