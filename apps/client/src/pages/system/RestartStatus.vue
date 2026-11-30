<script setup lang="ts">
import { t } from '../../i18n/index.ts';
import type { RestartStatus } from './common/restart.ts';

// The state of "Restart server" (docs/restart.md) under a page's header: waiting for the new server, done, or why not.

defineProps<{ status: RestartStatus }>();
const emit = defineEmits<{ dismiss: [] }>();
</script>

<template>
    <div
        v-if="status.kind !== 'idle'"
        class="alert d-flex align-items-start gap-2"
        :class="status.kind === 'restarting' ? 'theme-info' : status.kind === 'done' ? 'theme-success' : 'theme-danger'"
        role="status"
    >
        <span v-if="status.kind === 'restarting'" class="spinner-border spinner-sm mt-1" aria-hidden="true"></span>
        <span class="flex-grow-1 text-break">
            <template v-if="status.kind === 'restarting'">{{ t('system.restart.waiting') }}</template>
            <template v-else-if="status.kind === 'done'">{{ t('system.restart.done') }}</template>
            <template v-else>{{ status.message }}</template>
        </span>
        <button v-if="status.kind !== 'restarting'" type="button" class="btn-close" :aria-label="t('system.restart.close')" @click="emit('dismiss')"></button>
    </div>
</template>
