<script setup lang="ts">
import { computed } from 'vue';

import type { Scope } from '../../core/data.ts';
import type { A2uiComponent } from '../../core/types.ts';
import { textOf } from '../context.ts';
import { useInput } from '../input.ts';

/** DateTimeInput: a date, a time, or both, its value ISO 8601 (`2026-12-05`, `14:30`, `2026-12-05T14:30`); "" when unset. */
const props = defineProps<{ component: A2uiComponent; scope: Scope }>();
const { surface, id, label, value, errors, required, aria } = useInput(props);
const type = computed(() => (props.component.enableDate === true && props.component.enableTime === true ? 'datetime-local' : props.component.enableTime === true ? 'time' : 'date'));

/** An ISO value cut to what the browser's input takes. */
function forInput(text: string): string {
    if (!text) return '';
    if (type.value === 'date') return text.slice(0, 10);
    if (type.value === 'time') return (text.includes('T') ? text.split('T')[1]! : text).slice(0, 5);
    return text.slice(0, 16);
}

const text = computed({
    get: () => forInput(typeof value.value === 'string' ? value.value : ''),
    set: (next: string) => (value.value = next)
});
const min = computed(() => (props.component.min !== undefined ? forInput(textOf(surface, props.component.min, props.scope)) : undefined));
const max = computed(() => (props.component.max !== undefined ? forInput(textOf(surface, props.component.max, props.scope)) : undefined));
</script>

<template>
    <div>
        <label v-if="label" :for="id" class="form-label text-sm mb-1">{{ label }}<span v-if="required" class="fg-danger" :title="surface.t.value('input.required')"> *</span></label>
        <input
            :id="id"
            v-model="text"
            :type="type"
            class="form-control form-control-sm"
            :class="{ 'is-invalid': errors.length }"
            :min="min"
            :max="max"
            :readonly="surface.readonly.value"
            :aria-invalid="errors.length > 0"
            v-bind="aria"
        />
        <div v-for="error in errors" :key="error" class="invalid-feedback d-block">{{ error }}</div>
    </div>
</template>
