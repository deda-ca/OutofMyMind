<script setup lang="ts">
import { computed, type Component } from 'vue';

import type { Scope } from '../../core/data.ts';
import { useSurface } from '../context.ts';
import A2uiButton from './A2uiButton.vue';
import A2uiCard from './A2uiCard.vue';
import A2uiChart from './A2uiChart.vue';
import A2uiCheckBox from './A2uiCheckBox.vue';
import A2uiChoicePicker from './A2uiChoicePicker.vue';
import A2uiDateTimeInput from './A2uiDateTimeInput.vue';
import A2uiDivider from './A2uiDivider.vue';
import A2uiFlex from './A2uiFlex.vue';
import A2uiIcon from './A2uiIcon.vue';
import A2uiList from './A2uiList.vue';
import A2uiSecretField from './A2uiSecretField.vue';
import A2uiSlider from './A2uiSlider.vue';
import A2uiStat from './A2uiStat.vue';
import A2uiTable from './A2uiTable.vue';
import A2uiTabs from './A2uiTabs.vue';
import A2uiText from './A2uiText.vue';
import A2uiTextField from './A2uiTextField.vue';

/**
 * One component of the surface, by id: drawing is an allow-list (docs/a2ui.md, The renderer), each type one Vue
 * component; a type that isn't there draws a muted "This can't be shown".
 */
const props = defineProps<{ id: string; scope: Scope }>();
const surface = useSurface();

const DRAW: Record<string, Component> = {
    Text: A2uiText,
    Row: A2uiFlex,
    Column: A2uiFlex,
    List: A2uiList,
    Card: A2uiCard,
    Tabs: A2uiTabs,
    Divider: A2uiDivider,
    Icon: A2uiIcon,
    Button: A2uiButton,
    TextField: A2uiTextField,
    CheckBox: A2uiCheckBox,
    ChoicePicker: A2uiChoicePicker,
    Slider: A2uiSlider,
    DateTimeInput: A2uiDateTimeInput,
    Table: A2uiTable,
    Stat: A2uiStat,
    Chart: A2uiChart,
    SecretField: A2uiSecretField
};

const component = computed(() => surface.byId.value.get(props.id));
const draw = computed(() => (component.value ? DRAW[component.value.component] : undefined));
</script>

<template>
    <component :is="draw" v-if="component && draw" :component="component" :scope="scope" />
    <div v-else-if="component" class="text-sm fg-2 fst-italic">{{ surface.t.value('surface.unknown', { type: component.component }) }}</div>
</template>
