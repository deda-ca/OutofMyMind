import { describe, expect, it } from 'vitest';
import { endsTurn, hasName, isDismissal, isNameOnly, isNewConversation, listenMode, withoutName } from '../../src/utility/wake.ts';

// What a phrase says to Jarvis (docs/hands-free.md, The rules).

describe('the name', () => {
    it('is heard in any case and punctuation, and as the transcription sometimes spells it', () => {
        expect(hasName('Jarvis, what time is it?')).toBe(true);
        expect(hasName('hey jarvis.')).toBe(true);
        expect(hasName('Jervis, turn it off')).toBe(true);
        expect(hasName('Jarvisson')).toBe(false);
        expect(hasName('What time is it?')).toBe(false);
    });

    it('alone is a call with nothing asked; taken out, the request is left', () => {
        expect(isNameOnly('Jarvis?')).toBe(true);
        expect(isNameOnly('Hey, Jarvis.')).toBe(true);
        expect(isNameOnly('Jarvis, what time is it?')).toBe(false);
        expect(withoutName('Okay Jarvis, what time is it?')).toBe('what time is it?');
    });
});

describe('dismissals', () => {
    it('need the name when idle, and not in a conversation', () => {
        expect(isDismissal('Thanks, Jarvis.', false)).toBe(true);
        expect(isDismissal("That's all.", false)).toBe(false);
        expect(isDismissal("That's all.", true)).toBe(true);
        expect(isDismissal('Okay, thank you, goodbye.', true)).toBe(true);
    });

    it('are short and ask nothing', () => {
        expect(isDismissal("Jarvis, thanks for the reminder, what's next?", true)).toBe(false);
        expect(isDismissal('Thanks Jarvis, now add milk and eggs and bread to the shopping list please', true)).toBe(false);
    });
});

describe('commands', () => {
    it('a new conversation', () => {
        expect(isNewConversation('Jarvis, new conversation.')).toBe(true);
        expect(isNewConversation("Let's start over.")).toBe(true);
        expect(isNewConversation('Tell me about the new conversation feature')).toBe(false);
    });

    it('the name-only mode, and back', () => {
        expect(listenMode('Jarvis, only when I say your name.')).toBe('name-only');
        expect(listenMode('Stand by.')).toBe('name-only');
        expect(listenMode('Jarvis, normal mode please.')).toBe('follow-ups');
        expect(listenMode('What is the normal mode of a distribution?')).toBe(null);
    });
});

describe('the end of a turn', () => {
    it('is a finished sentence', () => {
        expect(endsTurn('What time is it?')).toBe(true);
        expect(endsTurn('Add milk to the list.')).toBe(true);
        expect(endsTurn('He said "go".')).toBe(true);
    });

    it('is not words that stop mid-sentence', () => {
        expect(endsTurn('Add milk to the list')).toBe(false);
        expect(endsTurn('Add milk and')).toBe(false);
        expect(endsTurn('Add milk, and.')).toBe(false);
        expect(endsTurn('So, um.')).toBe(false);
        expect(endsTurn('Add milk,')).toBe(false);
    });
});
