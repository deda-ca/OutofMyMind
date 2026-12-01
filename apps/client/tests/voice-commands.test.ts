import { describe, expect, it } from 'vitest';

import { ringCommand } from '../src/voice-commands.ts';

// What is said to a ringing Jarvis screen (docs/notifications.md, Stopping it by voice).

describe('ringCommand', () => {
    it('stops on "stop" and the like, said any way', () => {
        for (const said of ['Stop.', 'Jarvis, stop the alarm', "I'm up", 'okay', 'Turn it off', 'stop stop stop', 'please stop it now']) expect(ringCommand(said)).toEqual({ action: 'stop' });
    });

    it('snoozes, for the minutes said or its own length', () => {
        expect(ringCommand('snooze')).toEqual({ action: 'snooze', minutes: null });
        expect(ringCommand('Snooze for five minutes')).toEqual({ action: 'snooze', minutes: 5 });
        expect(ringCommand('snooze it for 10 more minutes please')).toEqual({ action: 'snooze', minutes: 10 });
        expect(ringCommand('Jarvis snooze 20 minutes')).toEqual({ action: 'snooze', minutes: 20 });
    });

    it('ignores anything else', () => {
        expect(ringCommand('')).toBeNull();
        expect(ringCommand('what time is it')).toBeNull();
        expect(ringCommand('the oven is hot')).toBeNull();
    });
});
