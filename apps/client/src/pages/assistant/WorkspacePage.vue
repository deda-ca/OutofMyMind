<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import PageHeader from '../../components/PageHeader.vue';
import SidePanel from '../../components/SidePanel.vue';
import ReadAloudText from '../../components/ReadAloudText.vue';
import { onWorkspaceEvent } from '../../alerts.ts';
import { closeNarrowPanel } from '../../components/side-panel.ts';
import type { ReadKey, ReadSource } from '../../components/read-aloud.ts';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import { useScreen, type PageAction } from '../../screen.ts';
import { textSizeActions } from '../../page-actions.ts';
import { useSpeech } from '../../speech.ts';
import { speedKeyStep } from '../ai/common/voice-settings.ts';
import VoiceButton from '../ai/VoiceButton.vue';
import { readingStats } from '../app/common/reading.ts';
import TextSizeButtons from '../../components/TextSizeButtons.vue';
import { useTextSize } from '../../components/text-size.ts';
import { formatBytes } from '../system/common/maintenance.ts';
import WorkspaceTree from './WorkspaceTree.vue';
import WorkspaceFileHistory from './WorkspaceFileHistory.vue';
import WorkspaceTrash from './WorkspaceTrash.vue';
import {
    FILE_MAX_BYTES,
    LAST_KEY,
    ZOOM_KEY,
    baseName,
    buildTree,
    createFileImages,
    createWorkspaceStore,
    fillImage,
    markMissing,
    fileKey,
    workspaceScreen,
    fileType,
    folderPaths,
    isMarkdown,
    loadExpanded,
    mediaKind,
    parentFolders,
    resolveFilePath,
    saveExpanded,
    toggleTask,
    viewText
} from './common/workspace.ts';

/**
 * Assistant → Workspace (docs/workspace.md): the files Jarvis keeps (the data folder's `workspace/`), as a tree in the right-hand
 * panel, and the one open shown as on Read aloud: read aloud with the sentence and word highlighted, a double click to
 * read from a word, and Edit to change it (saved as you go). `/assistant/workspace?path=recipes/soup.md` opens a file;
 * coming back opens the last one, and the folders open stay open.
 */
const route = useRoute();
const router = useRouter();
const store = createWorkspaceStore(api.workspace);
const state = store.state;
const { reader, voice } = useSpeech();
// Leaving the screen, or closing the page, leaves the file: what autosave wrote since its last version is made one
// (docs/ledger-db.md, When a version is made).
onUnmounted(() => void store.leave());
const onPageHide = () => void store.leave();
onMounted(() => window.addEventListener('pagehide', onPageHide));
onUnmounted(() => window.removeEventListener('pagehide', onPageHide));
const images = createFileImages((at) => api.workspace.image(at));
onUnmounted(images.clear);
// Jarvis changed a file: the tree, and the open file if it is the one (docs/workspace.md, A change made meanwhile).
const stopFileEvents = onWorkspaceEvent((at) => {
    images.forget(at);
    void store.changed(at, editing.value);
});
onUnmounted(stopFileEvents);

const path = computed(() => state.file?.path ?? null);
// The header shows the open file's path in the workspace: its folders quieter and cut first, then its name.
const title = computed(() => path.value ?? t('menu.item.workspace'));
const folders = computed(() => (path.value ? path.value.slice(0, path.value.length - baseName(path.value).length) : ''));

// A button by the path copies it (a check for a moment after).
const pathCopied = ref(false);
async function copyPath(): Promise<void> {
    if (!path.value) return;
    try {
        await navigator.clipboard.writeText(path.value);
        pathCopied.value = true;
        setTimeout(() => (pathCopied.value = false), 1500);
    } catch {
        // No clipboard (an insecure page, or denied): the path is on screen to copy by hand.
    }
}

// The tree: which folders are open, remembered in this browser.
const expanded = ref(loadExpanded());
function setExpanded(paths: Iterable<string>): void {
    expanded.value = new Set(paths);
    saveExpanded(expanded.value);
}
function toggle(folder: string): void {
    const next = new Set(expanded.value);
    if (!next.delete(folder)) next.add(folder);
    setExpanded(next);
}
const expandAll = () => setExpanded(folderPaths(buildTree(state.entries)));
const collapseAll = () => setExpanded([]);

