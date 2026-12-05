<script setup lang="ts">
import { computed } from 'vue';

import { failedChecks } from '../../core/checks.ts';
import type { Scope } from '../../core/data.ts';
import type { A2uiComponent } from '../../core/types.ts';
import { ariaOf, evalContext, textOf, useSurface, valueOf } from '../context.ts';
import { iconClass } from '../icons.ts';
import A2uiNode from './A2uiNode.vue';

/** Button: its child (a Text, or an Icon) in a button of its variant; disabled while its checks fail. A click runs its action. */
const props = defineProps<{ component: A2uiComponent; scope: Scope }>();
const surface = useSurface();

const VARIANT: Record<string, string> = { primary: 'btn-solid theme-primary', borderless: 'btn-text theme-primary', default: 'btn-outline theme-secondary' };
const child = computed(() => surface.byId.value.get(String(props.component.child)));
const label = computed(() => (child.value?.component === 'Text' ? textOf(surface, child.value.text, props.scope).replace(/^#+\s*/, '') : ''));
const icon = computed(() => (child.value?.component === 'Icon' ? iconClass(valueOf(surface, child.value.name, props.scope)) : ''));
const failing = computed(() => failedChecks(props.component, evalContext(surface, props.scope)));
const disabled = computed(() => surface.readonly.value || failing.value.length > 0);
const aria = computed(() => ariaOf(surface, props.component, props.scope));
</script>

<template>
    <button
        type="button"
        class="btn-sm"
        :class="[VARIANT[String(component.variant ?? 'default')] ?? VARIANT.default, { 'btn-icon': icon && !label }]"
        :disabled="disabled"
        :title="failing[0]"
        :aria-label="(aria['aria-label'] as string | undefined) ?? (icon && !label ? String(child?.name ?? component.id) : undefined)"
        @click="surface.press(component, scope, component.action)"
    >
        <span v-if="label">{{ label }}</span>
        <i v-else-if="icon" :class="icon" aria-hidden="true"></i>
        <A2uiNode v-else-if="child" :id="child.id" :scope="scope" />
    </button>
</template>
