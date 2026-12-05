<script setup lang="ts">
import { computed } from 'vue';

import type { Scope } from '../../core/data.ts';
import { formatValue, type ValueFormat } from '../../core/format.ts';
import type { A2uiComponent } from '../../core/types.ts';
import { ariaOf, textOf, useSurface, valueOf } from '../context.ts';

/** Stat: one figure, large, with its label, unit and caption ("Today 1,021 kcal"). */
const props = defineProps<{ component: A2uiComponent; scope: Scope }>();
const surface = useSurface();
const label = computed(() => textOf(surface, props.component.label, props.scope));
const value = computed(() => {
    const raw = valueOf(surface, props.component.value, props.scope);
    const format = (props.component.format as ValueFormat | undefined) ?? (typeof raw === 'number' ? 'number' : 'text');
    return formatValue(raw, format, { locale: surface.locale.value, timeZone: surface.timeZone.value }) || surface.t.value('stat.none');
});
const unit = computed(() => (props.component.unit !== undefined ? textOf(surface, props.component.unit, props.scope) : ''));
const caption = computed(() => (props.component.caption !== undefined ? textOf(surface, props.component.caption, props.scope) : ''));
</script>

<template>
    <div class="lh-sm" v-bind="ariaOf(surface, component, scope)">
        <div class="text-sm fg-2">{{ label }}</div>
        <div>
            <span class="text-2xl fw-semibold">{{ value }}</span><span v-if="unit" class="fg-2 ms-1">{{ unit }}</span>
        </div>
        <div v-if="caption" class="text-xs fg-2">{{ caption }}</div>
    </div>
</template>
