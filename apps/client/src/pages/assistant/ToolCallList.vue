<script setup lang="ts">
import type { A2uiAction } from '@jarvis/a2ui';
import type { ToolApprovalDecision, ToolCallRecord, ToolCallView } from '@jarvis/api';
import { t, type TranslationKey } from '../../i18n/index.ts';
import { shortDuration } from './common/conversation-format.ts';
import ToolForm from './ToolForm.vue';

/**
 * A reply's tool calls (docs/tools.md, The stream): a line each, in order, with the provider's icon and name, the tool, how it
 * ended and how long it took; opened, its arguments and what the model was given back. A call still running shows a
 * spinner.
 */
const props = defineProps<{
    calls: (ToolCallRecord | ToolCallView)[];
    /** A form not answered in time may be answered now, as the next message (docs/a2ui.md): not while a reply is written. */
    lateForms?: boolean;
    /** A late form's answer is being sent. */
    sending?: boolean;
}>();
const emit = defineEmits<{ late: [call: ToolCallRecord, action: A2uiAction] }>();

/**
 * How a call's form shows under it (docs/a2ui.md): none while it waits (the box asking for it does); `late` for a model's
 * form that expired, answerable as a message; otherwise as it ended, read-only.
 */
function formMode(call: ToolCallRecord | ToolCallView): 'late' | 'done' | null {
    if (!call.form || ('status' in call && call.status !== 'done')) return null;
    return call.form.outcome === 'expired' && !call.approval && props.lateForms ? 'late' : 'done';
}

/** Not ended yet: running, or waiting for the owner's answer (docs/tools.md, Asking before acting). */
function running(call: ToolCallRecord | ToolCallView): boolean {
    return 'status' in call && call.status !== 'done';
}

const DECISION_LABEL: Record<ToolApprovalDecision, TranslationKey> = {
    allowed: 'assistant.tool.decisionAllowed',
    denied: 'assistant.tool.decisionDenied',
    expired: 'assistant.tool.decisionExpired',
    unattended: 'assistant.tool.decisionUnattended',
    stopped: 'assistant.tool.decisionStopped'
};

function waiting(call: ToolCallRecord | ToolCallView): boolean {
    return 'status' in call && call.status === 'waiting';
}

/** The arguments, laid out when they are JSON. */
function prettyArgs(args: string): string {
    try {
        const value: unknown = JSON.parse(args);
        return value && typeof value === 'object' && Object.keys(value).length === 0 ? '' : JSON.stringify(value, null, 2);
    } catch {
        return args;
    }
}
</script>

<template>
    <ul class="list-unstyled d-grid gap-1 mb-2" :aria-label="t('assistant.tool.listLabel')">
        <li v-for="call in calls" :key="`${call.round}-${call.id}`">
            <details class="tool-call rounded-2 bg-1 text-sm">
                <summary class="d-flex align-items-center gap-2 px-2 py-1">
                    <span v-if="call.providerIcon" aria-hidden="true">{{ call.providerIcon }}</span>
                    <span class="fw-semibold">{{ call.providerName }}</span>
                    <span class="fg-2 font-monospace text-xs">{{ call.tool }}</span>
                    <i v-if="waiting(call)" class="fa-solid fa-hourglass-half fg-warning" role="status" :aria-label="t('assistant.tool.waiting')" :title="t('assistant.tool.waiting')"></i>
                    <span v-else-if="running(call)" class="spinner-border spinner-sm fg-2" role="status" :aria-label="t('assistant.tool.running')"></span>
                    <i v-else-if="call.isError" class="fa-solid fa-circle-xmark fg-danger" :title="t('assistant.tool.failed')" :aria-label="t('assistant.tool.failed')"></i>
                    <i v-else class="fa-solid fa-circle-check fg-success" :title="t('assistant.tool.done')" :aria-label="t('assistant.tool.done')"></i>
                    <span v-if="call.approval?.decision" class="badge text-xs" :class="call.approval.decision === 'allowed' ? 'theme-success' : 'theme-secondary'">{{
                        t(call.approval.always ? 'assistant.tool.decisionAlways' : DECISION_LABEL[call.approval.decision])
                    }}</span>
                    <span v-if="!running(call)" class="fg-2 text-xs ms-auto">{{ shortDuration(call.durationMs) }}</span>
                </summary>
                <div class="px-2 pb-2 d-grid gap-1">
                    <template v-if="call.approval">
                        <div class="text-xs fg-2">{{ t('assistant.tool.asked') }}</div>
                        <div class="text-xs text-break">{{ call.approval.summary }}</div>
                    </template>
                    <template v-if="prettyArgs(call.args)">
                        <div class="text-xs fg-2">{{ t('assistant.tool.args') }}</div>
                        <pre class="tool-text font-monospace text-xs mb-0">{{ prettyArgs(call.args) }}</pre>
                    </template>
                    <template v-if="!running(call)">
                        <div class="text-xs fg-2">{{ call.isError ? t('assistant.tool.error') : t('assistant.tool.result') }}</div>
                        <pre class="tool-text font-monospace text-xs mb-0" :class="{ 'fg-danger': call.isError }">{{ call.result }}</pre>
                    </template>
                </div>
            </details>
            <ToolForm
                v-if="call.form && formMode(call)"
                class="mt-1"
                :form="call.form"
                :mode="formMode(call)!"
                :busy="sending"
                :secret="call.approval?.secret"
                @answer="(action) => emit('late', call as ToolCallRecord, action)"
            />
        </li>
    </ul>
</template>

<style scoped>
.tool-call summary {
    cursor: pointer;
    list-style: none;
}

.tool-call summary::-webkit-details-marker {
    display: none;
}

.tool-call summary::before {
    content: '▸';
    color: var(--bs-fg-2, currentColor);
}

.tool-call[open] summary::before {
    content: '▾';
}

/* Long results scroll inside the call, and wrap. */
.tool-text {
    max-height: 16rem;
    overflow: auto;
    white-space: pre-wrap;
    word-break: break-word;
}
</style>
