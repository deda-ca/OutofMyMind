import { describe, expect, it } from 'vitest';
import { ListenPhrases, DEFAULT_PHRASES, phraseProblem } from '../../src/utility/wake.ts';
import { ListenPhrasesSchema } from '../../src/config.ts';

// What a phrase says to Jarvis (docs/hands-free.md, The phrases), with the default (English) phrases.

const phrases = new ListenPhrases();

describe('the name', () => {
    it('is heard in any case and punctuation, and as the transcription sometimes spells it', () => {
        expect(phrases.hasName('Jarvis, what time is it?')).toBe(true);
        expect(phrases.hasName('hey jarvis.')).toBe(true);
        expect(phrases.hasName('Jervis, turn it off')).toBe(true);
        expect(phrases.hasName('Jarvisson')).toBe(false);
        expect(phrases.hasName('What time is it?')).toBe(false);
    });

    it('alone is a call with nothing asked', () => {
        expect(phrases.isNameOnly('Jarvis?')).toBe(true);
        expect(phrases.isNameOnly('Hey, Jarvis.')).toBe(true);
        expect(phrases.isNameOnly('Jarvis, what time is it?')).toBe(false);
    });
});

describe('dismissals', () => {
    it('need the name when idle, and not in a conversation', () => {
        expect(phrases.isDismissal('Thanks, Jarvis.', false)).toBe(true);
        expect(phrases.isDismissal("That's all.", false)).toBe(false);
        expect(phrases.isDismissal("That's all.", true)).toBe(true);
        expect(phrases.isDismissal('Okay, thank you, goodbye.', true)).toBe(true);
    });

    it('"thanks" alone, in a conversation, is not one', () => {
        expect(phrases.isDismissal('Thanks.', true)).toBe(false);
    });

    it('"stop listening" with a word around it, in a conversation', () => {
        expect(phrases.isDismissal('Please stop listening.', true)).toBe(true);
        expect(phrases.isDismissal('Stop listening to me.', true)).toBe(true);
        expect(phrases.isDismissal('You can stop listening now.', true)).toBe(true);
        expect(phrases.isDismissal('Stop listening to the radio and tell me the time.', true)).toBe(false);
    });

    it('are only dismissals, and ask nothing', () => {
        expect(phrases.isDismissal("Jarvis, thanks for the reminder, what's next?", true)).toBe(false);
        expect(phrases.isDismissal('Thanks Jarvis, now add milk and eggs and bread to the shopping list please', true)).toBe(false);
        expect(phrases.isDismissal("That's all?", true)).toBe(false);
    });
});

describe('controls', () => {
    it('stop, go on and say that again, with the name and fillers around them', () => {
        expect(phrases.control('Stop.')).toBe('stop');
        expect(phrases.control('Okay Jarvis, stop it please.')).toBe('stop');
        expect(phrases.control("That's enough!")).toBe('stop');
        expect(phrases.control('Go on.')).toBe('continue');
        expect(phrases.control('Jarvis, can you say that again?')).toBe('repeat');
        expect(phrases.control('Stop the music in the kitchen.')).toBe(null);
    });
});

