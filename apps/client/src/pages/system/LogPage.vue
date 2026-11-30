<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { LogLevel, LogRecord } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import PageHeader from '../../components/PageHeader.vue';
import { ICONS } from '../../icons.ts';
import { t, type TranslationKey } from '../../i18n/index.ts';
import {
    LOG_LEVEL_NAMES,
    MODULE_CHOICES,
    NO_MODULE,
    atLeast,
    filterFromQuery,
    filterLogs,
    filterToQuery,
    formatTime,
    hasError,
    olderQuery,
    plainFields,
    rawJson,
    recordErrors,
    streamLevels,
    toLocalInput,
    withOlder,
    type LogFilter
} from './common/log-viewer.ts';
import { asStreamed, useLogStream, type StreamLevels } from './common/log-stream.ts';

// Admin → Logs (docs/logger.md, Log viewer): the server's records live, older ones on request. The level and modules
// chosen are what the stream asks for; every filter also runs here over what's loaded. The filters are in the URL.

/** The most records the page keeps, older pages included. */
const KEPT = 20_000;
/** Rows drawn at first, and added by Show more: drawing all 20,000 at once would stall the page. */
const PAGE_ROWS = 500;

const route = useRoute();
const router = useRouter();

const filter = ref<LogFilter>(filterFromQuery(route.query));

/** What the stream asks for: the level for each module chosen, or for every module. */
const levels = computed((): StreamLevels => streamLevels(filter.value));
const { records, waiting, paused, live, error, start, dropped, resume } = useLogStream({ levels: () => levels.value, kept: KEPT });
const enabled = computed(() => start.value?.enabled ?? true);
/** The server's log level: records below it are live only. */
const serverLevel = computed((): LogLevel => start.value?.level ?? 'trace');
const loading = computed(() => start.value == null);
/** Load older can read further back: the stream says whether there's a file; a page says whether there's more. */
const olderMore = ref<boolean | null>(null);
const more = computed(() => olderMore.value ?? start.value?.more ?? false);
const loadingOlder = ref(false);
/** Counts filter changes, so a Load older page asked for under other levels is dropped. */
let levelsChanged = 0;
// New levels or modules: the stream starts over, and so does Load older.
watch(
    levels,
    () => {
        olderMore.value = null;
        levelsChanged++;
    },
    { deep: true }
);

/** Newest first. */
const shown = computed(() => filterLogs(records.value, filter.value).reverse());
const rowLimit = ref(PAGE_ROWS);
const rows = computed(() => shown.value.slice(0, rowLimit.value));
// Another filter: start from the top again.
watch(filter, () => (rowLimit.value = PAGE_ROWS), { deep: true });

const oldest = computed(() => (records.value.length > 0 ? records.value[0].time : null));
/** The level filter asks for records the server doesn't write. */
const belowServerLevel = computed(() => !atLeast(filter.value.level, serverLevel.value));

const LEVEL_THEMES: Record<LogLevel, string> = {
    trace: 'theme-secondary',
    debug: 'theme-secondary',
    info: 'theme-primary',
    warn: 'theme-warning',
    error: 'theme-danger',
    fatal: 'theme-danger'
};

const LEVEL_LABELS: Record<LogLevel, TranslationKey> = {
    trace: 'system.log.levelTrace',
    debug: 'system.log.levelDebug',
    info: 'system.log.levelInfo',
    warn: 'system.log.levelWarn',
    error: 'system.log.levelError',
    fatal: 'system.log.levelFatal'
};

function moduleLabel(module: string): string {
    return module === NO_MODULE ? t('system.log.noModule') : module;
}

function toggleModule(module: string) {
    const modules = filter.value.modules;
    filter.value.modules = modules.includes(module) ? modules.filter((item) => item !== module) : [...modules, module];
}

const modulesText = computed(() => (filter.value.modules.length === 0 ? t('system.log.allModules') : filter.value.modules.map(moduleLabel).join(', ')));
const timesText = computed(() => {
    const { from, to } = filter.value;
    if (from === '' && to === '') return t('system.log.anyTime');
    return `${from === '' ? '…' : from.replace('T', ' ')} – ${to === '' ? '…' : to.replace('T', ' ')}`;
});

