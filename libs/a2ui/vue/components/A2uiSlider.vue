<script setup lang="ts">
import { computed } from 'vue';

import type { Scope } from '../../core/data.ts';
import type { A2uiComponent } from '../../core/types.ts';
import { useInput } from '../input.ts';

/** Slider: a number between min and max; `steps` divides the range (the number of divisions, not a step's size). */
const props = defineProps<{ component: A2uiComponent; scope: Scope }>();
const { surface, id, label, value, errors, aria } = useInput(props);
const min = computed(() => (typeof props.component.min === 'number' ? props.component.min : 0));
const max = computed(() => (typeof props.component.max === 'number' ? props.component.max : 100));
const step = computed(() => (typeof props.component.steps === 'number' && props.component.steps > 0 ? (max.value - min.value) / props.component.steps : 'any'));
const number = computed({
    get: () => (typeof value.value === 'number' ? value.value : min.value),
    set: (next: number | string) => (value.value = Number(next))
});
</script>

<template>
    <div>
        <label :for="id" class="form-label text-sm mb-1 d-flex gap-2"
            ><span>{{ label }}</span
            ><span class="fg-2 ms-auto">{{ number }}</span></label
        >
        <input :id="id" v-model.number="number" type="range" class="form-range" :min="min" :max="max" :step="step" :disabled="surface.readonly.value" v-bind="aria" />
        <div v-for="error in errors" :key="error" class="invalid-feedback d-block">{{ error }}</div>
    </div>
</template>
