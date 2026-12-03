import { describe, expect, it } from 'vitest';
import { ListenRules } from '../../src/models/listen-rules.ts';

// The rules of hands-free (docs/hands-free.md, The rules), on a clock of their own.

const TIMES = { pause: 700, pauseMid: 1500, followUp: 30_000 };
const make = () => new ListenRules(() => TIMES);

describe('idle', () => {
    it('acts only on its name: the rest is context', () => {
        const rules = make();
        expect(rules.phrase(1, 'Pass the salt, please.', 0)).toEqual({ use: 'context', actions: [] });
        expect(rules.snapshot().state).toBe('idle');
        const { use, actions } = rules.phrase(2, 'Jarvis, what time is it?', 0);
        expect(use).toBe('request');
        expect(actions).toEqual([{ type: 'request', text: 'Jarvis, what time is it?', phrases: [2], speaker: expect.anything() }]);
        expect(rules.snapshot().state).toBe('conversation');
    });

    it('its name alone: "Yes?", and the conversation waits for the request', () => {
        const rules = make();
        expect(rules.phrase(1, 'Jarvis?', 0)).toEqual({ use: 'command', actions: [{ type: 'say', what: 'yes' }] });
        expect(rules.snapshot()).toEqual({ state: 'conversation', nameOnly: false, followUpEndsAt: 30_000, mode: 'wake', awake: true });
        expect(rules.phrase(2, 'What time is it?', 1000).actions).toEqual([{ type: 'request', text: 'What time is it?', phrases: [2], speaker: expect.anything() }]);
    });

    it('a tap on the bubble makes the next phrase for Jarvis without its name', () => {
        const rules = make();
        rules.addressed();
        expect(rules.phrase(1, 'What time is it?', 0).use).toBe('request');
        expect(rules.phrase(2, 'Never mind the salt.', 10_000).use).toBe('ignored');
    });

    it('words that are nothing are ignored', () => {
        expect(make().phrase(1, '  ', 0)).toEqual({ use: 'ignored', actions: [] });
    });
});

describe('a turn', () => {
    it('words stopping mid-sentence wait for the rest; a phrase under way holds it', () => {
        const rules = make();
        expect(rules.phrase(1, 'Jarvis, add milk and', 0).actions).toEqual([]);
        expect(rules.due()).toBe(800);
        rules.phraseStarted();
        expect(rules.due()).toBe(null);
        expect(rules.phrase(2, 'eggs to the list.', 2000)).toEqual({
            use: 'request',
            actions: [{ type: 'request', text: 'Jarvis, add milk and eggs to the list.', phrases: [1, 2], speaker: expect.anything() }]
        });
    });

    it('is sent when nothing more is said', () => {
        const rules = make();
        rules.phrase(1, 'Jarvis, add milk', 0);
        expect(rules.tick(799)).toEqual([]);
        expect(rules.tick(800)).toEqual([{ type: 'request', text: 'Jarvis, add milk', phrases: [1], speaker: expect.anything() }]);
    });
});

