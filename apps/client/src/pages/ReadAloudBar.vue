<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { errorMessage } from '../api/errors.ts';
import type { ReadSource } from '../components/read-aloud.ts';
import { t } from '../i18n/index.ts';
import { useSpeech } from '../speech.ts';
import VoiceButton from './ai/VoiceButton.vue';

/**
 * The floating player (docs/read-aloud.md): while a text is being read and its page isn't the one open, a small player
 * at the bottom right says what is read and where, with play and pause, the sentence before and after, stop, and the
 * voice. Its title goes back to the text. It can be folded down to one button. Reading itself is the app's reader
 * (`speech.ts`), so it goes on from page to page. A conversation's message isn't shown here: the bubble shows it being
 * said, and stops it (docs/bubble.md).
 */
const { reader } = useSpeech();
const route = useRoute();
const router = useRouter();

/**
 * The text's page is the one open: its own player is there. A route with no params names a screen, not one text (a
 * reply in a conversation not saved yet): any page of that screen.
 */
function onItsPage(source: ReadSource): boolean {
    if (!source.route) return false;
    try {
        const target = router.resolve(source.route);
        return target.path === route.path || (target.name === route.name && Object.keys(target.params).length === 0);
    } catch {
        return false;
    }
}

/** A conversation's message, which the bubble shows instead. */
const inBubble = (source: ReadSource) => typeof source.key === 'string' && source.key.startsWith('message:');
const source = computed(() => (reader.source.value && !inBubble(reader.source.value) ? reader.source.value : null));
const position = computed(() => reader.position());
const playing = computed(() => source.value !== null && !reader.paused.value);
const stepping = computed(() => source.value !== null && !reader.following() && (position.value?.sentences ?? 0) > 1);

// Reading stopped because a sentence could not be said: kept here (the reading, and so the player, is gone) until closed.
const failed = shallowRef<{ title: string; message: string } | null>(null);
let last: ReadSource | null = null;
watch(source, (now) => {
    if (now) {
        last = now;
        failed.value = null;
    }
});
// A conversation's message took over: what was here stopped, and the bubble has it.
watch(
    () => reader.source.value,
    (now) => {
        if (now && inBubble(now)) last = null;
    }
);
watch(reader.error, (error) => {
    if (error && last && !onItsPage(last)) failed.value = { title: last.title, message: errorMessage(error) };
});

const shown = computed(() => (source.value !== null && !onItsPage(source.value)) || failed.value !== null);
const title = computed(() => source.value?.title || failed.value?.title || t('ui.readAloudBar.untitled'));
const where = computed(() => {
    const at = position.value;
    return at && at.sentences ? t('ui.readAloudBar.position', { sentence: at.sentence + 1, sentences: at.sentences }) : '';
});

// Folded down to one button, remembered in this browser.
const FOLD_KEY = 'jarvis.readAloudBar.folded';
const folded = shallowRef(false);
try {
    folded.value = localStorage.getItem(FOLD_KEY) === 'yes';
} catch {
    // Storage refused: open.
}

function fold(value: boolean): void {
    folded.value = value;
    try {
        localStorage.setItem(FOLD_KEY, value ? 'yes' : 'no');
    } catch {
        // The choice still holds until reload.
    }
}

/** Play or pause. A click: sound may start again. */
function toggle(): void {
    if (reader.paused.value) reader.resume();
    else reader.pause();
}
</script>

