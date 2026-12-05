<script setup lang="ts">
import { ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import type { ChangeDetail, ChangeSummary } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import { t } from '../../i18n/index.ts';
import { CHANGE_APP_SCREENS, changeText, fieldRows, timeText, undoChange, undoKind, valueText, whoText } from './common/change.ts';

/**
 * One change on System → History (docs/undo.md): when, who, what it did, its conversation, and Undo (Redo for an undo).
 * It opens to show each record before and after. A refused undo says why, with Undo both when the later change can be.
 */
const props = defineProps<{ change: ChangeSummary; detail?: ChangeDetail | null; open?: boolean }>();
const emit = defineEmits<{ changed: [] }>();

const shown = ref(props.open ?? false);
const detail = ref<ChangeDetail | null>(props.detail ?? null);
const busy = ref(false);
const error = ref('');
const later = ref<ChangeSummary | null>(null);

watch(
    () => props.detail,
    (value) => (detail.value = value ?? null)
);
// The list was read again (an undo, here or anywhere): what is open is read again too.
watch(
    () => props.change,
    () => {
        if (shown.value && !props.detail) void read();
    }
);

async function read(): Promise<void> {
    try {
        detail.value = await api.change.get(props.change.id);
    } catch (caught) {
        error.value = errorMessage(caught);
    }
}

function toggle(): void {
    shown.value = !shown.value;
    if (shown.value && !detail.value) void read();
}

async function undo(both = false): Promise<void> {
    busy.value = true;
    const outcome = await undoChange((id) => api.change.undo(id), props.change.id, both ? later.value : null, errorMessage);
    busy.value = false;
    error.value = outcome.error;
    later.value = outcome.later;
    if (!outcome.error) emit('changed');
}

const WHO_THEME = { owner: 'theme-primary', jarvis: 'theme-info', system: 'theme-secondary' } as const;
</script>

<template>
    <li class="list-group-item d-grid gap-1">
        <div class="d-flex flex-wrap align-items-center gap-2">
            <span class="text-sm fg-2 font-monospace" :title="change.at">{{ timeText(change.at) }}</span>
            <span class="badge" :class="WHO_THEME[change.by]">{{ whoText(change.by) }}</span>
            <button
                type="button"
                class="btn-text btn-sm text-start flex-grow-1 min-w-0 text-break"
                :aria-expanded="shown"
                :title="shown ? t('system.change.hide') : t('system.change.open')"
                @click="toggle"
            >
                <i class="fa-solid fa-fw me-1" :class="shown ? 'fa-chevron-down' : 'fa-chevron-right'" aria-hidden="true"></i>{{ changeText(change) }}
            </button>
            <RouterLink v-if="change.conversationId" :to="{ name: 'assistant-conversation', params: { id: String(change.conversationId) } }" class="text-sm text-nowrap">
                <i class="fa-solid fa-comments me-1" aria-hidden="true"></i>{{ t('system.change.conversation') }}
            </RouterLink>
            <button v-if="change.undoable" type="button" class="btn-outline theme-secondary btn-sm text-nowrap" :disabled="busy" @click="undo()">
                <i class="fa-solid me-1" :class="undoKind(change) === 'redo' ? 'fa-rotate-right' : 'fa-rotate-left'" aria-hidden="true"></i
                >{{ undoKind(change) === 'redo' ? t('system.change.redo') : t('system.change.undo') }}
            </button>
        </div>
        <div v-if="change.undoneBy" class="text-xs fg-2">{{ t('system.change.undoneBy', { at: timeText(change.undoneBy.at), by: whoText(change.undoneBy.by) }) }}</div>
        <div v-if="error" class="d-flex flex-wrap align-items-center gap-2">
            <span class="text-sm fg-danger">{{ error }}</span>
            <span v-if="later" class="text-xs fg-2">{{ t('system.change.later', { line: changeText(later) }) }}</span>
            <button v-if="later" type="button" class="btn-outline theme-secondary btn-sm text-nowrap" :disabled="busy" @click="undo(true)">{{ t('system.change.undoBoth') }}</button>
        </div>

        <div v-if="shown" class="d-grid gap-2 mt-1">
            <p v-if="change.purge" class="text-sm fg-2 mb-0">{{ t('system.change.purge') }}</p>
            <p v-else-if="!detail" class="text-sm fg-2 mb-0">{{ t('system.change.loading') }}</p>
            <template v-else>
                <div v-for="item in detail.items" :key="`${item.collection}/${item.id}`" class="change-record">
                    <div class="d-flex flex-wrap align-items-center gap-2 text-sm">
                        <span class="fw-semibold text-break">{{ changeText({ line: { verb: item.verb, noun: item.noun, title: item.title, fields: [], more: [] }, records: 1 }) }}</span>
                        <RouterLink
                            v-if="item.app"
                            :to="{ name: CHANGE_APP_SCREENS[item.app].route, query: item.app === 'workspace' && !item.verb.startsWith('delete') ? { path: item.title } : {} }"
                            class="text-xs"
                            >{{ t('system.change.record') }}</RouterLink
                        >
                    </div>
                    <table class="table table-sm text-sm mb-0">
                        <thead>
                            <tr>
                                <th scope="col">{{ t('system.change.field') }}</th>
                                <th scope="col">{{ t('system.change.before') }}</th>
                                <th scope="col">{{ t('system.change.after') }}</th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr v-for="row in fieldRows(item)" :key="row.field">
                                <td class="font-monospace">{{ row.field }}</td>
                                <td class="text-break">
                                    <span class="value-before">{{ valueText(row.before) }}</span>
                                </td>
                                <td class="text-break">{{ valueText(row.after) }}</td>
                            </tr>
                        </tbody>
                    </table>
                </div>
                <p v-if="detail.truncated" class="text-xs fg-2 mb-0">{{ t('system.change.truncated', { count: detail.items.length }) }}</p>
            </template>
            <RouterLink :to="{ name: 'system-database', query: { view: 'changes', change: String(change.id) } }" class="text-xs" :title="t('system.change.rawTitle')">{{
                t('system.change.raw')
            }}</RouterLink>
        </div>
    </li>
</template>

<style scoped>
.change-record {
    padding-left: 1.5rem;
}

.value-before {
    color: var(--bs-fg-2);
}
</style>
