import { ref, shallowRef } from 'vue';
import { speakable } from '@jarvis/shared';
import type { Clip, PcmSound, SoundPlayer } from './speech-player.ts';
import { sentenceOf, sentenceWords, wordsText, type SpokenWords } from './spoken-words.ts';

// Reading text aloud with the sentence and the word being said highlighted (docs/read-aloud.md). The reader knows the
// texts on screen by a key (a message's id), as words and sentences (`SpokenWords`, from `ReadAloudText`), and says
// which word of which text is being read (`mark`). Speech comes two ways:
//
// - fed: a stream that speaks as it goes (a reply being written, or said again) hands each sentence's sound and text to
//   `feed`; the text is matched to the words on screen.
// - read: `readFrom` reads a text from a word to its end, asking for each sentence's sound itself (`speak`), a couple
//   ahead. A double click on a word, or a Read aloud page.
//
// The word being said is estimated: each sentence's time spread over its words by their length, with pauses at commas
// and full stops. Engines don't say when each word is spoken.

/** Which text: a message's id, or any name a page gives one. */
export type ReadKey = string | number;

/** Where the reader is: the word being said and its sentence, in text `key`. */
export interface ReadMark {
    key: ReadKey;
    word: number;
    sentence: number;
}

/** A sentence of a spoken stream: its sound, and what it says. */
export interface SpokenSentence extends PcmSound {
    text: string;
}

export interface ReadAloudOptions {
    player: SoundPlayer;
    /** Says some words (`readFrom`). Aborting `signal` means they are no longer wanted. */
    speak(text: string, signal: AbortSignal): Promise<PcmSound>;
    /** Saying a sentence failed (`readFrom`): reading stops. */
    onError?(error: unknown): void;
    /** Text `key` was read to its end (not stopped). */
    onEnd?(key: ReadKey): void;
}

/** A fed reading, to say when the stream is over. */
export interface Feed {
    /** No more sentences will come: the reading ends when the last one has been said. */
    end(): void;
}

/** Sentences asked for before the one playing ends: the next is ready when it does. */
const AHEAD = 2;
/** The longest text sent to `speak` (the server takes 500 characters). */
const MAX_SPEAK = 480;
/** Matching a spoken sentence to the words on screen: how far past an unmatched word to look. */
const LOOKAHEAD = 12;

interface Session {
    key: ReadKey;
    fed: boolean;
    /** More sound may come: a feed not ended, or a reading still asking. */
    open: boolean;
    /** Fed: the next word to match a sentence from. */
    cursor: number;
    controller: AbortController;
}

interface Scheduled extends Clip {
    key: ReadKey;
    /** Its words: the first, and the one after the last. */
    from: number;
    to: number;
}

