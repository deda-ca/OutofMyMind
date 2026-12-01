import { api } from './api/index.ts';
import { ReadAloud } from './components/read-aloud.ts';
import { SpeechPlayer } from './components/speech-player.ts';
import { createVoiceSettings, type VoiceSettings } from './pages/ai/common/voice-settings.ts';

// Speaking, for the whole app (docs/read-aloud.md): one reader and one player, so a text goes on being read while
// another page is open, and one voice is heard at a time; and the voice, speed and speech model chosen, which are one
// choice for the app (`PUT /ai/voice/choice`). Every screen that speaks uses these; the floating player shows them over
// the other pages.

export interface Speech {
    reader: ReadAloud;
    voice: VoiceSettings;
}

let shared: Speech | null = null;

/** The app's reader and voice settings, made the first time they are asked for. */
export function useSpeech(): Speech {
    shared ??= {
        reader: new ReadAloud({
            player: new SpeechPlayer(),
            // Each sentence is said with the voice, speed and model chosen.
            speak: (text, signal) => api.voice.speak(text, undefined, signal)
        }),
        voice: createVoiceSettings({ voice: api.voice, engine: api.engine })
    };
    return shared;
}
