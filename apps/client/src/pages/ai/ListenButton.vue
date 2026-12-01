<script setup lang="ts">
import { computed } from 'vue';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import { useSpeech } from '../../speech.ts';
import { engineGroupLabel } from './common/voice-settings.ts';

/**
 * The model the microphone listens with (docs/dictation.md), as a small button, a microphone and a caret, whose menu lists
 * the models that can listen, by engine, with a tick by the one in use. It sits by the speaker button in Conversations, so
 * models can be compared without leaving the page. The choice is the app's, the same as on AI → Voices and in the voice
 * button's bubble.
 */
const props = defineProps<{
    /** The microphone is on: a change would only apply to the next dictation, so it waits. */
    disabled?: boolean;
}>();

const { voice } = useSpeech();
const state = voice.state;

const current = computed(() => voice.listener());
const listed = computed(() => state.sttModels.some((group) => group.models.some((model) => model.ref === current.value)));
const title = computed(() => t('ai.listenButton.title', { name: current.value ?? t('ai.listenButton.none') }));

/** Opening the menu: the models again, as an engine may have started or its models changed. */
function opened(): void {
    void voice.load();
}
</script>

<template>
    <div class="d-inline-block">
        <button
            type="button"
            class="btn-text btn-sm listen-button"
            data-bs-toggle="menu"
            data-bs-placement="top-end"
            aria-expanded="false"
            :disabled="props.disabled"
            :title="title"
            :aria-label="title"
            @click="opened"
        >
            <i class="fa-solid fa-microphone" aria-hidden="true"></i><i class="fa-solid fa-caret-up ms-1 text-xs" aria-hidden="true"></i>
        </button>
        <div class="menu listen-menu py-1">
            <div class="menu-header">{{ t('ai.listenButton.heading') }}</div>
            <p v-if="!current && state.sttModels.length === 0" class="menu-text text-sm">{{ t('ai.listenButton.empty') }}</p>
            <!-- The one in use, when no engine lists it (its engine is stopped). -->
            <button v-if="current && !listed" type="button" class="menu-item active" aria-current="true"><i class="fa-solid fa-check" aria-hidden="true"></i>{{ current }}</button>
            <template v-for="group in state.sttModels" :key="group.engine">
                <div class="menu-header fw-semibold">{{ engineGroupLabel(group) }}</div>
                <button
                    v-for="model in group.models"
                    :key="model.ref"
                    type="button"
                    class="menu-item"
                    :class="{ active: model.ref === current }"
                    :aria-current="model.ref === current"
                    @click="voice.chooseStt(model.ref)"
                >
                    <i class="fa-solid fa-check" :class="{ unchecked: model.ref !== current }" aria-hidden="true"></i>{{ model.name }}
                </button>
            </template>
            <p v-if="state.error" class="text-xs fg-warning px-3 mb-1" role="status">{{ state.error }}</p>
            <hr class="menu-divider" />
            <router-link class="menu-item" :to="{ name: 'ai-voice' }"><i :class="ICONS.voice" aria-hidden="true"></i>{{ t('ai.listenButton.library') }}</router-link>
        </div>
    </div>
</template>

<style scoped>
/* Above the sticky table headers and the floating player (Bootstrap's sticky is 1010, a menu 1000). */
.menu {
    --bs-menu-zindex: var(--bs-z-popover);
}

.listen-menu {
    min-width: 14rem;
    max-width: min(22rem, calc(100vw - 2rem));
}

/* Keeps the names in line whether or not there is a tick. */
.unchecked {
    visibility: hidden;
}
</style>
