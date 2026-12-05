<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import type { MaintenanceView, MemoryUsageView, RestartMode, Size } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import PageHeader from '../../components/PageHeader.vue';
import { ICONS } from '../../icons.ts';
import { t, type TranslationKey } from '../../i18n/index.ts';
import MemoryCard from './MemoryCard.vue';
import RestartStatus from './RestartStatus.vue';
import { useRestart } from './common/restart.ts';
import { backupState, dateRange, diskUsedPercent, formatBytes, formatWhen, lastError, sizeText, uptimeParts, type BackupState } from './common/maintenance.ts';

// Admin → Maintenance (docs/backup.md, Maintenance page): the backups, the server, the storage and the memory, "Back up
// now", and "Restart server" (docs/restart.md).

const view = ref<MaintenanceView | null>(null);
/** The memory, read beside the page's data: its failure shows on its own and leaves the rest of the page. */
const memory = ref<MemoryUsageView | null>(null);
const memoryError = ref('');
const loading = ref(false);
const error = ref('');
const backing = ref(false);
const result = ref<{ ok: boolean; text: string } | null>(null);

const running = computed(() => backing.value || view.value?.backup.running === true);
const state = computed((): BackupState => (view.value ? backupState(view.value.backup) : 'never'));
const failure = computed(() => (view.value ? lastError(view.value.backup.lastRun) : null));

const STATE_LABELS: Record<BackupState, TranslationKey> = {
    off: 'system.maintenance.stateOff',
    running: 'system.maintenance.stateRunning',
    never: 'system.maintenance.stateNever',
    ok: 'system.maintenance.stateOk',
    failed: 'system.maintenance.stateFailed'
};
const STATE_THEMES: Record<BackupState, string> = {
    off: 'theme-secondary',
    running: 'theme-info',
    never: 'theme-secondary',
    ok: 'theme-success',
    failed: 'theme-danger'
};

/** A size, with "at least" when the count ran out of time. */
function sized(size: Size | null): string {
    const { text, partial } = sizeText(size);
    return partial ? t('system.maintenance.atLeast', { size: text }) : text;
}

const { status: restartStatus, busy: restarting, restart, dismiss: dismissRestart } = useRestart(() => load());

const RESTART_MODES: Record<RestartMode, TranslationKey> = {
    watch: 'system.restart.modeWatch',
    exit: 'system.restart.modeExit',
    relaunch: 'system.restart.modeRelaunch'
};

const uptime = computed(() => {
    const parts = uptimeParts(view.value?.server.uptimeSeconds ?? 0);
    return t('system.maintenance.uptimeValue', { days: parts.days, hours: parts.hours, minutes: parts.minutes });
});

const disk = computed(() => {
    const value = view.value?.storage.disk;
    if (!value) return null;
    return { percent: diskUsedPercent(value) ?? 0, free: formatBytes(value.free), total: formatBytes(value.total) };
});

async function load() {
    loading.value = true;
    try {
        await Promise.all([loadPage(), loadMemory()]);
    } finally {
        loading.value = false;
    }
}

async function loadPage() {
    try {
        view.value = await api.maintenance.get();
        error.value = '';
    } catch (e) {
        error.value = errorMessage(e);
    }
}

async function loadMemory() {
    try {
        memory.value = await api.maintenance.memory();
        memoryError.value = '';
    } catch (e) {
        memoryError.value = errorMessage(e);
    }
}

async function backUpNow() {
    backing.value = true;
    result.value = null;
    try {
        const run = await api.maintenance.backup();
        const deleted = run.deleted.length > 0 ? ` ${t('system.maintenance.deleted', { count: run.deleted.length })}` : '';
        result.value = { ok: true, text: t('system.maintenance.backedUp', { archive: run.archive, bytes: formatBytes(run.bytes) }) + deleted };
    } catch (e) {
        result.value = { ok: false, text: errorMessage(e) };
    } finally {
        backing.value = false;
        await load();
    }
}

onMounted(load);
</script>

