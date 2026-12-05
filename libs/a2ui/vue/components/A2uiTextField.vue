<script setup lang="ts">
import { computed } from 'vue';

import type { Scope } from '../../core/data.ts';
import type { A2uiComponent } from '../../core/types.ts';
import { textOf } from '../context.ts';
import { useInput } from '../input.ts';

/** TextField: a line, a box of lines, a number (written to the data as a number, or null when empty), or hidden text. */
const props = defineProps<{ component: A2uiComponent; scope: Scope }>();
const { surface, id, label, value, errors, required, aria } = useInput(props);
const variant = computed(() => String(props.component.variant ?? 'shortText'));
const placeholder = computed(() => (props.component.placeholder !== undefined ? textOf(surface, props.component.placeholder, props.scope) : undefined));

const text = computed({
    get: () => (value.value === undefined || value.value === null ? '' : String(value.value)),
    set: (next: string | number) => {
        const typed = String(next ?? '');
        if (variant.value !== 'number') value.value = typed;
        else value.value = typed.trim() === '' || !Number.isFinite(Number(typed)) ? null : Number(typed);
    }
});
</script>

<template>
    <div>
        <label v-if="label" :for="id" class="form-label text-sm mb-1">{{ label }}<span v-if="required" class="fg-danger" :title="surface.t.value('input.required')"> *</span></label>
        <textarea
            v-if="variant === 'longText'"
            :id="id"
            v-model="text"
            class="form-control form-control-sm"
            :class="{ 'is-invalid': errors.length }"
            rows="3"
            :placeholder="placeholder"
            :readonly="surface.readonly.value"
            :aria-invalid="errors.length > 0"
            v-bind="aria"
        ></textarea>
        <input
            v-else
            :id="id"
            v-model="text"
            class="form-control form-control-sm"
            :class="{ 'is-invalid': errors.length }"
            :type="variant === 'number' ? 'number' : variant === 'obscured' ? 'password' : 'text'"
            :inputmode="variant === 'number' ? 'decimal' : undefined"
            :autocomplete="variant === 'obscured' ? 'new-password' : 'off'"
            :placeholder="placeholder"
            :readonly="surface.readonly.value"
            :aria-invalid="errors.length > 0"
            v-bind="aria"
        />
        <div v-for="error in errors" :key="error" class="invalid-feedback d-block">{{ error }}</div>
    </div>
</template>
