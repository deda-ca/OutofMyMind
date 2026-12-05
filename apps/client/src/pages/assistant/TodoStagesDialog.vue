<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue';
import type { TodoStagesView } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import { t } from '../../i18n/index.ts';

/**
 * The stages' editor, on the Now board's ⚙ (docs/todos.md, Stages): each stage's name, icon and limit, in the board's
 * order; added, moved and removed. A stage's id is kept as it is (a to-do holds it), so a rename touches nothing.
 * Removing one that holds to-dos asks first, then puts them back in their lists, with the stages, in one change.
 */
const emit = defineEmits<{ changed: [] }>();

interface DraftStage {
    id?: string;
    name: string;
    icon: string;
    limit: string;
    /** How many open to-dos it holds (0 for a new one). */
    count: number;
}

const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const draft = ref<DraftStage[] | null>(null);
const baseline = ref('');
const newStage = ref('');
const error = ref('');
const busy = ref(false);
const before = ref<TodoStagesView['stages']>([]);

const changed = computed(() => draft.value !== null && JSON.stringify(draft.value) !== baseline.value);
const canSave = computed(() => changed.value && !busy.value && draft.value!.every((stage) => stage.name.trim() !== '' && limitOf(stage.limit) !== undefined));

/** A limit as typed: a whole number from 1 to 99, or none (null). `undefined`: not one. */
function limitOf(text: string): number | null | undefined {
    if (!text.trim()) return null;
    const value = Number(text);
    return Number.isInteger(value) && value >= 1 && value <= 99 ? value : undefined;
}

async function open(): Promise<void> {
    error.value = '';
    newStage.value = '';
    draft.value = null;
    dialog.value?.showModal();
    try {
        before.value = (await api.todo.stages()).stages;
        draft.value = before.value.map((stage) => ({ id: stage.id, name: stage.name, icon: stage.icon, limit: stage.limit ? String(stage.limit) : '', count: stage.count }));
        baseline.value = JSON.stringify(draft.value);
    } catch (caught) {
        error.value = errorMessage(caught);
    }
}

defineExpose({ open });

function close(): void {
    dialog.value?.close();
}

function add(): void {
    const name = newStage.value.trim();
    if (!name || !draft.value || draft.value.length >= 12) return;
    draft.value.push({ name, icon: '', limit: '', count: 0 });
    newStage.value = '';
}

function move(at: number, by: number): void {
    const stages = draft.value!;
    const [stage] = stages.splice(at, 1);
    stages.splice(at + by, 0, stage!);
}

function save(): void {
    if (!canSave.value || !draft.value) return;
    const kept = new Set(draft.value.flatMap((stage) => (stage.id ? [stage.id] : [])));
    const gone = before.value.filter((stage) => !kept.has(stage.id) && stage.count > 0);
    if (gone.length && !window.confirm(t('assistant.todoStages.removeConfirm', { names: gone.map((stage) => `${stage.name} (${stage.count})`).join(', ') }))) return;
    const stages = draft.value.map((stage) => ({
        ...(stage.id ? { id: stage.id } : {}),
        name: stage.name.trim(),
        icon: stage.icon.trim(),
        limit: limitOf(stage.limit) ?? null
    }));
    busy.value = true;
    error.value = '';
    void api.todo
        .setStages({ stages, confirm: gone.length > 0 })
        .then(() => {
            emit('changed');
            close();
        })
        .catch((caught: unknown) => (error.value = errorMessage(caught)))
        .finally(() => (busy.value = false));
}
</script>

