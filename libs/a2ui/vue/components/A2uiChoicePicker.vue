<script setup lang="ts">
import { computed, ref } from 'vue';

import type { Scope } from '../../core/data.ts';
import type { A2uiComponent } from '../../core/types.ts';
import { textOf } from '../context.ts';
import { useInput } from '../input.ts';

/**
 * ChoicePicker: options as check boxes (radio buttons for one choice) or chips, its value always a list of the chosen
 * options' values; `filterable` adds a box to narrow a long list.
 */
const props = defineProps<{ component: A2uiComponent; scope: Scope }>();
const { surface, id, label, value, errors, required, aria } = useInput(props);
const filter = ref('');
const multiple = computed(() => props.component.variant === 'multipleSelection');
const chips = computed(() => props.component.displayStyle === 'chips');
const options = computed(() => ((props.component.options ?? []) as { label: unknown; value: string }[]).map((option) => ({ label: textOf(surface, option.label, props.scope), value: option.value })));
const shown = computed(() => {
    const wanted = filter.value.trim().toLowerCase();
    return wanted ? options.value.filter((option) => option.label.toLowerCase().includes(wanted)) : options.value;
});
const chosen = computed<string[]>(() => (Array.isArray(value.value) ? (value.value as unknown[]).filter((item): item is string => typeof item === 'string') : []));

function toggle(option: string): void {
    if (surface.readonly.value) return;
    const has = chosen.value.includes(option);
    if (multiple.value) value.value = has ? chosen.value.filter((item) => item !== option) : [...chosen.value, option];
    else value.value = has ? [] : [option];
}
</script>

<template>
    <fieldset :aria-invalid="errors.length > 0" v-bind="aria">
        <legend v-if="label" class="form-label text-sm mb-1">{{ label }}<span v-if="required" class="fg-danger" :title="surface.t.value('input.required')"> *</span></legend>
        <input
            v-if="component.filterable"
            v-model="filter"
            type="search"
            class="form-control form-control-sm mb-1"
            :placeholder="surface.t.value('input.filter')"
            :aria-label="surface.t.value('input.filter')"
        />
        <div v-if="chips" class="d-flex flex-wrap gap-1">
            <button
                v-for="option in shown"
                :key="option.value"
                type="button"
                class="chip"
                :class="{ active: chosen.includes(option.value) }"
                :aria-pressed="chosen.includes(option.value)"
                :disabled="surface.readonly.value"
                @click="toggle(option.value)"
            >
                {{ option.label }}
            </button>
        </div>
        <div v-else class="d-grid gap-1">
            <label v-for="(option, index) in shown" :key="option.value" class="d-flex align-items-center gap-2" :for="`${id}-${index}`">
                <input
                    :id="`${id}-${index}`"
                    :type="multiple ? 'checkbox' : 'radio'"
                    :class="multiple ? 'check' : 'radio'"
                    :name="id"
                    :checked="chosen.includes(option.value)"
                    :disabled="surface.readonly.value"
                    @click="toggle(option.value)"
                />{{ option.label }}
            </label>
        </div>
        <div v-for="error in errors" :key="error" class="invalid-feedback d-block">{{ error }}</div>
    </fieldset>
</template>