describe('a conversation', () => {
    it('takes follow-ups without the name, and ignores what is heard while Jarvis talks', () => {
        const rules = make();
        rules.phrase(1, 'Jarvis, what time is it?', 0);
        // Sent: until the browser says Jarvis is done, what is heard is likely its voice.
        expect(rules.phrase(2, 'It is ten past three.', 500).use).toBe('ignored');
        rules.setActivity(false, 'playing', 600);
        rules.setActivity(false, 'idle', 5000);
        expect(rules.snapshot().followUpEndsAt).toBe(35_000);
        expect(rules.phrase(3, 'And the date?', 6000).actions).toEqual([{ type: 'request', text: 'And the date?', phrases: [3], speaker: expect.anything() }]);
    });

    it('ends with a dismissal, or when nobody follows up', () => {
        const rules = make();
        rules.phrase(1, 'Jarvis, what time is it?', 0);
        rules.setActivity(false, 'idle', 1000);
        expect(rules.phrase(2, "Thanks, that's all.", 2000)).toEqual({ use: 'command', actions: [{ type: 'say', what: 'okay' }] });
        expect(rules.snapshot().state).toBe('idle');

        const quiet = make();
        quiet.phrase(1, 'Jarvis, what time is it?', 0);
        quiet.setActivity(false, 'idle', 1000);
        expect(quiet.due()).toBe(31_000);
        quiet.tick(31_000);
        expect(quiet.snapshot()).toEqual({ state: 'idle', nameOnly: false, followUpEndsAt: null, mode: 'wake', awake: true });
    });

    it('the model can end it (people__dismiss): no follow-up time when the reply ends, and a turn being said is dropped', () => {
        const rules = make();
        rules.phrase(1, "Jarvis, I'm not talking to you.", 0);
        rules.setActivity(true, 'idle', 500);
        rules.phrase(2, 'So anyway, the', 600);
        expect(rules.dismiss()).toBe(true);
        expect(rules.due()).toBe(null);
        rules.setActivity(false, 'idle', 2000);
        expect(rules.snapshot()).toEqual({ state: 'idle', nameOnly: false, followUpEndsAt: null, mode: 'wake', awake: true });
        expect(rules.phrase(3, 'Pass the salt, please.', 3000).use).toBe('context');
        expect(rules.dismiss()).toBe(false);
    });

    it('name-only: every request needs the name, until normal mode', () => {
        const rules = make();
        expect(rules.phrase(1, 'Jarvis, only when I say your name.', 0)).toEqual({ use: 'command', actions: [{ type: 'say', what: 'okay' }] });
        expect(rules.snapshot().nameOnly).toBe(true);
        expect(rules.phrase(2, 'What time is it?', 1000).use).toBe('context');
        expect(rules.phrase(3, 'Jarvis, what time is it?', 2000).use).toBe('request');
        rules.setActivity(false, 'idle', 3000);
        expect(rules.phrase(4, 'Jarvis, normal mode.', 4000).use).toBe('command');
        expect(rules.snapshot().nameOnly).toBe(false);
    });

    it('a new conversation', () => {
        expect(make().phrase(1, 'Jarvis, new conversation.', 0).actions).toEqual([{ type: 'new' }, { type: 'say', what: 'okay' }]);
    });
});