<template>
    <aside v-if="shown" class="read-aloud-bar bg-body border shadow-lg" :class="folded ? 'rounded-pill p-1' : 'rounded-3 p-2'" :aria-label="t('ui.readAloudBar.label')">
        <div v-if="folded" class="d-flex align-items-center">
            <button type="button" class="btn-text btn-icon btn-sm" :title="t('ui.readAloudBar.unfold', { title })" :aria-label="t('ui.readAloudBar.unfold', { title })" @click="fold(false)">
                <i class="fa-solid" :class="failed ? 'fa-volume-xmark fg-warning' : playing ? 'fa-volume-high' : 'fa-pause'" aria-hidden="true"></i>
            </button>
            <button
                v-if="source"
                type="button"
                class="btn-text btn-icon btn-sm"
                :title="playing ? t('ui.readAloudBar.pause') : t('ui.readAloudBar.play')"
                :aria-label="playing ? t('ui.readAloudBar.pause') : t('ui.readAloudBar.play')"
                @click="toggle"
            >
                <i class="fa-solid" :class="playing ? 'fa-pause' : 'fa-play'" aria-hidden="true"></i>
            </button>
        </div>
        <template v-else>
            <div class="d-flex align-items-center gap-2 min-w-0">
                <i class="fa-solid fa-volume-high fg-2 flex-shrink-0" aria-hidden="true"></i>
                <div class="min-w-0 flex-grow-1">
                    <router-link v-if="source?.route" :to="source.route" class="d-block text-sm fw-semibold text-truncate" :title="t('ui.readAloudBar.open', { title })">{{ title }}</router-link>
                    <div v-else class="text-sm fw-semibold text-truncate">{{ title }}</div>
                    <div v-if="failed" class="text-xs fg-warning" role="status">{{ failed.message }}</div>
                    <div v-else class="text-xs fg-2" role="status">{{ where }}</div>
                </div>
                <button type="button" class="btn-text btn-icon btn-sm flex-shrink-0" :title="t('ui.readAloudBar.fold')" :aria-label="t('ui.readAloudBar.fold')" @click="fold(true)">
                    <i class="fa-solid fa-chevron-down" aria-hidden="true"></i>
                </button>
                <button
                    v-if="failed && !source"
                    type="button"
                    class="btn-text btn-icon btn-sm flex-shrink-0"
                    :title="t('ui.readAloudBar.close')"
                    :aria-label="t('ui.readAloudBar.close')"
                    @click="failed = null"
                >
                    <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                </button>
            </div>
            <div v-if="source" class="d-flex align-items-center gap-1 mt-1">
                <button
                    type="button"
                    class="btn-text btn-icon btn-sm"
                    :disabled="!stepping || position?.sentence === 0"
                    :title="t('ui.readAloudBar.previous')"
                    :aria-label="t('ui.readAloudBar.previous')"
                    @click="reader.step(-1)"
                >
                    <i class="fa-solid fa-backward-step" aria-hidden="true"></i>
                </button>
                <button
                    type="button"
                    class="btn-solid theme-primary btn-icon btn-sm"
                    :title="playing ? t('ui.readAloudBar.pause') : t('ui.readAloudBar.play')"
                    :aria-label="playing ? t('ui.readAloudBar.pause') : t('ui.readAloudBar.play')"
                    @click="toggle"
                >
                    <i class="fa-solid" :class="playing ? 'fa-pause' : 'fa-play'" aria-hidden="true"></i>
                </button>
                <button
                    type="button"
                    class="btn-text btn-icon btn-sm"
                    :disabled="!stepping || (position !== null && position.sentence >= position.sentences - 1)"
                    :title="t('ui.readAloudBar.next')"
                    :aria-label="t('ui.readAloudBar.next')"
                    @click="reader.step(1)"
                >
                    <i class="fa-solid fa-forward-step" aria-hidden="true"></i>
                </button>
                <button type="button" class="btn-text btn-icon btn-sm" :title="t('ui.readAloudBar.stop')" :aria-label="t('ui.readAloudBar.stop')" @click="reader.stop()">
                    <i class="fa-solid fa-stop" aria-hidden="true"></i>
                </button>
                <span class="flex-grow-1"></span>
                <VoiceButton id-prefix="read-aloud-bar" placement="top-end" icon-only />
            </div>
        </template>
    </aside>
</template>

<style scoped>
/* Over the pages, at the bottom right, above the message box's row; across the bottom on a phone. */
.read-aloud-bar {
    position: fixed;
    right: 1rem;
    bottom: 5.5rem;
    z-index: 1020;
    width: 18rem;
}

.read-aloud-bar.rounded-pill {
    width: auto;
}

@media (max-width: 575.98px) {
    .read-aloud-bar:not(.rounded-pill) {
        left: 1rem;
        width: auto;
    }
}
</style>