describe('commands', () => {
    it('a new conversation', () => {
        expect(phrases.isNewConversation('Jarvis, new conversation.')).toBe(true);
        expect(phrases.isNewConversation("Let's start a fresh chat please.")).toBe(true);
        expect(phrases.isNewConversation("Let's start over.")).toBe(true);
        expect(phrases.isNewConversation('Tell me about the new conversation feature')).toBe(false);
    });

    it('the name-only mode, and back', () => {
        expect(phrases.listenMode('Jarvis, only when I say your name.')).toBe('name-only');
        expect(phrases.listenMode('Stand by.')).toBe('name-only');
        expect(phrases.listenMode('Jarvis, normal mode please.')).toBe('follow-ups');
        expect(phrases.listenMode('Turn follow-ups back on.')).toBe('follow-ups');
        expect(phrases.listenMode('What is the normal mode of a distribution?')).toBe(null);
    });

    it('off the record, and back on (docs/scribe.md)', () => {
        expect(phrases.record('Off the record.')).toBe('off');
        expect(phrases.record('Okay, this is off the record.')).toBe('off');
        expect(phrases.record('Jarvis, stop taking notes.')).toBe('off');
        expect(phrases.record("Don't write this down.")).toBe('off');
        expect(phrases.record("We're back on the record.")).toBe('on');
        expect(phrases.record('Jarvis, take notes again.')).toBe('on');
        expect(phrases.record('Was that said off the record or not?')).toBe(null);
    });

    it('the end of a meeting (docs/scribe.md)', () => {
        expect(phrases.isMeetingEnd('Jarvis, end the meeting.')).toBe(true);
        expect(phrases.isMeetingEnd('The meeting is over.')).toBe(true);
        expect(phrases.isMeetingEnd("Okay, that's it for this meeting.")).toBe(true);
        expect(phrases.isMeetingEnd('When does the meeting end?')).toBe(false);
    });
});

describe('the end of a turn', () => {
    it('is a finished sentence', () => {
        expect(phrases.endsTurn('What time is it?')).toBe(true);
        expect(phrases.endsTurn('Add milk to the list.')).toBe(true);
        expect(phrases.endsTurn('He said "go".')).toBe(true);
    });

    it('is not words that stop mid-sentence', () => {
        expect(phrases.endsTurn('Add milk to the list')).toBe(false);
        expect(phrases.endsTurn('Add milk and')).toBe(false);
        expect(phrases.endsTurn('Add milk, and.')).toBe(false);
        expect(phrases.endsTurn('So, um.')).toBe(false);
        expect(phrases.endsTurn('Add milk,')).toBe(false);
    });
});

describe('phrases from the settings', () => {
    it('replace the defaults: another name, another language', () => {
        const french = new ListenPhrases({ ...DEFAULT_PHRASES, names: ['friday'], fillers: ['s’il te plaît'], dismiss: ['c’est tout', 'arrête d’écouter'], stop: ['(arrête|stop)'] });
        expect(french.hasName('Friday, quelle heure est-il ?')).toBe(true);
        expect(french.hasName('Jarvis, what time is it?')).toBe(false);
        expect(french.isDismissal('Arrête d’écouter, s’il te plaît.', true)).toBe(true);
        expect(french.isDismissal('C’est tout ?', true)).toBe(false);
        expect(french.control('Arrête !')).toBe('stop');
        expect(french.isNameOnly('Friday ?')).toBe(true);
    });

    it('a phrase’s choices must be well made', () => {
        expect(phraseProblem('stop [it|that]')).toBe(null);
        expect(phraseProblem('stop [it|that')).toMatch(/never closed/);
        expect(phraseProblem('stop it)')).toMatch(/never opened/);
        expect(phraseProblem('stop (it]')).toMatch(/doesn't close/);
        expect(phraseProblem('...')).toMatch(/no words/);
        expect(ListenPhrasesSchema.safeParse({ stop: ['stop [it'] }).success).toBe(false);
        expect(ListenPhrasesSchema.safeParse({ names: [] }).success).toBe(false);
        expect(ListenPhrasesSchema.parse({ dismiss: ['enough for today'] }).dismiss).toEqual(['enough for today']);
    });
});

describe('yes or no (a tool asking first on a device)', () => {
    it('is the whole phrase, with the name and fillers around it; anything else is neither', () => {
        expect(phrases.answer('Yes.')).toBe(true);
        expect(phrases.answer('Okay, go ahead please.')).toBe(true);
        expect(phrases.answer('Jarvis, send it.')).toBe(true);
        expect(phrases.answer('No.')).toBe(false);
        expect(phrases.answer('Don’t send it.')).toBe(false);
        expect(phrases.answer('Cancel.')).toBe(false);
        expect(phrases.answer('Yes, but to Maria instead.')).toBe(null);
        expect(phrases.answer('Okay.')).toBe(null);
    });
});
