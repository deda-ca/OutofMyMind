<script setup lang="ts">
import type { A2uiAction } from '@jarvis/a2ui';
import type { ToolCallView } from '@jarvis/api';
import { t } from '../../i18n/index.ts';
import ToolForm from './ToolForm.vue';

/**
 * A call that asks the owner first (docs/tools.md, Asking before acting): what Jarvis wants to do, with Allow once and
 * Deny, and the Always the call offers when it offers one ("Always allow ffmpeg": docs/scripts.md, Permissions). The
 * reply waits for the answer. `answered`: the answer was sent; the buttons are off until the reply moves on.
 *
 * A call with a form (docs/a2ui.md) shows it instead: `form__ask`'s, or a tool's ask whose Save is its Allow and whose
 * Cancel its Deny. Its answer is `form`, with what was typed in its password boxes.
 */
defineProps<{ call: ToolCallView; answered: boolean }>();
const emit = defineEmits<{ answer: [allow: boolean, always: boolean]; form: [action: A2uiAction, secrets: Record<string, string>] }>();
</script>

<template>
    <div v-if="call.form" role="alertdialog" :aria-label="call.approval ? t('assistant.form.asked') : t('assistant.form.waiting')">
        <div v-if="call.approval" class="d-flex align-items-center gap-2 text-sm mb-1">
            <i class="fa-solid fa-hand" aria-hidden="true"></i>
            <span class="fw-semibold text-break">{{ call.approval.summary }}</span>
            <span class="fg-2 text-xs ms-auto">{{ call.providerIcon }} {{ call.providerName }}</span>
        </div>
        <ToolForm :form="call.form" mode="live" :busy="answered" @answer="(action, secrets) => emit('form', action, secrets)" />
    </div>
    <div v-else class="alert theme-warning text-sm d-grid gap-2 mb-2" role="alertdialog" :aria-label="t('assistant.tool.approvalTitle')">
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
