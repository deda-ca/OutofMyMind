import { reactive } from 'vue';
import type { ApiClient, VoiceInfo, VoiceWait } from '@jarvis/api';
import { errorMessage } from '../../../api/errors.ts';
import { t } from '../../../i18n/index.ts';
import { disabledEngines, modelGroups, nextSpeed, type ModelGroup } from '../../assistant/common/conversation.ts';
import { STATUS_LABELS } from './engine.ts';
import { DEFAULT_WAIT } from '../../../components/waiting-lines.ts';

// What speaks, for a screen that reads aloud (docs/voices.md): the voice, the speed and the speech model chosen; and what
// listens, the speech-to-text model dictation streams to (docs/dictation.md). The choice is one for the whole app
// (`PUT /ai/voice/choice`), so Conversations and Read aloud speak alike.

/** What the voice pickers show (`VoicePickers.vue`): this store's state, or the Conversations store's. */
export interface VoicePickerState {
    voices: VoiceInfo[];
    /** The voice chosen; null: the engine's own. */
    voice: string | null;
    speed: number;
    /** The speech model chosen; null: the default (`ttsDefault`). */
    ttsChoice: string | null;
    ttsDefault: string | null;
    ttsModels: ModelGroup[];
    /** The speech-to-text model chosen; null: the default (`sttDefault`). */
    sttChoice: string | null;
    sttDefault: string | null;
    /** The models that can be dictated to. */
    sttModels: ModelGroup[];
    /** The engines turned off: a model of theirs chosen here is marked, not offered. */
    disabledEngines: string[];
}

/** The calls it makes: `api.voice.list` and `choose`, and `api.engine.list` for the speech models. */
export type VoiceSettingsApi = { voice: Pick<ApiClient['voice'], 'list' | 'choose'>; engine: Pick<ApiClient['engine'], 'list'> };

/** How many models a picker's groups hold, across engines. */
export function ttsCount(groups: ModelGroup[]): number {
    return groups.reduce((count, group) => count + group.models.length, 0);
}

/** A group of the speech model picker: the engine's name, and its status when it isn't running. */
export function engineGroupLabel(group: ModelGroup): string {
    return group.status === 'running' ? group.name : t('ai.voicePicker.engineStatus', { name: group.name, status: t(STATUS_LABELS[group.status]) });
}

/** Shift+[ (-1) slows reading aloud and Shift+] (1) speeds it up, as on YouTube; 0 for any other key. By the key, not the character, which Shift makes `{` and `}`. */
export function speedKeyStep(event: KeyboardEvent): -1 | 0 | 1 {
    if (!event.shiftKey) return 0;
    return event.code === 'BracketLeft' ? -1 : event.code === 'BracketRight' ? 1 : 0;
}

export type VoiceSettings = ReturnType<typeof createVoiceSettings>;

/** The voice, speed and speech model, and choosing them. A failed choice goes back, and says why in `error`. */
export function createVoiceSettings(api: VoiceSettingsApi) {
    const state = reactive({
        voices: [] as VoiceInfo[],
        voice: null as string | null,
        speed: 1,
        ttsChoice: null as string | null,
        ttsDefault: null as string | null,
        ttsModels: [] as ModelGroup[],
        sttChoice: null as string | null,
        sttDefault: null as string | null,
        sttModels: [] as ModelGroup[],
        disabledEngines: [] as string[],
        /** When the waiting lines are said (`ai.voice.wait`). */
        wait: DEFAULT_WAIT as VoiceWait,
        /** Loaded at least once. */
        loaded: false,
        error: ''
    });

    /** The model that speaks: the one chosen, else the default; null: none, so nothing can be read. */
    function speaker(): string | null {
        return state.ttsChoice ?? state.ttsDefault;
    }

    /** The model that listens: the one chosen, else the default; null: none, so there is no microphone. */
    function listener(): string | null {
        return state.sttChoice ?? state.sttDefault;
    }

    async function load(): Promise<void> {
        try {
            const [view, engines] = await Promise.all([api.voice.list(), api.engine.list()]);
            state.voices = view.voices;
            state.voice = view.voice;
            state.speed = view.speed;
            state.ttsChoice = view.model;
            state.ttsDefault = view.defaultModel;
            state.ttsModels = modelGroups(engines, 'tts');
            state.sttChoice = view.stt;
            state.sttDefault = view.sttDefault;
            state.sttModels = modelGroups(engines, 'stt');
            state.disabledEngines = disabledEngines(engines);
            state.wait = view.wait;
            state.error = '';
        } catch (error) {
            state.error = errorMessage(error);
        } finally {
            state.loaded = true;
        }
    }

    /** Sets `key` to `value` at once, and keeps it if the server takes it. */
    async function choose<K extends 'voice' | 'speed' | 'ttsChoice' | 'sttChoice'>(key: K, value: (typeof state)[K]): Promise<void> {
        const before = state[key];
        state[key] = value;
        try {
            await api.voice.choose(key === 'ttsChoice' ? { model: value as string | null } : key === 'sttChoice' ? { stt: value as string | null } : { [key]: value });
            state.error = '';
        } catch (error) {
            state[key] = before;
            state.error = errorMessage(error);
        }
    }

    return {
        state,
        speaker,
        listener,
        load,
        chooseVoice: (name: string | null) => choose('voice', name),
        chooseSpeed: (speed: number) => choose('speed', speed),
        /** One speed slower (-1) or faster (1), as Shift+[ and Shift+] do; nothing at either end. */
        stepSpeed: async (delta: -1 | 1) => {
            const speed = nextSpeed(state.speed, delta);
            if (speed !== state.speed) await choose('speed', speed);
        },
        chooseTts: (ref: string | null) => choose('ttsChoice', ref),
        chooseStt: (ref: string | null) => choose('sttChoice', ref)
    };
}
