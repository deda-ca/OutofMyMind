<script setup lang="ts">
import type { ToolCallView } from '@jarvis/api';
import { t } from '../../i18n/index.ts';

/**
 * A call that asks the owner first (docs/tools.md, Asking before acting): what Jarvis wants to do, with Allow once and
 * Deny, and the Always the call offers when it offers one ("Always allow ffmpeg": docs/scripts.md, Permissions). The
 * reply waits for the answer. `answered`: the answer was sent; the buttons are off until the reply moves on.
 */
defineProps<{ call: ToolCallView; answered: boolean }>();
const emit = defineEmits<{ answer: [allow: boolean, always: boolean] }>();
</script>

<template>
    <div class="alert theme-warning text-sm d-grid gap-2 mb-2" role="alertdialog" :aria-label="t('assistant.tool.approvalTitle')">
        <div class="d-flex align-items-center gap-2">
            <i class="fa-solid fa-hand" aria-hidden="true"></i>
            <span class="fw-semibold">{{ t('assistant.tool.approvalTitle') }}</span>
            <span class="fg-2 text-xs ms-auto">{{ call.providerIcon }} {{ call.providerName }}</span>
        </div>
        <div class="text-break">{{ call.approval?.summary }}</div>
        <div class="d-flex flex-wrap gap-2">
            <button type="button" class="btn-solid theme-primary btn-sm" :disabled="answered" @click="emit('answer', true, false)">
                <i class="fa-solid fa-check me-1" aria-hidden="true"></i>{{ t(call.approval?.alwaysLabel ? 'assistant.tool.allowOnce' : 'assistant.tool.allow') }}
            </button>
            <button v-if="call.approval?.alwaysLabel" type="button" class="btn-outline theme-primary btn-sm" :disabled="answered" @click="emit('answer', true, true)">
                <i class="fa-solid fa-check-double me-1" aria-hidden="true"></i>{{ call.approval.alwaysLabel }}
            </button>
            <button type="button" class="btn-outline theme-secondary btn-sm" :disabled="answered" @click="emit('answer', false, false)">
                <i class="fa-solid fa-xmark me-1" aria-hidden="true"></i>{{ t('assistant.tool.deny') }}
            </button>
        </div>
    </div>
</template>