<template>
    <dialog ref="dialog" class="dialog dialog-scrollable todo-stages-dialog" aria-labelledby="todo-stages-title" @cancel.prevent="close">
        <div class="dialog-header">
            <h2 id="todo-stages-title" class="dialog-title h5">{{ t('assistant.todoStages.title') }}</h2>
            <button type="button" class="btn-close" :aria-label="t('assistant.todoStages.close')" @click="close"></button>
        </div>

        <form class="dialog-body d-grid gap-3" @submit.prevent="save">
            <p class="text-sm fg-2 mb-0">{{ t('assistant.todoStages.intro') }}</p>
            <p v-if="!draft && !error" class="fg-2 mb-0">{{ t('assistant.todo.loading') }}</p>
            <template v-if="draft">
                <p v-if="!draft.length" class="text-sm fg-2 mb-0">{{ t('assistant.todoStages.none') }}</p>
                <ul class="list-unstyled d-grid gap-2 mb-0">
                    <li v-for="(stage, at) in draft" :key="stage.id ?? `new-${at}`" class="d-flex align-items-center gap-1">
                        <input
                            v-model="stage.icon"
                            class="form-control form-control-sm text-center icon-field"
                            maxlength="16"
                            placeholder="🔧"
                            :aria-label="t('assistant.todoStages.icon', { name: stage.name })"
                        />
                        <input v-model="stage.name" class="form-control form-control-sm" maxlength="40" required :aria-label="t('assistant.todoStages.name')" />
                        <input
                            v-model="stage.limit"
                            class="form-control form-control-sm limit-field"
                            inputmode="numeric"
                            maxlength="2"
                            :placeholder="t('assistant.todoStages.limitPlaceholder')"
                            :title="t('assistant.todoStages.limitTitle')"
                            :aria-label="t('assistant.todoStages.limit', { name: stage.name })"
                            :class="{ 'is-invalid': limitOf(stage.limit) === undefined }"
                        />
                        <span class="text-xs fg-2 count-field" :title="t('assistant.todoStages.countTitle')">{{ stage.count }}</span>
                        <button
                            type="button"
                            class="btn-text btn-icon btn-sm"
                            :disabled="at === 0"
                            :title="t('assistant.todoStages.moveUp', { name: stage.name })"
                            :aria-label="t('assistant.todoStages.moveUp', { name: stage.name })"
                            @click="move(at, -1)"
                        >
                            <i class="fa-solid fa-arrow-up" aria-hidden="true"></i>
                        </button>
                        <button
                            type="button"
                            class="btn-text btn-icon btn-sm"
                            :disabled="at === draft.length - 1"
                            :title="t('assistant.todoStages.moveDown', { name: stage.name })"
                            :aria-label="t('assistant.todoStages.moveDown', { name: stage.name })"
                            @click="move(at, 1)"
                        >
                            <i class="fa-solid fa-arrow-down" aria-hidden="true"></i>
                        </button>
                        <button
                            type="button"
                            class="btn-text btn-icon btn-sm"
                            :title="t('assistant.todoStages.remove', { name: stage.name })"
                            :aria-label="t('assistant.todoStages.remove', { name: stage.name })"
                            @click="draft.splice(at, 1)"
                        >
                            <i class="fa-solid fa-trash" aria-hidden="true"></i>
                        </button>
                    </li>
                </ul>
                <input
                    v-model="newStage"
                    class="form-control form-control-sm"
                    maxlength="40"
                    :disabled="draft.length >= 12"
                    :placeholder="t('assistant.todoStages.add')"
                    :aria-label="t('assistant.todoStages.addLabel')"
                    @keydown.enter.prevent="add"
                    @blur="add"
                />
                <div class="form-text text-xs">{{ t('assistant.todoStages.hint') }}</div>
            </template>
        </form>

        <div class="dialog-footer flex-wrap">
            <span class="me-auto text-sm fg-danger" role="status">{{ error }}</span>
            <button type="button" class="btn-outline theme-secondary" @click="close">{{ t('assistant.todoStages.cancel') }}</button>
            <button type="button" class="btn-solid theme-primary" :disabled="!canSave" @click="save">
                <i class="fa-solid fa-floppy-disk me-1" aria-hidden="true"></i>{{ t('assistant.todoStages.save') }}
            </button>
        </div>
    </dialog>
</template>

<style scoped>
.icon-field {
    width: 3.25rem;
    flex-shrink: 0;
}

.limit-field {
    width: 4.5rem;
    flex-shrink: 0;
}

.count-field {
    width: 1.5rem;
    text-align: end;
    flex-shrink: 0;
}

/* At the top of the screen, as the other dialogs. */
.todo-stages-dialog[open] {
    margin-top: var(--bs-dialog-margin);
    margin-bottom: auto;
}
</style>