/** A file, to the reader: its path. Nothing is open: a key no text has. */
const key = computed<ReadKey>(() => fileKey(path.value ?? ''));
const reading = computed(() => reader.key.value === key.value);
const paused = computed(() => reading.value && reader.paused.value);
const playing = computed(() => reading.value && !reader.paused.value);
const idle = computed(() => reader.key.value === null);
const canSpeak = computed(() => voice.speaker() !== null);
const speechError = ref('');

/** The open file as the reader takes it. Where reading is isn't kept: a file opens at its start. */
function source(): ReadSource {
    const at = path.value!;
    return {
        key: fileKey(at),
        title: baseName(at),
        route: { name: 'assistant-workspace', query: { path: at } },
        error: (error) => (speechError.value = errorMessage(error))
    };
}

// Where reading is: the reader's mark on this file, else the top.
const spoken = computed(() => reader.spoken(key.value));
const sentence = computed(() => {
    const mark = reader.mark.value;
    return mark && mark.key === key.value ? mark.sentence : 0;
});
const stats = computed(() => readingStats(spoken.value, sentence.value, voice.state.speed));
const statsText = computed(() => {
    const s = stats.value;
    if (!s.sentences) return '';
    const left = s.minutesLeft < 1 ? t('app.reading.statsUnderMinute') : t('app.reading.statsMinutes', { minutes: Math.round(s.minutesLeft) });
    return [
        t('app.reading.statsSentence', { sentence: s.sentence, sentences: s.sentences }),
        t('app.reading.statsPercent', { percent: s.percent }),
        left,
        t('app.reading.statsWords', { words: s.words.toLocaleString() })
    ].join(' · ');
});

function sentenceStart(index: number): number {
    const starts = spoken.value?.starts ?? [];
    return starts[Math.max(0, Math.min(index, starts.length - 1))] ?? 0;
}

function play(): void {
    if (!canSpeak.value || !spoken.value?.words.length || !state.file) return;
    if (paused.value) return reader.resume();
    if (reading.value) return reader.pause();
    speechError.value = '';
    void reader.readFrom(source(), sentenceStart(sentence.value));
}

function stop(): void {
    if (reading.value) reader.stop();
    else if (idle.value) reader.cue(key.value, 0);
}

function step(delta: number): void {
    if (reading.value) return reader.step(delta);
    const count = spoken.value?.starts.length ?? 0;
    if (!count || !idle.value) return;
    reader.cue(key.value, sentenceStart(Math.max(0, Math.min(count - 1, sentence.value + delta))));
}

/** A double click on a word: read from there. */
function seek(word: number): void {
    if (!canSpeak.value || !state.file) {
        if (idle.value) reader.cue(key.value, word);
        return;
    }
    speechError.value = '';
    void reader.readFrom(source(), word);
}

function stopReading(): void {
    if (reading.value) reader.stop();
}

// Images and links in a file (docs/workspace.md, Images and links): a path in the workspace, from the file's own folder or
// from the top. An image is fetched and shown in place; a link to a file opens it here.
const fileSet = computed(() => new Set(state.entries.filter((entry) => !entry.folder).map((entry) => entry.path)));
const resolve = (href: string): string | null => (state.file ? resolveFilePath(state.file.path, href, (at) => fileSet.value.has(at)) : null);
/** A link to a file that isn't there, or a box that can't be ticked. */
const notice = ref('');

/** The text is on screen: each image placeholder gets its image, or says it isn't there. */
function fillImages(root: HTMLElement): void {
    for (const holder of root.querySelectorAll<HTMLElement>('.md-image:not([data-filled])')) {
        holder.dataset.filled = '';
        const found = resolve(holder.dataset.src ?? '');
        if (!found) {
            markMissing(holder);
            continue;
        }
        const media = mediaKind(found);
        if (media) {
            // `![Talk](talk.mp4)`: a player in place, streamed from its link (docs/workspace.md, Audio and video).
            api.workspace.mediaUrl(found).then(
                ({ url }) => {
                    const player = document.createElement(media);
                    player.controls = true;
                    player.preload = 'metadata';
                    player.src = url;
                    player.title = holder.getAttribute('aria-label') || found;
                    player.addEventListener('play', stopReading);
                    holder.replaceChildren(player);
                },
                () => markMissing(holder)
            );
            continue;
        }
        fillImage(holder, images.url(found));
    }
}

