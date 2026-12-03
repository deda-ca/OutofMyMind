<script setup lang="ts">
import type { ToolCallView } from '@jarvis/api';
import { t } from '../../i18n/index.ts';

/**
 * A call that asks the owner first (docs/tools.md, Asking before acting): what Jarvis wants to do, with Allow and Deny.
 * The reply waits for the answer. `answered`: the answer was sent; the buttons are off until the reply moves on.
 */
defineProps<{ call: ToolCallView; answered: boolean }>();
const emit = defineEmits<{ answer: [allow: boolean] }>();
</script>

<template>
    <div class="alert theme-warning text-sm d-grid gap-2 mb-2" role="alertdialog" :aria-label="t('assistant.tool.approvalTitle')">
        <div class="d-flex align-items-center gap-2">
            <i class="fa-solid fa-hand" aria-hidden="true"></i>
            <span class="fw-semibold">{{ t('assistant.tool.approvalTitle') }}</span>
            <span class="fg-2 text-xs ms-auto">{{ call.providerIcon }} {{ call.providerName }}</span>
        </div>
        <div class="text-break">{{ call.approval?.summary }}</div>
        <div class="d-flex gap-2">
            <button type="button" class="btn-solid theme-primary btn-sm" :disabled="answered" @click="emit('answer', true)">
                <i class="fa-solid fa-check me-1" aria-hidden="true"></i>{{ t('assistant.tool.allow') }}
            </button>
            <button type="button" class="btn-outline theme-secondary btn-sm" :disabled="answered" @click="emit('answer', false)">
                <i class="fa-solid fa-xmark me-1" aria-hidden="true"></i>{{ t('assistant.tool.deny') }}
            </button>
        </div>
    </div>
</template>
