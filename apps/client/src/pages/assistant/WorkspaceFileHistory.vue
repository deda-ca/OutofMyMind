<script setup lang="ts">
import { ref, watch } from 'vue';
import type { ChangeSummary, WorkspaceFileInfo } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import ChangeHistory from '../../components/ChangeHistory.vue';
import { t } from '../../i18n/index.ts';
import { formatBytes } from '../system/common/maintenance.ts';
import { lineDiff, type DiffRow } from './common/file-history.ts';

/**
 * A file's History on Assistant → Workspace (docs/ledger-db.md, The workspace's history): its versions, newest first, each
 * save you meant, each change by Jarvis and each change outside Jarvis, with Undo and Restore (`ChangeHistory`), and
 * Show: what that version changed, line by line, made when it is shown. A file whose content isn't kept lists its
 * changes, without Show or Restore.
 */
const props = defineProps<{ path: string }>();
const emit = defineEmits<{ close: [] }>();

const info = ref<WorkspaceFileInfo | null>(null);
const error = ref('');

let asking = 0;
async function load(): Promise<void> {
    const ask = ++asking;
    try {
        const found = await api.workspace.file(props.path);
        if (ask !== asking) return;
        info.value = found;
        error.value = '';
    } catch (caught) {
        if (ask !== asking) return;
        info.value = null;
        error.value = errorMessage(caught);
    }
}
watch(() => props.path, load, { immediate: true });

/** The diffs shown, by version: loading, the lines, or why there are none. */
const shown = ref(new Map<number, { rows: DiffRow[] | null; note: string }>());

async function show(change: ChangeSummary): Promise<void> {
    const version = change.version;
    const id = info.value?.id;
    if (version === undefined || id === undefined) return;
    const next = new Map(shown.value);
    if (next.delete(version)) {
        shown.value = next;
        return;
    }
    next.set(version, { rows: null, note: t('assistant.workspace.diffLoading') });
    shown.value = next;
    const set = (value: { rows: DiffRow[] | null; note: string }): void => {
        shown.value = new Map(shown.value).set(version, value);
    };
    try {
        const [before, after] = await Promise.all([version > 1 ? api.workspace.fileVersion(id, version - 1) : Promise.resolve(null), api.workspace.fileVersion(id, version)]);
        if (after.deleted) return set({ rows: null, note: t('assistant.workspace.diffDeleted') });
        if (after.text === null || (before && !before.deleted && before.text === null)) {
            // Text whose content wasn't kept (too large then), or a kept file that isn't text (a PDF, when its type is kept).
            const textual = /^text\/|json|yaml|toml|xml/.test(after.type);
            return set({ rows: null, note: textual ? t('assistant.workspace.diffNotKept') : t('assistant.workspace.diffNotText', { size: formatBytes(after.bytes) }) });
        }
        const rows = lineDiff(before && !before.deleted ? (before.text ?? '') : '', after.text);
        set({ rows, note: rows.length ? '' : t('assistant.workspace.diffEmpty') });
    } catch (caught) {
        set({ rows: null, note: errorMessage(caught) });
    }
}

/** The file changed (a restore, an undo): its record again, and the diffs shown are dropped. */
function changed(): void {
    shown.value = new Map();
    void load();
}

const MARKS: Record<'added' | 'removed' | 'same', string> = { added: '+', removed: '−', same: ' ' };
</script>

<template>
    <section class="d-grid gap-2" :aria-label="t('assistant.workspace.historyLabel', { name: path })">
        <div class="d-flex align-items-center gap-2">
            <h2 class="h6 mb-0 flex-grow-1">{{ t('assistant.workspace.history') }}</h2>
            <button type="button" class="btn-text btn-icon btn-sm" :title="t('assistant.workspace.historyClose')" :aria-label="t('assistant.workspace.historyClose')" @click="emit('close')">
                <i class="fa-solid fa-xmark" aria-hidden="true"></i>
            </button>
        </div>
        <p v-if="error" class="text-sm fg-2 mb-0">{{ error }}</p>
        <template v-else-if="info">
            <p v-if="!info.kept" class="text-sm fg-2 mb-0">{{ t('assistant.workspace.historyNotKept', { type: info.type, size: formatBytes(info.bytes) }) }}</p>
            <ChangeHistory collection="workspace.file" :id="info.id" @changed="changed">
                <template #actions="{ change }">
                    <button
                        v-if="info.kept && change.version !== undefined"
                        type="button"
                        class="btn-outline theme-secondary btn-sm text-nowrap"
                        :title="t('assistant.workspace.compareTitle')"
                        :aria-pressed="shown.has(change.version)"
                        @click="show(change)"
                    >
                        <i class="fa-solid fa-code-compare me-1" aria-hidden="true"></i>{{ t('assistant.workspace.compare') }}
                    </button>
                </template>
                <template #detail="{ change }">
                    <div v-if="change.version !== undefined && shown.get(change.version)" class="file-diff border rounded text-xs">
                        <p v-if="shown.get(change.version)!.note" class="fg-2 mb-0 p-2">{{ shown.get(change.version)!.note }}</p>
                        <table v-if="shown.get(change.version)!.rows?.length" class="font-monospace">
                            <caption class="visually-hidden">
                                {{
                                    t('assistant.workspace.diffTitle', { version: change.version })
                                }}
                            </caption>
                            <tbody>
                                <tr v-for="(row, index) in shown.get(change.version)!.rows" :key="index" :class="`diff-${row.kind}`">
                                    <template v-if="row.kind === 'fold'">
                                        <td class="diff-mark" aria-hidden="true">⋯</td>
                                        <td class="fg-3">{{ t('assistant.workspace.diffFold', { count: row.count }) }}</td>
                                    </template>
                                    <template v-else>
                                        <td class="diff-mark" aria-hidden="true">{{ MARKS[row.kind] }}</td>
                                        <td class="diff-text">{{ row.text }}</td>
                                    </template>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </template>
            </ChangeHistory>
        </template>
    </section>
</template>

<style scoped>
.file-diff {
    max-height: 24rem;
    overflow: auto;
}

.file-diff table {
    width: 100%;
    border-collapse: collapse;
}

.diff-mark {
    width: 1.5em;
    padding-inline: 0.4em;
    text-align: center;
    user-select: none;
    vertical-align: top;
}

.diff-text {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    padding-inline-end: 0.5em;
}

.diff-added {
    background: var(--bs-success-bg-subtle);
}

.diff-removed {
    background: var(--bs-danger-bg-subtle);
}
</style>
