<script setup lang="ts">
import { computed } from 'vue';
import { t } from '../../i18n/index.ts';
import { allowMicrophoneNames, chooseMicrophone, microphones, named, refreshMicrophones } from '../../components/microphones.ts';

/**
 * The microphone, as one button group with a menu: the button that starts and stops listening, and a small caret whose menu
 * chooses the input it listens with. The menu lists the browser's audio
 * inputs (the laptop's, a headset, a webcam) with a tick by the one in use. The choice is the app's, remembered in this
 * browser (`components/microphones.ts`). Before the microphone has been allowed, the browser gives no names, so the menu
 * offers to ask once.
 */
const props = defineProps<{
    /** The microphone is on: the button stops it, and a change of input would only apply to the next dictation, so it waits. */
    listening: boolean;
    /** The microphone is opening or closing (a spinner). */
    busy: boolean;
}>();

const emit = defineEmits<{ toggle: [] }>();

/** The input in use is one the browser lists (a chosen one that was unplugged falls back to the default). */
const chosen = computed(() => (microphones.list.some((microphone) => microphone.id === microphones.chosen) ? microphones.chosen : null));

function label(id: string, label: string, index: number): string {
    return label || t('assistant.microphone.unnamed', { number: index + 1 });
}
</script>

<template>
    <div class="btn-group btn-group-sm btn-group-divider" :class="{ 'mic-on': props.listening }" role="group" :aria-label="t('assistant.dictation.label')">
        <button
            type="button"
            class="btn-icon"
            :class="props.listening ? 'btn-solid theme-danger' : 'btn-subtle'"
            :aria-pressed="props.listening"
            :title="props.listening ? t('assistant.dictation.stopTitle') : t('assistant.dictation.startTitle')"
            :aria-label="t('assistant.dictation.label')"
            @click="emit('toggle')"
        >
            <i class="fa-solid" :class="props.busy ? 'fa-spinner fa-spin' : 'fa-microphone'" aria-hidden="true"></i>
        </button>
        <button
            type="button"
            class="microphone-caret"
            :class="props.listening ? 'btn-solid theme-danger' : 'btn-subtle'"
            data-bs-toggle="menu"
            data-bs-placement="top-end"
            aria-expanded="false"
            :disabled="props.listening"
            :title="t('assistant.microphone.title')"
            :aria-label="t('assistant.microphone.label')"
            @click="refreshMicrophones"
        >
            <i class="fa-solid fa-caret-up text-xs" aria-hidden="true"></i>
        </button>
        <div class="menu microphone-menu py-1">
            <div class="menu-header">{{ t('assistant.microphone.heading') }}</div>
            <button type="button" class="menu-item" :class="{ active: chosen === null }" :aria-current="chosen === null" @click="chooseMicrophone(null)">
                <i class="fa-solid fa-check" :class="{ unchecked: chosen !== null }" aria-hidden="true"></i>{{ t('assistant.microphone.default') }}
            </button>
            <button
                v-for="(microphone, index) in microphones.list"
                :key="microphone.id"
                type="button"
                class="menu-item"
                :class="{ active: microphone.id === chosen }"
                :aria-current="microphone.id === chosen"
                @click="chooseMicrophone(microphone.id)"
            >
                <i class="fa-solid fa-check" :class="{ unchecked: microphone.id !== chosen }" aria-hidden="true"></i>{{ label(microphone.id, microphone.label, index) }}
            </button>
            <p v-if="microphones.list.length === 0" class="menu-text text-sm">{{ t('assistant.microphone.none') }}</p>
            <template v-else-if="!named()">
                <hr class="menu-divider" />
                <button type="button" class="menu-item" @click="allowMicrophoneNames"><i class="fa-solid fa-microphone" aria-hidden="true"></i>{{ t('assistant.microphone.showNames') }}</button>
            </template>
        </div>
    </div>
</template>

<style scoped>
/* Above the sticky table headers and the floating player (Bootstrap's sticky is 1010, a menu 1000). */
.menu {
    --bs-menu-zindex: var(--bs-z-popover);
}

.microphone-menu {
    min-width: 14rem;
    max-width: min(24rem, calc(100vw - 2rem));
}

/* A narrow caret, so it reads as part of the microphone beside it. */
.microphone-caret {
    padding-inline: 0.25rem;
}

/* Listening: the red group breathes, a ring spreading from it, and the microphone itself beats. */
.mic-on {
    animation: mic-pulse 1.4s ease-out infinite;
}

.mic-on .fa-microphone {
    animation: mic-beat 1.4s ease-in-out infinite;
}

@keyframes mic-pulse {
    0% {
        box-shadow: 0 0 0 0 color-mix(in oklch, var(--bs-danger-base) 55%, transparent);
    }
    100% {
        box-shadow: 0 0 0 0.45rem color-mix(in oklch, var(--bs-danger-base) 0%, transparent);
    }
}

@keyframes mic-beat {
    50% {
        transform: scale(1.2);
    }
}

@media (prefers-reduced-motion: reduce) {
    .mic-on,
    .mic-on .fa-microphone {
        animation: none;
    }
}

/* Keeps the names in line whether or not there is a tick. */
.unchecked {
    visibility: hidden;
}
</style>
