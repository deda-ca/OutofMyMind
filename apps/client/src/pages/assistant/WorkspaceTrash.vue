<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue';
import { RouterLink } from 'vue-router';
import { ApiError, type WorkspaceTrashItem } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import { onWorkspaceEvent } from '../../alerts.ts';
import { t } from '../../i18n/index.ts';
import { formatBytes } from '../system/common/maintenance.ts';
import { whoText } from '../system/common/change.ts';
import { baseName, restoreName } from './common/workspace.ts';

/**
 * Assistant → Workspace → Trash (docs/workspace.md, Trash): the files deleted that can come back, newest first, one list
 * for a deleted text file (from its history) and a file moved to the trash folder. **Restore** puts one back; when its
 * path is taken the row asks for another. **Empty trash** deletes everything for good, after asking.
 */
const emit = defineEmits<{ close: []; restored: [path: string] }>();

const items = ref<WorkspaceTrashItem[]>([]);
const loaded = ref(false);
const error = ref('');
const busy = ref(false);
/** The row asking for another path (its own is taken), with the path typed and why it asks. */
const asking = ref<{ id: number; path: string; error: string } | null>(null);

let loads = 0;
async function load(): Promise<void> {
    const load = ++loads;
    try {
        const found = await api.workspace.trash();
        if (load !== loads) return;
        items.value = found;
        error.value = '';
    } catch (caught) {
        if (load === loads) error.value = errorMessage(caught);
    } finally {
        if (load === loads) loaded.value = true;
    }
}
void load();
// A file deleted or restored meanwhile (by Jarvis, or another screen): the list again.
onUnmounted(onWorkspaceEvent(() => void load()));

function when(at: string): string {
    return new Date(at).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** Restores a file, at its path or at the one typed; a path taken asks for another. */
async function restore(item: WorkspaceTrashItem, as?: string): Promise<void> {
    busy.value = true;
    try {
        const { path } = await api.workspace.restore(item.id, as);
        asking.value = null;
        await load();
        emit('restored', path);
    } catch (caught) {
        if (caught instanceof ApiError && caught.key === 'api.workspace.pathTaken') {
            const taken = as ?? item.path;
            asking.value = { id: item.id, path: as ? as : restoreName(item.path), error: t('api.workspace.pathTaken', { name: taken }) };
        } else if (asking.value?.id === item.id) asking.value.error = errorMessage(caught);
        else error.value = errorMessage(caught);
    } finally {
        busy.value = false;
    }
}

function restoreAs(item: WorkspaceTrashItem): void {
    const path = asking.value?.path.trim();
    if (path) void restore(item, path);
}

const confirmText = computed(() => (items.value.length === 1 ? t('assistant.workspace.emptyTrashConfirmOne') : t('assistant.workspace.emptyTrashConfirm', { count: items.value.length })));

/** Empty trash: the one permanent delete, so it asks first. */
async function emptyTrash(): Promise<void> {
    if (!items.value.length || !window.confirm(confirmText.value)) return;
    busy.value = true;
    try {
        await api.workspace.emptyTrash();
        asking.value = null;
        await load();
    } catch (caught) {
        error.value = errorMessage(caught);
    } finally {
        busy.value = false;
    }
}
</script>

<template>
    <section class="d-grid gap-2" :aria-label="t('assistant.workspace.trashLabel')">
        <div class="d-flex align-items-center gap-2">
            <h2 class="h6 mb-0 flex-grow-1">{{ t('assistant.workspace.trash') }}</h2>
            <button type="button" class="btn-outline theme-danger btn-sm text-nowrap" :disabled="busy || !items.length" :title="t('assistant.workspace.emptyTrashTitle')" @click="emptyTrash">
                <i class="fa-solid fa-trash me-1" aria-hidden="true"></i>{{ t('assistant.workspace.emptyTrash') }}
            </button>
            <button type="button" class="btn-text btn-icon btn-sm" :title="t('assistant.workspace.trashClose')" :aria-label="t('assistant.workspace.trashClose')" @click="emit('close')">
                <i class="fa-solid fa-xmark" aria-hidden="true"></i>
            </button>
        </div>
        <p class="form-text mt-0 mb-0">
            {{ t('assistant.workspace.trashHint') }}
            <RouterLink :to="{ name: 'system-config', query: { focus: 'workspace' } }" :title="t('assistant.workspace.trashSettingsTitle')">{{ t('assistant.workspace.trashSettings') }}</RouterLink>
        </p>
        <p v-if="error" class="text-sm fg-danger mb-0" role="alert">{{ error }}</p>
        <p v-if="!loaded" class="text-sm fg-2 mb-0">{{ t('assistant.workspace.trashLoading') }}</p>
        <p v-else-if="!items.length && !error" class="text-sm fg-2 mb-0">{{ t('assistant.workspace.trashEmpty') }}</p>
        <ol class="list-unstyled d-grid gap-2 mb-0">
            <li v-for="item in items" :key="item.id" class="d-grid gap-1 text-sm">
                <div class="d-flex align-items-start gap-2">
                    <div class="flex-grow-1 min-w-0">
                        <div class="text-break">
                            <span class="fg-3">{{ item.path.slice(0, item.path.length - baseName(item.path).length) }}</span><span class="fw-semibold">{{ baseName(item.path) }}</span>
                        </div>
                        <div class="text-xs fg-2">
                            {{ t('assistant.workspace.trashDeleted', { who: whoText(item.by), when: when(item.deletedAt), size: formatBytes(item.bytes) }) }}
                            <RouterLink v-if="item.conversationId" :to="{ name: 'assistant-conversation', params: { id: String(item.conversationId) } }">
                                · {{ t('assistant.workspace.trashConversation') }}</RouterLink
                            >
                        </div>
                    </div>
                    <button
                        v-if="asking?.id !== item.id"
                        type="button"
                        class="btn-outline theme-secondary btn-sm text-nowrap"
                        :disabled="busy"
                        :title="t('assistant.workspace.restoreTitle', { name: item.path })"
                        @click="restore(item)"
                    >
                        <i class="fa-solid fa-trash-arrow-up me-1" aria-hidden="true"></i>{{ t('assistant.workspace.restore') }}
                    </button>
                </div>
                <form v-if="asking?.id === item.id" class="d-grid gap-1" @submit.prevent="restoreAs(item)">
                    <span class="text-sm fg-danger" role="alert">{{ asking.error }}</span>
                    <div class="d-flex flex-wrap align-items-center gap-2">
                        <label :for="`restore-as-${item.id}`" class="visually-hidden">{{ t('assistant.workspace.restoreAsLabel', { name: item.path }) }}</label>
                        <input :id="`restore-as-${item.id}`" v-model="asking.path" type="text" class="form-control form-control-sm flex-grow-1 w-auto" maxlength="500" required />
                        <button type="submit" class="btn-solid theme-primary btn-sm text-nowrap" :disabled="busy || !asking.path.trim()">{{ t('assistant.workspace.restoreAs') }}</button>
                        <button type="button" class="btn-outline theme-secondary btn-sm" :disabled="busy" @click="asking = null">{{ t('assistant.workspace.restoreCancel') }}</button>
                    </div>
                </form>
            </li>
        </ol>
    </section>
</template>
