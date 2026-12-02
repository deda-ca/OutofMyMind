<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useTemplateRef } from 'vue';
import { ApiError, type GrantKind, type HeardPhrase, type Id, type MergeTarget, type PeopleView, type PersonView, type VoiceClip } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import { onScreenEvent } from '../../alerts.ts';
import PageHeader from '../../components/PageHeader.vue';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import { useSpeech } from '../../speech.ts';
import TrainVoiceDialog from './TrainVoiceDialog.vue';

/**
 * AI → People (docs/hands-free.md, Who is speaking; docs/scribe.md, Speakers): your voice, trained from sentences read
 * aloud; the people Jarvis knows by voice (rename, let them ask, merge, ignore, delete, their clips); the speakers it
 * numbered from voices it didn't know, to name; the phrases it wasn't sure about, to name; and Jarvis's own voice. Nothing
 * is deleted: clips and people are removed and restored, merges undone, ignoring stopped. It reloads when Jarvis hears a
 * new voice, or names someone or lets them in by voice.
 */
const view = ref<PeopleView | null>(null);
const error = ref('');
const notice = ref('');
const { voice } = useSpeech();
const canListen = computed(() => voice.listener() !== null);
const active = computed(() => view.value?.clips.filter((clip) => !clip.deletedAt) ?? []);

async function load(): Promise<void> {
    try {
        view.value = await api.person.view();
        error.value = '';
    } catch (caught) {
        error.value = errorMessage(caught);
    }
}
let stopEvents: (() => void) | null = null;
onMounted(() => {
    void load();
    void voice.load();
    stopEvents = onScreenEvent('person', () => void load());
});

const trainDialog = useTemplateRef<InstanceType<typeof TrainVoiceDialog>>('trainDialog');

/** Runs a change, then loads the page again; a failure shows above. */
async function change(task: () => Promise<unknown>, done = ''): Promise<void> {
    try {
        await task();
        notice.value = done;
    } catch (caught) {
        error.value = errorMessage(caught);
    }
    await load();
}

// Playing a clip or a phrase heard: one at a time, by a key (`clip:3`, `heard:5`).
const playing = ref<string | null>(null);
let audio: HTMLAudioElement | null = null;
let url: string | null = null;

function stopPlaying(): void {
    audio?.pause();
    audio = null;
    if (url) URL.revokeObjectURL(url);
    url = null;
    playing.value = null;
}

async function play(key: string, fetchAudio: () => Promise<ArrayBuffer>): Promise<void> {
    const was = playing.value;
    stopPlaying();
    if (was === key) return;
    try {
        url = URL.createObjectURL(new Blob([await fetchAudio()], { type: 'audio/wav' }));
        audio = new Audio(url);
        playing.value = key;
        audio.onended = stopPlaying;
        await audio.play();
    } catch (caught) {
        stopPlaying();
        error.value = errorMessage(caught);
    }
}
const playClip = (clip: VoiceClip) => play(`clip:${clip._id}`, () => api.person.audio(clip._id));
const playHeard = (phrase: HeardPhrase) => play(`heard:${phrase.recording}`, () => api.dictation.audio(phrase.recording));
onUnmounted(() => {
    stopPlaying();
    stopEvents?.();
});

const setClipRemoved = (clip: VoiceClip, removed: boolean) => change(() => (removed ? api.person.removeClip(clip._id) : api.person.restoreClip(clip._id)));

// People: named ones, then the numbered speakers (the latest heard first); ignored, merged and deleted ones apart.
const shown = (person: PersonView) => !person.deletedAt && person.mergedInto === null && !person.ignoredAt;
const heardAt = (person: PersonView) => (person.lastHeard ? new Date(person.lastHeard).getTime() : 0);
const named = computed(() => view.value?.people.filter((person) => shown(person) && person.named) ?? []);
const speakers = computed(() => (view.value?.people.filter((person) => shown(person) && !person.named) ?? []).sort((a, b) => heardAt(b) - heardAt(a) || (b.number ?? 0) - (a.number ?? 0)));
const groups = computed(() => [
    { id: 'people', title: t('ai.person.people'), hint: t('ai.person.peopleHint'), empty: t('ai.person.noPeople'), items: named.value },
    { id: 'speakers', title: t('ai.person.speakers'), hint: t('ai.person.speakersHint'), empty: t('ai.person.noSpeakers'), items: speakers.value }
]);
const hidden = computed(() => view.value?.people.filter((person) => !shown(person)) ?? []);

