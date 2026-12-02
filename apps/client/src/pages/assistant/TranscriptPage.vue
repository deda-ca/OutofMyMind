<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ApiError, type Id, type PersonView, type ShownSpeaker, type TranscriptItem, type TranscriptSummary, type TranscriptView } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import { onScreenEvent, onTranscriptEvent } from '../../alerts.ts';
import MarkdownText from '../../components/MarkdownText.vue';
import PageHeader from '../../components/PageHeader.vue';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import { scribe, setRecord, useScribe } from '../../scribe.ts';

/**
 * Assistant → Transcripts (docs/scribe.md): what Jarvis heard while it listened hands-free, a day at a time, as a
 * transcription sheet: when, who, what. Today's grows as things are said. A line plays its recording, and can be given to
 * someone else (or back); a numbered speaker can be named from here. Off the record and back on, here or by voice.
 */
const route = useRoute();
const router = useRouter();
useScribe();

const transcripts = ref<TranscriptSummary[]>([]);
const view = ref<TranscriptView | null>(null);
const error = ref('');
const loaded = ref(false);
const query = ref('');
const sheet = useTemplateRef<HTMLElement>('sheet');

const routeId = computed<Id | null>(() => (typeof route.params.id === 'string' && route.params.id ? Number(route.params.id) : null));
/** Newest day first; a day's meetings after it, in the order they started. */
const shown = computed(() =>
    transcripts.value
        .filter((item) => !item.deletedAt)
        .sort((a, b) => b.date.localeCompare(a.date) || Number(a.kind === 'meeting') - Number(b.kind === 'meeting') || a.startedAt.localeCompare(b.startedAt))
);
const deleted = computed(() => transcripts.value.filter((item) => item.deletedAt));
/** The transcript open: the one in the address, else the newest. */
const openId = computed<Id | null>(() => routeId.value ?? scribe.meeting?._id ?? shown.value[0]?._id ?? null);

async function loadList(): Promise<void> {
    try {
        const list = await api.transcript.list(query.value.trim() ? { q: query.value.trim() } : {});
        transcripts.value = list.transcripts;
        Object.assign(scribe, list.record, { loaded: true });
        error.value = '';
    } catch (caught) {
        error.value = errorMessage(caught);
    }
    loaded.value = true;
}

async function loadView(scroll = false): Promise<void> {
    const id = openId.value;
    if (id === null) {
        view.value = null;
        return;
    }
    try {
        view.value = await api.transcript.get(id);
        error.value = '';
        if (scroll) await scrollToEnd();
    } catch (caught) {
        view.value = null;
        error.value = errorMessage(caught);
    }
}

// The sheet follows what is said while it is at its end; scrolled up, it stays where it is.
const atEnd = ref(true);
function onScroll(): void {
    const element = sheet.value;
    if (element) atEnd.value = element.scrollHeight - element.scrollTop - element.clientHeight < 60;
}
async function scrollToEnd(): Promise<void> {
    await nextTick();
    const element = sheet.value;
    if (element) element.scrollTop = element.scrollHeight;
    atEnd.value = true;
}

let listTimer: ReturnType<typeof setTimeout> | null = null;
/** The list again, a moment after the last change (lines come every few seconds). */
function reloadListSoon(): void {
    if (listTimer) clearTimeout(listTimer);
    listTimer = setTimeout(() => void loadList(), 1500);
}

let stopTranscript: (() => void) | null = null;
let stopPeople: (() => void) | null = null;
onMounted(async () => {
    await loadList();
    await loadView(true);
    stopTranscript = onTranscriptEvent((transcript, item) => {
        reloadListSoon();
        if (transcript === null || transcript !== openId.value) {
            // A new day's transcript: open it, when the newest was open.
            if (transcript === null && routeId.value === null) void loadList().then(() => loadView(true));
            return;
        }
        if (item && view.value) {
            const follow = atEnd.value;
            view.value.items.push(item);
            if (follow) void scrollToEnd();
        } else void loadView();
    });
    // A person named, merged or ignored: the names change.
    stopPeople = onScreenEvent('person', () => {
        people.value = null;
        void loadView();
        reloadListSoon();
    });
});
onUnmounted(() => {
    stopTranscript?.();
    stopPeople?.();
    if (listTimer) clearTimeout(listTimer);
    stopPlaying();
});
watch(openId, () => {
    editing.value = null;
    void loadView(true);
});

