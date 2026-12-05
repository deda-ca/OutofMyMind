import type { AppError } from './error.ts';

// A reply that failed, said in a few words where no Jarvis screen shows the warning: on a paired phone, aloud
// (docs/android.md), and on a messenger, as a message (docs/messengers.md). English, as everything Jarvis says there.

/** A reply that failed, said briefly: why, as far as the owner can act on it away from the screens. */
export function sorry(error: AppError): string {
    if (error.key === 'api.conversation.noModel') return 'No model is chosen to answer with.';
    const name = error.params?.name;
    if (typeof name === 'string' && name) {
        // Which engine, and what to do: heard with the screen off, it should be enough to fix it.
        if (error.key === 'api.engine.notRunning') return `${name} isn’t running. Start it on Engines.`;
        if (error.key === 'api.engine.starting') return `${name} is still starting. Try again in a moment.`;
        if (error.key === 'api.engine.disabled') return `${name} is turned off.`;
        if (error.key === 'api.engine.kindOff') return `${name} needs a plugin that is turned off.`;
        if (error.key === 'api.engine.unreachable') return `I can’t reach ${name}.`;
        if (error.key === 'api.engine.outOfMemory' || error.key === 'api.engine.outOfMemoryShared') return `${name} ran out of GPU memory.`;
        if (error.key === 'api.engine.contextFull') return 'The conversation is too long for the model. Start a new one.';
        if (error.key.startsWith('api.engine.')) return `${name} failed. The warning on the screen says why.`;
    }
    if (error.key.startsWith('api.engine.')) return 'I can’t reach the model.';
    return 'Sorry, the reply failed. The warning on the screen says why.';
}