/** A person's name, or "you" for the owner. */
function nameOf(target: MergeTarget): string {
    if (target === 'owner') return t('ai.person.mergeYou');
    return view.value?.people.find((person) => person._id === target)?.name ?? '?';
}

/** Whom a person can be merged into: you, and everyone else shown. */
const targets = (person: PersonView) => [...named.value, ...speakers.value].filter((other) => other._id !== person._id);

/** Names (or renames) a person. A name someone else has means they are the same person: offered as a merge. */
async function rename(person: PersonView): Promise<void> {
    const name = window.prompt(person.named ? t('ai.person.renamePrompt', { name: person.name }) : t('ai.person.namePrompt', { name: person.name }), person.named ? person.name : '')?.trim();
    if (!name || (name === person.name && person.named)) return;
    try {
        await api.person.update(person._id, { name });
        notice.value = '';
    } catch (caught) {
        const other = caught instanceof ApiError && caught.key === 'api.person.nameTaken' ? (caught.params as { other?: unknown } | undefined)?.other : undefined;
        if (typeof other === 'number' && window.confirm(t('ai.person.mergeTaken', { name: person.name, other: nameOf(other) }))) await change(() => api.person.merge(person._id, other));
        else error.value = errorMessage(caught);
    }
    await load();
}

function mergeInto(person: PersonView, event: Event): void {
    const select = event.target as HTMLSelectElement;
    const value = select.value;
    select.value = '';
    if (!value) return;
    const into: MergeTarget = value === 'owner' ? 'owner' : Number(value);
    const ask = into === 'owner' ? t('ai.person.mergeOwnerConfirm', { name: person.name }) : t('ai.person.mergeConfirm', { name: person.name, other: nameOf(into) });
    if (window.confirm(ask)) void change(() => api.person.merge(person._id, into));
}

const setIgnored = (person: PersonView, ignored: boolean) => change(() => api.person.update(person._id, { ignored }));
const unmerge = (person: PersonView) => change(() => api.person.merge(person._id, null));

function setGrant(person: PersonView, event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    const grant = value === '' ? null : (value as GrantKind);
    void change(() => api.person.update(person._id, { grant }));
}

function setPersonRemoved(person: PersonView, removed: boolean): void {
    if (removed && !window.confirm(t('ai.person.deleteConfirm', { name: person.name }))) return;
    void change(() => (removed ? api.person.remove(person._id) : api.person.restore(person._id)));
}

const grantLabel = (person: PersonView) => (person.grant ? (person.grant.kind === 'once' ? t('ai.person.grantOnce') : t('ai.person.grantAlways')) : t('ai.person.grantNone'));

/** Why a person is set apart: deleted, merged (into whom), or ignored. */
function apart(person: PersonView): string {
    if (person.deletedAt) return t('ai.person.deletedLabel');
    if (person.mergedInto !== null) return t('ai.person.mergedLabel', { name: nameOf(person.mergedInto) });
    return t('ai.person.ignoredLabel');
}

// Naming voices heard.
const picked = ref<Set<Id>>(new Set());
const newName = ref('');
const knownNames = computed(() => [...named.value, ...speakers.value].map((person) => person.name));

function pick(phrase: HeardPhrase): void {
    const next = new Set(picked.value);
    if (next.has(phrase.recording)) next.delete(phrase.recording);
    else next.add(phrase.recording);
    picked.value = next;
}

function nameThem(): void {
    const name = newName.value.trim();
    const recordings = [...picked.value];
    if (!name || !recordings.length) return;
    void change(
        async () => {
            const result = await api.person.name({ name, recordings });
            picked.value = new Set();
            newName.value = '';
            return result;
        },
        t('ai.person.namedNotice', { name, count: recordings.length })
    );
}