/** An image file open on its own: its object URL, once fetched. */
const imageUrl = ref('');
watch(
    () => (state.image ? state.file?.path : null),
    async (at) => {
        imageUrl.value = '';
        if (!at) return;
        try {
            const url = await images.url(at);
            if (state.file?.path === at) imageUrl.value = url;
        } catch (error) {
            if (state.file?.path === at) state.error = errorMessage(error);
        }
    }
);

/**
 * An audio or video file open on its own (docs/workspace.md, Audio and video): played from a URL with a link token for it,
 * which the server sends in pieces, so it starts at once and seeks. A refused request (the token ran out during a long
 * pause) gets a new URL once, from where it was; a second failure is the browser not playing this type.
 */
const mediaUrl = ref('');
const player = useTemplateRef<HTMLMediaElement>('player');
let mediaRetried = false;
async function loadMedia(at: string, resumeAt = 0): Promise<void> {
    try {
        const { url } = await api.workspace.mediaUrl(at);
        if (state.file?.path !== at) return;
        mediaUrl.value = url;
        if (resumeAt > 0) {
            await nextTick();
            if (player.value) player.value.currentTime = resumeAt;
        }
    } catch (error) {
        if (state.file?.path === at) state.error = errorMessage(error);
    }
}
watch(
    () => (state.media ? state.file?.path : null),
    (at) => {
        mediaUrl.value = '';
        mediaRetried = false;
        if (at) void loadMedia(at);
    }
);
function onMediaError(): void {
    const at = state.file?.path;
    if (!at || !mediaUrl.value) return;
    if (!mediaRetried) {
        mediaRetried = true;
        void loadMedia(at, player.value?.currentTime ?? 0);
        return;
    }
    state.error = t('assistant.workspace.mediaFailed', { type: fileType(at) });
}

/** A task's box (`- [ ] eggs`) was clicked: its line is ticked or unticked, and saved as an edit is. */
function tick(box: HTMLElement, viewer: HTMLElement): void {
    if (!state.file) return;
    const boxes = [...viewer.querySelectorAll<HTMLElement>('.md-task')];
    const text = toggleTask(state.text, boxes.indexOf(box), boxes.length);
    if (text === null) {
        notice.value = t('assistant.workspace.taskMismatch');
        return;
    }
    notice.value = '';
    store.edit(text);
}

/** The task's box clicked or keyed (Space, Enter), if that is what it was on. */
function taskBox(event: Event): HTMLElement | null {
    return (event.target as Element | null)?.closest<HTMLElement>('.md-task[tabindex]') ?? null;
}

function onViewerKeydown(event: KeyboardEvent): void {
    const box = taskBox(event);
    if (!box || (event.key !== ' ' && event.key !== 'Enter')) return;
    event.preventDefault();
    tick(box, event.currentTarget as HTMLElement);
}

/**
 * A click on a link in a file: another file opens here (and shows in the tree); a web address opens in a new tab. On a
 * task's box: it is ticked.
 */
function onViewerClick(event: MouseEvent): void {
    const box = taskBox(event);
    if (box) return tick(box, event.currentTarget as HTMLElement);
    const link = (event.target as Element | null)?.closest<HTMLAnchorElement>('a[href]');
    const href = link?.getAttribute('href');
    if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) return;
    event.preventDefault();
    if (href.startsWith('#')) return;
    const found = resolve(href);
    if (found) openFile(found);
    else notice.value = t('assistant.workspace.linkMissing', { path: href });
}

// Editing: the text in a box, saved as you go.
const editing = ref(false);
const editor = useTemplateRef<HTMLTextAreaElement>('editor');

async function startEditing(): Promise<void> {
    stopReading();
    editing.value = true;
    await nextTick();
    editor.value?.focus();
}

function doneEditing(): void {
    editing.value = false;
    void store.flush();
}

// Save (Ctrl+S): a version of the file in its history, to go back to; autosave keeps the text safe meanwhile but makes
// none. Saved shows for a moment after.
const canSave = computed(() => !!state.file && !state.image && !state.media && !state.other && !state.conflict);
const savedShown = ref(false);
let savedTimer: ReturnType<typeof setTimeout> | null = null;
watch(
    () => state.versionedAt,
    () => {
        savedShown.value = true;
        if (savedTimer) clearTimeout(savedTimer);
        savedTimer = setTimeout(() => (savedShown.value = false), 1500);
    }
);
onUnmounted(() => savedTimer && clearTimeout(savedTimer));
function saveVersion(): void {
    if (canSave.value) void store.saveVersion();
}
/** Ctrl+S (⌘S) saves a version, in the editor too, instead of the browser's Save page. */
function onSaveKey(event: KeyboardEvent): void {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 's') return;
    event.preventDefault();
    saveVersion();
}
onMounted(() => window.addEventListener('keydown', onSaveKey));
onUnmounted(() => window.removeEventListener('keydown', onSaveKey));

