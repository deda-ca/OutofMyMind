<script setup lang="ts">
import { computed } from 'vue';
import type { Effort } from '@jarvis/api';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import { STATUS_LABELS } from './common/engine.ts';
import { engineOff, type ModelGroup, type Tuning, type TuningSource } from '../assistant/common/conversation.ts';
import { modelName } from '../assistant/common/conversation-format.ts';
import { EFFORTS, effortKey, formatTemperature, isEffort, temperatureChoices } from '../assistant/common/tuning.ts';

/**
 * The model, its effort and its temperature (docs/effort-and-sampling.md), as one small borderless button showing all three, whose
 * bubble, above it, has the three pickers. Wherever a chat model is chosen: it knows nothing of where the choice is kept,
 * it shows what it is given and says what was picked. Effort and temperature are a setting's own or '' for the default,
 * and the default says what it comes to and from where ("Effort: High (Coder)").
 */
const props = defineProps<{
    /** Unique on the page, for the pickers' ids. */
    idPrefix: string;
    /** The chat models, by engine. */
    models: ModelGroup[];
    /** The engines turned off: their models aren't in `models`, and one chosen anyway is marked. */
    disabledEngines?: string[];
    /** The model chosen (or the one it comes to), null for none. */
    model: string | null;
    effort: Tuning<Effort>;
    temperature: Tuning<number>;
    /** The name a default from an agent is shown with. */
    agentName?: string;
    /** Why the models couldn't be read, if they couldn't. */
    error?: string;
    disabled?: boolean;
    /** Where the bubble opens (Bootstrap's placement). */
    placement?: string;
}>();

const emit = defineEmits<{
    /** The bubble opened: the models may be read again, as an engine may have started or loaded one. */
    open: [];
    model: [ref: string];
    /** null: the default. */
    effort: [effort: Effort | null];
    /** null: the default. */
    temperature: [temperature: number | null];
}>();

const listed = computed(() => props.models.some((group) => group.models.some((model) => model.ref === props.model)));
/** The model chosen is on an engine that is turned off: kept, marked, and sending to it fails until the engine is on. */
const off = computed(() => engineOff(props.model, props.disabledEngines ?? []));

/** Where a default comes from: the agent's name, or "model". */
function fromLabel(from: TuningSource): string {
    return from === 'agent' ? (props.agentName ?? '') : t('assistant.tuning.fromModel');
}

function groupLabel(group: ModelGroup): string {
    const name = group.cloud ? t('ai.modelButton.cloudGroup', { name: group.name, provider: group.cloud }) : group.name;
    return group.status === 'running' ? name : t('assistant.conversation.modelEngineStatus', { name, status: t(STATUS_LABELS[group.status]) });
}

/** The provider the picked model sends your messages to, when it is a cloud engine's (docs/engines.md, The privacy mark). */
const cloud = computed(() => props.models.find((group) => group.models.some((model) => model.ref === props.model))?.cloud ?? null);

const effortDefaultLabel = computed(() =>
    props.effort.from && props.effort.from !== 'conversation' && props.effort.value
        ? t('assistant.tuning.effortFrom', { level: t(effortKey(props.effort.value)), from: fromLabel(props.effort.from) })
        : t('assistant.tuning.effortDefault')
);
const temperatureDefaultLabel = computed(() =>
    props.temperature.from === 'agent' && props.temperature.value !== null
        ? t('assistant.tuning.temperatureFrom', { value: formatTemperature(props.temperature.value), from: fromLabel('agent') })
        : t('assistant.tuning.temperatureDefault')
);
const temperatureSteps = computed(() => temperatureChoices(props.temperature.from === 'conversation' ? props.temperature.value : null));

/** On the button: the model's name, then, muted, the effort the next reply gets, whatever it comes from. */
const modelLabel = computed(() =>
    props.model ? (off.value ? t('assistant.conversation.modelDisabled', { name: modelName(props.model) }) : modelName(props.model)) : t('assistant.conversation.modelNone')
);
const effortLabel = computed(() => (props.effort.value ? t(effortKey(props.effort.value)) : t('ai.modelButton.effortDefault')));
/** The tooltip: all three. */
const summary = computed(() =>
    t('ai.modelButton.summary', {
        model: modelLabel.value,
        effort: effortLabel.value,
        temperature: props.temperature.value !== null ? t('ai.modelButton.temperature', { value: formatTemperature(props.temperature.value) }) : t('ai.modelButton.temperatureDefault')
    })
);
const title = computed(() => props.error || [t('ai.modelButton.title', { summary: summary.value }), cloud.value ? t('ai.engine.cloudLine', { provider: cloud.value }) : ''].filter(Boolean).join(' '));