let searchTimer: ReturnType<typeof setTimeout> | null = null;
watch(query, () => {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => void loadList(), 300);
});

function open(id: Id): void {
    void router.push({ name: 'assistant-transcript', params: { id } });
}

// What a transcript is called: its title, or its day ("Today").
const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
function dayOf(date: string): string {
    const [year, month, day] = date.split('-').map(Number);
    const at = new Date(year!, month! - 1, day!);
    const today = new Date();
    if (at.toDateString() === today.toDateString()) return t('assistant.transcript.today');
    return dayFormat.format(at);
}
const nameOf = (transcript: TranscriptSummary) => transcript.title ?? dayOf(transcript.date);
const title = computed(() => (view.value ? nameOf(view.value.transcript) : t('menu.item.transcript')));
const clock = (at: string) => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const until = computed(() => (scribe.offUntil ? new Date(scribe.offUntil).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : ''));

// Who said a line: their name, "You", "Jarvis", or "?" (not sure); a guess has a "?"; a colour per person.
function speakerLabel(speaker: ShownSpeaker): string {
    if (speaker.who === 'owner') return speaker.sure ? t('assistant.transcript.you') : t('assistant.transcript.guess', { name: t('assistant.transcript.you') });
    if (speaker.who === 'jarvis') return t('assistant.transcript.jarvis');
    if (speaker.who === 'person' && speaker.name) return speaker.sure ? speaker.name : t('assistant.transcript.guess', { name: speaker.name });
    return t('assistant.transcript.unsure');
}
function speakerTitle(item: Extract<TranscriptItem, { type: 'line' }>): string {
    const parts: string[] = [];
    if (item.speaker.who === 'other') parts.push(t('assistant.transcript.unsureTitle'));
    if (item.speaker.score !== null) parts.push(t('assistant.transcript.score', { score: item.speaker.score.toFixed(2) }));
    if (item.changed) parts.push(t('assistant.transcript.changedTitle'));
    return parts.join(' · ');
}
function hue(speaker: ShownSpeaker): number | null {
    if (speaker.who !== 'person' || speaker.person === null) return null;
    return (speaker.person * 137) % 360;
}
/** A person's colour, as a style (none for the others). */
function chipStyle(speaker: ShownSpeaker): Record<string, string> | undefined {
    const value = hue(speaker);
    return value === null ? undefined : { '--speaker-hue': String(value) };
}
const speakerKey = (speaker: ShownSpeaker) => `${speaker.who}:${speaker.person ?? ''}`;
/** A line starts a group when its speaker isn't the one before's. */
function startsGroup(index: number): boolean {
    const items = view.value?.items ?? [];
    const item = items[index];
    const before = items[index - 1];
    return !item || item.type !== 'line' || !before || before.type !== 'line' || speakerKey(before.speaker) !== speakerKey(item.speaker);
}

// Playing a line's recording: one at a time.
const playing = ref<number | null>(null);
let audio: HTMLAudioElement | null = null;
let url: string | null = null;
function stopPlaying(): void {
    audio?.pause();
    audio = null;
    if (url) URL.revokeObjectURL(url);
    url = null;
    playing.value = null;
}
async function play(recording: number): Promise<void> {
    const was = playing.value;
    stopPlaying();
    if (was === recording) return;
    try {
        url = URL.createObjectURL(new Blob([await api.dictation.audio(recording)], { type: 'audio/wav' }));
        audio = new Audio(url);
        playing.value = recording;
        audio.onended = stopPlaying;
        await audio.play();
    } catch (caught) {
        stopPlaying();
        error.value = errorMessage(caught);
    }
}

// Who said a line: given to you, someone, or nobody ("not sure"); a numbered speaker named.
const editing = ref<number | null>(null);
const people = ref<PersonView[] | null>(null);
const choices = computed(() =>
    (people.value ?? []).filter((person) => !person.deletedAt && person.mergedInto === null && !person.ignoredAt).sort((a, b) => Number(b.named) - Number(a.named) || a.name.localeCompare(b.name))
);