describe('while Jarvis talks', () => {
    /** In a conversation, Jarvis saying `said`. */
    function talking(said = 'The weather today is sunny with a light breeze from the west.') {
        const rules = make();
        rules.phrase(1, 'Jarvis, what is the weather?', 0);
        rules.setActivity(false, 'playing', 1000);
        rules.saying(said, 1000);
        return rules;
    }

    it('someone talking does nothing at once (never turned down), and 0.4 s of speech pauses it, before any words', () => {
        const rules = talking();
        rules.phraseStarted();
        expect(rules.hearing('', 300, 1300)).toEqual([]);
        expect(rules.hearing('', 400, 1400)).toEqual([{ type: 'playback', action: 'pause' }]);
        expect(rules.hearing('Hold on a moment', 1500, 1700)).toEqual([]);
    });

    it('words already its own echo keep it from pausing; an echo found once paused lets it go on at once', () => {
        const early = talking();
        early.phraseStarted();
        expect(early.hearing('sunny with a light', 500, 1500)).toEqual([]);

        const late = talking();
        late.phraseStarted();
        expect(late.hearing('', 500, 1500)).toEqual([{ type: 'playback', action: 'pause' }]);
        expect(late.hearing('sunny with a light breeze', 1200, 2000)).toEqual([{ type: 'playback', action: 'resume' }]);
        // Its end: nothing more to do.
        expect(late.phrase(2, 'sunny with a light breeze from the west', 2500)).toEqual({ use: 'ignored', actions: [] });
    });

    it('its own words heard back are its echo: it goes on', () => {
        const rules = talking();
        rules.phraseStarted();
        expect(rules.phrase(2, 'today is sunny with a light breeze', 2000)).toEqual({ use: 'ignored', actions: [] });
    });

    it('a noise (a phrase dropped) leaves it as it was, and the next phrase can still pause it', () => {
        const rules = talking();
        rules.phraseStarted();
        expect(rules.hearing('', 100, 1100)).toEqual([]);
        rules.phraseDropped();
        rules.phraseStarted();
        expect(rules.hearing('', 400, 1500)).toEqual([{ type: 'playback', action: 'pause' }]);
    });

    it('a phrase begun before Jarvis talked does not pause it', () => {
        const rules = make();
        rules.phraseStarted();
        rules.setActivity(false, 'playing', 100);
        expect(rules.hearing('', 500, 600)).toEqual([]);
    });

    it('stop holds it, go on goes on, and say that again says the last reply again', () => {
        const rules = talking();
        rules.phraseStarted();
        expect(rules.phrase(2, 'Stop.', 2000)).toEqual({ use: 'command', actions: [{ type: 'playback', action: 'pause' }] });
        rules.setActivity(false, 'paused', 2100);
        expect(rules.phrase(3, 'Go on.', 5000)).toEqual({ use: 'command', actions: [{ type: 'playback', action: 'resume' }] });
        rules.setActivity(false, 'playing', 5100);
        rules.phraseStarted();
        expect(rules.phrase(4, 'Say that again.', 6000).actions).toEqual([{ type: 'playback', action: 'repeat' }]);
    });

    it('its name stops it, and the phrase is a request', () => {
        const rules = talking();
        rules.phraseStarted();
        rules.hearing('Jarvis, what', 500, 1500);
        expect(rules.phrase(2, 'Jarvis, what about tomorrow?', 2000)).toEqual({
            use: 'request',
            actions: [
                { type: 'playback', action: 'stop' },
                { type: 'request', text: 'Jarvis, what about tomorrow?', phrases: [2], speaker: expect.anything() }
            ]
        });
    });

    it('in a conversation, anything said over it (not its echo) stops it and is a request', () => {
        const rules = talking();
        rules.phraseStarted();
        rules.hearing('', 500, 1500);
        expect(rules.phrase(2, 'Actually, what about tomorrow?', 2000).actions).toEqual([
            { type: 'playback', action: 'stop' },
            { type: 'request', text: 'Actually, what about tomorrow?', phrases: [2], speaker: expect.anything() }
        ]);
    });

    it('idle (a text read aloud), anything without its name lets it go on', () => {
        const rules = make();
        rules.setActivity(false, 'playing', 0);
        rules.saying('It was a bright cold day in April.', 0);
        rules.phraseStarted();
        rules.hearing('', 500, 500);
        expect(rules.phrase(1, 'Can you pass the salt?', 2000)).toEqual({ use: 'context', actions: [{ type: 'playback', action: 'resume' }] });
    });

    it('a text read aloud is interrupted the same way, even when idle', () => {
        const rules = make();
        rules.setActivity(false, 'playing', 0);
        rules.saying('It was a bright cold day in April, and the clocks were striking thirteen.', 0);
        rules.phraseStarted();
        expect(rules.phrase(1, 'Jarvis, what time is it?', 2000).actions).toEqual([
            { type: 'playback', action: 'stop' },
            { type: 'request', text: 'Jarvis, what time is it?', phrases: [1], speaker: expect.anything() }
        ]);
    });

    it('its last words heard just after it stops are still its echo', () => {
        const rules = talking('That is all for today.');
        rules.setActivity(false, 'idle', 3000);
        expect(rules.phrase(2, 'That is all for today.', 4000).use).toBe('ignored');
        expect(rules.phrase(3, 'That is all for today.', 9000).use).toBe('request');
    });
});

describe('while a reply is written', () => {
    it('going on talking to Jarvis stops it, and the words are a new request', () => {
        const rules = make();
        rules.phrase(1, 'Jarvis, add milk.', 0);
        rules.setActivity(true, 'idle', 100);
        expect(rules.phrase(2, 'And eggs too.', 1500).actions).toEqual([
            { type: 'playback', action: 'stop' },
            { type: 'request', text: 'And eggs too.', phrases: [2], speaker: expect.anything() }
        ]);
    });

    it('stop stops it', () => {
        const rules = make();
        rules.phrase(1, 'Jarvis, write me a poem.', 0);
        rules.setActivity(true, 'idle', 100);
        expect(rules.phrase(2, 'Stop.', 1500)).toEqual({ use: 'command', actions: [{ type: 'playback', action: 'stop' }] });
    });
});

