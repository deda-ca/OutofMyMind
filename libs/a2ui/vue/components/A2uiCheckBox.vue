<script setup lang="ts">
import { computed } from 'vue';

import type { Scope } from '../../core/data.ts';
import type { A2uiComponent } from '../../core/types.ts';
import { useInput } from '../input.ts';

/** CheckBox: a box and its label, true or false. */
const props = defineProps<{ component: A2uiComponent; scope: Scope }>();
const { surface, id, label, value, errors, aria } = useInput(props);
const checked = computed({ get: () => value.value === true, set: (next: boolean) => (value.value = next) });
</script>

<template>
    <div>
        <label class="d-flex align-items-center gap-2" :for="id">
            <input :id="id" v-model="checked" type="checkbox" class="check" :disabled="surface.readonly.value" :aria-invalid="errors.length > 0" v-bind="aria" />{{ label }}
        </label>
        <div v-for="error in errors" :key="error" class="invalid-feedback d-block">{{ error }}</div>
    </div>
</template>
