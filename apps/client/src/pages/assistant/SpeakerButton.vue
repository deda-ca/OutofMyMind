<script setup lang="ts">
import { computed } from 'vue';
import { t } from '../../i18n/index.ts';
import { allowSpeakerNames, chooseSpeaker, refreshSpeakers, speakers, speakersNamed } from '../../components/speakers.ts';

/**
 * The speaker, as one button group with a menu, like the microphone's: the button that turns spoken replies on and off, and
 * a small caret whose menu chooses the output they play on. The menu lists the browser's audio outputs (the laptop's, a
 * headset, a Bluetooth speaker) with a tick by the one in use. The choice is the app's, remembered in this browser
 * (`components/speakers.ts`). Before the microphone has been allowed, the browser gives no names, so the menu offers to ask once.
 */
const props = defineProps<{
    /** Replies are spoken. */
    on: boolean;
}>();

const emit = defineEmits<{ toggle: [] }>();

/** The output in use is one the browser lists (a chosen one that was unplugged falls back to the default). */
const chosen = computed(() => (speakers.list.some((speaker) => speaker.id === speakers.chosen) ? speakers.chosen : null));

function label(name: string, index: number): string {
    return name || t('assistant.speaker.unnamed', { number: index + 1 });
}
</script>

<template>
    <div class="btn-group btn-group-sm btn-group-divider" role="group" :aria-label="t('assistant.conversation.speakLabel')">
        <button
            type="button"
            class="btn-subtle btn-icon"
            :aria-pressed="props.on"
            :title="props.on ? t('assistant.conversation.speakOn') : t('assistant.conversation.speakOff')"
            :aria-label="t('assistant.conversation.speakLabel')"
            @click="emit('toggle')"
        >
            <i class="fa-solid" :class="props.on ? 'fa-volume-high' : 'fa-volume-xmark fg-2'" aria-hidden="true"></i>
        </button>
        <button
            type="button"
            class="btn-subtle speaker-caret"
            data-bs-toggle="menu"
            data-bs-placement="top-end"
            aria-expanded="false"
            :title="t('assistant.speaker.title')"
            :aria-label="t('assistant.speaker.label')"
            @click="refreshSpeakers"
        >
            <i class="fa-solid fa-caret-up text-xs" aria-hidden="true"></i>
        </button>
        <div class="menu speaker-menu py-1">
            <div class="menu-header">{{ t('assistant.speaker.heading') }}</div>
            <p v-if="!speakers.supported" class="menu-text text-sm">{{ t('assistant.speaker.unsupported') }}</p>
            <template v-else>
                <button type="button" class="menu-item" :class="{ active: chosen === null }" :aria-current="chosen === null" @click="chooseSpeaker(null)">
                    <i class="fa-solid fa-check" :class="{ unchecked: chosen !== null }" aria-hidden="true"></i>{{ t('assistant.speaker.default') }}
                </button>
                <button
                    v-for="(speaker, index) in speakers.list"
                    :key="speaker.id"
                    type="button"
                    class="menu-item"
                    :class="{ active: speaker.id === chosen }"
                    :aria-current="speaker.id === chosen"
                    @click="chooseSpeaker(speaker.id)"
                >
                    <i class="fa-solid fa-check" :class="{ unchecked: speaker.id !== chosen }" aria-hidden="true"></i>{{ label(speaker.label, index) }}
                </button>
                <p v-if="speakers.list.length === 0" class="menu-text text-sm">{{ t('assistant.speaker.none') }}</p>
                <template v-else-if="!speakersNamed()">
                    <hr class="menu-divider" />
                    <button type="button" class="menu-item" @click="allowSpeakerNames"><i class="fa-solid fa-microphone" aria-hidden="true"></i>{{ t('assistant.speaker.showNames') }}</button>
                </template>
            </template>
        </div>
    </div>
</template>

<style scoped>
/* Above the sticky table headers and the floating player (Bootstrap's sticky is 1010, a menu 1000). */
.menu {
    --bs-menu-zindex: var(--bs-z-popover);
}

.speaker-menu {
    min-width: 14rem;
    max-width: min(24rem, calc(100vw - 2rem));
}

/* A narrow caret, so it reads as part of the speaker beside it. */
.speaker-caret {
    padding-inline: 0.25rem;
}

/* Keeps the names in line whether or not there is a tick. */
.unchecked {
    visibility: hidden;
}
</style>