async function edit(line: number): Promise<void> {
    editing.value = editing.value === line ? null : line;
    if (editing.value !== null && !people.value) {
        try {
            people.value = (await api.person.view()).people;
        } catch (caught) {
            error.value = errorMessage(caught);
        }
    }
}

function speakerValue(speaker: ShownSpeaker): string {
    if (speaker.who === 'owner') return 'owner';
    if (speaker.who === 'person' && speaker.person !== null) return String(speaker.person);
    return 'other';
}

async function setSpeaker(line: number, event: Event): Promise<void> {
    const id = view.value?.transcript._id;
    const value = (event.target as HTMLSelectElement).value;
    if (id === undefined) return;
    const input = value === 'owner' ? { who: 'owner' as const } : value === 'other' ? { who: 'other' as const } : { who: 'person' as const, person: Number(value) };
    try {
        await api.transcript.setSpeaker(id, line, input);
        editing.value = null;
        await loadView();
    } catch (caught) {
        error.value = errorMessage(caught);
    }
}

async function nameSpeaker(speaker: ShownSpeaker): Promise<void> {
    if (speaker.person === null || !speaker.name) return;
    const name = window.prompt(t('assistant.transcript.namePrompt', { name: speaker.name }), '')?.trim();
    if (!name) return;
    try {
        await api.person.update(speaker.person, { name });
        editing.value = null;
        people.value = null;
        await loadView();
    } catch (caught) {
        error.value = caught instanceof ApiError && caught.key === 'api.person.nameTaken' ? t('assistant.transcript.nameTaken', { name }) : errorMessage(caught);
    }
}
const unnamed = (speaker: ShownSpeaker) => speaker.who === 'person' && speaker.person !== null && (people.value ?? []).some((person) => person._id === speaker.person && !person.named);

// The transcript: a title, deleted and restored; off the record and back on.
async function rename(): Promise<void> {
    const transcript = view.value?.transcript;
    if (!transcript) return;
    const name = window.prompt(t('assistant.transcript.renamePrompt', { day: dayOf(transcript.date) }), transcript.title ?? '')?.trim();
    if (!name || name === transcript.title) return;
    await change(() => api.transcript.update(transcript._id, { title: name }));
}
async function setDeleted(transcript: TranscriptSummary, deleted: boolean): Promise<void> {
    if (deleted && !window.confirm(t('assistant.transcript.deleteConfirm', { day: nameOf(transcript) }))) return;
    await change(() => api.transcript.update(transcript._id, { deleted }));
    if (deleted && routeId.value === transcript._id) void router.push({ name: 'assistant-transcript' });
}
async function change(task: () => Promise<unknown>): Promise<void> {
    try {
        await task();
    } catch (caught) {
        error.value = errorMessage(caught);
    }
    await loadList();
    await loadView();
}
// Meetings: started (with a title) and ended here, as by voice.
const time = (at: string) => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
function meetingText(meeting: { title: string | null; startedAt: string; endedAt: string; open: boolean }): string {
    const title = meeting.title ?? '';
    return meeting.open
        ? t('assistant.transcript.meetingGoing', { title, from: time(meeting.startedAt) })
        : t('assistant.transcript.meetingItem', { title, from: time(meeting.startedAt), to: time(meeting.endedAt) });
}
async function startMeeting(): Promise<void> {
    const title = window.prompt(t('assistant.transcript.startMeetingPrompt'), '')?.trim();
    if (!title) return;
    try {
        const { _id } = await api.transcript.startMeeting(title);
        await loadList();
        open(_id);
    } catch (caught) {
        error.value = errorMessage(caught);
    }
}
async function endMeeting(): Promise<void> {
    await change(() => api.transcript.endMeeting());
}

async function toggleRecord(): Promise<void> {
    try {
        await setRecord(!scribe.on);
    } catch (caught) {
        error.value = errorMessage(caught);
    }
}
</script>