describe('who is speaking', () => {
    const owner = { who: 'owner', person: null, owner: 0.7, match: null, jarvis: 0.1, short: false } as const;
    const other = { who: 'other', person: null, owner: 0.2, match: null, jarvis: 0.1, short: false } as const;
    const jarvis = { who: 'jarvis', person: null, owner: 0.1, match: null, jarvis: 0.8, short: false } as const;

    it('only the owner’s voice makes requests: others are context, even with the name', () => {
        const rules = make();
        expect(rules.phrase(1, 'Jarvis, unlock the door.', 0, other)).toEqual({ use: 'context', actions: [] });
        expect(rules.snapshot().state).toBe('idle');
        expect(rules.phrase(2, 'Jarvis, what time is it?', 1000, owner).use).toBe('request');
    });

    it('Jarvis’s own voice heard back is ignored', () => {
        const rules = make();
        expect(rules.phrase(1, 'Jarvis, here is the weather.', 0, jarvis)).toEqual({ use: 'ignored', actions: [] });
    });

    it('while it talks, the owner’s voice interrupts and another’s lets it go on, as soon as the voice is told', () => {
        const rules = make();
        rules.phrase(1, 'Jarvis, what is the weather?', 0, owner);
        rules.setActivity(false, 'playing', 1000);
        rules.phraseStarted();
        rules.hearing('', 500, 1500);
        expect(rules.holding).toBe(true);
        // A second in: someone else. It goes on now; their words are context at the end.
        expect(rules.early(other)).toEqual([{ type: 'playback', action: 'resume' }]);
        expect(rules.phrase(2, 'Is he talking to that thing again?', 3000, other)).toEqual({ use: 'context', actions: [] });

        rules.phraseStarted();
        rules.hearing('', 500, 4000);
        expect(rules.early(owner)).toEqual([]);
        expect(rules.phrase(3, 'And tomorrow?', 5000, owner).actions).toEqual([
            { type: 'playback', action: 'stop' },
            { type: 'request', text: 'And tomorrow?', phrases: [3], speaker: expect.anything() }
        ]);
    });

    it('a short phrase’s voice is a guess: a control still works', () => {
        const rules = make();
        rules.phrase(1, 'Jarvis, read me the news.', 0, owner);
        rules.setActivity(false, 'playing', 1000);
        rules.phraseStarted();
        expect(rules.phrase(2, 'Stop.', 2000, { ...other, short: true }).actions).toEqual([{ type: 'playback', action: 'pause' }]);
    });

    it('someone else talking well after the owner’s last request: Jarvis waits for its name again', () => {
        const rules = make();
        rules.phrase(1, 'Jarvis, what time is it?', 0, owner);
        rules.setActivity(false, 'idle', 1000);
        rules.phrase(2, 'Did you see the game?', 10_000, other);
        expect(rules.snapshot().state).toBe('conversation');
        rules.phrase(3, 'It was great last night.', 40_000, other);
        expect(rules.snapshot().state).toBe('idle');
    });

    it('someone else talking while the owner pauses mid-sentence isn’t part of the owner’s turn', () => {
        const rules = make();
        rules.phrase(1, 'Jarvis, add milk and', 0, owner);
        expect(rules.phrase(2, 'Do we need anything?', 500, other).use).toBe('context');
        expect(rules.phrase(3, 'eggs to the list.', 1000, owner).actions).toEqual([{ type: 'request', text: 'Jarvis, add milk and eggs to the list.', phrases: [1, 3], speaker: expect.anything() }]);
    });
});

