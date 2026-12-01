<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { RouterLink } from 'vue-router';
import type { Schedule, ScheduleListView } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { onScreenEvent, startAlerts, stopAlerts } from '../../alerts.ts';
import { errorMessage } from '../../api/errors.ts';
import AlertStack from '../../components/AlertStack.vue';
import { t } from '../../i18n/index.ts';
import { boardColumns, boardTimers, clockText, progress, timeLeft } from './common/schedule.ts';

/**
 * Assistant → Schedules → Timer board (docs/schedules.md, The timer board): the timers counting down, as big as the
 * screen allows, for a screen left open (a kitchen tablet). Full window, no menu; the screen is kept awake. Timers and
 * alarms ring here as on any Jarvis screen (the alerts run on this page as in the app). Reloads when the event stream
 * says the schedules changed, and every 10 seconds; ticks every second.
 */
const RELOAD_MS = 10_000;

const view = ref<ScheduleListView | null>(null);
const error = ref('');
const busy = ref(false);
const now = ref(Date.now());
const size = ref({ width: window.innerWidth, height: window.innerHeight });
const fullScreen = ref(false);
const canFullScreen = document.fullscreenEnabled;
let reload: ReturnType<typeof setInterval> | null = null;
let ticker: ReturnType<typeof setInterval> | null = null;
let wakeLock: WakeLockSentinel | null = null;
const offs: (() => void)[] = [];

const timers = computed(() => boardTimers(view.value?.schedules ?? []));
const columns = computed(() => boardColumns(timers.value.length, size.value.width, size.value.height));
const clock = computed(() => new Date(now.value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));

async function load(): Promise<void> {
    try {
        view.value = await api.schedule.list();
        error.value = '';
    } catch (caught) {
        error.value = errorMessage(caught);
    }
}

async function act(run: () => Promise<unknown>): Promise<void> {
    busy.value = true;
    try {
        await run();
    } catch (caught) {
        error.value = errorMessage(caught);
    } finally {
        busy.value = false;
        await load();
    }
}

/** Keeps the screen on while the board is shown. The browser drops the lock when the tab is hidden: asked again when it's back. */
async function keepAwake(): Promise<void> {
    if (document.visibilityState !== 'visible' || !('wakeLock' in navigator)) return;
    try {
        wakeLock = await navigator.wakeLock.request('screen');
    } catch {
        // Refused (battery saver, or not a secure page): the screen sleeps as it's set to.
    }
}

async function toggleFullScreen(): Promise<void> {
    try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await document.documentElement.requestFullscreen();
    } catch {
        // Refused by the browser: the board stays in the window.
    }
}

function onResize(): void {
    size.value = { width: window.innerWidth, height: window.innerHeight };
}

function onFullScreen(): void {
    fullScreen.value = document.fullscreenElement !== null;
}

function onVisibility(): void {
    void keepAwake();
}

/** The line under a timer's countdown: its length, or that it is paused, ringing or snoozed. */
function statusLine(item: Schedule): string {
    if (item.ringing) return item.ringing.status === 'waiting' ? t('assistant.schedule.ringing') : t('assistant.schedule.snoozed');
    if (item.pausedLeft !== null) return t('assistant.schedule.paused');
    return t('assistant.schedule.of', { length: clockText(item.duration ?? 0) });
}

onMounted(() => {
    startAlerts();
    void load();
    void keepAwake();
    reload = setInterval(() => void load(), RELOAD_MS);
    ticker = setInterval(() => (now.value = Date.now()), 1000);
    window.addEventListener('resize', onResize);
    document.addEventListener('fullscreenchange', onFullScreen);
    document.addEventListener('visibilitychange', onVisibility);
    offs.push(
        onScreenEvent('schedule', () => void load()),
        onScreenEvent('notification', () => void load())
    );
});

onUnmounted(() => {
    for (const off of offs) off();
    if (reload) clearInterval(reload);
    if (ticker) clearInterval(ticker);
    window.removeEventListener('resize', onResize);
    document.removeEventListener('fullscreenchange', onFullScreen);
    document.removeEventListener('visibilitychange', onVisibility);
    void wakeLock?.release().catch(() => undefined);
    wakeLock = null;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    stopAlerts();
});
</script>

