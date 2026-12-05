import { describe, expect, it } from 'vitest';
import { MAX_PHRASE_MS, Phrases, type PhraseEvent } from '../../src/utility/phrases.ts';

// Cutting voice-detected frames into phrases (docs/hands-free.md, Finding speech). Frames of 512 samples (32 ms) at 16 kHz.

const FRAME = 512;
const frame = (value = 0) => new Int16Array(FRAME).fill(value);
const make = () => new Phrases({ rate: 16_000, speechThreshold: 0.5, pauseMs: 640 });

/** Feeds `count` frames with this speech probability; returns the events. */
function feed(phrases: Phrases, count: number, probability: number, value = 0): PhraseEvent[] {
    const events: PhraseEvent[] = [];
    for (let i = 0; i < count; i++) events.push(...phrases.feed(frame(value), probability));
    return events;
}

describe('phrases', () => {
    it('start at speech with the audio just before it, pass the audio on, and end after the pause', () => {
        const phrases = make();
        expect(feed(phrases, 20, 0.1, 1)).toEqual([]);
        const start = phrases.feed(frame(2), 0.9);
        expect(start).toHaveLength(1);
        expect(start[0]!.type).toBe('start');
        // 300 ms before it (10 frames: the fewest that cover it) and the frame itself.
        const audio = (start[0] as { audio: Int16Array }).audio;
        expect(audio.length).toBe(11 * FRAME);
        expect(audio[audio.length - 1]).toBe(2);
        expect(audio[0]).toBe(1);

        const talking = feed(phrases, 20, 0.9);
        expect(talking.every((event) => event.type === 'audio')).toBe(true);
        // 640 ms of silence is 20 frames: the 20th ends it.
        const pause = feed(phrases, 20, 0.05);
        expect(pause.slice(0, 19).every((event) => event.type === 'audio')).toBe(true);
        expect(pause.at(-1)).toMatchObject({ type: 'end', reason: 'pause' });
        expect(phrases.inPhrase).toBe(false);
    });

    it('a moment between the thresholds is neither speech nor pause', () => {
        const phrases = make();
        feed(phrases, 10, 0.9);
        // Unsure frames don't count towards the pause.
        expect(feed(phrases, 40, 0.4).some((event) => event.type === 'end')).toBe(false);
        expect(feed(phrases, 20, 0.1).at(-1)?.type).toBe('end');
    });

    it('drops a phrase with too little speech: a click', () => {
        const phrases = make();
        feed(phrases, 2, 0.9);
        expect(feed(phrases, 20, 0.05).at(-1)).toEqual({ type: 'discard' });
    });

    it('cuts a phrase at its length limit and goes on at once', () => {
        const phrases = make();
        const events = feed(phrases, Math.ceil(((MAX_PHRASE_MS / 1000) * 16_000) / FRAME) + 2, 0.9);
        const ends = events.filter((event) => event.type === 'end');
        expect(ends).toHaveLength(1);
        expect(ends[0]).toMatchObject({ reason: 'length' });
        expect(events.filter((event) => event.type === 'start')).toHaveLength(2);
        expect(phrases.inPhrase).toBe(true);
    });

    it('flush ends the phrase under way', () => {
        const phrases = make();
        feed(phrases, 15, 0.9);
        expect(phrases.flush()).toEqual([{ type: 'end', reason: 'flush', speechMs: 480 }]);
        expect(phrases.flush()).toEqual([]);
    });
});
