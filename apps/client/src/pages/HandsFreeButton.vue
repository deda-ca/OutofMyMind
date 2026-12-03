<script setup lang="ts">
import { computed } from 'vue';
import type { ListenMode } from '@jarvis/api';
import { t } from '../i18n/index.ts';
import { setHandsFree, setListenMode, useHandsFree } from '../hands-free.ts';
import { useScribe } from '../scribe.ts';

const props = defineProps<{
    /** A circle with a border, for beside the message box; otherwise a small icon button. */
    round?: boolean;
    /** The bubble's: it is the modes' button (docs/hands-free.md, Modes), with a small menu to pick the mode and turn it off. */
    button?: boolean;
}>();

/**
 * The hands-free switch (docs/hands-free.md), in the bubble's panel and by Conversations' speaker button: one session for
 * the app, so both show, and change, the same. On, an ear in the primary colour, which pulses while someone talks, with a
 * dot: Jarvis is writing what it hears (docs/scribe.md), or, in the warning colour, it is off the record. The bubble's
 * (`button`) is also the modes' button: in `button` a click wakes Jarvis or puts it to sleep, in `hold` it is held while
 * you talk; asleep, a deaf ear. Beside it, a menu to pick the mode (remembered on this device) and to turn it off.
 */
const handsFree = useHandsFree();
const scribe = useScribe();
const status = handsFree.status;
const on = computed(() => status.value !== 'off');
const mode = handsFree.mode;
/** It is the modes' button now: the bubble's, on, in `button` or `hold`. */
const isButton = computed(() => props.button === true && on.value && status.value !== 'starting' && status.value !== 'paused' && mode.value !== 'wake');
const asleep = computed(() => on.value && mode.value !== 'wake' && !handsFree.awake.value);
const key = computed(() => handsFree.key.value);

const MODES: { mode: ListenMode; label: 'ui.handsFree.modeWake' | 'ui.handsFree.modeButton' | 'ui.handsFree.modeHold' }[] = [
    { mode: 'wake', label: 'ui.handsFree.modeWake' },
    { mode: 'button', label: 'ui.handsFree.modeButton' },
    { mode: 'hold', label: 'ui.handsFree.modeHold' }
];

const title = computed(() => {
    switch (status.value) {
        case 'off':
            return t('ui.handsFree.turnOn');
        case 'starting':
            return t('ui.handsFree.starting');
        case 'waiting':
            return t('ui.handsFree.waiting');
        case 'paused':
            return t('ui.handsFree.paused');
        default:
            return [
                isButton.value
                    ? mode.value === 'hold'
                        ? t('ui.handsFree.holdToTalk', { key: key.value })
                        : asleep.value
                          ? t('ui.handsFree.pressToWake', { key: key.value })
                          : t('ui.handsFree.pressToSleep', { key: key.value })
                    : t('ui.handsFree.turnOff'),
                scribe.on ? t('ui.handsFree.writing') : t('ui.handsFree.offRecord'),
                scribe.meeting ? t('ui.handsFree.inMeeting', { title: scribe.meeting.title ?? '' }) : ''
            ]
                .filter(Boolean)
                .join('. ');
    }
});

/** A click: on (awake at once in `button`, the click being the press), the button's press, or off. */
function onClick(): void {
    if (!on.value) return setHandsFree(true, { wake: props.button === true });
    if (!isButton.value) return setHandsFree(false);
    if (mode.value === 'button') handsFree.press();
}

/** Held (`hold`): pressed while the pointer or the key is down. */
function onDown(event: PointerEvent): void {
    if (!isButton.value || mode.value !== 'hold' || event.button !== 0) return;
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    handsFree.press();
}

function onUp(): void {
    if (mode.value === 'hold') handsFree.unpress();
}

function onKey(event: KeyboardEvent, down: boolean): void {
    if (!isButton.value || mode.value !== 'hold' || (event.key !== ' ' && event.key !== 'Enter')) return;
    event.preventDefault();
    if (down && !event.repeat) handsFree.press();
    else if (!down) handsFree.unpress();
}

function pick(next: ListenMode): void {
    setListenMode(next);
}
</script>

