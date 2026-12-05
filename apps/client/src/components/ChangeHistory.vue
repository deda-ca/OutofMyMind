<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import type { ChangeSummary } from '@jarvis/api';
import { api } from '../api/index.ts';
import { errorMessage } from '../api/errors.ts';
import { onChangeEvent } from '../alerts.ts';
import { t } from '../i18n/index.ts';
import { changeText, undoChange, undoKind, whoText, type UndoOutcome } from '../pages/system/common/change.ts';

/**
 * A record's own history (docs/undo.md, Per-record history): System → History's list for one record, newest first, with
 * Undo (or Redo) on each change and Restore on each version before the newest. Restore goes back to how the record was
 * after that change: the ledger's revert, or the app's own (`restore`, Memory's, which keeps its rules). Slots `actions`
 * (by the buttons) and `detail` (below) add to each change: a file's History shows what a version changed.
 */
const props = defineProps<{
    collection: string;
    id: number;
    /** Goes back to a version the app's way; the error, or ''. Without it, `api.change.revert`. */
    restore?: (version: number) => Promise<string>;
}>();
const emit = defineEmits<{ changed: [] }>();

const LIMIT = 50;

const changes = ref<ChangeSummary[]>([]);
const error = ref('');
const busy = ref(false);
/** A refused undo, by the change it was for. */
const refused = ref<{ id: number; outcome: UndoOutcome } | null>(null);

let asking = 0;
async function load(): Promise<void> {
    const ask = ++asking;
    try {
        const page = await api.change.list({ collection: props.collection, id: props.id, limit: LIMIT });
        if (ask !== asking) return;
        changes.value = page.changes;
        error.value = '';
    } catch (caught) {
        if (ask === asking) error.value = errorMessage(caught);
    }
}

watch(() => [props.collection, props.id], load, { immediate: true });

// The record changed (here, by Jarvis, or an undo anywhere): read again.
const stop = onChangeEvent((_change, collections) => {
    if (collections.includes(props.collection)) void load();
});
onUnmounted(stop);

async function undo(change: ChangeSummary, both = false): Promise<void> {
    busy.value = true;
    const later = both && refused.value?.id === change.id ? refused.value.outcome.later : null;
    const outcome = await undoChange((id) => api.change.undo(id), change.id, later, errorMessage);
    busy.value = false;
    refused.value = outcome.error ? { id: change.id, outcome } : null;
    if (!outcome.error) done();
}

async function restore(version: number): Promise<void> {
    busy.value = true;
    error.value = '';
    try {
        if (props.restore) error.value = await props.restore(version);
        else await api.change.revert(props.collection, props.id, version);
    } catch (caught) {
        error.value = errorMessage(caught);
    }
    busy.value = false;
    if (!error.value) done();
}

function done(): void {
    void load();
    emit('changed');
}

function when(at: string): string {
    return new Date(at).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
</script>

<template>
    <div>
        <p v-if="error" class="text-sm fg-danger">{{ error }}</p>
        <p v-if="!changes.length && !error" class="text-sm fg-2 mb-0">{{ t('system.change.historyEmpty') }}</p>
        <ol class="list-unstyled d-grid gap-2 mb-0">
            <li v-for="(change, position) in changes" :key="change.id" class="d-grid gap-1 text-sm">
                <div class="d-flex align-items-start gap-2">
                    <div class="flex-grow-1 min-w-0">
                        <div class="text-xs fg-2">
                            {{ whoText(change.by) }} · {{ when(change.at) }}
                            <RouterLink v-if="change.conversationId" :to="{ name: 'assistant-conversation', params: { id: String(change.conversationId) } }">
                                · {{ t('system.change.conversation') }}</RouterLink
                            >
                            <span v-if="position === 0" class="badge theme-secondary ms-1">{{ t('system.change.now') }}</span>
                        </div>
                        <div class="text-break">{{ changeText(change) }}</div>
                        <div v-if="change.undoneBy" class="text-xs fg-2">{{ t('system.change.undoneBy', { at: when(change.undoneBy.at), by: whoText(change.undoneBy.by) }) }}</div>
                    </div>
                    <slot name="actions" :change="change" :position="position"></slot>
                    <button v-if="change.undoable" type="button" class="btn-outline theme-secondary btn-sm text-nowrap" :disabled="busy" @click="undo(change)">
                        <i class="fa-solid me-1" :class="undoKind(change) === 'redo' ? 'fa-rotate-right' : 'fa-rotate-left'" aria-hidden="true"></i
                        >{{ undoKind(change) === 'redo' ? t('system.change.redo') : t('system.change.undo') }}
                    </button>
                    <button
                        v-if="position > 0 && change.version !== undefined"
                        type="button"
                        class="btn-outline theme-secondary btn-sm text-nowrap"
                        :disabled="busy"
                        :title="t('system.change.restoreTitle')"
                        @click="restore(change.version)"
                    >
                        <i class="fa-solid fa-clock-rotate-left me-1" aria-hidden="true"></i>{{ t('system.change.restore') }}
                    </button>
                </div>
                <div v-if="refused?.id === change.id" class="d-flex flex-wrap align-items-center gap-2">
                    <span class="text-sm fg-danger">{{ refused.outcome.error }}</span>
                    <button v-if="refused.outcome.later" type="button" class="btn-outline theme-secondary btn-sm text-nowrap" :disabled="busy" @click="undo(change, true)">
                        {{ t('system.change.undoBoth') }}
                    </button>
                </div>
                <slot name="detail" :change="change" :position="position"></slot>
            </li>
        </ol>
    </div>
</template>
