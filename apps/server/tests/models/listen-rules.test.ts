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
        expect(actions).toEqual([{ type: 'request', text: 'Jarvis, what time is it?', phrases: [2] }]);
        expect(rules.snapshot().state).toBe('conversation');
    });

    it('its name alone: "Yes?", and the conversation waits for the request', () => {
        const rules = make();
        expect(rules.phrase(1, 'Jarvis?', 0)).toEqual({ use: 'command', actions: [{ type: 'say', what: 'yes' }] });
        expect(rules.snapshot()).toEqual({ state: 'conversation', nameOnly: false, followUpEndsAt: 30_000 });
        expect(rules.phrase(2, 'What time is it?', 1000).actions).toEqual([{ type: 'request', text: 'What time is it?', phrases: [2] }]);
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
        expect(rules.phrase(2, 'eggs to the list.', 2000)).toEqual({ use: 'request', actions: [{ type: 'request', text: 'Jarvis, add milk and eggs to the list.', phrases: [1, 2] }] });
    });

    it('is sent when nothing more is said', () => {
        const rules = make();
        rules.phrase(1, 'Jarvis, add milk', 0);
        expect(rules.tick(799)).toEqual([]);
        expect(rules.tick(800)).toEqual([{ type: 'request', text: 'Jarvis, add milk', phrases: [1] }]);
    });
});

describe('a conversation', () => {
    it('takes follow-ups without the name, and ignores what is heard while Jarvis talks', () => {
        const rules = make();
        rules.phrase(1, 'Jarvis, what time is it?', 0);
        // Sent: until the browser says Jarvis is done, what is heard is likely its voice.
        expect(rules.phrase(2, 'It is ten past three.', 500).use).toBe('ignored');
        rules.setBusy(true, 600);
        rules.setBusy(false, 5000);
        expect(rules.snapshot().followUpEndsAt).toBe(35_000);
        expect(rules.phrase(3, 'And the date?', 6000).actions).toEqual([{ type: 'request', text: 'And the date?', phrases: [3] }]);
    });

    it('ends with a dismissal, or when nobody follows up', () => {
        const rules = make();
        rules.phrase(1, 'Jarvis, what time is it?', 0);
        rules.setBusy(false, 1000);
        expect(rules.phrase(2, "Thanks, that's all.", 2000)).toEqual({ use: 'command', actions: [{ type: 'say', what: 'okay' }] });
        expect(rules.snapshot().state).toBe('idle');

        const quiet = make();
        quiet.phrase(1, 'Jarvis, what time is it?', 0);
        quiet.setBusy(false, 1000);
        expect(quiet.due()).toBe(31_000);
        quiet.tick(31_000);
        expect(quiet.snapshot()).toEqual({ state: 'idle', nameOnly: false, followUpEndsAt: null });
    });

    it('name-only: every request needs the name, until normal mode', () => {
        const rules = make();
        expect(rules.phrase(1, 'Jarvis, only when I say your name.', 0)).toEqual({ use: 'command', actions: [{ type: 'say', what: 'okay' }] });
        expect(rules.snapshot().nameOnly).toBe(true);
        expect(rules.phrase(2, 'What time is it?', 1000).use).toBe('context');
        expect(rules.phrase(3, 'Jarvis, what time is it?', 2000).use).toBe('request');
        rules.setBusy(false, 3000);
        expect(rules.phrase(4, 'Jarvis, normal mode.', 4000).use).toBe('command');
        expect(rules.snapshot().nameOnly).toBe(false);
    });

    it('a new conversation', () => {
        expect(make().phrase(1, 'Jarvis, new conversation.', 0).actions).toEqual([{ type: 'new' }, { type: 'say', what: 'okay' }]);
    });
});
