import { describe, expect, it } from 'vitest';
import { ref } from 'vue';
import { ReadAloud, matchSpoken, wordAt } from '../src/components/read-aloud.ts';
import type { Clip, PcmSound, SoundPlayer } from '../src/components/speech-player.ts';
import type { SpokenWords } from '../src/components/spoken-words.ts';

/** A player whose clock is moved by hand; a sound's length is its `rate` field, in seconds, to keep the tests short. */
class FakePlayer implements SoundPlayer {
    readonly playing = ref(false);
    time = 0;
    private next = 0;
    private waiting: { end: number; done: () => void }[] = [];
    played: PcmSound[] = [];
    unlock(): void {}
    play(sound: PcmSound): Clip {
        this.played.push(sound);
        const start = Math.max(this.next, this.time);
        this.next = start + sound.rate;
        let done!: () => void;
        const ended = new Promise<void>((resolve) => (done = resolve));
        this.waiting.push({ end: this.next, done });
        this.playing.value = true;
        return { start, end: this.next, ended };
    }
    now(): number {
        return this.time;
    }
    /** Moves the clock: sounds that have ended say so. */
    async at(time: number): Promise<void> {
        this.time = time;
        for (const item of this.waiting.filter((entry) => entry.end <= time)) item.done();
        this.waiting = this.waiting.filter((entry) => entry.end > time);
        await flush();
    }
    stop(): void {
        for (const item of this.waiting) item.done();
        this.waiting = [];
        this.next = 0;
        this.playing.value = false;
    }
    paused = false;
    pause(): void {
        this.paused = true;
    }
    resume(): void {
        this.paused = false;
    }
    close(): void {}
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const sound = (seconds: number): PcmSound => ({ rate: seconds, channels: 1, pcm: '' });

/** Words with sentences starting at `starts`, all spaced. */
function text(words: string[], starts: number[]): SpokenWords {
    return { words, spaced: words.map((_, index) => index > 0), starts };
}

// "One two. Three four five. Six."
const SAMPLE = text(['One', 'two.', 'Three', 'four', 'five.', 'Six.'], [0, 2, 5]);

describe('wordAt', () => {
    it('spreads the time over the words by length, with a pause after punctuation', () => {
        const words = ['a', 'long', 'one.'];
        expect(wordAt(words, 0)).toBe(0);
        expect(wordAt(words, 0.2)).toBe(1);
        expect(wordAt(words, 0.6)).toBe(2);
        expect(wordAt(words, 1)).toBe(2);
        expect(wordAt([], 0.5)).toBe(0);
    });
});

describe('matchSpoken', () => {
    it('finds the words a sentence says, passing over what is shown but not said', () => {
        const words = ['See', 'the', 'docs', 'https://x.y', 'now.', 'Next', 'one.'];
        expect(matchSpoken(words, 0, 'See the docs now.')).toEqual([0, 5]);
        expect(matchSpoken(words, 5, 'Next one.')).toEqual([5, 7]);
        expect(matchSpoken(words, 5, 'Nothing like it')).toEqual([5, 5]);
    });
});

describe('ReadAloud', () => {
    function reader(speak: (text: string) => Promise<PcmSound> = async () => sound(1)) {
        const player = new FakePlayer();
        const asked: string[] = [];
        const errors: unknown[] = [];
        const ended: unknown[] = [];
        const read = new ReadAloud({
            onEnd: (key) => ended.push(key),
            player,
            speak: (words) => {
                asked.push(words);
                return speak(words);
            },
            onError: (error) => errors.push(error)
        });
        return { read, player, asked, errors, ended };
    }

    it('follows a fed stream: each sentence matched to the words, the mark moving word by word, and ending after the last', async () => {
        const { read, player } = reader();
        read.attach('live', SAMPLE);
        const feed = read.follow('live');
        expect(read.key.value).toBe('live');
        read.feed({ text: 'One two.', ...sound(2) });
        expect(read.mark.value).toEqual({ key: 'live', word: 0, sentence: 0 });
        read.feed({ text: 'Three four five.', ...sound(3) });
        await player.at(1.9);
        read.tick();
        expect(read.mark.value).toEqual({ key: 'live', word: 1, sentence: 0 });
        await player.at(2.1);
        read.tick();
        expect(read.mark.value).toEqual({ key: 'live', word: 2, sentence: 1 });
        // Past the last sound, but more may come: the mark stays.
        await player.at(6);
        read.tick();
        expect(read.mark.value?.word).toBe(2);
        feed.end();
        expect(read.mark.value).toBeNull();
        expect(read.key.value).toBeNull();
    });

    it('says a waiting line in the stream it follows, before the reply, without moving through the text', async () => {
        const { read, player } = reader();
        read.attach('live', SAMPLE);
        const feed = read.follow('live');
        expect(read.interject('other', { text: 'One moment.', ...sound(1) })).toBe(false);
        expect(read.interject('live', { text: 'One moment.', ...sound(1) })).toBe(true);
        expect(read.queued.value).toMatchObject({ text: 'One moment.' });
        read.feed({ text: 'One two.', ...sound(2) });
        expect(player.played.map((played) => played.rate)).toEqual([1, 2]);
        // The reply's first sentence is still the first words, said after the line.
        await player.at(1.5);
        read.tick();
        expect(read.mark.value).toEqual({ key: 'live', word: 0, sentence: 0 });
        feed.end();
        expect(read.interject('live', { text: 'Still here.', ...sound(1) })).toBe(false);
    });

    it('follows a reply once it is saved under its id', () => {
        const { read } = reader();
        read.attach('live', SAMPLE);
        read.follow('live');
        read.feed({ text: 'One two.', ...sound(2) });
        read.rekey('live', 7);
        expect(read.key.value).toBe(7);
        expect(read.mark.value?.key).toBe(7);
    });

    it('reads from a word to the end, asking for each sentence from there, a couple ahead', async () => {
        const { read, player, asked } = reader();
        read.attach(3, SAMPLE);
        const done = read.readFrom(3, 3);
        // Before any sound: the mark is where reading starts.
        expect(read.mark.value).toEqual({ key: 3, word: 3, sentence: 1 });
        await flush();
        expect(asked).toEqual(['four five.', 'Six.']);
        expect(player.played).toHaveLength(2);
        await player.at(1.5);
        read.tick();
        expect(read.mark.value).toEqual({ key: 3, word: 5, sentence: 2 });
        await done;
        await player.at(2);
        read.tick();
        expect(read.mark.value).toBeNull();
    });

    it('waits to ask for more while two sentences are waiting to be said', async () => {
        const { read, player, asked } = reader();
        read.attach(1, text(['A.', 'B.', 'C.', 'D.'], [0, 1, 2, 3]));
        void read.readFrom(1, 0);
        await flush();
        expect(asked).toEqual(['A.', 'B.']);
        await player.at(1);
        await flush();
        expect(asked).toEqual(['A.', 'B.', 'C.']);
    });

    it('ignores a stream while reading by itself, and stops asking once stopped', async () => {
        const { read, player, asked } = reader();
        read.attach(1, SAMPLE);
        void read.readFrom(1, 0);
        read.feed({ text: 'One two.', ...sound(5) });
        await flush();
        expect(player.played.map((item) => item.rate)).toEqual([1, 1]);
        read.stop();
        await player.at(5);
        expect(asked).toEqual(['One two.', 'Three four five.']);
        expect(read.mark.value).toBeNull();
    });

    it('stops and says why when a sentence cannot be said', async () => {
        const failure = new Error('no engine');
        const { read, errors } = reader(async () => {
            throw failure;
        });
        read.attach(1, SAMPLE);
        await read.readFrom(1, 0);
        expect(errors).toEqual([failure]);
        expect(read.key.value).toBeNull();
    });

    it('pauses and resumes, holding the mark, and says when a text was read to its end', async () => {
        const { read, player, ended } = reader();
        read.attach(1, SAMPLE);
        const done = read.readFrom(1, 0);
        await flush();
        read.pause();
        expect(read.paused.value).toBe(true);
        expect(player.paused).toBe(true);
        expect(read.key.value).toBe(1);
        read.resume();
        expect(player.paused).toBe(false);
        await player.at(3);
        await done;
        await player.at(5);
        read.tick();
        expect(ended).toEqual([1]);
        expect(read.paused.value).toBe(false);
    });

    it('stopping is not an end; cue marks where reading would start, saying nothing', async () => {
        const { read, player, ended } = reader();
        read.attach(1, SAMPLE);
        void read.readFrom(1, 0);
        await flush();
        read.pause();
        read.cue(1, 2);
        expect(read.paused.value).toBe(false);
        expect(read.key.value).toBeNull();
        expect(read.mark.value).toEqual({ key: 1, word: 2, sentence: 1 });
        expect(player.played).toHaveLength(2);
        expect(ended).toEqual([]);
    });

    it('goes on reading a text that left the screen (another page), from its words as last seen', async () => {
        const { read, player, asked } = reader();
        read.attach('reading:1', SAMPLE);
        void read.readFrom({ key: 'reading:1', title: 'One' }, 0);
        read.detach('reading:1', SAMPLE);
        await flush();
        expect(asked).toEqual(['One two.', 'Three four five.']);
        await player.at(1.5);
        await flush();
        expect(asked).toEqual(['One two.', 'Three four five.', 'Six.']);
        expect(read.mark.value).toMatchObject({ key: 'reading:1', sentence: 1 });
        expect(read.position()).toEqual({ sentence: 1, sentences: 3 });
        expect(read.source.value?.title).toBe('One');
    });

    it('follows a stream while its text is off screen, and finds its place again when it is back', async () => {
        const { read, player } = reader();
        const early = text(['One', 'two.'], [0]);
        read.attach('message:live', early);
        read.follow({ key: 'message:live', title: 'Reply' });
        read.feed({ text: 'One two.', ...sound(1) });
        // The page is left while the reply is written: the next sentence isn't on screen.
        read.detach('message:live', early);
        read.feed({ text: 'Three four five.', ...sound(1) });
        await player.at(0.5);
        expect(player.played).toHaveLength(2);
        // Back on the page, with all the words: the next sentence matches where it is.
        read.attach('message:live', SAMPLE);
        read.feed({ text: 'Six.', ...sound(1) });
        await player.at(2.5);
        read.tick();
        expect(read.mark.value).toEqual({ key: 'message:live', word: 5, sentence: 2 });
    });

    it('tells its source where reading is: as the sentence moves, at once on pause and stop, and when it ends', async () => {
        const { read, player } = reader();
        const progress: [number, boolean][] = [];
        const ends: string[] = [];
        read.attach('reading:1', SAMPLE);
        const source = { key: 'reading:1', title: 'One', progress: (sentence: number, now: boolean) => progress.push([sentence, now]), end: () => ends.push('end') };
        void read.readFrom(source, 0);
        await flush();
        await player.at(1.5);
        read.tick();
        read.pause();
        read.stop();
        expect(progress).toEqual([
            [0, false],
            [1, false],
            [1, true],
            [1, true]
        ]);
        progress.length = 0;
        const done = read.readFrom(source, 5);
        await done;
        await player.at(10);
        read.tick();
        expect(ends).toEqual(['end']);
        // Ending is not a stop: no place to keep, the source goes back to the top itself.
        expect(progress).toEqual([[2, false]]);
    });

    it('steps a sentence back or on, staying paused when it was', async () => {
        const { read, asked } = reader();
        read.attach(1, SAMPLE);
        void read.readFrom(1, 0);
        await flush();
        read.step(1);
        expect(read.mark.value).toEqual({ key: 1, word: 2, sentence: 1 });
        read.pause();
        read.step(1);
        expect(read.mark.value?.sentence).toBe(2);
        expect(read.paused.value).toBe(true);
        expect(read.key.value).toBe(1);
        read.step(-5);
        expect(read.mark.value?.sentence).toBe(0);
        await flush();
        expect(asked.slice(-2)).toEqual(['One two.', 'Three four five.']);
    });

    it('keeps why a sentence could not be said, for the floating player, until reading starts again', async () => {
        const failure = new Error('no engine');
        let fail = true;
        const errors: unknown[] = [];
        const { read } = reader(async () => {
            if (fail) throw failure;
            return sound(1);
        });
        read.attach(1, SAMPLE);
        await read.readFrom({ key: 1, title: '', error: (error) => errors.push(error) }, 0);
        expect(read.error.value).toBe(failure);
        expect(errors).toEqual([failure]);
        fail = false;
        void read.readFrom(1, 0);
        expect(read.error.value).toBeNull();
    });

    it('tells which texts are on screen, as they change', () => {
        const { read } = reader();
        expect(read.spoken(1)).toBeUndefined();
        read.attach(1, SAMPLE);
        expect(read.spoken(1)?.starts).toEqual([0, 2, 5]);
        read.detach(1, SAMPLE);
        expect(read.spoken(1)).toBeUndefined();
    });
});