<template>
    <PageHeader :title="t('menu.item.maintenance')" :icon="ICONS.maintenance">
        <button type="button" class="btn-outline theme-secondary btn-sm text-nowrap" :disabled="loading" @click="load">
            <i class="fa-solid fa-rotate me-1" :class="{ 'fa-spin': loading }" aria-hidden="true"></i>{{ t('system.maintenance.refresh') }}
        </button>
        <button type="button" class="btn-outline theme-danger btn-sm text-nowrap" :disabled="restarting" @click="restart">
            <i class="fa-solid fa-power-off me-1" aria-hidden="true"></i>{{ t('system.restart.button') }}
        </button>
    </PageHeader>

    <RestartStatus :status="restartStatus" @dismiss="dismissRestart" />

    <div v-if="error" class="alert theme-danger" role="alert">{{ error }}</div>
    <p v-if="loading && !view" class="fg-2">{{ t('system.maintenance.loading') }}</p>

    <template v-if="view">
        <div class="grid grid-cols-1 lg:grid-cols-2">
            <!-- Backups -->
            <section class="card" aria-labelledby="maintenance-backups">
                <div class="card-header flex-row align-items-center justify-content-between gap-2">
                    <h2 id="maintenance-backups" class="h6 fw-semibold mb-0"><i :class="ICONS.backups" class="me-2 fg-primary" aria-hidden="true"></i>{{ t('system.maintenance.backups') }}</h2>
                    <span class="badge" :class="STATE_THEMES[state]">{{ t(STATE_LABELS[state]) }}</span>
                </div>
                <div class="card-body">
                    <table class="table table-sm mb-3">
                        <tbody>
                            <tr>
                                <th scope="row">{{ t('system.maintenance.lastRun') }}</th>
                                <td>
                                    {{ formatWhen(view.backup.lastRun?.at) }}<span v-if="view.backup.lastRun" class="fg-2 text-sm"> · {{ view.backup.lastRun.durationMs }} ms</span>
                                </td>
                            </tr>
                            <tr v-if="failure !== null">
                                <th scope="row" class="fg-danger">{{ t('system.maintenance.lastError') }}</th>
                                <td class="fg-danger text-sm text-break">{{ failure || '—' }}</td>
                            </tr>
                            <tr>
                                <th scope="row">{{ t('system.maintenance.nextRun') }}</th>
                                <td>{{ view.backup.enabled ? formatWhen(view.backup.nextRun) : t('system.maintenance.off') }}</td>
                            </tr>
                            <tr>
                                <th scope="row">{{ t('system.maintenance.copies') }}</th>
                                <td>
                                    {{ t('system.maintenance.copiesCount', { count: view.backup.copies.count, bytes: formatBytes(view.backup.copies.bytes) }) }}
                                    <div v-if="dateRange(view.backup.copies.oldest, view.backup.copies.newest)" class="fg-2 text-sm">
                                        {{ dateRange(view.backup.copies.oldest, view.backup.copies.newest) }}
                                    </div>
                                </td>
                            </tr>
                            <tr>
                                <th scope="row">{{ t('system.maintenance.tiers') }}</th>
                                <td class="text-sm">
                                    {{ t('system.maintenance.tiersValue', { ...view.backup.copies.tiers }) }}
                                    <div class="fg-2">{{ t('system.maintenance.keepValue', { ...view.backup.keep }) }}</div>
                                </td>
                            </tr>
                            <tr>
                                <th scope="row">{{ t('system.maintenance.folder') }}</th>
                                <td class="font-monospace text-sm text-break">{{ view.backup.dir }}</td>
                            </tr>
                        </tbody>
                    </table>

                    <div v-if="result" class="alert text-sm" :class="result.ok ? 'theme-success' : 'theme-danger'" role="status">{{ result.text }}</div>

                    <button type="button" class="btn-solid theme-primary" :disabled="running" @click="backUpNow">
                        <span v-if="running" class="spinner-border spinner-sm me-2" aria-hidden="true"></span>
                        <i v-else class="fa-solid fa-box-archive me-1" aria-hidden="true"></i>
                        {{ running ? t('system.maintenance.backingUp') : t('system.maintenance.backUpNow') }}
                    </button>
                </div>
            </section>

            <!-- Server -->
            <section class="card" aria-labelledby="maintenance-server">
                <div class="card-header">
                    <h2 id="maintenance-server" class="h6 fw-semibold mb-0"><i :class="ICONS.server" class="me-2 fg-primary" aria-hidden="true"></i>{{ t('system.maintenance.server') }}</h2>
                </div>
                <div class="card-body">
                    <table class="table table-sm mb-0">
                        <tbody>
                            <tr>
                                <th scope="row">{{ t('system.maintenance.version') }}</th>
                                <td>
                                    {{ view.server.version }}<span v-if="view.server.repoVersion" class="fg-2 text-sm"> · {{ view.server.repoVersion }}</span>
                                </td>
                            </tr>
                            <tr>
                                <th scope="row">{{ t('system.maintenance.commit') }}</th>
                                <td class="font-monospace text-sm">{{ view.server.commit ?? '—' }}</td>
                            </tr>
                            <tr>
                                <th scope="row">{{ t('system.maintenance.built') }}</th>
                                <td>{{ formatWhen(view.server.builtAt) }}</td>
                            </tr>
                            <tr>
                                <th scope="row">{{ t('system.maintenance.started') }}</th>
                                <td>{{ formatWhen(view.server.startedAt) }}</td>
                            </tr>
                            <tr>
                                <th scope="row">{{ t('system.maintenance.uptime') }}</th>
                                <td>{{ uptime }}</td>
                            </tr>
                            <tr>
                                <th scope="row">{{ t('system.maintenance.domain') }}</th>
                                <td>{{ view.server.domain }}</td>
                            </tr>
                            <tr>
                                <th scope="row">{{ t('system.maintenance.address') }}</th>
                                <td class="font-monospace text-sm">{{ view.server.address ?? '—' }}:{{ view.server.port }}</td>
                            </tr>
                            <tr>
                                <th scope="row">{{ t('system.maintenance.node') }}</th>
                                <td>{{ view.server.node }}</td>
                            </tr>
                            <tr>
                                <th scope="row">{{ t('system.maintenance.npm') }}</th>
                                <td>{{ view.server.npm ?? '—' }}</td>
                            </tr>
                            <tr>
                                <th scope="row">{{ t('system.maintenance.environment') }}</th>
                                <td>{{ view.server.env }}</td>
                            </tr>
                            <tr>
                                <th scope="row">{{ t('system.maintenance.logLevel') }}</th>
                                <td>{{ view.server.logLevel }}</td>
                            </tr>
                            <tr>
                                <th scope="row">{{ t('system.restart.row') }}</th>
                                <td>
                                    {{ t(RESTART_MODES[view.server.restart.mode]) }}
                                    <div class="fg-2 text-sm">
                                        {{ view.server.restart.runner ? t('system.restart.runner', { runner: view.server.restart.runner }) : t('system.restart.runnerNone') }}
                                    </div>
                                </td>
                            </tr>
                        </tbody>
                    </table>
                </div>
            </section>
        </div>
    </template>
    <div class="grid grid-cols-1 lg:grid-cols-2 mt-3">
        <!-- Storage -->
        <section v-if="view" class="card" aria-labelledby="maintenance-storage">
            <div class="card-header">
                <h2 id="maintenance-storage" class="h6 fw-semibold mb-0"><i :class="ICONS.storage" class="me-2 fg-primary" aria-hidden="true"></i>{{ t('system.maintenance.storage') }}</h2>
            </div>
            <div class="card-body">
                <div v-if="disk" class="mb-3">
                    <div class="d-flex justify-content-between text-sm mb-1">
                        <span>{{ t('system.maintenance.disk') }}</span>
                        <span>{{ t('system.maintenance.diskFree', { free: disk.free, total: disk.total }) }}</span>
                    </div>
                    <div class="progress" role="progressbar" :aria-valuenow="disk.percent" aria-valuemin="0" aria-valuemax="100" :aria-label="t('system.maintenance.disk')">
                        <div class="progress-bar" :style="{ width: `${disk.percent}%` }"></div>
                    </div>
                </div>
                <table class="table table-sm mb-0">
                    <tbody>
                        <tr>
                            <th scope="row">{{ t('system.maintenance.dataFolder') }}</th>
                            <td class="text-end">{{ sized(view.storage.dataDir) }}</td>
                        </tr>
                        <tr>
                            <th scope="row" class="ps-4 fw-normal">{{ t('system.maintenance.database') }}</th>
                            <td class="text-end">{{ sized(view.storage.database) }}</td>
                        </tr>
                        <tr>
                            <th scope="row" class="ps-4 fw-normal">{{ t('system.maintenance.logs') }}</th>
                            <td class="text-end">{{ view.storage.logs ? sized(view.storage.logs) : t('system.maintenance.noLogFile') }}</td>
                        </tr>
                        <tr>
                            <th scope="row" class="ps-4 fw-normal">{{ t('system.maintenance.backupsFolder') }}</th>
                            <td class="text-end">{{ sized(view.storage.backups) }}</td>
                        </tr>
                    </tbody>
                </table>
                <p class="text-sm fg-2 mt-2 mb-0">{{ t('system.maintenance.storageNote') }}</p>
            </div>
        </section>
        <!-- Memory -->
        <MemoryCard v-if="memory" :view="memory" />
        <div v-else-if="memoryError" class="alert theme-danger" role="alert">{{ memoryError }}</div>
    </div>
</template>