<template>
    <div class="d-flex flex-column flex-grow-1 min-h-0 overflow-hidden">
        <PageHeader :title="title" :icon="ICONS.transcript" truncate>
            <template v-if="view">
                <button type="button" class="btn-text btn-icon btn-sm" :title="t('assistant.transcript.rename')" :aria-label="t('assistant.transcript.rename')" @click="rename">
                    <i class="fa-solid fa-pen" aria-hidden="true"></i>
                </button>
                <button
                    type="button"
                    class="btn-text btn-icon btn-sm"
                    :title="t('assistant.transcript.delete')"
                    :aria-label="t('assistant.transcript.delete')"
                    @click="setDeleted(view.transcript, true)"
                >
                    <i class="fa-solid fa-trash" aria-hidden="true"></i>
                </button>
            </template>
        </PageHeader>

        <div class="d-flex flex-wrap align-items-center gap-2 pb-2 border-bottom">
            <span class="text-sm" role="status">
                <i class="fa-solid fa-circle text-xs me-1" :class="scribe.on ? 'record-on' : 'record-off'" aria-hidden="true"></i
                >{{ scribe.on ? t('assistant.transcript.recordOn') : t('assistant.transcript.recordOff', { until }) }}
            </span>
            <button type="button" class="btn-outline theme-secondary btn-sm" :title="scribe.on ? t('assistant.transcript.goOffTitle') : ''" @click="toggleRecord">
                <i class="fa-solid me-1" :class="scribe.on ? 'fa-eye-slash' : 'fa-eye'" aria-hidden="true"></i>{{ scribe.on ? t('assistant.transcript.goOff') : t('assistant.transcript.goOn') }}
            </button>
            <button v-if="!scribe.meeting" type="button" class="btn-outline theme-secondary btn-sm" :title="t('assistant.transcript.startMeetingTitle')" @click="startMeeting">
                <i class="fa-solid fa-people-group me-1" aria-hidden="true"></i>{{ t('assistant.transcript.startMeeting') }}
            </button>
            <template v-else>
                <span class="text-sm fw-semibold"><i class="fa-solid fa-people-group me-1 meeting-on" aria-hidden="true"></i>{{ meetingText(scribe.meeting) }}</span>
                <button type="button" class="btn-solid theme-primary btn-sm" @click="endMeeting">{{ t('assistant.transcript.endMeeting') }}</button>
            </template>
            <span class="flex-grow-1"></span>
            <button v-if="view && !atEnd" type="button" class="btn-text btn-sm" @click="scrollToEnd">
                <i class="fa-solid fa-arrow-down me-1" aria-hidden="true"></i>{{ t('assistant.transcript.jumpLatest') }}
            </button>
        </div>

        <div v-if="error" class="alert theme-danger mt-2 mb-0" role="alert">{{ error }}</div>

        <div class="transcript-layout flex-grow-1 min-h-0">
            <nav class="transcript-list min-h-0 overflow-auto" :aria-label="t('assistant.transcript.list')">
                <div class="p-2">
                    <input
                        v-model="query"
                        type="search"
                        class="form-control form-control-sm"
                        :placeholder="t('assistant.transcript.searchPlaceholder')"
                        :aria-label="t('assistant.transcript.search')"
                    />
                </div>
                <p v-if="loaded && !shown.length" class="text-sm fg-2 m-3">{{ t('assistant.transcript.empty') }}</p>
                <ul class="list-group list-group-flush">
                    <li v-for="item in shown" :key="item._id" class="list-group-item transcript-item" :class="{ 'is-active': item._id === openId, 'is-meeting': item.kind === 'meeting' }">
                        <button type="button" class="transcript-open text-start w-100" :aria-current="item._id === openId ? 'true' : undefined" @click="open(item._id)">
                            <span class="d-block text-truncate fw-semibold"
                                ><i v-if="item.kind === 'meeting'" class="fa-solid fa-people-group text-xs me-1" :class="{ 'meeting-on': item.open }" aria-hidden="true"></i
                                >{{ item.kind === 'meeting' ? meetingText(item) : nameOf(item) }}</span
                            >
                            <span class="d-block text-xs fg-2 text-truncate"
                                >{{ t('assistant.transcript.lines', { count: item.lines }) }}{{ item.names.length ? ` · ${item.names.join(', ')}` : '' }}</span
                            >
                        </button>
                    </li>
                </ul>
                <details v-if="deleted.length" class="m-2">
                    <summary class="text-xs fg-2">{{ t('assistant.transcript.deleted', { count: deleted.length }) }}</summary>
                    <ul class="list-unstyled mb-0 mt-1">
                        <li v-for="item in deleted" :key="item._id" class="d-flex align-items-center gap-2 text-sm py-1">
                            <span class="flex-grow-1 text-truncate text-decoration-line-through">{{ nameOf(item) }}</span>
                            <button type="button" class="btn-text btn-sm" @click="setDeleted(item, false)">{{ t('assistant.transcript.restore') }}</button>
                        </li>
                    </ul>
                </details>
            </nav>

            <section ref="sheet" class="transcript-sheet min-h-0 overflow-auto" :aria-label="title" @scroll="onScroll">
                <p v-if="!loaded" class="fg-2 m-3">{{ t('assistant.transcript.loading') }}</p>
                <p v-else-if="view && !view.items.length" class="fg-2 m-3">{{ t('assistant.transcript.noLines') }}</p>
                <div v-if="view?.transcript.minutes" class="card my-2">
                    <div class="card-header text-sm fw-semibold">{{ t('assistant.transcript.minutes') }}</div>
                    <div class="card-body text-sm">
                        <MarkdownText :text="view.transcript.minutes.text" />
                    </div>
                </div>
                <p v-else-if="view?.transcript.kind === 'meeting' && !view.transcript.open" class="text-xs fg-2 my-2">{{ t('assistant.transcript.minutesHint') }}</p>
                <ol v-if="view" class="list-unstyled mb-0">
                    <template v-for="(item, index) in view.items" :key="item.type === 'line' ? `l${item.line}` : `m${index}`">
                        <li v-if="item.type === 'mark'" class="transcript-mark text-xs fg-2 text-center my-2">
                            <span>{{ item.mark === 'off' ? t('assistant.transcript.markOff') : t('assistant.transcript.markOn') }} · {{ clock(item.at) }}</span>
                        </li>
                        <li v-else-if="item.type === 'meeting'" class="transcript-mark text-sm text-center my-2">
                            <button type="button" class="btn-text btn-sm" @click="open(item.meeting._id)">
                                <i class="fa-solid fa-people-group me-1" :class="{ 'meeting-on': item.meeting.open }" aria-hidden="true"></i>{{ meetingText(item.meeting) }}
                            </button>
                        </li>
                        <li v-else class="transcript-line" :class="{ 'is-first': startsGroup(index), 'is-ignored': item.speaker.ignored, 'is-jarvis': item.speaker.who === 'jarvis' }">
                            <span class="transcript-time text-xs fg-2">{{ clock(item.at) }}</span>
                            <span class="transcript-who">
                                <button
                                    v-if="startsGroup(index) || editing === item.line"
                                    type="button"
                                    class="speaker-chip text-sm fw-semibold"
                                    :class="{ 'is-unsure': !item.speaker.sure }"
                                    :style="chipStyle(item.speaker)"
                                    :title="speakerTitle(item) || t('assistant.transcript.who')"
                                    :disabled="item.speaker.who === 'jarvis'"
                                    @click="edit(item.line)"
                                >
                                    {{ speakerLabel(item.speaker) }}<i v-if="item.changed" class="fa-solid fa-pen text-xs ms-1 fg-2" aria-hidden="true"></i>
                                </button>
                            </span>
                            <span class="transcript-text">
                                {{ item.text }}
                                <button
                                    v-if="item.recording !== null"
                                    type="button"
                                    class="btn-text btn-icon btn-sm transcript-play"
                                    :title="t('assistant.transcript.play')"
                                    :aria-label="t('assistant.transcript.play')"
                                    @click="play(item.recording)"
                                >
                                    <i class="fa-solid" :class="playing === item.recording ? 'fa-stop' : 'fa-play'" aria-hidden="true"></i>
                                </button>
                                <button
                                    v-if="!startsGroup(index) && item.speaker.who !== 'jarvis' && editing !== item.line"
                                    type="button"
                                    class="btn-text btn-icon btn-sm transcript-play"
                                    :title="t('assistant.transcript.who')"
                                    :aria-label="t('assistant.transcript.who')"
                                    @click="edit(item.line)"
                                >
                                    <i class="fa-solid fa-user-pen" aria-hidden="true"></i>
                                </button>
                            </span>
                            <div v-if="editing === item.line" class="transcript-edit d-flex flex-wrap align-items-center gap-2 py-1">
                                <label class="text-xs fg-2 mb-0" :for="`who-${item.line}`">{{ t('assistant.transcript.who') }}</label>
                                <select :id="`who-${item.line}`" class="form-control form-control-sm w-auto" :value="speakerValue(item.speaker)" @change="setSpeaker(item.line, $event)">
                                    <option value="owner">{{ t('assistant.transcript.you') }}</option>
                                    <option v-for="person in choices" :key="person._id" :value="String(person._id)">{{ person.name }}</option>
                                    <option value="other">{{ t('assistant.transcript.whoUnsure') }}</option>
                                </select>
                                <button v-if="unnamed(item.speaker)" type="button" class="btn-solid theme-primary btn-sm" @click="nameSpeaker(item.speaker)">
                                    <i class="fa-solid fa-pen me-1" aria-hidden="true"></i>{{ t('assistant.transcript.name', { name: item.speaker.name ?? '' }) }}
                                </button>
                                <RouterLink :to="{ name: 'ai-person' }" class="text-xs">{{ t('assistant.transcript.openPeople') }}</RouterLink>
                                <button type="button" class="btn-text btn-sm" @click="editing = null">{{ t('assistant.transcript.close') }}</button>
                            </div>
                        </li>
                    </template>
                </ol>
            </section>
        </div>
    </div>
