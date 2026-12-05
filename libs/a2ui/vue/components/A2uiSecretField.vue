<script setup lang="ts">
import { computed, ref } from 'vue';

import type { Scope } from '../../core/data.ts';
import type { A2uiComponent } from '../../core/types.ts';
import { ariaOf, domId, useSurface } from '../context.ts';

/**
 * SecretField: a password typed into the surface's own secrets, under its slot; never the data model, so no binding,
 * check, action's context or description can reach it (docs/a2ui.md, Secrets). Its link (written by the host's code)
 * opens in a new tab.
 */
const props = defineProps<{ component: A2uiComponent; scope: Scope }>();
const surface = useSurface();
const id = computed(() => domId(surface, props.component, props.scope));
const slot = computed(() => String(props.component.slot));
const shown = ref(false);
const link = computed(() => {
    const value = props.component.link as { label?: unknown; url?: unknown } | undefined;
    return value && typeof value.url === 'string' && value.url.startsWith('https://') ? { label: String(value.label ?? value.url), url: value.url } : null;
});
const secret = computed({
    get: () => surface.secrets[slot.value] ?? '',
    set: (next: string) => (surface.secrets[slot.value] = next)
});
</script>

<template>
    <div>
        <label :for="id" class="form-label text-sm mb-1"><i class="fa-solid fa-key me-1" aria-hidden="true"></i>{{ component.label }}</label>
        <div class="input-group input-group-sm">
            <input
                :id="id"
                v-model="secret"
                :type="shown ? 'text' : 'password'"
                class="form-control form-control-sm"
                autocomplete="new-password"
                spellcheck="false"
                :readonly="surface.readonly.value"
                v-bind="ariaOf(surface, component, scope)"
            />
            <button type="button" class="btn-outline theme-secondary btn-sm" :aria-pressed="shown" :disabled="surface.readonly.value" @click="shown = !shown">
                <i class="fa-solid" :class="shown ? 'fa-eye-slash' : 'fa-eye'" aria-hidden="true"></i>
                <span class="visually-hidden">{{ surface.t.value(shown ? 'secret.hide' : 'secret.show') }}</span>
            </button>
        </div>
        <div class="text-xs fg-2 mt-1">
            <span v-if="component.hint">{{ component.hint }} </span>
            <a v-if="link" :href="link.url" target="_blank" rel="noopener noreferrer">{{ link.label }}</a>
        </div>
        <div class="text-xs fg-2"><i class="fa-solid fa-shield-halved me-1" aria-hidden="true"></i>{{ surface.t.value('secret.note') }}</div>
    </div>
</template>
