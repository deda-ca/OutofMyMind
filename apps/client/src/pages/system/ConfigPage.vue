<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { onBeforeRouteLeave, useRoute } from 'vue-router';
import type { ConfigIssue, ConfigSetting } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import { t } from '../../i18n/index.ts';
import PageHeader from '../../components/PageHeader.vue';
import { ICONS } from '../../icons.ts';
import ConfigFields from './ConfigFields.vue';
import ChangedBadge from './ChangedBadge.vue';
import RestartStatus from './RestartStatus.vue';
import { changedCount, issueCounts, parseConfig, removeComments, removeUnused, setSetting, type SettingPath } from './common/config-editor.ts';
import { GENERAL, collapseUntilChosen, isCollapsed, openAround, sectionKeys, setAllCollapsed, toggleCollapsed } from './common/config-collapse.ts';
import { useRestart } from './common/restart.ts';

// System → Configuration (docs/config-editor.md, docs/settings.md). Two documents, one editor:
// - The settings set in the app (the default): kept in the database, seen here as one JSON document. Save puts it in
//   place of them all, in one change, applied at once; Export and Import take it to and from a file.
// - The config file: how Jarvis starts, opened as it is on disk. Save writes it over the file, after the server keeps a
//   copy of the old one in the config backups folder (backup.configDir); it applies when the server restarts.
// Change either in the form or the source; the server checks it by its own rules as you type. Ported from JustWash v4.

/** How long after the last edit the text is checked. */
const CHECK_DELAY_MS = 500;

const route = useRoute();

/** What is open: the settings set in the app, or the config file. `?source=file` opens the file. */
const source = ref<'settings' | 'file'>(route.query.source === 'file' ? 'file' : 'settings');
/** `safeMode` in the config file: shown while it is on. */
const safeMode = ref(false);
/** The settings that couldn't be read when the server last read them (each used its default). */
const unread = ref<ConfigIssue[]>([]);
const importInput = ref<HTMLInputElement | null>(null);

const settings = ref<ConfigSetting[]>([]);
/** config.example.jsonc, from the server. */
const example = ref('{\n}\n');
/** The config file's path on the server. */
const file = ref('');
const text = ref('');
/** The version of the file the text was opened from: a save names it, so it never replaces a file changed since. */
const version = ref('');
const edited = ref(false);
const tab = ref<'settings' | 'source'>('settings');
const loading = ref(false);
const saving = ref(false);
const error = ref('');
/** After a save: the copy of the old file, until the server restarts; or the settings, applied. */
const saved = ref<{ backup: string | null; applied?: boolean } | null>(null);
const issues = ref<ConfigIssue[]>([]);
const checking = ref(false);
/** The text before the last cleanup, while the text is still what the cleanup left. */
const undo = ref<{ before: string; after: string } | null>(null);
const canUndo = computed(() => undo.value != null && undo.value.after === text.value);

const {
    status: restartStatus,
    busy: restarting,
    restart,
    dismiss: dismissRestart
} = useRestart(() => {
    saved.value = null;
});

/** Opens or closes every card and every section in them. */
function setAll(open: boolean) {
    setAllCollapsed(open, [GENERAL, ...sectionKeys(settings.value)]);
}

const parsed = computed(() => parseConfig(text.value));
const counts = computed(() => issueCounts(issues.value));
const topLevel = computed(() => settings.value.filter((setting) => setting.kind !== 'section'));
const sections = computed(() => settings.value.filter((setting) => setting.kind === 'section'));
const canSave = computed(() => edited.value && !saving.value && !checking.value && counts.value.errors === 0 && (source.value === 'settings' || version.value !== ''));

/** Reads the settings or the config file from the server, asking first when there are edits not saved. */
async function load(ask = true) {
    if (ask && edited.value && !window.confirm(t('system.config.reloadConfirm'))) return;
    loading.value = true;
    error.value = '';
    try {
        if (source.value === 'settings') {
            const view = await api.settings.get();
            settings.value = view.settings;
            file.value = '';
            version.value = '';
            safeMode.value = view.safeMode;
            unread.value = view.issues;
            text.value = `${JSON.stringify(view.document, null, 4)}\n`;
        } else {
            const view = await api.config.get();
            settings.value = view.settings;
            example.value = view.example;
            file.value = view.file;
            version.value = view.version;
            unread.value = [];
            text.value = view.text;
        }
        // Opened here for the first time: everything collapsed, so the badges show where the changes are.
        collapseUntilChosen([GENERAL, ...sectionKeys(settings.value)]);
        edited.value = false;
        undo.value = null;
    } catch (err) {
        error.value = errorMessage(err);
    } finally {
        loading.value = false;
    }
}

