<script setup lang="ts">
import { computed } from 'vue';
import { t } from '../../i18n/index.ts';
import { engineOff, speedChoices, speedLabel } from '../assistant/common/conversation.ts';
import { engineGroupLabel, ttsCount, type VoicePickerState } from './common/voice-settings.ts';

/**
 * The voice, speed and speech model pickers, small, for the voice button's bubble (`VoiceButton`), and the model that
 * listens (dictation). The voice shows when the library has one, the speech model when there is a choice, the listening
 * model when one can listen. The caller saves what is picked. Each comes as a label then its picker, for a two-column grid.
 */
const props = defineProps<{ settings: VoicePickerState; idPrefix: string }>();
const emit = defineEmits<{ voice: [name: string | null]; speed: [speed: number]; tts: [ref: string | null]; stt: [ref: string | null] }>();

const ttsListed = computed(() => props.settings.ttsModels.some((group) => group.models.some((model) => model.ref === props.settings.ttsChoice)));
const showTts = computed(() => ttsCount(props.settings.ttsModels) > 1 || (props.settings.ttsChoice !== null && !ttsListed.value));
const sttListed = computed(() => props.settings.sttModels.some((group) => group.models.some((model) => model.ref === props.settings.sttChoice)));
const showStt = computed(() => ttsCount(props.settings.sttModels) > 0 || props.settings.sttChoice !== null || props.settings.sttDefault !== null);

const picked = (event: Event): string => (event.target as HTMLSelectElement).value;

/** A model chosen or defaulted to, marked when its engine is turned off. */
function refLabel(ref: string): string {
    return engineOff(ref, props.settings.disabledEngines) ? t('ai.voice.modelDisabled', { name: ref }) : ref;
}
</script>

<template>
    <template v-if="settings.voices.length > 0">
        <label :for="`${idPrefix}-voice`" class="text-sm fg-2">{{ t('ai.voicePicker.voiceLabel') }}</label>
        <select :id="`${idPrefix}-voice`" class="form-control form-control-sm" :value="settings.voice ?? ''" :title="t('ai.voicePicker.voiceTitle')" @change="emit('voice', picked($event) || null)">
            <option value="">{{ t('ai.voicePicker.voiceEngine') }}</option>
            <option v-for="voice in settings.voices" :key="voice.name" :value="voice.name">{{ voice.name }}</option>
        </select>
    </template>
    <label :for="`${idPrefix}-speed`" class="text-sm fg-2">{{ t('ai.voicePicker.speedLabel') }}</label>
    <select :id="`${idPrefix}-speed`" class="form-control form-control-sm" :value="settings.speed" :title="t('ai.voicePicker.speedTitle')" @change="emit('speed', Number(picked($event)))">
        <option v-for="speed in speedChoices(settings.speed)" :key="speed" :value="speed">{{ speedLabel(speed) }}</option>
    </select>
    <template v-if="showTts">
        <label :for="`${idPrefix}-tts`" class="text-sm fg-2">{{ t('ai.voicePicker.ttsLabel') }}</label>
        <select :id="`${idPrefix}-tts`" class="form-control form-control-sm" :value="settings.ttsChoice ?? ''" :title="t('ai.voicePicker.ttsTitle')" @change="emit('tts', picked($event) || null)">
            <option value="">{{ t('ai.voicePicker.ttsDefault', { name: settings.ttsDefault ? refLabel(settings.ttsDefault) : '' }) }}</option>
            <option v-if="settings.ttsChoice && !ttsListed" :value="settings.ttsChoice">{{ refLabel(settings.ttsChoice) }}</option>
            <optgroup v-for="group in settings.ttsModels" :key="group.engine" :label="engineGroupLabel(group)">
                <option v-for="model in group.models" :key="model.ref" :value="model.ref">{{ model.name }}</option>
            </optgroup>
        </select>
    </template>
    <template v-if="showStt">
        <label :for="`${idPrefix}-stt`" class="text-sm fg-2">{{ t('ai.voicePicker.sttLabel') }}</label>
        <select :id="`${idPrefix}-stt`" class="form-control form-control-sm" :value="settings.sttChoice ?? ''" :title="t('ai.voicePicker.sttTitle')" @change="emit('stt', picked($event) || null)">
            <option value="">{{ settings.sttDefault ? t('ai.voicePicker.sttDefault', { name: refLabel(settings.sttDefault) }) : t('ai.voicePicker.sttNone') }}</option>
            <option v-if="settings.sttChoice && !sttListed" :value="settings.sttChoice">{{ refLabel(settings.sttChoice) }}</option>
            <optgroup v-for="group in settings.sttModels" :key="group.engine" :label="engineGroupLabel(group)">
                <option v-for="model in group.models" :key="model.ref" :value="model.ref">{{ model.name }}</option>
            </optgroup>
        </select>
    </template>
</template>
