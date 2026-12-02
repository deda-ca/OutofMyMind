<script setup lang="ts">
import { computed } from 'vue';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import { useSpeech } from '../../speech.ts';
import { speedLabel } from '../assistant/common/conversation.ts';
import VoicePickers from './VoicePickers.vue';

/**
 * The voice, speed and speech model, as one small button showing the voice and the speed, whose bubble has the three
 * pickers (docs/voices.md). Chosen once and seldom changed, so they don't take room on the screens that speak
 * (Conversations, Read aloud, the floating player). The choice is the app's: picking here changes it everywhere.
 */
const props = defineProps<{
    /** Unique on the page, for the pickers' ids. */
    idPrefix: string;
    /** Where the bubble opens (Bootstrap's placement). */
    placement?: string;
    /** Only the icon, not the voice and speed. */
    iconOnly?: boolean;
}>();

const { voice } = useSpeech();
const state = voice.state;

const summary = computed(() => `${state.voice ?? t('ai.voicePicker.voiceEngine')} · ${speedLabel(state.speed)}`);

/** Opening the bubble: the choice again, as AI → Voices may have changed it. */
function opened(): void {
    void voice.load();
}
</script>

<template>
    <div class="d-inline-block">
        <button
            type="button"
            class="btn-text btn-sm voice-button"
            :class="{ 'btn-icon': props.iconOnly }"
            data-bs-toggle="menu"
            data-bs-auto-close="outside"
            :data-bs-placement="props.placement ?? 'top-end'"
            aria-expanded="false"
            :title="t('ai.voiceButton.title')"
            :aria-label="props.iconOnly ? t('ai.voiceButton.label', { summary }) : undefined"
            @click="opened"
        >
            <i class="fa-solid fa-headset" aria-hidden="true"></i><span v-if="!props.iconOnly" class="ms-1 text-truncate">{{ summary }}</span>
        </button>
        <div class="menu voice-menu p-3">
            <div class="voice-grid">
                <VoicePickers :settings="state" :id-prefix="props.idPrefix" @voice="voice.chooseVoice" @speed="voice.chooseSpeed" @tts="voice.chooseTts" @stt="voice.chooseStt" />
            </div>
            <p v-if="state.error" class="text-xs fg-warning mt-2 mb-0" role="status"><i class="fa-solid fa-volume-xmark me-1" aria-hidden="true"></i>{{ state.error }}</p>
            <hr class="menu-divider" />
            <router-link class="menu-item" :to="{ name: 'ai-voice' }"><i :class="ICONS.voice" aria-hidden="true"></i>{{ t('ai.voiceButton.library') }}</router-link>
        </div>
    </div>
</template>

<style scoped>
/* Above the sticky table headers and the floating player (Bootstrap's sticky is 1010, a menu 1000). */
.menu {
    --bs-menu-zindex: var(--bs-z-popover);
}

.voice-button {
    max-width: 16rem;
}

.voice-menu {
    width: min(20rem, calc(100vw - 2rem));
}

.voice-grid {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 0.5rem 0.75rem;
    align-items: center;
}
</style>