function lastHour() {
    filter.value.from = toLocalInput(new Date(Date.now() - 3_600_000));
    filter.value.to = '';
}

function today() {
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    filter.value.from = toLocalInput(midnight);
    filter.value.to = '';
}

function clearTimes() {
    filter.value.from = '';
    filter.value.to = '';
}

// The filters are kept in the URL, so a reload or a shared link keeps them.
watch(
    filter,
    (value) => {
        void router.replace({ query: filterToQuery(value) });
    },
    { deep: true }
);

/**
 * Loads the page before the oldest loaded record, from the server's log files. Live-only records aren't in the files,
 * so they don't count toward the page's `skip`. A page that lands after the levels changed, or the list started over, is dropped.
 */
async function loadOlder() {
    const query = olderQuery(records.value.filter((record) => !record.live).reverse());
    if (query == null) return;
    const first = records.value[0];
    const asked = levelsChanged;
    loadingOlder.value = true;
    error.value = '';
    try {
        const view = await api.log.list(query);
        const merged = withOlder(records.value, first, view.records.reverse().map(asStreamed));
        if (merged == null || asked !== levelsChanged) return;
        records.value = merged;
        olderMore.value = view.more;
    } catch (err) {
        error.value = errorMessage(err);
    } finally {
        loadingOlder.value = false;
    }
}

// The record dialog: the native <dialog>, styled by Bootstrap's `dialog`.
const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const viewing = ref<LogRecord | null>(null);
const copied = ref(false);
const errors = computed(() => (viewing.value ? recordErrors(viewing.value.fields) : []));
const fields = computed(() => (viewing.value ? plainFields(viewing.value.fields) : []));

function openView(record: LogRecord) {
    viewing.value = record;
    copied.value = false;
    dialog.value?.showModal();
}

function closeView() {
    dialog.value?.close();
}

async function copyJson() {
    if (viewing.value == null) return;
    try {
        await navigator.clipboard.writeText(rawJson(viewing.value));
        copied.value = true;
    } catch {
        copied.value = false;
    }
}
</script>