</template>

<style scoped>
.transcript-layout {
    display: flex;
    flex-direction: column;
}

.transcript-list {
    max-height: 30vh;
    border-bottom: 1px solid var(--bs-border-color);
}

.transcript-sheet {
    flex: 1 1 auto;
    padding: 0.5rem 0.75rem 2rem;
}

@media (min-width: 768px) {
    .transcript-layout {
        flex-direction: row;
    }

    .transcript-list {
        flex: 0 0 16rem;
        max-height: none;
        border-bottom: 0;
        border-right: 1px solid var(--bs-border-color);
    }
}

.transcript-item.is-meeting {
    padding-left: 1.75rem;
}

.meeting-on {
    color: var(--bs-danger-fg);
}

.transcript-item.is-active {
    background: var(--bs-bg-2);
}

.transcript-open {
    background: none;
    border: 0;
    padding: 0;
    color: inherit;
}

.transcript-line {
    display: grid;
    grid-template-columns: 5.5rem 9rem 1fr;
    column-gap: 0.75rem;
    align-items: baseline;
    padding: 0.1rem 0;
}

.transcript-line.is-first {
    margin-top: 0.6rem;
}

.transcript-line.is-ignored {
    opacity: 0.5;
}

.transcript-line.is-jarvis .transcript-text {
    color: var(--bs-fg-2);
}

.transcript-edit {
    grid-column: 2 / 4;
}

@media (max-width: 575px) {
    .transcript-line {
        grid-template-columns: 1fr;
    }

    .transcript-edit {
        grid-column: 1;
    }
}

.speaker-chip {
    background: none;
    border: 0;
    padding: 0;
    text-align: start;
    color: var(--bs-fg-1);
}

.speaker-chip[style] {
    color: hsl(var(--speaker-hue) 55% 45%);
}

.speaker-chip.is-unsure {
    font-style: italic;
    color: var(--bs-fg-2);
}

.transcript-play {
    opacity: 0.5;
}

.transcript-line:hover .transcript-play,
.transcript-play:focus-visible {
    opacity: 1;
}

.transcript-mark span {
    border-top: 1px dashed var(--bs-border-color);
    padding: 0.25rem 1rem 0;
}

.record-on {
    color: var(--bs-primary-fg);
}

.record-off {
    color: var(--bs-warning-fg);
}
</style>