function picked(event: Event): string {
    return (event.target as HTMLSelectElement).value;
}

function chooseEffort(event: Event): void {
    const value = picked(event);
    emit('effort', isEffort(value) ? value : null);
}

function chooseTemperature(event: Event): void {
    const value = picked(event);
    emit('temperature', value === '' ? null : Number(value));
}
</script>

<template>
    <div class="d-inline-block model-picker">
        <button
            type="button"
            class="btn-text btn-sm model-button"
            data-bs-toggle="menu"
            data-bs-auto-close="outside"
            :data-bs-placement="props.placement ?? 'top-start'"
            aria-expanded="false"
            :disabled="props.disabled"
            :title="title"
            :aria-label="title"
            @click="emit('open')"
        >
            <i :class="off ? 'fa-solid fa-ban fg-warning' : ICONS.engine" aria-hidden="true"></i><span v-if="cloud" class="ms-1" aria-hidden="true">☁️</span
            ><span class="ms-1 text-truncate">{{ modelLabel }}</span
            ><span class="ms-1 fg-3 text-nowrap">· {{ effortLabel }}</span
            ><i class="fa-solid fa-caret-up ms-1 text-xs" aria-hidden="true"></i>
        </button>
        <div class="menu model-menu p-3">
            <div class="model-grid">
                <label :for="`${idPrefix}-model`" class="text-sm fg-2">{{ t('assistant.conversation.modelLabel') }}</label>
                <select
                    :id="`${idPrefix}-model`"
                    class="form-control form-control-sm"
                    :value="props.model ?? ''"
                    :title="t('assistant.conversation.modelTitle')"
                    @change="emit('model', picked($event))"
                >
                    <option v-if="!props.model" value="" disabled>{{ t('assistant.conversation.modelNone') }}</option>
                    <option v-else-if="!listed" :value="props.model">
                        {{ off ? t('assistant.conversation.modelDisabled', { name: modelName(props.model) }) : t('assistant.conversation.modelUnlisted', { name: modelName(props.model) }) }}
                    </option>
                    <optgroup v-for="group in props.models" :key="group.engine" :label="groupLabel(group)">
                        <option v-for="model in group.models" :key="model.ref" :value="model.ref">
                            {{ model.state === 'loaded' ? t('assistant.conversation.modelLoaded', { name: model.name }) : model.name }}
                        </option>
                    </optgroup>
                </select>

                <label :for="`${idPrefix}-effort`" class="text-sm fg-2">{{ t('assistant.tuning.effortLabel') }}</label>
                <select
                    :id="`${idPrefix}-effort`"
                    class="form-control form-control-sm"
                    :value="props.effort.from === 'conversation' ? (props.effort.value ?? '') : ''"
                    :title="t('assistant.tuning.effortTitle')"
                    @change="chooseEffort"
                >
                    <option value="">{{ effortDefaultLabel }}</option>
                    <option v-for="level in EFFORTS" :key="level" :value="level">{{ t('assistant.tuning.effortOption', { level: t(effortKey(level)) }) }}</option>
                </select>

                <label :for="`${idPrefix}-temperature`" class="text-sm fg-2">{{ t('assistant.tuning.temperatureLabel') }}</label>
                <select
                    :id="`${idPrefix}-temperature`"
                    class="form-control form-control-sm"
                    :value="props.temperature.from === 'conversation' && props.temperature.value !== null ? String(props.temperature.value) : ''"
                    :title="t('assistant.tuning.temperatureTitle')"
                    @change="chooseTemperature"
                >
                    <option value="">{{ temperatureDefaultLabel }}</option>
                    <option v-for="step in temperatureSteps" :key="step" :value="String(step)">{{ t('assistant.tuning.temperatureOption', { value: formatTemperature(step) }) }}</option>
                </select>
            </div>
            <p v-if="props.error" class="text-xs fg-warning mt-2 mb-0" role="status">{{ props.error }}</p>
        </div>
    </div>
</template>

<style scoped>
/* Above the sticky table headers and the floating player (Bootstrap's sticky is 1010, a menu 1000). */
.menu {
    --bs-menu-zindex: var(--bs-z-popover);
}

.model-picker {
    max-width: 100%;
}

.model-button {
    display: inline-flex;
    align-items: center;
    max-width: min(28rem, 100%);
}

.model-menu {
    width: min(24rem, calc(100vw - 2rem));
}

.model-grid {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 0.5rem 0.75rem;
    align-items: center;
}
</style>