// The file's History, in place of the file: its versions, what each changed, Undo and Restore.
const historyOpen = ref(false);

// The Trash, in place of the file (docs/workspace.md, Trash): the deleted files, Restore and Empty trash.
const trashOpen = ref(false);
function toggleTrash(): void {
    trashOpen.value = !trashOpen.value;
    if (trashOpen.value) {
        historyOpen.value = false;
        stopReading();
        closeNarrowPanel();
    }
}
/** A file restored: the tree again, and the file opened. */
async function restored(at: string): Promise<void> {
    trashOpen.value = false;
    await store.loadList();
    openFile(at);
}

// The text size: A− and A+, remembered in this browser (shared with Read aloud and To-do, its own key).
const { zoom, setZoom } = useTextSize(ZOOM_KEY);

// Keys, outside the text box: Space plays or pauses, ← and → move a sentence, + and − change the text size. With audio or
// video open, Space plays or pauses it and ← and → go back or forward 5 seconds.
const MEDIA_STEP_S = 5;
function playMedia(): void {
    const media = player.value;
    if (!media) return;
    if (media.paused) void media.play().catch(() => undefined);
    else media.pause();
}
function seekMedia(by: number): void {
    const media = player.value;
    if (media) media.currentTime = Math.max(0, media.currentTime + by);
}
function onKeydown(event: KeyboardEvent): void {
    if (editing.value || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, select, button, video, audio, [role="checkbox"], [contenteditable="true"]')) return;
    const speed = state.media ? 0 : speedKeyStep(event);
    if (speed) {
        event.preventDefault();
        void voice.stepSpeed(speed);
        return;
    }
    const actions: Record<string, () => void> = state.media
        ? { ' ': playMedia, ArrowLeft: () => seekMedia(-MEDIA_STEP_S), ArrowRight: () => seekMedia(MEDIA_STEP_S) }
        : { ' ': play, ArrowLeft: () => step(-1), ArrowRight: () => step(1), '+': () => setZoom(1), '=': () => setZoom(1), '-': () => setZoom(-1) };
    const action = actions[event.key];
    if (!action) return;
    event.preventDefault();
    action();
}
onMounted(() => window.addEventListener('keydown', onKeydown));
onUnmounted(() => window.removeEventListener('keydown', onKeydown));

// The open file follows the URL (`?path=`), and is remembered for next time.
const routePath = computed(() => (typeof route.query.path === 'string' && route.query.path ? route.query.path : null));
watch(
    routePath,
    async (at) => {
        if (at !== null && at === path.value) return;
        stopReading();
        editing.value = false;
        historyOpen.value = false;
        trashOpen.value = false;
        speechError.value = '';
        notice.value = '';
        await store.open(at);
        if (!at) return;
        // The folders it is in open, so it shows in the tree.
        const parents = parentFolders(at).filter((folder) => !expanded.value.has(folder));
        if (parents.length) setExpanded([...expanded.value, ...parents]);
        try {
            if (state.file) localStorage.setItem(LAST_KEY, at);
        } catch {
            // Not remembered: nothing opens next time.
        }
    },
    { immediate: true }
);

/** Coming back to Files opens the last file, if it is still there. */
async function openLast(): Promise<void> {
    await store.loadList();
    if (routePath.value !== null) return;
    let last: string | null = null;
    try {
        last = localStorage.getItem(LAST_KEY);
    } catch {
        // No storage: nothing opens.
    }
    if (last && state.entries.some((entry) => !entry.folder && entry.path === last)) void router.replace({ name: 'assistant-workspace', query: { path: last } });
}
onMounted(() => {
    void openLast();
    void voice.load();
});

function openFile(at: string): void {
    closeNarrowPanel();
    if (at !== routePath.value) void router.push({ name: 'assistant-workspace', query: { path: at } });
}

/** The list again, from the server (a file Jarvis just wrote), and the open file if nothing waits to be saved. */
async function refresh(): Promise<void> {
    await store.loadList();
    if (state.file && !state.dirty && !editing.value) {
        const at = state.file.path;
        state.file = null;
        await store.open(at);
    }
}

// What Jarvis can do here (docs/bubble.md, Step 5): the tree's two buttons, and the text size.
function screenActions(): PageAction[] {
    const folders = folderPaths(buildTree(state.entries));
    const tree: PageAction[] = folders.length
        ? [
              {
                  id: 'expand-folders',
                  about: 'Opens every folder in the tree of files.',
                  run: () => {
                      expandAll();
                      return `Opened ${folders.length} folder${folders.length === 1 ? '' : 's'}.`;
                  }
              },
              {
                  id: 'collapse-folders',
                  about: 'Closes every folder in the tree of files.',
                  run: () => {
                      collapseAll();
                      return 'Closed every folder.';
                  }
              }
          ]
        : [];
    return [...tree, ...textSizeActions(setZoom)];
}

useScreen(() => (state.loading ? null : { ...workspaceScreen(state.file, state.text, editing.value, state.other, state.media), actions: screenActions() }));
</script>

<template>
    <div class="d-flex flex-column flex-grow-1 min-h-0 overflow-hidden">
        <PageHeader :title="title" :icon="ICONS.workspace" truncate>
            <template v-if="path" #title>
                <span v-if="folders" class="file-folders text-truncate fw-normal fg-3">{{ folders }}</span><span class="text-truncate">{{ baseName(path) }}</span>
            </template>
            <template v-if="path" #after-title>
                <button
                    type="button"
                    class="btn-text btn-icon btn-sm flex-shrink-0"
                    :aria-label="t('assistant.workspace.copyPath')"
                    :title="pathCopied ? t('assistant.workspace.pathCopied') : t('assistant.workspace.copyPath')"
                    @click="copyPath"
                >
                    <i class="fa-solid" :class="pathCopied ? 'fa-check fg-success' : 'fa-copy'" aria-hidden="true"></i>
                </button>
            </template>
        </PageHeader>

        <!-- The player, where it is, then the voice, the text size, and editing. -->
        <div class="d-flex flex-wrap align-items-center gap-2 pb-2 border-bottom">
            <div class="btn-group" role="group" :aria-label="t('app.reading.player')">
                <button
                    type="button"
                    class="btn-outline theme-secondary btn-sm"
                    :disabled="editing || !stats.sentences || sentence === 0"
                    :title="t('app.reading.previous')"
                    :aria-label="t('app.reading.previous')"
                    @click="step(-1)"
                >
                    <i class="fa-solid fa-backward-step" aria-hidden="true"></i>
                </button>
                <button type="button" class="btn-solid theme-primary btn-sm play-button" :disabled="editing || !stats.sentences || !canSpeak" :title="t('app.reading.playTitle')" @click="play">
                    <i class="fa-solid me-1" :class="playing ? 'fa-pause' : 'fa-play'" aria-hidden="true"></i
                    >{{ playing ? t('app.reading.pause') : paused ? t('app.reading.resume') : t('app.reading.play') }}
                </button>
                <button
                    type="button"
                    class="btn-outline theme-secondary btn-sm"
                    :disabled="!reading && sentence === 0"
                    :title="t('app.reading.stop')"
                    :aria-label="t('app.reading.stop')"
                    @click="stop"
                >
                    <i class="fa-solid fa-stop" aria-hidden="true"></i>
                </button>
                <button
                    type="button"
                    class="btn-outline theme-secondary btn-sm"
                    :disabled="editing || !stats.sentences || sentence >= stats.sentences - 1"
                    :title="t('app.reading.next')"
                    :aria-label="t('app.reading.next')"
                    @click="step(1)"
                >
                    <i class="fa-solid fa-forward-step" aria-hidden="true"></i>
                </button>
            </div>
            <span class="text-sm fg-2" role="status">{{ statsText }}</span>
            <span class="flex-grow-1"></span>
            <span v-if="state.file && state.dirty" class="text-sm fg-2">{{ t('assistant.workspace.saving') }}</span>
            <span v-else-if="savedShown" class="text-sm fg-success" role="status"><i class="fa-solid fa-check me-1" aria-hidden="true"></i>{{ t('assistant.workspace.saved') }}</span>
            <VoiceButton id-prefix="file" placement="bottom-end" />
            <TextSizeButtons :zoom="zoom" @step="setZoom" />
            <button type="button" class="btn-outline theme-secondary btn-sm" :disabled="!canSave" :title="t('assistant.workspace.saveTitle')" @click="saveVersion">
                <i class="fa-solid fa-floppy-disk me-1" aria-hidden="true"></i>{{ t('assistant.workspace.save') }}
            </button>
            <button
                type="button"
                class="btn-outline theme-secondary btn-sm"
                :class="{ active: historyOpen }"
                :disabled="!state.file"
                :aria-pressed="historyOpen"
                :title="t('assistant.workspace.historyTitle')"
                @click="
                    historyOpen = !historyOpen;
                    trashOpen = false;
                "
            >
                <i class="fa-solid fa-clock-rotate-left me-1" aria-hidden="true"></i>{{ t('assistant.workspace.history') }}
            </button>
            <button v-if="editing" type="button" class="btn-solid theme-primary btn-sm" :title="t('assistant.workspace.doneTitle')" @click="doneEditing">
                <i class="fa-solid fa-check me-1" aria-hidden="true"></i>{{ t('app.reading.done') }}
            </button>
            <button
                v-else
                type="button"
                class="btn-outline theme-primary btn-sm"
                :disabled="!state.file || state.image || !!state.media || state.other"
                :title="t('assistant.workspace.editTitle')"
                @click="startEditing"
            >
                <i class="fa-solid fa-pen me-1" aria-hidden="true"></i>{{ t('app.reading.edit') }}
            </button>
        </div>

        <div v-if="state.conflict" class="alert theme-warning py-2 mt-2 mb-0 d-flex flex-wrap align-items-center gap-2" role="alert">
            <span class="flex-grow-1">{{ t('api.workspace.changed', { name: state.file?.path ?? '' }) }} {{ t('assistant.workspace.conflictChoice') }}</span>
            <button type="button" class="btn-outline theme-secondary btn-sm" @click="store.reload">{{ t('assistant.workspace.reload') }}</button>
            <button type="button" class="btn-solid theme-warning btn-sm" @click="store.keepMine">{{ t('assistant.workspace.keepMine') }}</button>
        </div>
        <div v-if="state.error" class="alert theme-danger py-2 mt-2 mb-0" role="alert">{{ state.error }}</div>
        <div v-if="notice" class="alert theme-warning py-2 mt-2 mb-0" role="status">{{ notice }}</div>
        <div v-if="speechError || voice.state.error" class="alert theme-warning py-2 mt-2 mb-0" role="status">
            <i class="fa-solid fa-volume-xmark me-1" aria-hidden="true"></i>{{ speechError || voice.state.error }}
        </div>
        <p v-else-if="voice.state.loaded && !canSpeak" class="form-text mt-2 mb-0">{{ t('app.reading.noSpeech') }}</p>

        <div class="flex-grow-1 min-h-0 overflow-auto pt-3" :style="{ fontSize: `${zoom}rem` }">
            <WorkspaceTrash v-if="trashOpen" class="file-text" @close="trashOpen = false" @restored="restored" />
            <WorkspaceFileHistory v-else-if="historyOpen && state.file" class="file-text" :path="state.file.path" @close="historyOpen = false" />
            <p v-else-if="state.loading" class="fg-2">{{ t('app.reading.loading') }}</p>
            <p v-else-if="!state.file && !state.error" class="fg-2">{{ state.entries.length ? t('assistant.workspace.pick') : t('assistant.workspace.noFiles') }}</p>
            <template v-else-if="state.file && editing">
                <label for="file-text" class="visually-hidden">{{ t('assistant.workspace.textLabel', { name: state.file.path }) }}</label>
                <textarea
                    id="file-text"
                    ref="editor"
                    class="form-control file-editor"
                    :class="{ 'font-monospace': !isMarkdown(state.file.path) }"
                    :maxlength="FILE_MAX_BYTES"
                    :value="state.text"
                    spellcheck="true"
                    @input="store.edit(($event.target as HTMLTextAreaElement).value)"
                ></textarea>
            </template>
            <div v-else-if="state.file && state.other" class="file-text">
                <div class="d-flex align-items-center gap-3">
                    <i class="fa-solid fa-file fa-2x fg-2" aria-hidden="true"></i>
                    <div>
                        <div class="fw-semibold">{{ baseName(state.file.path) }}</div>
                        <div class="text-sm fg-2">
                            {{ fileType(state.file.path) ? t('assistant.workspace.otherType', { type: fileType(state.file.path) }) : t('assistant.workspace.otherNoType') }} ·
                            {{ formatBytes(state.file.bytes) }}
                        </div>
                    </div>
                </div>
                <p class="form-text mt-3">{{ t('assistant.workspace.otherHint') }}</p>
            </div>
            <div v-else-if="state.file && state.media" class="file-media">
                <video
                    v-if="state.media === 'video' && mediaUrl"
                    ref="player"
                    :src="mediaUrl"
                    :title="state.file.path"
                    class="file-video"
                    controls
                    preload="metadata"
                    @play="stopReading"
                    @error="onMediaError"
                ></video>
                <audio v-else-if="mediaUrl" ref="player" :src="mediaUrl" :title="state.file.path" class="file-audio" controls preload="metadata" @play="stopReading" @error="onMediaError"></audio>
                <p class="form-text mt-3">{{ t('assistant.workspace.mediaHint') }}</p>
            </div>
            <div v-else-if="state.file && state.image" class="file-text">
                <img v-if="imageUrl" :src="imageUrl" :alt="state.file.path" class="file-image" />
            </div>
            <div v-else-if="state.file" class="file-text" @click="onViewerClick" @keydown="onViewerKeydown">
                <p v-if="!state.text.trim()" class="fg-2 fst-italic">{{ t('assistant.workspace.empty') }}</p>
                <ReadAloudText v-else :text="viewText(state.file.path, state.text)" :reader="reader" :read-key="key" seekable file @seek="seek" @rendered="fillImages" />
                <p class="form-text mt-4">{{ t('assistant.workspace.hint') }}</p>
            </div>
        </div>

        <SidePanel :title="t('assistant.workspace.treeTitle')">
            <template #actions>
                <div class="btn-group" role="group">
                    <button type="button" class="btn-text btn-icon btn-sm" :title="t('assistant.workspace.expandAll')" :aria-label="t('assistant.workspace.expandAll')" @click="expandAll">
                        <i class="fa-solid fa-angles-down" aria-hidden="true"></i>
                    </button>
                    <button type="button" class="btn-text btn-icon btn-sm" :title="t('assistant.workspace.collapseAll')" :aria-label="t('assistant.workspace.collapseAll')" @click="collapseAll">
                        <i class="fa-solid fa-angles-up" aria-hidden="true"></i>
                    </button>
                    <button type="button" class="btn-text btn-icon btn-sm" :title="t('assistant.workspace.refresh')" :aria-label="t('assistant.workspace.refresh')" @click="refresh">
                        <i class="fa-solid fa-rotate" aria-hidden="true"></i>
                    </button>
                    <button
                        type="button"
                        class="btn-text btn-icon btn-sm"
                        :class="{ active: trashOpen }"
                        :aria-pressed="trashOpen"
                        :title="t('assistant.workspace.trashTitle')"
                        :aria-label="t('assistant.workspace.trash')"
                        @click="toggleTrash"
                    >
                        <i class="fa-solid fa-trash-can" aria-hidden="true"></i>
                    </button>
                </div>
            </template>
            <WorkspaceTree :store="store" :expanded="expanded" :active-path="path" @open="openFile" @toggle="toggle" />
        </SidePanel>
    </div>
</template>

<style scoped>
/* The path in the header: its folders give way long before its name. */
.file-folders {
    flex-shrink: 1000;
}

.file-text {
    max-width: 48em;
    line-height: 1.65;
}

.file-image,
.file-text :deep(.md-image img) {
    display: block;
    max-width: 100%;
    max-height: 70vh;
    margin-block: 0.5em;
    border-radius: 0.375rem;
}

/* A video fills the width it has, below the toolbar; audio is a bar. */
.file-media {
    max-width: 64em;
}

.file-video,
.file-text :deep(.md-image video) {
    display: block;
    width: 100%;
    max-height: 75vh;
    background: #000;
    border-radius: 0.375rem;
}

.file-audio,
.file-text :deep(.md-image audio) {
    display: block;
    width: 100%;
    max-width: 40em;
    margin-block: 0.5em;
}

/* An image that isn't in the folder: a small broken-image mark, its path in the title. */
.file-text :deep(.md-image.is-missing)::before {
    content: '\f03e';
    font-family: 'Font Awesome 7 Free', 'Font Awesome 6 Free';
    font-weight: 900;
    opacity: 0.4;
}

.file-editor {
    height: 100%;
    min-height: 12rem;
    resize: none;
    font-size: inherit;
    line-height: 1.6;
}

.play-button {
    min-width: 6.5rem;
}
</style>