describe('other people', () => {
    const owner = { who: 'owner', person: null, owner: 0.7, match: null, jarvis: 0.1, short: false } as const;
    const maria = (granted: boolean) => ({ who: 'person', person: { _id: 7, name: 'Maria', granted, ignored: false }, owner: 0.2, match: 0.7, jarvis: 0.1, short: false }) as const;

    it('a person not let in is context; let in, their request is theirs', () => {
        const rules = make();
        expect(rules.phrase(1, 'Jarvis, what is the time?', 0, maria(false)).use).toBe('context');
        const { use, actions } = rules.phrase(2, 'Jarvis, what is the time?', 1000, maria(true));
        expect(use).toBe('request');
        expect(actions).toEqual([{ type: 'request', text: 'Jarvis, what is the time?', phrases: [2], speaker: maria(true) }]);
    });

    it('a turn is its speaker’s: the owner talking in a person’s pause isn’t part of it', () => {
        const rules = make();
        rules.phrase(1, 'Jarvis, can you tell me', 0, maria(true));
        expect(rules.phrase(2, 'Go ahead, ask him.', 500, owner).use).toBe('context');
        expect(rules.phrase(3, 'the weather tomorrow?', 1000, maria(true)).actions).toEqual([
            { type: 'request', text: 'Jarvis, can you tell me the weather tomorrow?', phrases: [1, 3], speaker: maria(true) }
        ]);
    });
});

describe('off the record (docs/scribe.md)', () => {
    const owner = { who: 'owner', person: null, owner: 0.7, match: null, jarvis: 0.1, short: false } as const;
    const zoe = { who: 'person', person: { _id: 7, name: 'Zoe', granted: true, ignored: false }, owner: 0.2, match: 0.7, jarvis: 0.1, short: false } as const;

    it('the owner, with or without the name, in a conversation or not: a command, said back "Okay."', () => {
        const rules = make();
        expect(rules.phrase(1, 'Off the record.', 0, owner)).toEqual({
            use: 'command',
            actions: [
                { type: 'record', on: false },
                { type: 'say', what: 'okay' }
            ]
        });
        expect(rules.phrase(2, 'Jarvis, back on the record.', 1000, owner)).toEqual({
            use: 'command',
            actions: [
                { type: 'record', on: true },
                { type: 'say', what: 'okay' }
            ]
        });
        expect(rules.snapshot().state).toBe('idle');
    });

    it('nobody else turns it off, even let in', () => {
        const rules = make();
        expect(rules.phrase(1, 'Off the record.', 0, zoe).actions).not.toContainEqual({ type: 'record', on: false });
    });
});

describe('a meeting (docs/scribe.md)', () => {
    const owner = { who: 'owner', person: null, owner: 0.7, match: null, jarvis: 0.1, short: false } as const;

    it('Jarvis answers nothing, its name included; "end the meeting" ends it; off the record still works', () => {
        const rules = make();
        rules.phrase(1, 'Jarvis, start a meeting about the budget.', 0, owner);
        rules.tick(10_000);
        rules.setActivity(false, 'idle', 15_000);
        rules.setMeeting(true);
        expect(rules.snapshot().state).toBe('idle');
        expect(rules.phrase(2, 'Jarvis, what time is it?', 20_000, owner)).toEqual({ use: 'context', actions: [] });
        expect(rules.phrase(3, 'Jarvis.', 21_000, owner)).toEqual({ use: 'context', actions: [] });
        expect(rules.phrase(4, 'Off the record.', 22_000, owner).actions).toContainEqual({ type: 'record', on: false });
        expect(rules.phrase(5, 'Jarvis, end the meeting.', 23_000, owner)).toEqual({ use: 'command', actions: [{ type: 'endMeeting' }, { type: 'say', what: 'ended' }] });
    });

    it('a tap on the bubble still asks', () => {
        const rules = make();
        rules.setMeeting(true);
        rules.addressed();
        expect(rules.phrase(1, 'What time is it?', 0, owner).use).toBe('request');
    });
});