<template>
    <PageHeader :title="t('menu.item.log')" :icon="ICONS.log">
        <span class="text-sm text-nowrap" :class="live ? 'fg-success' : 'fg-warning'">
            <i class="fa-solid fa-circle me-1 text-xs" aria-hidden="true"></i>{{ live ? t('system.log.live') : t('system.log.reconnecting') }}
        </span>
        <button v-if="paused" type="button" class="btn-solid theme-primary btn-sm text-nowrap" @click="resume">
            <i class="fa-solid fa-play me-1" aria-hidden="true"></i>{{ t('system.log.resume', { count: waiting.length }) }}
        </button>
        <button v-else type="button" class="btn-outline theme-secondary btn-sm text-nowrap" @click="paused = true">
            <i class="fa-solid fa-pause me-1" aria-hidden="true"></i>{{ t('system.log.pause') }}
        </button>
    </PageHeader>

    <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
        <div class="input-group input-group-sm w-auto">
            <label class="input-group-text" for="log-search">{{ t('system.log.search') }}</label>
            <input id="log-search" v-model="filter.search" type="search" class="form-control" />
        </div>
        <div class="input-group input-group-sm w-auto">
            <label class="input-group-text" for="log-level">{{ t('system.log.level') }}</label>
            <select id="log-level" v-model="filter.level" class="form-control">
                <option v-for="level in LOG_LEVEL_NAMES" :key="level" :value="level">{{ t(LEVEL_LABELS[level]) }}</option>
            </select>
        </div>

        <div>
            <button
                type="button"
                class="btn-outline theme-secondary btn-sm text-truncate"
                style="max-width: 16rem"
                data-bs-toggle="menu"
                data-bs-auto-close="outside"
                data-bs-placement="bottom-start"
                aria-expanded="false"
            >
                {{ t('system.log.module') }}: {{ modulesText }}
            </button>
            <div class="menu p-2">
                <div v-for="module in MODULE_CHOICES" :key="module" class="d-flex align-items-center gap-2 py-1">
                    <input :id="`log-module-${module}`" class="check" type="checkbox" :checked="filter.modules.includes(module)" @change="toggleModule(module)" />
                    <label class="text-nowrap" :for="`log-module-${module}`">{{ moduleLabel(module) }}</label>
                </div>
                <button v-if="filter.modules.length > 0" type="button" class="btn-text btn-sm p-0 mt-1" @click="filter.modules = []">{{ t('system.log.allModules') }}</button>
            </div>
        </div>

        <div>
            <button type="button" class="btn-outline theme-secondary btn-sm text-nowrap" data-bs-toggle="menu" data-bs-auto-close="outside" data-bs-placement="bottom-start" aria-expanded="false">
                <i class="fa-solid fa-clock me-1" aria-hidden="true"></i>{{ timesText }}
            </button>
            <div class="menu p-3" style="min-width: 18rem">
                <div class="form-group mb-2">
                    <label class="form-label text-sm" for="log-from">{{ t('system.log.from') }}</label>
                    <input id="log-from" v-model="filter.from" type="datetime-local" class="form-control form-control-sm" />
                </div>
                <div class="form-group mb-2">
                    <label class="form-label text-sm" for="log-to">{{ t('system.log.to') }}</label>
                    <input id="log-to" v-model="filter.to" type="datetime-local" class="form-control form-control-sm" />
                </div>
                <hr class="menu-divider" />
                <button type="button" class="menu-item" @click="lastHour">{{ t('system.log.lastHour') }}</button>
                <button type="button" class="menu-item" @click="today">{{ t('system.log.today') }}</button>
                <button type="button" class="menu-item" @click="clearTimes">{{ t('system.log.anyTime') }}</button>
            </div>
        </div>
    </div>

    <div v-if="error" class="alert theme-danger" role="alert">{{ error }}</div>
    <div v-if="dropped > 0" class="alert theme-warning" role="status">{{ t('system.log.dropped', { count: dropped }) }}</div>
    <div v-if="!enabled" class="alert theme-info" role="alert">{{ t('system.log.disabled') }}</div>
    <p v-else-if="belowServerLevel" class="text-sm fg-2 mb-2">
        <i class="fa-solid fa-circle-info me-1" aria-hidden="true"></i>{{ t('system.log.serverLevel', { level: t(LEVEL_LABELS[serverLevel]) }) }}
    </p>

    <p v-if="loading && records.length === 0" class="fg-2">{{ t('system.log.loading') }}</p>
    <template v-else-if="enabled">
        <div class="table-responsive">
            <table class="table table-sm table-hover align-middle mb-2">
                <thead class="sticky-top">
                    <tr>
                        <th scope="col">{{ t('system.log.time') }}</th>
                        <th scope="col">{{ t('system.log.level') }}</th>
                        <th scope="col">{{ t('system.log.module') }}</th>
                        <th scope="col">{{ t('system.log.message') }}</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-if="rows.length === 0">
                        <td colspan="4" class="fg-2">{{ t('system.log.empty') }}</td>
                    </tr>
                    <tr v-for="row in rows" :key="row.key" class="log-row" tabindex="0" @click="openView(row)" @keydown.enter="openView(row)">
                        <td class="text-nowrap font-monospace text-sm">{{ formatTime(row.time) }}</td>
                        <td>
                            <span class="badge" :class="LEVEL_THEMES[row.level]">{{ row.level.toUpperCase() }}</span>
                        </td>
                        <td class="text-nowrap">{{ row.module ?? '—' }}</td>
                        <td>
                            <div class="d-flex align-items-center gap-2" style="max-width: 60rem">
                                <i v-if="hasError(row)" class="fa-solid fa-bug fg-danger" :title="t('system.log.hasError')" aria-hidden="true"></i>
                                <span class="text-truncate">{{ row.msg }}</span>
                            </div>
                        </td>
                    </tr>
                </tbody>
            </table>
        </div>

        <div class="d-flex flex-wrap align-items-center gap-3 text-sm fg-2">
            <span>{{ t('system.log.count', { shown: rows.length, total: shown.length }) }}</span>
            <button v-if="shown.length > rows.length" type="button" class="btn-outline theme-secondary btn-sm" @click="rowLimit += PAGE_ROWS">{{ t('system.log.showMore') }}</button>
            <span v-if="oldest" class="text-nowrap">{{ t('system.log.since', { time: formatTime(oldest) }) }}</span>
            <button v-if="more" type="button" class="btn-outline theme-secondary btn-sm text-nowrap" :disabled="loadingOlder" @click="loadOlder">
                <i class="fa-solid fa-clock-rotate-left me-1" aria-hidden="true"></i>{{ loadingOlder ? t('system.log.loading') : t('system.log.loadOlder') }}
            </button>
        </div>
    </template>

    <dialog ref="dialog" class="dialog dialog-xl dialog-scrollable" aria-labelledby="log-view-title" @close="viewing = null">
        <div class="dialog-header">
            <div>
                <h2 id="log-view-title" class="dialog-title h5"><i :class="ICONS.log" class="me-2" aria-hidden="true"></i>{{ t('system.log.viewTitle') }}</h2>
                <div v-if="viewing" class="text-sm fg-2">{{ formatTime(viewing.time) }} · {{ viewing.time }}</div>
            </div>
            <button type="button" class="btn-close" :aria-label="t('system.log.close')" @click="closeView"></button>
        </div>
        <div v-if="viewing" class="dialog-body">
            <dl class="grid grid-cols-1 sm:grid-cols-4 gap-1 mb-3">
                <dt>{{ t('system.log.level') }}</dt>
                <dd class="sm:g-col-3 mb-0">
                    <span class="badge" :class="LEVEL_THEMES[viewing.level]">{{ viewing.level.toUpperCase() }}</span>
                </dd>
                <dt>{{ t('system.log.module') }}</dt>
                <dd class="sm:g-col-3 mb-0">{{ viewing.module ?? '—' }}</dd>
                <dt>{{ t('system.log.message') }}</dt>
                <dd class="sm:g-col-3 mb-0 text-break" style="white-space: pre-wrap">{{ viewing.msg || '—' }}</dd>
            </dl>

            <div v-if="viewing.fields.truncated === true" class="alert theme-warning text-sm" role="alert">{{ t('system.log.truncated') }}</div>

            <template v-if="fields.length > 0">
                <h3 class="h6">{{ t('system.log.fields') }}</h3>
                <table class="table table-sm mb-3">
                    <tbody>
                        <tr v-for="[key, value] in fields" :key="key">
                            <th scope="row" class="font-monospace text-sm text-nowrap" style="width: 1%">{{ key }}</th>
                            <td class="font-monospace text-sm text-break">{{ value }}</td>
                        </tr>
                    </tbody>
                </table>
            </template>

            <template v-for="item in errors" :key="item.path">
                <h3 class="h6 fg-danger"><i class="fa-solid fa-bug me-1" aria-hidden="true"></i>{{ item.path }}: {{ item.type ?? t('system.log.error') }}</h3>
                <p class="mb-1">{{ item.message }}</p>
                <pre class="text-sm bg-2 border rounded p-2 mb-3">{{ item.stack }}</pre>
            </template>

            <h3 class="h6">{{ t('system.log.raw') }}</h3>
            <pre class="text-sm bg-2 border rounded p-2 mb-0">{{ rawJson(viewing) }}</pre>
        </div>
        <div class="dialog-footer">
            <span v-if="copied" class="text-sm fg-success me-auto">{{ t('system.log.copied') }}</span>
            <button type="button" class="btn-outline theme-secondary" @click="copyJson"><i class="fa-solid fa-copy me-1" aria-hidden="true"></i>{{ t('system.log.copy') }}</button>
            <button type="button" class="btn-outline theme-secondary" @click="closeView">{{ t('system.log.close') }}</button>
        </div>
    </dialog>
</template>

<style scoped>
/* A row opens its record. Bootstrap has no class for a clickable table row. */
.log-row {
    cursor: pointer;
}
</style>
