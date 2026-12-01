<script setup lang="ts">
import { computed } from 'vue';
import { t } from '../../i18n/index.ts';
import { speedChoices, speedLabel } from '../assistant/common/conversation.ts';
import { engineGroupLabel, ttsCount, type VoicePickerState } from './common/voice-settings.ts';

/**
 * The voice, speed and speech model pickers, small, for a screen that speaks (Conversations, Read aloud). The voice shows
 * when the library has one, the speech model when there is a choice. The page saves what is picked.
 */
const props = defineProps<{ settings: VoicePickerState; idPrefix: string }>();
const emit = defineEmits<{ voice: [name: string | null]; speed: [speed: number]; tts: [ref: string | null] }>();

const ttsListed = computed(() => props.settings.ttsModels.some((group) => group.models.some((model) => model.ref === props.settings.ttsChoice)));
const showTts = computed(() => ttsCount(props.settings.ttsModels) > 1 || (props.settings.ttsChoice !== null && !ttsListed.value));

const picked = (event: Event): string => (event.target as HTMLSelectElement).value;
</script>

<template>
    <template v-if="settings.voices.length > 0">
        <label :for="`${idPrefix}-voice`" class="visually-hidden">{{ t('ai.voicePicker.voiceLabel') }}</label>
        <select
            :id="`${idPrefix}-voice`"
            class="form-control form-control-sm voice-picker"
            :value="settings.voice ?? ''"
            :title="t('ai.voicePicker.voiceTitle')"
            @change="emit('voice', picked($event) || null)"
        >
            <option value="">{{ t('ai.voicePicker.voiceEngine') }}</option>
            <option v-for="voice in settings.voices" :key="voice.name" :value="voice.name">{{ voice.name }}</option>
        </select>
    </template>
    <label :for="`${idPrefix}-speed`" class="visually-hidden">{{ t('ai.voicePicker.speedLabel') }}</label>
    <select :id="`${idPrefix}-speed`" class="form-control form-control-sm voice-picker" :value="settings.speed" :title="t('ai.voicePicker.speedTitle')" @change="emit('speed', Number(picked($event)))">
        <option v-for="speed in speedChoices(settings.speed)" :key="speed" :value="speed">{{ speedLabel(speed) }}</option>
    </select>
    <template v-if="showTts">
        <label :for="`${idPrefix}-tts`" class="visually-hidden">{{ t('ai.voicePicker.ttsLabel') }}</label>
        <select
            :id="`${idPrefix}-tts`"
            class="form-control form-control-sm voice-picker"
            :value="settings.ttsChoice ?? ''"
            :title="t('ai.voicePicker.ttsTitle')"
            @change="emit('tts', picked($event) || null)"
        >
            <option value="">{{ t('ai.voicePicker.ttsDefault', { name: settings.ttsDefault ?? '' }) }}</option>
            <option v-if="settings.ttsChoice && !ttsListed" :value="settings.ttsChoice">{{ settings.ttsChoice }}</option>
            <optgroup v-for="group in settings.ttsModels" :key="group.engine" :label="engineGroupLabel(group)">
                <option v-for="model in group.models" :key="model.ref" :value="model.ref">{{ model.name }}</option>
            </optgroup>
        </select>
    </template>
</template>

<style scoped>
.voice-picker {
    width: auto;
    max-width: min(22rem, 100%);
}
</style>