describe('modes (docs/hands-free.md, Modes)', () => {
    const timed = (autoSleep: number | null = null) => new ListenRules(() => ({ ...TIMES, autoSleep }));

    it('wake mode is as before: always awake, the button makes the next phrase for Jarvis, sleep and release do nothing', () => {
        const rules = make();
        expect(rules.snapshot()).toMatchObject({ mode: 'wake', awake: true });
        expect(rules.closed).toBe(false);
        rules.wake(0);
        expect(rules.phrase(1, 'What time is it?', 0).use).toBe('request');
        expect(rules.sleep('pressed')).toEqual([]);
        expect(rules.release(1000)).toEqual([]);
        rules.setActivity(false, 'idle', 1000);
        expect(rules.snapshot().followUpEndsAt).toBe(31_000);
    });

    it('button: asleep, nothing counts, its name included; pressed, everything is for Jarvis without the name', () => {
        const rules = make();
        expect(rules.setMode('button')).toBe(true);
        expect(rules.snapshot()).toMatchObject({ mode: 'button', awake: false, state: 'idle' });
        expect(rules.closed).toBe(true);
        expect(rules.phrase(1, 'Jarvis, what time is it?', 0)).toEqual({ use: 'ignored', actions: [] });
        rules.wake(1000);
        expect(rules.snapshot()).toMatchObject({ awake: true, state: 'conversation', followUpEndsAt: null });
        expect(rules.phrase(2, 'What time is it?', 2000).actions).toEqual([{ type: 'request', text: 'What time is it?', phrases: [2], speaker: expect.anything() }]);
    });

    it('button: no follow-up time ends the conversation', () => {
        const rules = make();
        rules.setMode('button');
        rules.wake(0);
        rules.phrase(1, 'What time is it?', 0);
        rules.setActivity(false, 'playing', 500);
        rules.setActivity(false, 'idle', 5000);
        expect(rules.snapshot().followUpEndsAt).toBe(null);
        expect(rules.due()).toBe(null);
        expect(rules.tick(10 * 60_000)).toEqual([]);
        expect(rules.phrase(2, 'And the date?', 10 * 60_000).use).toBe('request');
        // Its name alone: "Yes?", still awake, still no follow-up time.
        rules.setActivity(false, 'idle', 10 * 60_000 + 100);
        expect(rules.phrase(3, 'Jarvis?', 10 * 60_000 + 200).actions).toEqual([{ type: 'say', what: 'yes' }]);
        expect(rules.snapshot()).toMatchObject({ awake: true, followUpEndsAt: null });
    });

    it('button: pressed again, the turn being said is dropped and it sleeps', () => {
        const rules = make();
        rules.setMode('button');
        rules.wake(0);
        rules.phraseStarted();
        expect(rules.phrase(1, 'Add milk and', 1000).actions).toEqual([]);
        expect(rules.sleep('pressed')).toEqual([{ type: 'asleep', why: 'pressed' }]);
        expect(rules.snapshot()).toMatchObject({ awake: false, state: 'idle' });
        expect(rules.due()).toBe(null);
        expect(rules.tick(5000)).toEqual([]);
        // The phrase under way as it slept: dropped.
        rules.phraseStarted();
        expect(rules.phrase(2, 'eggs.', 1500)).toEqual({ use: 'ignored', actions: [] });
        expect(rules.sleep('pressed')).toEqual([]);
    });

    it('a dismissal puts it to sleep', () => {
        const rules = make();
        rules.setMode('button');
        rules.wake(0);
        expect(rules.phrase(1, "Thanks, that's all.", 1000)).toEqual({
            use: 'command',
            actions: [
                { type: 'say', what: 'okay' },
                { type: 'asleep', why: 'dismissed' }
            ]
        });
        expect(rules.snapshot()).toMatchObject({ awake: false, state: 'idle' });
    });

    it('someone else joining in leaves it awake', () => {
        const other = { who: 'other', person: null, owner: 0.1, match: null, jarvis: 0.1, short: false } as const;
        const rules = make();
        rules.setMode('button');
        rules.wake(0);
        expect(rules.phrase(1, 'Are you coming?', 60_000, other).use).toBe('context');
        expect(rules.snapshot()).toMatchObject({ awake: true, state: 'conversation' });
    });

    it('hold: what is said while held is one turn, sent when let go, without waiting for a pause', () => {
        const rules = make();
        rules.setMode('hold');
        rules.wake(0);
        rules.phraseStarted();
        // A finished sentence, then a pause: still held, nothing sent.
        expect(rules.phrase(1, 'Add milk to the list.', 1000).actions).toEqual([]);
        expect(rules.due()).toBe(null);
        rules.phraseStarted();
        // Let go mid-phrase: asleep now, the turn sent once the phrase's words come.
        expect(rules.release(2000)).toEqual([{ type: 'asleep', why: 'pressed' }]);
        expect(rules.snapshot()).toMatchObject({ awake: false });
        expect(rules.phrase(2, 'And eggs', 2100)).toEqual({
            use: 'request',
            actions: [{ type: 'request', text: 'Add milk to the list. And eggs', phrases: [1, 2], speaker: expect.anything() }]
        });
        expect(rules.snapshot()).toMatchObject({ state: 'idle', awake: false });
    });

    it('hold: let go between phrases, the turn goes at once; with nothing said, nothing goes', () => {
        const rules = make();
        rules.setMode('hold');
        rules.wake(0);
        rules.phraseStarted();
        rules.phrase(1, 'What time is it?', 1000);
        expect(rules.release(1500)).toEqual([
            { type: 'request', text: 'What time is it?', phrases: [1], speaker: expect.anything() },
            { type: 'asleep', why: 'pressed' }
        ]);
        rules.wake(5000);
        expect(rules.release(6000)).toEqual([{ type: 'asleep', why: 'pressed' }]);
        // A press in hold doesn't sleep it: only letting go does.
        rules.wake(7000);
        rules.wake(7100);
        expect(rules.snapshot().awake).toBe(true);
        // Let go as a noise was under way: dropped, nothing to send.
        rules.phraseStarted();
        expect(rules.release(8000)).toEqual([{ type: 'asleep', why: 'pressed' }]);
        expect(rules.phraseDropped(8100)).toEqual([]);
    });

    it('the safety timer: off, it never sleeps; on, it counts from the last speech, says "Going to sleep." and sleeps', () => {
        const off = timed(null);
        off.setMode('button');
        off.wake(0);
        expect(off.due()).toBe(null);
        expect(off.tick(24 * 3_600_000)).toEqual([]);

        const on = timed(600_000);
        on.setMode('button');
        on.wake(0);
        expect(on.due()).toBe(600_000);
        on.phraseStarted();
        // Someone talking: it waits.
        expect(on.due()).toBe(null);
        expect(on.phrase(1, 'What time is it?', 100_000).use).toBe('request');
        // A request sent: it waits for the reply.
        expect(on.due()).toBe(null);
        on.setActivity(false, 'playing', 101_000);
        // Jarvis talking: it waits too, and counts from when it stops.
        expect(on.due()).toBe(null);
        on.setActivity(false, 'idle', 200_000);
        expect(on.due()).toBe(800_000);
        expect(on.tick(799_999)).toEqual([]);
        expect(on.tick(800_000)).toEqual([
            { type: 'say', what: 'sleeping' },
            { type: 'asleep', why: 'timer' }
        ]);
        expect(on.snapshot().awake).toBe(false);
        expect(on.due()).toBe(null);
    });

    it('the safety timer does nothing in wake mode', () => {
        const rules = timed(60_000);
        rules.phrase(1, 'Jarvis, what time is it?', 0);
        rules.setActivity(false, 'idle', 1000);
        expect(rules.due()).toBe(31_000);
        expect(rules.tick(31_000)).toEqual([]);
    });

    it('a mode change ends the conversation; to button, asleep', () => {
        const rules = make();
        rules.phrase(1, 'Jarvis?', 0);
        expect(rules.snapshot().state).toBe('conversation');
        expect(rules.setMode('wake')).toBe(false);
        rules.setMode('button');
        expect(rules.snapshot()).toMatchObject({ state: 'idle', awake: false, followUpEndsAt: null });
        rules.wake(0);
        rules.setMode('wake');
        expect(rules.snapshot()).toMatchObject({ state: 'idle', awake: true, mode: 'wake' });
    });
});