<template>
    <div class="board d-flex flex-column flex-grow-1 min-h-0 bg-body">
        <div class="d-flex align-items-center gap-2 px-3 py-2">
            <RouterLink :to="{ name: 'assistant-schedule' }" class="btn-text theme-secondary" :title="t('assistant.schedule.back')">
                <i class="fa-solid fa-arrow-left me-2" aria-hidden="true"></i>{{ t('menu.item.schedule') }}
            </RouterLink>
            <span v-if="timers.length" class="ms-auto fs-clock fw-semibold font-monospace">{{ clock }}</span>
            <button
                v-if="canFullScreen"
                type="button"
                class="btn-text theme-secondary"
                :class="{ 'ms-auto': !timers.length }"
                :title="fullScreen ? t('assistant.schedule.exitFullScreen') : t('assistant.schedule.fullScreen')"
                :aria-label="fullScreen ? t('assistant.schedule.exitFullScreen') : t('assistant.schedule.fullScreen')"
                @click="toggleFullScreen"
            >
                <i :class="fullScreen ? 'fa-solid fa-compress' : 'fa-solid fa-expand'" aria-hidden="true"></i>
            </button>
        </div>
        <div v-if="error" class="alert theme-danger mx-3" role="alert">{{ error }}</div>

        <div v-if="view && !timers.length" class="empty flex-grow-1 d-flex flex-column align-items-center justify-content-center text-center p-3">
            <div class="empty-clock fw-semibold font-monospace">{{ clock }}</div>
            <p class="text-lg fg-2 mb-1">{{ t('assistant.schedule.boardEmpty') }}</p>
            <p class="fg-3">{{ t('assistant.schedule.boardHint') }}</p>
        </div>

        <div v-else class="grid-board flex-grow-1 min-h-0 p-3 pt-0" :style="{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }">
            <section v-for="item in timers" :key="item._id" class="timer-card" :class="{ 'is-ringing': item.ringing?.status === 'waiting', 'is-paused': item.pausedLeft !== null }">
                <div class="timer-body">
                    <h2 class="timer-title text-truncate" :title="item.title">{{ item.title }}</h2>
                    <div class="timer-time font-monospace" role="timer">{{ clockText(timeLeft(item, now) ?? 0) }}</div>
                    <div class="timer-status fg-2">{{ statusLine(item) }}</div>
                    <div class="progress timer-bar" role="progressbar" :aria-valuenow="Math.round(progress(item, now) * 100)" aria-valuemin="0" aria-valuemax="100">
                        <div class="progress-bar" :style="{ width: `${progress(item, now) * 100}%` }"></div>
                    </div>
                    <div class="d-flex flex-wrap justify-content-center gap-2">
                        <template v-if="!item.ringing">
                            <button
                                v-if="item.pausedLeft === null"
                                type="button"
                                class="btn-outline theme-secondary btn-lg"
                                :disabled="busy"
                                :title="t('assistant.schedule.pause')"
                                @click="act(() => api.schedule.update(item._id, { pause: true }))"
                            >
                                <i class="fa-solid fa-pause" aria-hidden="true"></i><span class="visually-hidden">{{ t('assistant.schedule.pause') }}</span>
                            </button>
                            <button
                                v-else
                                type="button"
                                class="btn-outline theme-secondary btn-lg"
                                :disabled="busy"
                                :title="t('assistant.schedule.resume')"
                                @click="act(() => api.schedule.update(item._id, { resume: true }))"
                            >
                                <i class="fa-solid fa-play" aria-hidden="true"></i><span class="visually-hidden">{{ t('assistant.schedule.resume') }}</span>
                            </button>
                            <button type="button" class="btn-outline theme-secondary btn-lg text-nowrap" :disabled="busy" @click="act(() => api.schedule.update(item._id, { add: 60_000 }))">
                                {{ t('assistant.schedule.addMinute') }}
                            </button>
                        </template>
                        <button type="button" class="btn-outline theme-danger btn-lg" :disabled="busy" :title="t('assistant.schedule.delete')" @click="act(() => api.schedule.delete(item._id))">
                            <i class="fa-solid fa-trash" aria-hidden="true"></i><span class="visually-hidden">{{ t('assistant.schedule.delete') }}</span>
                        </button>
                    </div>
                </div>
            </section>
        </div>
    </div>
    <AlertStack />
</template>

<style scoped>
/* Bootstrap has no type that grows with its box: each card is a size container, and its text is sized from it. */
.grid-board {
    display: grid;
    grid-auto-rows: minmax(0, 1fr);
    gap: 1rem;
}

.timer-card {
    container-type: size;
    min-height: 0;
    border: 1px solid var(--bs-border-color);
    border-radius: 1rem;
    background: var(--bs-bg-1);
}

.timer-body {
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3cqh;
    padding: 4cqh 4cqw;
    text-align: center;
}

.timer-title {
    max-width: 100%;
    margin: 0;
    font-size: clamp(1rem, min(10cqh, 7cqw), 4rem);
    font-weight: 600;
}

.timer-time {
    font-size: min(32cqh, 19cqw);
    font-weight: 700;
    line-height: 1;
    font-variant-numeric: tabular-nums;
}

.timer-status {
    font-size: clamp(0.875rem, min(6cqh, 4cqw), 2rem);
}

.timer-bar {
    width: 80%;
    height: max(0.375rem, 1.5cqh);
}

.is-paused .timer-time {
    opacity: 0.5;
}

.is-ringing {
    border-color: var(--bs-danger-border);
    border-width: 3px;
}

.is-ringing .timer-time {
    animation: blink 1s step-end infinite;
}

@keyframes blink {
    50% {
        opacity: 0.3;
    }
}

.fs-clock {
    font-size: 1.5rem;
}

.empty-clock {
    font-size: min(22vw, 30vh);
    line-height: 1;
    margin-bottom: 2rem;
}
</style>