/** Replaces the text with config.example.jsonc. Saving it still keeps a copy of the file on disk. */
function startFromExample() {
    if (!window.confirm(t('system.config.exampleConfirm'))) return;
    text.value = example.value;
    edited.value = true;
}

/** Opens the other document: the settings, or the config file. */
async function switchSource(next: 'settings' | 'file') {
    if (next === source.value) return;
    if (edited.value && !window.confirm(t('system.config.reloadConfirm'))) return;
    source.value = next;
    saved.value = null;
    issues.value = [];
    await load(false);
}

async function save() {
    if (!canSave.value) return;
    saving.value = true;
    error.value = '';
    try {
        if (source.value === 'settings') {
            const result = await api.settings.save(parsed.value as Record<string, unknown>);
            edited.value = false;
            saved.value = { backup: null, applied: true };
            issues.value = result.issues;
            await load(false);
            return;
        }
        const result = await api.config.save(text.value, version.value);
        version.value = result.version;
        edited.value = false;
        saved.value = { backup: result.backup };
        issues.value = result.issues;
    } catch (err) {
        error.value = errorMessage(err);
    } finally {
        saving.value = false;
    }
}

/** Saves the settings as they are here to a JSON file: to keep, or to import on another machine. */
function exportSettings() {
    const url = URL.createObjectURL(new Blob([text.value], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `jarvis-settings-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
}

/** Puts a settings file in the editor, checked as you type: nothing is saved until Save. */
async function importSettings(event: Event) {
    const input = event.target as HTMLInputElement;
    const chosen = input.files?.[0];
    input.value = '';
    if (!chosen) return;
    if (edited.value && !window.confirm(t('system.config.importConfirm'))) return;
    text.value = await chosen.text();
    edited.value = true;
    saved.value = null;
}

/** A cleanup of the Source tab: applied to the text, with Undo. */
function cleanup(change: (text: string) => string) {
    const before = text.value;
    const after = change(before);
    if (after === before) return;
    text.value = after;
    undo.value = { before, after };
    edited.value = true;
}

function undoCleanup() {
    if (!canUndo.value) return;
    text.value = undo.value!.before;
    undo.value = null;
}

/** A change from the form: written into the text, comments kept. */
function setValue(path: SettingPath, value: unknown) {
    text.value = setSetting(text.value, path, value);
    edited.value = true;
}

/** Shows the setting an issue is about. */
async function showIssue(issue: ConfigIssue) {
    tab.value = 'settings';
    openAround(issue.path);
    await nextTick();
    document.getElementById(`cfg-${issue.path}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// The check: by the server, a moment after the last edit. A newer check makes an older answer stale.
let timer: ReturnType<typeof setTimeout> | undefined;
let checkId = 0;
watch(text, () => {
    clearTimeout(timer);
    checking.value = true;
    timer = setTimeout(() => void check(), CHECK_DELAY_MS);
});

/** How long "No problems found" stays before it goes by itself. */
const VALID_SHOWN_MS = 5000;
const validShown = ref(false);
let validTimer: ReturnType<typeof setTimeout> | undefined;

function hideValid() {
    clearTimeout(validTimer);
    validShown.value = false;
}

/** Shows "No problems found" for a few seconds. */
function showValid() {
    hideValid();
    validShown.value = true;
    validTimer = setTimeout(hideValid, VALID_SHOWN_MS);
}

/** The settings' check: the text must be a JSON object, then the server checks it by the settings' rules. */
async function validateSettings(): Promise<{ issues: ConfigIssue[] }> {
    const value = parsed.value.value;
    if (parsed.value.errors.length > 0 || value === null || typeof value !== 'object' || Array.isArray(value)) return { issues: [{ path: '', message: t('system.config.notObject'), level: 'error' }] };
    return api.settings.validate(value as Record<string, unknown>);
}

async function check() {
    const id = ++checkId;
    checking.value = true;
    hideValid();
    try {
        const result = source.value === 'file' ? await api.config.validate(text.value) : await validateSettings();
        if (id === checkId) {
            issues.value = result.issues;
            if (result.issues.length === 0) showValid();
        }
    } catch (err) {
        if (id === checkId) issues.value = [{ path: '', message: errorMessage(err), level: 'error' }];
    } finally {
        if (id === checkId) checking.value = false;
    }
}

onBeforeRouteLeave(() => !edited.value || window.confirm(t('system.config.leaveConfirm')));

// A link from elsewhere (an engine's Settings button) opens the page at a setting: `?focus=ai.engines[1]`. Its card and
// sections are opened, it is scrolled into view, and it is outlined for a moment so the eye finds it.
const FLASH_MS = 2200;

async function focusFromRoute() {
    const focus = route.query.focus;
    if (typeof focus !== 'string' || focus === '' || settings.value.length === 0) return;
    tab.value = 'settings';
    openAround(focus);
    await nextTick();
    const element = document.getElementById(`cfg-${focus}`);
    if (!element) return;
    element.scrollIntoView({ behavior: 'smooth', block: 'start' });
    element.style.outline = '3px solid var(--bs-primary, #0d6efd)';
    element.style.outlineOffset = '3px';
    setTimeout(() => {
        element.style.outline = '';
        element.style.outlineOffset = '';
    }, FLASH_MS);
}

onMounted(async () => {
    await load(false);
    await focusFromRoute();
});
onBeforeUnmount(() => {
    clearTimeout(timer);
    clearTimeout(validTimer);
});
</script>

<template>
    <!-- As tall as the content column: the header, the alerts, the check and the tabs stay put, and only the tab's own
         content scrolls (the sections, or the source text). The page itself scrolls only when the window is too short
         for even that (min-height on .config-tab), so nothing is ever out of reach. -->
    <div class="d-flex flex-column flex-grow-1 min-h-0 overflow-auto">
        <PageHeader :title="t('menu.item.config')" :icon="ICONS.config">
            <button type="button" class="btn-outline theme-secondary btn-sm text-nowrap" :disabled="loading" :title="t('system.config.reloadTitle')" @click="load()">
                <i class="fa-solid fa-rotate me-1" :class="{ 'fa-spin': loading }" aria-hidden="true"></i>{{ t('system.config.reload') }}
            </button>
            <template v-if="source === 'settings'">
                <button type="button" class="btn-outline theme-secondary btn-sm text-nowrap" :disabled="loading" :title="t('system.config.exportTitle')" @click="exportSettings">
                    <i class="fa-solid fa-file-export me-1" aria-hidden="true"></i>{{ t('system.config.export') }}
                </button>
                <button type="button" class="btn-outline theme-secondary btn-sm text-nowrap" :disabled="loading || saving" :title="t('system.config.importTitle')" @click="importInput?.click()">
                    <i class="fa-solid fa-file-import me-1" aria-hidden="true"></i>{{ t('system.config.import') }}
                </button>
                <input ref="importInput" type="file" accept=".json,application/json" class="d-none" @change="importSettings" />
            </template>
            <button v-else type="button" class="btn-outline theme-secondary btn-sm text-nowrap" :disabled="loading" :title="t('system.config.exampleTitle')" @click="startFromExample">
                <i class="fa-solid fa-file me-1" aria-hidden="true"></i>{{ t('system.config.example') }}
            </button>
            <button type="button" class="btn-solid theme-primary btn-sm text-nowrap" :disabled="!canSave" :title="counts.errors > 0 ? t('system.config.saveBlocked') : undefined" @click="save">
                <span v-if="saving" class="spinner-border spinner-sm me-1" aria-hidden="true"></span>
                <i v-else class="fa-solid fa-floppy-disk me-1" aria-hidden="true"></i>{{ t('system.config.save') }}
            </button>
            <button v-if="source === 'file'" type="button" class="btn-outline theme-danger btn-sm text-nowrap" :disabled="restarting" @click="restart">
                <i class="fa-solid fa-power-off me-1" aria-hidden="true"></i>{{ t('system.restart.button') }}
            </button>
        </PageHeader>

        <div class="d-flex flex-wrap align-items-center gap-2 mb-2">
            <div class="btn-group" role="group" :aria-label="t('system.config.sourceLabel')">
                <button
                    v-for="option in ['settings', 'file'] as const"
                    :key="option"
                    type="button"
                    class="btn-sm"
                    :class="source === option ? 'btn-solid theme-secondary' : 'btn-outline theme-secondary'"
                    :aria-pressed="source === option"
                    :disabled="loading"
                    @click="switchSource(option)"
                >
                    {{ t(option === 'settings' ? 'system.config.sourceSettings' : 'system.config.sourceFile') }}
                </button>
            </div>
            <span class="fg-2 text-sm">{{ t(source === 'settings' ? 'system.config.settingsNote' : 'system.config.fileNote') }}</span>
            <span v-if="source === 'settings' && edited" class="badge theme-warning">{{ t('system.config.edited') }}</span>
        </div>
        <div v-if="source === 'settings' && safeMode" class="alert theme-warning" role="status">{{ t('system.config.safeMode') }}</div>
        <div v-if="source === 'settings' && unread.length > 0" class="alert theme-warning" role="status">
            <div class="fw-semibold">{{ t('system.config.unread') }}</div>
            <ul class="mb-0 text-sm ps-3">
                <li v-for="(issue, index) in unread" :key="index">
                    <span class="font-monospace">{{ issue.path }}</span> {{ issue.message }}
                </li>
            </ul>
        </div>

        <RestartStatus :status="restartStatus" @dismiss="dismissRestart" />
        <div v-if="error" class="alert theme-danger d-flex align-items-start gap-2" role="alert">
            <span class="flex-grow-1">{{ error }}</span>
            <button type="button" class="btn-close" :aria-label="t('system.config.close')" @click="error = ''"></button>
        </div>
        <div v-if="saved?.applied" class="alert theme-success d-flex align-items-center gap-2" role="status">
            <span class="flex-grow-1">{{ t('system.config.settingsSaved') }}</span>
            <button type="button" class="btn-close" :aria-label="t('system.config.close')" @click="saved = null"></button>
        </div>
        <div v-else-if="saved && restartStatus.kind === 'idle'" class="alert theme-success d-flex flex-wrap align-items-center gap-2" role="status">
            <span class="flex-grow-1">
                {{ t('system.config.saved') }}
                <template v-if="saved.backup">{{ t('system.config.savedBackup', { name: saved.backup }) }}</template>
            </span>
            <button type="button" class="btn-solid theme-primary btn-sm text-nowrap" :disabled="restarting" @click="restart">
                <i class="fa-solid fa-power-off me-1" aria-hidden="true"></i>{{ t('system.restart.now') }}
            </button>
        </div>

        <div v-if="file" class="d-flex flex-wrap align-items-center gap-2 mb-2 text-sm">
            <span class="font-monospace text-break">{{ file }}</span>
            <span v-if="edited" class="badge theme-warning">{{ t('system.config.edited') }}</span>
            <span class="fg-2 ms-auto">{{ t('system.config.backupNote') }}</span>
        </div>

        <template v-if="settings.length > 0">
            <!-- The check -->
            <div class="mb-3">
                <div v-if="checking" class="text-sm fg-2"><span class="spinner-border spinner-sm me-1" aria-hidden="true"></span>{{ t('system.config.checking') }}</div>
                <template v-else-if="issues.length === 0">
                    <div v-if="validShown" class="alert theme-success d-flex align-items-center gap-2 py-2 mb-0" role="status">
                        <span class="flex-grow-1">{{ t('system.config.valid') }}</span>
                        <button type="button" class="btn-close" :aria-label="t('system.config.close')" @click="hideValid"></button>
                    </div>
                </template>
                <div v-else class="alert py-2 mb-0" :class="counts.errors > 0 ? 'theme-danger' : 'theme-warning'">
                    <div class="fw-semibold mb-1">{{ t('system.config.errors', { count: counts.errors }) }} · {{ t('system.config.warnings', { count: counts.warnings }) }}</div>
                    <ul class="config-issues mb-0 text-sm ps-3 overflow-y-auto">
                        <li v-for="(issue, index) in issues" :key="index">
                            <a v-if="issue.path" href="#" class="font-monospace" @click.prevent="showIssue(issue)">{{ issue.path }}</a>
                            {{ issue.message }}
                        </li>
                    </ul>
                </div>
            </div>

            <ul class="nav nav-tabs mb-3">
                <li class="nav-item">
                    <button type="button" class="nav-link" :class="{ active: tab === 'settings' }" @click="tab = 'settings'">{{ t('system.config.tabSettings') }}</button>
                </li>
                <li class="nav-item">
                    <button type="button" class="nav-link" :class="{ active: tab === 'source' }" @click="tab = 'source'">{{ t('system.config.tabSource') }}</button>
                </li>
            </ul>

            <!-- Settings: the form. Expand all / Collapse all stay put; the sections scroll. -->
            <div v-if="tab === 'settings'" class="config-tab">
                <div v-if="parsed.errors.length > 0" class="alert theme-warning">{{ t('system.config.fixSource') }}</div>
                <template v-else>
                    <div class="d-flex gap-2 mb-2 flex-shrink-0">
                        <button type="button" class="btn-outline theme-secondary btn-sm" @click="setAll(true)">
                            <i class="fa-solid fa-angles-down me-1" aria-hidden="true"></i>{{ t('system.config.expandAll') }}
                        </button>
                        <button type="button" class="btn-outline theme-secondary btn-sm" @click="setAll(false)">
                            <i class="fa-solid fa-angles-up me-1" aria-hidden="true"></i>{{ t('system.config.collapseAll') }}
                        </button>
                    </div>
                    <div class="config-scroll p-1">
                        <section class="card mb-3">
                            <div
                                class="card-header"
                                role="button"
                                tabindex="0"
                                :aria-expanded="!isCollapsed(GENERAL)"
                                @click="toggleCollapsed(GENERAL)"
                                @keydown.enter.prevent="toggleCollapsed(GENERAL)"
                                @keydown.space.prevent="toggleCollapsed(GENERAL)"
                            >
                                <h2 class="h6 mb-0">
                                    <i class="fa-solid fa-fw me-1" :class="isCollapsed(GENERAL) ? 'fa-caret-right' : 'fa-caret-down'" aria-hidden="true"></i>{{ t('system.config.general') }}
                                    <ChangedBadge :count="changedCount(topLevel, parsed.value)" />
                                </h2>
                            </div>
                            <div v-show="!isCollapsed(GENERAL)" class="card-body">
                                <ConfigFields :fields="topLevel" :base="[]" :root="parsed.value ?? {}" :issues="issues" :disabled="saving" @set="setValue" />
                            </div>
                        </section>
                        <section v-for="section in sections" :key="section.key" class="card mb-3">
                            <div
                                class="card-header"
                                role="button"
                                tabindex="0"
                                :aria-expanded="!isCollapsed(section.key)"
                                @click="toggleCollapsed(section.key)"
                                @keydown.enter.prevent="toggleCollapsed(section.key)"
                                @keydown.space.prevent="toggleCollapsed(section.key)"
                            >
                                <h2 class="h6 mb-0 font-monospace">
                                    <i class="fa-solid fa-fw me-1" :class="isCollapsed(section.key) ? 'fa-caret-right' : 'fa-caret-down'" aria-hidden="true"></i>{{ section.key }}
                                    <ChangedBadge :count="changedCount(section.fields ?? [], parsed.value, [section.key])" />
                                </h2>
                                <div v-if="section.description" class="text-sm fg-2 ps-4">{{ section.description }}</div>
                            </div>
                            <div v-show="!isCollapsed(section.key)" class="card-body">
                                <ConfigFields :fields="section.fields ?? []" :base="[section.key]" :root="parsed.value ?? {}" :issues="issues" :disabled="saving" @set="setValue" />
                            </div>
                        </section>
                    </div>
                </template>
            </div>

            <!-- Source: the text, as tall as the room left: its own scroll bar is the only one. -->
            <div v-else class="config-tab">
                <div class="d-flex flex-wrap gap-2 mb-2 flex-shrink-0">
                    <button type="button" class="btn-outline theme-secondary btn-sm" :disabled="!parsed.value" :title="t('system.config.removeCommentsTitle')" @click="cleanup(removeComments)">
                        <i class="fa-solid fa-comment-slash me-1" aria-hidden="true"></i>{{ t('system.config.removeComments') }}
                    </button>
                    <button
                        type="button"
                        class="btn-outline theme-secondary btn-sm"
                        :disabled="!parsed.value"
                        :title="t('system.config.removeUnusedTitle')"
                        @click="cleanup((value) => removeUnused(value, settings))"
                    >
                        <i class="fa-solid fa-broom me-1" aria-hidden="true"></i>{{ t('system.config.removeUnused') }}
                    </button>
                    <button type="button" class="btn-outline theme-secondary btn-sm" :disabled="!canUndo" @click="undoCleanup">
                        <i class="fa-solid fa-rotate-left me-1" aria-hidden="true"></i>{{ t('system.config.undo') }}
                    </button>
                </div>
                <textarea v-model="text" class="config-source form-control font-monospace text-sm" spellcheck="false" :aria-label="t('system.config.tabSource')" @input="edited = true"></textarea>
            </div>
        </template>
    </div>
</template>

<style scoped>
/* A tab's content: the room under the tabs. Never shorter than a few lines: on a very short screen with alerts showing
   (a phone held sideways), the page scrolls instead, so nothing is cut off. */
.config-tab {
    display: flex;
    flex: 1 1 0;
    flex-direction: column;
    min-height: 8rem;
}

/* The part that scrolls; the padding keeps focus rings and the ?focus= outline from being cut at its edges. */
.config-scroll {
    flex: 1 1 0;
    min-height: 0;
    overflow: auto;
}

.config-source {
    flex: 1 1 0;
    min-height: 0;
    resize: none;
}

/* A long list of issues doesn't push the tabs off a short screen. */
.config-issues {
    max-height: 25vh;
}
</style>
