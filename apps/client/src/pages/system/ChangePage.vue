<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { CHANGE_APPS, type ChangeApp, type ChangeBy, type ChangeDetail, type ChangeSummary } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import { onChangeEvent } from '../../alerts.ts';
import { t } from '../../i18n/index.ts';
import PageHeader from '../../components/PageHeader.vue';
import { ICONS } from '../../icons.ts';
import ChangeEntry from './ChangeEntry.vue';
import { CHANGE_APP_SCREENS, changeDays, dayRange, dayText } from './common/change.ts';

/**
 * System → History (docs/undo.md): every change by you or Jarvis, newest first, grouped by day, in words. A change opens
 * to show each record before and after; Undo takes it back whole, and an undo's Redo puts it back. The server's own
 * changes are hidden until asked for, and never offered for undo. `?change=<id>` opens one change (from the Undo toast,
 * or System → Database).
 */
const route = useRoute();

const PAGE = 50;
const WHO: ChangeBy[] = ['owner', 'jarvis', 'system'];

const who = reactive<Record<ChangeBy, boolean>>({ owner: true, jarvis: true, system: false });
const app = ref<ChangeApp | ''>('');
const day = ref('');

const changes = ref<ChangeSummary[]>([]);
const next = ref<number | null>(null);
const loading = ref(false);
const error = ref('');
/** The change asked for by `?change=`. */
const asked = ref<ChangeDetail | null>(null);

const days = computed(() => changeDays(changes.value));
const apps = computed(() => [...CHANGE_APPS].sort((a, b) => t(CHANGE_APP_SCREENS[a].label).localeCompare(t(CHANGE_APP_SCREENS[b].label))));

/** Reads the first page again (or the next one, with `more`). An answer to an older question is dropped. */
let asking = 0;
async function load(more = false): Promise<void> {
    const ask = ++asking;
    loading.value = true;
    try {
        const range = day.value ? dayRange(day.value) : null;
        const page = await api.change.list({
            by: WHO.filter((name) => who[name]),
            ...(app.value ? { app: app.value } : {}),
            ...(range ?? {}),
            ...(more && next.value !== null ? { before: next.value } : {}),
            limit: PAGE
        });
        if (ask !== asking) return;
        changes.value = more ? [...changes.value, ...page.changes] : page.changes;
        next.value = page.next;
        error.value = '';
    } catch (caught) {
        if (ask === asking) error.value = errorMessage(caught);
    } finally {
        if (ask === asking) loading.value = false;
    }
}

async function loadAsked(): Promise<void> {
    const id = Number(route.query.change);
    if (!Number.isInteger(id) || id <= 0) {
        asked.value = null;
        return;
    }
    try {
        asked.value = await api.change.get(id);
    } catch (caught) {
        asked.value = null;
        error.value = errorMessage(caught);
    }
}

/** Everything again: after an undo here, or a change anywhere. */
function refresh(): void {
    void load();
    if (asked.value) void loadAsked();
}

// A filter changed: the first page again. Who keeps at least one ticked (the last can't be unticked).
watch([() => ({ ...who }), app, day], () => void load());
watch(() => route.query.change, loadAsked);

// A change anywhere (by you on another screen, by Jarvis, an undo by voice): the list is read again, a little later
// so a burst is one read.
let soon: ReturnType<typeof setTimeout> | null = null;
const stop = onChangeEvent(() => {
    if (soon) clearTimeout(soon);
    soon = setTimeout(refresh, 300);
});
onUnmounted(() => {
    stop();
    if (soon) clearTimeout(soon);
});

onMounted(() => {
    void load();
    void loadAsked();
});
</script>

<template>
    <PageHeader :title="t('menu.item.change')" :icon="ICONS.change">
        <button type="button" class="btn-text btn-icon btn-sm" :title="t('system.change.refresh')" :aria-label="t('system.change.refresh')" @click="refresh">
            <i class="fa-solid fa-rotate" aria-hidden="true"></i>
        </button>
    </PageHeader>

    <p class="fg-2 text-sm mb-3">{{ t('system.change.lead') }}</p>

    <div class="d-flex flex-wrap align-items-end gap-3 mb-3">
        <fieldset>
            <legend class="form-label text-sm mb-1">{{ t('system.change.who') }}</legend>
            <div class="d-flex flex-wrap gap-3">
                <label v-for="name in WHO" :key="name" class="d-flex align-items-center gap-2">
                    <input v-model="who[name]" type="checkbox" class="check" :disabled="who[name] && WHO.filter((other) => who[other]).length === 1" />{{ t(`undo.by.${name}`) }}
                </label>
            </div>
        </fieldset>
        <div>
            <label class="form-label text-sm mb-1" for="change-app">{{ t('system.change.app') }}</label>
            <select id="change-app" v-model="app" class="form-control form-control-sm">
                <option value="">{{ t('system.change.allApps') }}</option>
                <option v-for="name in apps" :key="name" :value="name">{{ t(CHANGE_APP_SCREENS[name].label) }}</option>
            </select>
        </div>
        <div>
            <label class="form-label text-sm mb-1" for="change-day">{{ t('system.change.day') }}</label>
            <div class="d-flex gap-1">
                <input id="change-day" v-model="day" type="date" class="form-control form-control-sm" />
                <button v-if="day" type="button" class="btn-outline theme-secondary btn-sm" :aria-label="t('system.change.anyDay')" :title="t('system.change.anyDay')" @click="day = ''">
                    <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                </button>
            </div>
        </div>
    </div>

    <div v-if="error" class="alert theme-danger" role="alert">{{ error }}</div>

    <section v-if="asked" class="mb-4" aria-labelledby="change-asked">
        <h2 id="change-asked" class="h6 mb-2">{{ t('system.change.opened') }}</h2>
        <ul class="list-group">
            <ChangeEntry :change="asked" :detail="asked" open @changed="refresh" />
        </ul>
    </section>

    <p v-if="loading && !changes.length" class="fg-2">{{ t('system.change.loading') }}</p>
    <p v-else-if="!changes.length && !error" class="fg-2">{{ t('system.change.empty') }}</p>

    <section v-for="group in days" :key="group.day" class="mb-3">
        <h2 class="h6 mb-2">{{ dayText(group.day) }}</h2>
        <ul class="list-group">
            <ChangeEntry v-for="change in group.changes" :key="change.id" :change="change" @changed="refresh" />
        </ul>
    </section>

    <button v-if="next !== null && changes.length" type="button" class="btn-outline theme-secondary btn-sm" :disabled="loading" @click="load(true)">{{ t('system.change.more') }}</button>
</template>