/** A word's share of a sentence's time: its letters, a little for the space, and a pause after punctuation. */
function weight(word: string): number {
    return word.length + 1 + (/[.!?…]["'”’)\]]*$/.test(word) ? 5 : /[,;:—–]$/.test(word) ? 3 : 0);
}

/** The word being said `fraction` (0 to 1) of the way through saying `words`: its index among them. */
export function wordAt(words: string[], fraction: number): number {
    if (words.length === 0) return 0;
    const weights = words.map(weight);
    let left = Math.max(0, Math.min(1, fraction)) * weights.reduce((sum, item) => sum + item, 0);
    let index = 0;
    while (index < weights.length - 1 && left >= weights[index]!) left -= weights[index++]!;
    return index;
}

/** A word as compared: lower case, letters and digits only. */
const plain = (word: string): string => word.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * The words on screen a spoken sentence says, from word `from` on: its first and the one after its last, matched word by
 * word (the speech has no Markdown, links or emoji; a word on screen that isn't spoken is passed over). `[from, from]`
 * when nothing matches.
 */
export function matchSpoken(words: string[], from: number, spoken: string): [number, number] {
    let at = from;
    let first = -1;
    let last = -1;
    for (const token of spoken.split(/\s+/).map(plain).filter(Boolean)) {
        for (let index = at; index < Math.min(words.length, at + LOOKAHEAD); index++) {
            if (plain(words[index]!) !== token) continue;
            if (first < 0) first = index;
            last = index;
            at = index + 1;
            break;
        }
    }
    return first < 0 ? [from, from] : [first, last + 1];
}

/** Reads texts aloud and follows the word being said. One per page; `close` it when the page goes. */
export class ReadAloud {
    /** The word being said, or where reading will start; null when not reading. */
    readonly mark = shallowRef<ReadMark | null>(null);
    /** The text being read (while it is, including waiting for its first sound); null when none. */
    readonly key = ref<ReadKey | null>(null);
    /** Reading is paused (`pause`): the sound and the mark hold where they are. */
    readonly paused = ref(false);
    /** Bumped when a text's words change on screen, so `spoken` can be watched. */
    private readonly changes = ref(0);
    private readonly player: SoundPlayer;
    private readonly speak: ReadAloudOptions['speak'];
    private readonly onError: ReadAloudOptions['onError'];
    private readonly onEnd: ReadAloudOptions['onEnd'];
    private readonly texts = new Map<ReadKey, SpokenWords>();
    private session: Session | null = null;
    private clips: Scheduled[] = [];
    private frame = 0;

    constructor(options: ReadAloudOptions) {
        this.player = options.player;
        this.speak = options.speak;
        this.onError = options.onError;
        this.onEnd = options.onEnd;
    }

    /** Text `key`'s words as they are on screen now (again after each change). */
    attach(key: ReadKey, spoken: SpokenWords): void {
        this.texts.set(key, spoken);
        this.changes.value++;
        if (this.mark.value?.key === key) this.setMark(key, this.mark.value.word);
    }

    /** Text `key` left the screen. */
    detach(key: ReadKey, spoken: SpokenWords): void {
        if (this.texts.get(key) !== spoken) return;
        this.texts.delete(key);
        this.changes.value++;
    }

    /** Text `key`'s words and sentences as they are on screen; undefined when it isn't. Reactive: it changes when they do. */
    spoken(key: ReadKey): SpokenWords | undefined {
        void this.changes.value;
        return this.texts.get(key);
    }

    /** Text `from` is now known as `to` (a reply being written was saved with its id). */
    rekey(from: ReadKey, to: ReadKey): void {
        const spoken = this.texts.get(from);
        if (spoken && !this.texts.has(to)) this.texts.set(to, spoken);
        this.texts.delete(from);
        for (const clip of this.clips) if (clip.key === from) clip.key = to;
        if (this.session?.key === from) this.session.key = to;
        if (this.key.value === from) this.key.value = to;
        if (this.mark.value?.key === from) this.mark.value = { ...this.mark.value, key: to };
    }

    /** Lets sound start: call it from a click or a key, before sound arrives on its own. */
    unlock(): void {
        this.player.unlock();
    }

    /** Reads text `key` from sentences `feed` is given (a stream that speaks), until the returned `Feed` is ended. Call it from a click or a key. */
    follow(key: ReadKey): Feed {
        const session = this.begin(key, true);
        return {
            end: () => {
                if (this.session !== session) return;
                session.open = false;
                this.tick();
            }
        };
    }

    /** A sentence of the stream being followed: played after the others, its words matched to the text on screen. Ignored when not following one. */
    feed(sentence: SpokenSentence): void {
        const session = this.session;
        if (!session?.fed || !session.open) return;
        const words = this.texts.get(session.key)?.words ?? [];
        const [from, to] = matchSpoken(words, session.cursor, sentence.text);
        if (to > from) session.cursor = to;
        this.schedule(session, from, to, sentence);
    }

    /** Reads text `key` from word `word` to its end, sentence by sentence. Whatever was being read stops. Call it from a click or a key. */
    async readFrom(key: ReadKey, word: number): Promise<void> {
        const session = this.begin(key, false);
        this.setMark(key, word);
        let next = word;
        try {
            while (this.session === session) {
                // Read the text as it is now: it may still be growing (a reply being written).
                const spoken = this.texts.get(session.key);
                if (!spoken || next >= spoken.words.length) break;
                const [from, to] = [next, sentenceWords(spoken, sentenceOf(spoken, next))[1]];
                next = to;
                const text = speakable(wordsText(spoken, from, to)).slice(0, MAX_SPEAK);
                if (!text) continue;
                await this.room(session);
                if (this.session !== session) return;
                const sound = await this.speak(text, session.controller.signal);
                if (this.session !== session) return;
                this.schedule(session, from, to, sound);
            }
        } catch (error) {
            if (this.session !== session) return;
            this.stop();
            this.onError?.(error);
            return;
        }
        if (this.session !== session) return;
        session.open = false;
        this.tick();
    }

    /** Holds the reading where it is, sound and mark, until `resume`. Sentences go on being asked for, a couple ahead. */
    pause(): void {
        if (!this.session || this.paused.value) return;
        this.paused.value = true;
        this.player.pause();
    }

    /** Goes on from where `pause` held it. Call it from a click or a key. */
    resume(): void {
        if (!this.paused.value) return;
        this.paused.value = false;
        this.player.resume();
    }

    /** Stops reading, and marks word `word` of text `key`: where reading would start. Nothing is said. */
    cue(key: ReadKey, word: number): void {
        this.stop();
        this.setMark(key, word);
    }

    /** Stops reading: the sound, and any sentence being asked for. */
    stop(): void {
        this.paused.value = false;
        this.session?.controller.abort();
        this.session = null;
        this.clips = [];
        this.player.stop();
        this.key.value = null;
        this.mark.value = null;
        if (this.frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.frame);
        this.frame = 0;
    }

    close(): void {
        this.stop();
        this.player.close();
    }

    /**
     * Moves the mark to the word being said now, by the player's clock: called each frame while reading. Past the last
     * sound, the mark stays on it while more may come, and reading ends when none will.
     */
    tick(): void {
        const session = this.session;
        if (!session) return;
        const now = this.player.now();
        const current = this.clips.find((clip) => now < clip.end);
        if (current) {
            const words = this.texts.get(current.key)?.words.slice(current.from, current.to) ?? [];
            const word = now < current.start ? current.from : current.from + wordAt(words, (now - current.start) / (current.end - current.start));
            if (this.mark.value?.word !== word || this.mark.value.key !== current.key) this.setMark(current.key, word);
        } else if (!session.open) {
            this.stop();
            this.onEnd?.(session.key);
            return;
        }
        this.clips = this.clips.filter((clip) => clip === current || now < clip.end);
        if (!this.frame && typeof requestAnimationFrame === 'function') {
            this.frame = requestAnimationFrame(() => {
                this.frame = 0;
                this.tick();
            });
        }
    }

    // Internals.

    private begin(key: ReadKey, fed: boolean): Session {
        this.stop();
        this.player.unlock();
        const session: Session = { key, fed, open: true, cursor: 0, controller: new AbortController() };
        this.session = session;
        this.key.value = key;
        return session;
    }

    private schedule(session: Session, from: number, to: number, sound: PcmSound): void {
        const clip = this.player.play(sound);
        if (!clip) return;
        this.clips.push({ ...clip, key: session.key, from, to });
        this.tick();
    }

    /** Waits until fewer than `AHEAD` sentences are waiting to be said, or reading stops. */
    private async room(session: Session): Promise<void> {
        while (this.session === session) {
            const waiting = this.clips.filter((clip) => this.player.now() < clip.end);
            if (waiting.length < AHEAD) return;
            await waiting[0]!.ended;
        }
    }

    private setMark(key: ReadKey, word: number): void {
        const spoken = this.texts.get(key);
        this.mark.value = { key, word, sentence: spoken && spoken.words.length ? sentenceOf(spoken, Math.min(word, spoken.words.length - 1)) : 0 };
    }
}