const when = (at: string) => new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const added = (clip: VoiceClip) => new Date(clip.createdAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
</script>

<template>
    <PageHeader :title="t('menu.item.person')" :icon="ICONS.person" />

    <div v-if="error" class="alert theme-danger" role="alert">{{ error }}</div>
    <div v-if="notice" class="alert theme-success" role="status">{{ notice }}</div>
    <p v-if="!view && !error" class="fg-2">{{ t('ai.person.loading') }}</p>

    <template v-if="view">
        <div v-if="!view.enabled" class="alert theme-warning" role="alert">{{ t('ai.person.disabled', { file: view.modelFile }) }}</div>

        <section class="card mb-3" aria-labelledby="person-you">
            <div class="card-header flex-row align-items-center justify-content-between gap-2">
                <h2 id="person-you" class="text-md fw-semibold mb-0">{{ t('ai.person.you') }}</h2>
                <button type="button" class="btn-solid theme-primary btn-sm" :disabled="!view.enabled || !canListen" :title="canListen ? '' : t('ai.personTrain.noMic')" @click="trainDialog?.open()">
                    <i class="fa-solid fa-microphone me-1" aria-hidden="true"></i>{{ active.length ? t('ai.person.trainMore') : t('ai.person.train') }}
                </button>
            </div>
            <div class="card-body">
                <p class="fg-2 text-sm">{{ t('ai.person.youHint') }}</p>
                <p class="text-sm fw-semibold">
                    {{ active.length ? t('ai.person.trained', { count: active.length, threshold: view.threshold.toFixed(2) }) : t('ai.person.untrained') }}
                </p>
                <div v-if="view.clips.length" class="table-responsive">
                    <table class="table table-sm table-hover align-middle mb-0">
                        <thead>
                            <tr>
                                <th scope="col">{{ t('ai.person.sentence') }}</th>
                                <th scope="col">{{ t('ai.person.device') }}</th>
                                <th scope="col" class="text-nowrap">{{ t('ai.person.length') }}</th>
                                <th scope="col" class="text-nowrap">{{ t('ai.person.match') }}</th>
                                <th scope="col" class="text-nowrap">{{ t('ai.person.added') }}</th>
                                <th scope="col" class="text-end">{{ t('ai.person.actions') }}</th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr v-for="clip in view.clips" :key="clip._id" :class="{ 'opacity-50': clip.deletedAt }">
                                <td class="text-sm" :class="{ 'text-decoration-line-through': clip.deletedAt }">{{ clip.text }}</td>
                                <td class="text-sm fg-2">{{ clip.device ?? t('ai.person.unknownDevice') }}</td>
                                <td class="text-sm fg-2 text-nowrap">{{ t('ai.person.seconds', { seconds: clip.seconds }) }}</td>
                                <td class="text-sm fg-2 text-nowrap">{{ clip.similarity === null ? t('ai.person.first') : clip.similarity.toFixed(2) }}</td>
                                <td class="text-sm fg-2 text-nowrap">{{ added(clip) }}</td>
                                <td class="text-end text-nowrap">
                                    <div class="d-inline-flex gap-2">
                                        <button type="button" class="btn-outline theme-secondary btn-sm" @click="playClip(clip)">
                                            <i class="fa-solid me-1" :class="playing === `clip:${clip._id}` ? 'fa-stop' : 'fa-play'" aria-hidden="true"></i>{{ t('ai.person.play') }}
                                        </button>
                                        <button v-if="!clip.deletedAt" type="button" class="btn-outline theme-secondary btn-sm" @click="setClipRemoved(clip, true)">
                                            <i class="fa-solid fa-xmark me-1" aria-hidden="true"></i>{{ t('ai.person.remove') }}
                                        </button>
                                        <button v-else type="button" class="btn-outline theme-primary btn-sm" @click="setClipRemoved(clip, false)">
                                            <i class="fa-solid fa-rotate-left me-1" aria-hidden="true"></i>{{ t('ai.person.restore') }}
                                        </button>
                                    </div>
                                </td>
                            </tr>
                        </tbody>
                    </table>
                    <p v-if="view.clips.some((clip) => clip.deletedAt)" class="form-text text-xs mb-0 mt-2">{{ t('ai.person.removedHint') }}</p>
                </div>
            </div>
        </section>

        <section v-for="group in groups" :key="group.id" class="card mb-3" :aria-labelledby="`person-${group.id}`">
            <div class="card-header">
                <h2 :id="`person-${group.id}`" class="text-md fw-semibold mb-0">{{ group.title }}</h2>
            </div>
            <div class="card-body">
                <p class="fg-2 text-sm">{{ group.hint }}</p>
                <p v-if="!group.items.length" class="fg-2 text-sm mb-0">{{ group.empty }}</p>
                <div v-for="person in group.items" :key="person._id" class="border rounded-3 p-2 mb-2">
                    <div class="d-flex flex-wrap align-items-center gap-2">
                        <button
                            v-if="person.clips.find((clip) => !clip.deletedAt)"
                            type="button"
                            class="btn-text btn-icon btn-sm"
                            :aria-label="t('ai.person.play')"
                            @click="playClip(person.clips.find((clip) => !clip.deletedAt)!)"
                        >
                            <i class="fa-solid" :class="playing === `clip:${person.clips.find((clip) => !clip.deletedAt)!._id}` ? 'fa-stop' : 'fa-play'" aria-hidden="true"></i>
                        </button>
                        <span class="fw-semibold">{{ person.name }}</span>
                        <span class="text-xs fg-2">{{ t('ai.person.clipCount', { count: person.clips.filter((clip) => !clip.deletedAt).length }) }}</span>
                        <span v-if="person.lastHeard" class="text-xs fg-2">{{ t('ai.person.lastHeard', { when: when(person.lastHeard) }) }}</span>
                        <span v-if="person.grant" class="badge theme-success">{{ grantLabel(person) }}</span>
                        <div class="ms-auto d-inline-flex flex-wrap gap-2">
                            <select
                                v-if="person.named"
                                class="form-control form-control-sm w-auto"
                                :value="person.grant?.kind ?? ''"
                                :aria-label="t('ai.person.grant')"
                                @change="setGrant(person, $event)"
                            >
                                <option value="">{{ t('ai.person.grantNone') }}</option>
                                <option value="once">{{ t('ai.person.grantOnce') }}</option>
                                <option value="always">{{ t('ai.person.grantAlways') }}</option>
                            </select>
                            <button type="button" :class="person.named ? 'btn-outline theme-secondary btn-sm' : 'btn-solid theme-primary btn-sm'" @click="rename(person)">
                                <i class="fa-solid fa-pen me-1" aria-hidden="true"></i>{{ person.named ? t('ai.person.rename') : t('ai.person.nameOne') }}
                            </button>
                            <select class="form-control form-control-sm w-auto" value="" :aria-label="t('ai.person.mergeInto')" @change="mergeInto(person, $event)">
                                <option value="">{{ t('ai.person.mergeInto') }}</option>
                                <option value="owner">{{ t('ai.person.mergeYou') }}</option>
                                <option v-for="other in targets(person)" :key="other._id" :value="String(other._id)">{{ other.name }}</option>
                            </select>
                            <button type="button" class="btn-outline theme-secondary btn-sm" @click="setIgnored(person, true)">
                                <i class="fa-solid fa-eye-slash me-1" aria-hidden="true"></i>{{ t('ai.person.ignore') }}
                            </button>
                            <button type="button" class="btn-outline theme-danger btn-sm" @click="setPersonRemoved(person, true)">
                                <i class="fa-solid fa-trash me-1" aria-hidden="true"></i>{{ t('ai.person.delete') }}
                            </button>
                        </div>
                    </div>
                    <details v-if="person.clips.length" class="mt-2">
                        <summary class="text-xs fg-2">{{ t('ai.person.theirClips') }}</summary>
                        <ul class="list-unstyled mb-0 mt-1">
                            <li v-for="clip in person.clips" :key="clip._id" class="d-flex align-items-center gap-2 text-sm py-1" :class="{ 'opacity-50': clip.deletedAt }">
                                <button type="button" class="btn-text btn-icon btn-sm" :aria-label="t('ai.person.play')" @click="playClip(clip)">
                                    <i class="fa-solid" :class="playing === `clip:${clip._id}` ? 'fa-stop' : 'fa-play'" aria-hidden="true"></i>
                                </button>
                                <span class="flex-grow-1" :class="{ 'text-decoration-line-through': clip.deletedAt }">{{ clip.text || t('ai.person.noWords') }}</span>
                                <span class="text-xs fg-2 text-nowrap">{{ t('ai.person.seconds', { seconds: clip.seconds }) }}</span>
                                <button v-if="!clip.deletedAt" type="button" class="btn-text btn-sm" @click="setClipRemoved(clip, true)">{{ t('ai.person.remove') }}</button>
                                <button v-else type="button" class="btn-text btn-sm" @click="setClipRemoved(clip, false)">{{ t('ai.person.restore') }}</button>
                            </li>
                        </ul>
                    </details>
                </div>
            </div>
        </section>

        <section class="card mb-3" aria-labelledby="person-unknown">
            <div class="card-header">
                <h2 id="person-unknown" class="text-md fw-semibold mb-0">{{ t('ai.person.unknown') }}</h2>
            </div>
            <div class="card-body">
                <p class="fg-2 text-sm">{{ t('ai.person.unknownHint') }}</p>
                <p v-if="!view.unknown.length" class="fg-2 text-sm mb-0">{{ t('ai.person.noUnknown') }}</p>
                <template v-else>
                    <ul class="list-unstyled mb-3">
                        <li v-for="phrase in view.unknown" :key="phrase.recording" class="d-flex align-items-center gap-2 text-sm py-1 border-bottom">
                            <input :id="`heard-${phrase.recording}`" type="checkbox" class="check" :checked="picked.has(phrase.recording)" @change="pick(phrase)" />
                            <button type="button" class="btn-text btn-icon btn-sm" :aria-label="t('ai.person.play')" @click="playHeard(phrase)">
                                <i class="fa-solid" :class="playing === `heard:${phrase.recording}` ? 'fa-stop' : 'fa-play'" aria-hidden="true"></i>
                            </button>
                            <label :for="`heard-${phrase.recording}`" class="flex-grow-1 mb-0">{{ phrase.text }}</label>
                            <span class="text-xs fg-2 text-nowrap">{{ when(phrase.at) }}</span>
                        </li>
                    </ul>
                    <form class="d-flex flex-wrap gap-2 align-items-center" @submit.prevent="nameThem">
                        <label for="person-new-name" class="text-sm mb-0">{{ t('ai.person.nameLabel', { count: picked.size }) }}</label>
                        <input
                            id="person-new-name"
                            v-model="newName"
                            type="text"
                            class="form-control form-control-sm w-auto"
                            maxlength="60"
                            list="person-names"
                            :placeholder="t('ai.person.namePlaceholder')"
                        />
                        <datalist id="person-names">
                            <option v-for="name in knownNames" :key="name" :value="name"></option>
                        </datalist>
                        <button type="submit" class="btn-solid theme-primary btn-sm" :disabled="!picked.size || !newName.trim() || !view.enabled">
                            <i class="fa-solid fa-user-plus me-1" aria-hidden="true"></i>{{ t('ai.person.name') }}
                        </button>
                    </form>
                </template>
            </div>
        </section>

        <section v-if="hidden.length" class="card mb-3" aria-labelledby="person-hidden">
            <div class="card-header">
                <h2 id="person-hidden" class="text-md fw-semibold mb-0">{{ t('ai.person.hidden') }}</h2>
            </div>
            <div class="card-body">
                <details>
                    <summary class="text-sm fg-2">{{ t('ai.person.hiddenSummary', { count: hidden.length }) }}</summary>
                    <ul class="list-unstyled mb-0 mt-2">
                        <li v-for="person in hidden" :key="person._id" class="d-flex flex-wrap align-items-center gap-2 text-sm py-1 border-bottom">
                            <span class="fw-semibold" :class="{ 'text-decoration-line-through': person.deletedAt }">{{ person.name }}</span>
                            <span class="text-xs fg-2 flex-grow-1">{{ apart(person) }}</span>
                            <button v-if="person.deletedAt" type="button" class="btn-outline theme-primary btn-sm" @click="setPersonRemoved(person, false)">
                                <i class="fa-solid fa-rotate-left me-1" aria-hidden="true"></i>{{ t('ai.person.restore') }}
                            </button>
                            <button v-else-if="person.mergedInto !== null" type="button" class="btn-outline theme-primary btn-sm" @click="unmerge(person)">
                                <i class="fa-solid fa-rotate-left me-1" aria-hidden="true"></i>{{ t('ai.person.unmerge') }}
                            </button>
                            <button v-else type="button" class="btn-outline theme-primary btn-sm" @click="setIgnored(person, false)">
                                <i class="fa-solid fa-eye me-1" aria-hidden="true"></i>{{ t('ai.person.unignore') }}
                            </button>
                        </li>
                    </ul>
                </details>
            </div>
        </section>

        <section class="card mb-3" aria-labelledby="person-jarvis">
            <div class="card-header">
                <h2 id="person-jarvis" class="text-md fw-semibold mb-0">{{ t('ai.person.jarvis') }}</h2>
            </div>
            <div class="card-body">
                <p class="text-sm mb-0">
                    {{
                        view.jarvis
                            ? t('ai.person.jarvisHint', { model: view.jarvis.model ?? t('ai.person.defaultName'), voice: view.jarvis.voice ?? t('ai.person.defaultName') })
                            : t('ai.person.jarvisUnknown')
                    }}
                </p>
            </div>
        </section>

        <TrainVoiceDialog ref="trainDialog" @kept="load" />
    </template>
</template>
