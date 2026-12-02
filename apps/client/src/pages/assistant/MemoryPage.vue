<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue';
import type { Agent, Id, Memory } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import PageHeader from '../../components/PageHeader.vue';
import { ICONS } from '../../icons.ts';
import { onScreenEvent } from '../../alerts.ts';
import { t } from '../../i18n/index.ts';
import { useScreen } from '../../screen.ts';
import MemoryDialog from './MemoryDialog.vue';
import { KIND_ICON, KIND_LABEL, MEMORY_KINDS, budgetPercent, createMemoryStore, expired, groupMemories, memoryScreen, todayDay, versionTime, type MemoryGroup } from './common/memory.ts';
import type { MemoryKind } from '@jarvis/shared';

/**
 * AI → Memory (docs/memory.md, Client): the memories grouped by topic, with how full the prompt's block is, the rules that
 * don't fit in red, and the deleted ones kept below with Restore. A click selects a row, and the memory open in the dialog is
 * the one being talked about: the bubble sends it with a message (docs/bubble.md), and Jarvis's changes reload the list.
 */
const store = createMemoryStore(api.memory);
const state = store.state;
const dialog = useTemplateRef<InstanceType<typeof MemoryDialog>>('dialog');
const agents = ref<Agent[]>([]);
const kind = ref<MemoryKind | ''>('');
const search = ref('');
const today = computed(() => todayDay());

const groups = computed<MemoryGroup[]>(() => groupMemories(state.memories, { kind: kind.value, search: search.value }));

// ------------------------------------------------------------------ selecting, for the bubble (docs/bubble.md, Selecting)

/** The memory selected: what "this memory" means when talking to Jarvis. A click selects, again (or Esc) clears; Edit opens it. */
const selectedId = ref<Id | null>(null);
const selected = computed(() => state.memories.find((memory) => memory._id === selectedId.value) ?? null);

function select(memory: Memory): void {
    selectedId.value = selectedId.value === memory._id ? null : memory._id;
}

/** Esc clears the selection, unless a dialog or a box has the key. */
function onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || selectedId.value === null) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('dialog, input, textarea, select, [contenteditable]')) return;
    selectedId.value = null;
}

// What Jarvis sees: the memories, the selected one, and the dialog's form when it is open (a draft not yet saved too).
useScreen(() => (state.loading && state.memories.length === 0 ? null : memoryScreen(state.memories, selected.value, dialog.value?.editor ?? null)));

let stopEvents: (() => void) | null = null;

onBeforeUnmount(() => {
    stopEvents?.();
    window.removeEventListener('keydown', onKeydown);
});

onMounted(async () => {
    window.addEventListener('keydown', onKeydown);
    // A memory saved, changed or deleted anywhere (by Jarvis) is read again.
    stopEvents = onScreenEvent('memory', () => void store.load());
    await store.load();
    try {
        agents.value = (await api.agent.list()).agents;
    } catch (error) {
        state.error = errorMessage(error);
    }
});

/** Edit opens the memory, which is selected too (talking while it is open is about it). */
function edit(memory: Memory | null): void {
    if (memory) selectedId.value = memory._id;
    dialog.value?.open(memory);
}

const notSent = computed(() => state.memories.filter((memory) => state.budget?.notSent.includes(memory._id)));
const leftOut = computed(() => state.budget?.leftOut.length ?? 0);
const agentName = (id: Id) => {
    const agent = agents.value.find((item) => item._id === id);
    return agent ? `${agent.icon ? `${agent.icon} ` : ''}${agent.name}` : String(id);
};

const actionError = ref('');
async function toggle(memory: Memory): Promise<void> {
    actionError.value = await store.toggle(memory._id, !memory.enabled);
}
async function restore(memory: Memory): Promise<void> {
    actionError.value = await store.restore(memory._id);
}
</script>