<template>
    <span class="d-inline-flex align-items-center">
        <button
            type="button"
            class="hands-free-button"
            :class="[
                round ? ['is-round', on ? '' : 'btn-outline theme-secondary'] : 'btn-text btn-icon btn-sm',
                { 'is-on': on, 'is-asleep': asleep, 'is-hearing': handsFree.speech.value, 'is-waiting': status === 'waiting' || status === 'paused' }
            ]"
            :aria-pressed="isButton ? !asleep : on"
            :title="title"
            :aria-label="title"
            @click="onClick"
            @pointerdown="onDown"
            @pointerup="onUp"
            @pointercancel="onUp"
            @keydown="onKey($event, true)"
            @keyup="onKey($event, false)"
        >
            <i class="fa-solid" :class="status === 'starting' ? 'fa-spinner fa-spin' : asleep ? 'fa-ear-deaf' : 'fa-ear-listen'" aria-hidden="true"></i>
            <span v-if="on && status !== 'starting'" class="record-dot" :class="{ 'is-off': !scribe.on, 'is-meeting': scribe.meeting && scribe.on }" aria-hidden="true"></span>
        </button>
        <template v-if="button">
            <button
                type="button"
                class="btn-text btn-sm mode-caret"
                data-bs-toggle="menu"
                data-bs-placement="bottom-end"
                aria-expanded="false"
                :title="t('ui.handsFree.modeMenu')"
                :aria-label="t('ui.handsFree.modeMenu')"
            >
                <i class="fa-solid fa-caret-down text-xs" aria-hidden="true"></i>
            </button>
            <div class="menu">
                <h6 class="menu-header">{{ t('ui.handsFree.modeMenu') }}</h6>
                <button v-for="item in MODES" :key="item.mode" type="button" class="menu-item" :aria-pressed="mode === item.mode" @click="pick(item.mode)">
                    <i class="fa-solid" :class="mode === item.mode ? 'fa-check' : 'fa-fw'" aria-hidden="true"></i>{{ t(item.label) }}
                </button>
                <template v-if="on">
                    <hr class="menu-divider" />
                    <button type="button" class="menu-item" @click="setHandsFree(false)"><i class="fa-solid fa-power-off" aria-hidden="true"></i>{{ t('ui.handsFree.turnOffItem') }}</button>
                </template>
            </div>
        </template>
    </span>
</template>

<style scoped>
.hands-free-button {
    position: relative;
}

/* Above the sticky table headers and the bubble's panel (Bootstrap's sticky is 1010, a menu 1000). */
.menu {
    --bs-menu-zindex: var(--bs-z-popover);
}

.mode-caret {
    padding-inline: 0.15rem;
    color: var(--bs-fg-2);
}

.record-dot {
    position: absolute;
    top: 0.15rem;
    right: 0.15rem;
    width: 0.4rem;
    height: 0.4rem;
    border-radius: 50%;
    background: var(--bs-primary-fg);
}

.record-dot.is-meeting {
    width: 0.5rem;
    height: 0.5rem;
    background: var(--bs-danger-fg);
}

.record-dot.is-off {
    background: var(--bs-warning-fg);
    box-shadow: 0 0 0 1px var(--bs-warning-fg);
}

.hands-free-button:not(.is-on) {
    color: var(--bs-fg-2);
}

.hands-free-button.is-on {
    color: var(--bs-primary-fg);
}

.hands-free-button.is-waiting {
    color: var(--bs-warning-fg);
}

/* Asleep (button and hold modes): the microphone is off; a grey, deaf ear. */
.hands-free-button.is-on.is-asleep {
    color: var(--bs-fg-3);
}

.hands-free-button.is-hearing i {
    animation: hands-free-hear 0.9s ease-in-out infinite;
}

/* The round one beside the message box: off, an outlined circle; on, a full-colour disc (like the bubble) with a ring that keeps expanding from it, faster while someone is talking. */
.hands-free-button.is-round {
    --pulse: var(--bs-primary-bg);
    --halo: 0 0 0 1px color-mix(in srgb, var(--pulse) 40%, transparent), 0 0 8px 1px rgb(0 0 0 / 0.3), 0 0 16px 3px color-mix(in srgb, var(--pulse) 40%, transparent);
}

.hands-free-button.is-round.is-on {
    border: 0;
    background: var(--bs-primary-bg);
    color: var(--bs-primary-contrast);
    box-shadow: var(--halo);
    animation: hands-free-ring 2.2s ease-out infinite;
}

.hands-free-button.is-round.is-on.is-waiting {
    --pulse: var(--bs-warning-bg);
    background: var(--bs-warning-bg);
    color: var(--bs-warning-contrast);
}

.hands-free-button.is-round.is-on.is-hearing {
    animation-duration: 0.9s;
}

.hands-free-button.is-round .record-dot {
    top: 0.6rem;
    right: 0.6rem;
    width: 0.7rem;
    height: 0.7rem;
    background: var(--bs-primary-contrast);
}

.hands-free-button.is-round .record-dot.is-meeting {
    width: 0.85rem;
    height: 0.85rem;
    background: var(--bs-danger-bg);
    box-shadow: 0 0 0 2px var(--bs-primary-contrast);
}

.hands-free-button.is-round .record-dot.is-off {
    background: var(--bs-warning-bg);
    box-shadow: 0 0 0 2px var(--bs-primary-contrast);
}

@keyframes hands-free-ring {
    0% {
        box-shadow:
            var(--halo),
            0 0 0 0 color-mix(in srgb, var(--pulse) 55%, transparent);
    }
    100% {
        box-shadow:
            var(--halo),
            0 0 0 0.9rem color-mix(in srgb, var(--pulse) 0%, transparent);
    }
}

@keyframes hands-free-hear {
    50% {
        transform: scale(1.25);
    }
}

@media (prefers-reduced-motion: reduce) {
    .hands-free-button,
    .hands-free-button i {
        animation: none !important;
    }
}
</style>