<template>
    <PageHeader :title="t('menu.item.memory')" :icon="ICONS.memory">
        <button type="button" class="btn-solid theme-primary btn-sm text-nowrap" @click="edit(null)"><i class="fa-solid fa-plus me-1" aria-hidden="true"></i>{{ t('assistant.memory.new') }}</button>
    </PageHeader>

    <p class="fg-2 text-sm mb-3">{{ t('assistant.memory.intro') }}</p>
    <div v-if="state.error || actionError" class="alert theme-danger" role="alert">{{ state.error || actionError }}</div>

    <div v-if="state.budget" class="mb-3">
        <div class="d-flex flex-wrap justify-content-between gap-2 text-xs fg-2 mb-1">
            <span>{{ t('assistant.memory.budget', { used: state.budget.used.toLocaleString(), limit: state.budget.limit.toLocaleString() }) }}</span>
            <span>{{ t('assistant.memory.budgetFacts', { facts: state.budget.facts === 'inject' ? t('assistant.memory.factsInject') : t('assistant.memory.factsRecall') }) }}</span>
        </div>
        <div class="budget-bar" role="img" :aria-label="t('assistant.memory.budget', { used: state.budget.used.toLocaleString(), limit: state.budget.limit.toLocaleString() })">
            <div class="budget-fill" :class="{ 'is-full': notSent.length > 0 }" :style="{ width: `${budgetPercent(state.budget)}%` }"></div>
        </div>
        <div v-if="notSent.length" class="alert theme-danger text-sm mt-2 mb-0" role="alert">
            {{ t('assistant.memory.notSent', { texts: notSent.map((memory) => `“${memory.text}”`).join(' ') }) }}
        </div>
        <div v-else-if="leftOut" class="text-xs fg-2 mt-1">{{ t('assistant.memory.leftOut', { count: leftOut }) }}</div>
    </div>

    <div class="d-flex flex-wrap gap-2 mb-3">
        <input v-model="search" type="search" class="form-control form-control-sm search" :placeholder="t('assistant.memory.search')" :aria-label="t('assistant.memory.search')" />
        <select v-model="kind" class="form-control form-control-sm kind-filter" :aria-label="t('assistant.memory.kind')">
            <option value="">{{ t('assistant.memory.allKinds') }}</option>
            <option v-for="item in MEMORY_KINDS" :key="item" :value="item">{{ t(KIND_LABEL[item]) }}</option>
        </select>
    </div>

    <p v-if="state.loading && state.memories.length === 0" class="fg-2">{{ t('assistant.memory.loading') }}</p>
    <p v-else-if="state.memories.length === 0" class="fg-2">{{ t('assistant.memory.empty') }}</p>
    <p v-else-if="groups.length === 0" class="fg-2">{{ t('assistant.memory.noMatch') }}</p>

    <section v-for="group in groups" :key="group.topic" class="mb-3">
        <h2 class="topic-heading h5 fw-bold mb-2">{{ group.topic || t('assistant.memory.noTopic') }}</h2>
        <ul class="list-group" :aria-label="group.topic || t('assistant.memory.noTopic')">
            <li
                v-for="memory in group.memories"
                :key="memory._id"
                class="list-group-item d-flex align-items-start gap-3 memory-row"
                :class="{ 'is-selected': memory._id === selectedId, 'is-off': !memory.enabled || expired(memory, today) }"
                :aria-current="memory._id === selectedId"
                tabindex="0"
                @click="select(memory)"
                @dblclick="edit(memory)"
                @keydown.enter.self="select(memory)"
            >
                <i class="kind-icon" :class="KIND_ICON[memory.kind]" :title="t(KIND_LABEL[memory.kind])" :aria-label="t(KIND_LABEL[memory.kind])"></i>
                <div class="flex-grow-1 min-w-0 d-grid gap-1">
                    <div class="text-break">{{ memory.text }}</div>
                    <div class="d-flex flex-wrap align-items-center gap-1 text-xs fg-2">
                        <span class="badge theme-secondary">{{ t(KIND_LABEL[memory.kind]) }}</span>
                        <span v-if="memory.mode === 'always'" class="badge theme-primary"><i class="fa-solid fa-thumbtack me-1" aria-hidden="true"></i>{{ t('assistant.memory.alwaysOn') }}</span>
                        <span v-if="expired(memory, today)" class="badge theme-warning">{{ t('assistant.memory.expired') }}</span>
                        <span v-else-if="memory.until">{{ t('assistant.memory.untilOn', { day: memory.until }) }}</span>
                        <span v-if="memory.agents.length">{{ t('assistant.memory.forAgents', { names: memory.agents.map(agentName).join(', ') }) }}</span>
                        <span v-if="state.budget?.notSent.includes(memory._id)" class="badge theme-danger">{{ t('assistant.memory.notSentBadge') }}</span>
                    </div>
                </div>
                <label class="switch" :title="memory.enabled ? t('assistant.memory.switchOff') : t('assistant.memory.switchOn')" @click.stop>
                    <input
                        type="checkbox"
                        role="switch"
                        :checked="memory.enabled"
                        :aria-label="memory.enabled ? t('assistant.memory.switchOff') : t('assistant.memory.switchOn')"
                        @change="toggle(memory)"
                    />
                </label>
                <button type="button" class="btn-outline theme-secondary btn-sm" @click.stop="edit(memory)">
                    <i class="fa-solid fa-pen me-1" aria-hidden="true"></i>{{ t('assistant.memory.edit') }}
                </button>
            </li>
        </ul>
    </section>

    <details v-if="state.deleted.length" class="mt-4">
        <summary class="fg-2">{{ t('assistant.memory.deleted', { count: state.deleted.length }) }}</summary>
        <p class="text-xs fg-2 mt-2">{{ t('assistant.memory.deletedHint') }}</p>
        <ul class="list-group">
            <li v-for="memory in state.deleted" :key="memory._id" class="list-group-item d-flex align-items-start gap-3">
                <i class="kind-icon fg-2" :class="KIND_ICON[memory.kind]" aria-hidden="true"></i>
                <div class="flex-grow-1 min-w-0">
                    <div class="text-break text-decoration-line-through fg-2">{{ memory.text }}</div>
                    <div class="text-xs fg-2">{{ t('assistant.memory.deletedAt', { at: memory.deletedAt ? versionTime(memory.deletedAt) : '' }) }}</div>
                </div>
                <button type="button" class="btn-outline theme-secondary btn-sm text-nowrap" @click="restore(memory)">
                    <i class="fa-solid fa-rotate-left me-1" aria-hidden="true"></i>{{ t('assistant.memory.restore') }}
                </button>
            </li>
        </ul>
    </details>

    <MemoryDialog ref="dialog" :store="store" :agents="agents" />
</template>

<style scoped>
/* A topic header: larger, bold, full-strength text with a rule under it, so the groups stand apart. */
.topic-heading {
    color: var(--bs-fg-1);
    padding-bottom: 0.25rem;
    border-bottom: 2px solid var(--bs-primary-bg);
}

.memory-row {
    cursor: pointer;
}

.memory-row.is-off {
    opacity: 0.6;
}

/* Selected for the bubble: what "this memory" means when talking to Jarvis. */
.is-selected {
    background: var(--bs-bg-3);
    outline: 2px solid var(--bs-primary-bg);
    outline-offset: -2px;
}

.kind-icon {
    width: 1.5rem;
    margin-top: 0.2rem;
    text-align: center;
}

.search {
    max-width: 18rem;
}

.kind-filter {
    max-width: 12rem;
}

/* How much of the prompt's budget the memories take. */
.budget-bar {
    height: 0.5rem;
    border-radius: 0.25rem;
    background: var(--bs-bg-3);
    overflow: hidden;
}

.budget-fill {
    height: 100%;
    background: var(--bs-primary-bg);
}

.budget-fill.is-full {
    background: var(--bs-danger-bg);
}
</style>
