<script setup lang="ts">
import { computed, ref } from 'vue';
import { RouterLink } from 'vue-router';
import type { Notification } from '@jarvis/api';
import { errorMessage } from '../api/errors.ts';
import { acknowledgeAlert, alerts, clearAway, closeAlert, enableSound, listen, screenSettings, snoozeAlert, sound } from '../alerts.ts';
import { whenText } from '../pages/assistant/common/notification.ts';
import { t } from '../i18n/index.ts';

/**
 * The notifications popped up on this screen (docs/notifications.md, The Jarvis screen). A ringing timer or alarm takes
 * the middle of the screen, beeping, with ⏹ Stop and 💤 Snooze; other notifications stack in the corner, with ✓ Got it
 * (or Close) and Snooze. Pressing a button here stops it everywhere, Telegram included.
 */
const ringing = computed(() => alerts.list.filter((item) => item.ring));
const others = computed(() => alerts.list.filter((item) => !item.ring));
const error = ref('');

async function run(action: () => Promise<void>): Promise<void> {
    try {
        error.value = '';
        await action();
    } catch (caught) {
        error.value = errorMessage(caught);
    }
}

function snoozeLabel(item: Notification): string {
    return t('assistant.notification.snooze', { minutes: Math.round((item.snooze ?? 300_000) / 60_000) });
}
</script>

<template>
    <div v-if="ringing.length" class="alert-backdrop">
        <div class="ringing-stack">
            <section v-for="item in ringing" :key="item._id" class="ringing-card" role="alertdialog" :aria-label="item.title || item.text">
                <i class="fa-solid fa-bell bell" aria-hidden="true"></i>
                <h2 class="ringing-title">{{ item.title || item.text }}</h2>
                <p v-if="item.title" class="ringing-text">{{ item.text }}</p>
                <div class="d-flex flex-wrap justify-content-center gap-2">
                    <button type="button" class="btn-solid theme-danger btn-lg" @click="run(() => acknowledgeAlert(item._id))">
                        <i class="fa-solid fa-stop me-2" aria-hidden="true"></i>{{ t('assistant.notification.stop') }}
                    </button>
                    <button v-if="item.snooze" type="button" class="btn-outline theme-secondary btn-lg" @click="run(() => snoozeAlert(item._id))">
                        <i class="fa-solid fa-moon me-2" aria-hidden="true"></i>{{ snoozeLabel(item) }}
                    </button>
                </div>
            </section>
            <button v-if="sound.blocked" type="button" class="btn-solid theme-warning" @click="enableSound">
                <i class="fa-solid fa-volume-xmark me-2" aria-hidden="true"></i>{{ t('assistant.notification.soundBlocked') }}
            </button>
            <div v-if="screenSettings.listen" class="listening text-center">
                <span v-if="alerts.listening === 'on'" class="listening-on">
                    <i class="fa-solid fa-microphone me-2" aria-hidden="true"></i>{{ t('assistant.notification.listening') }}
                    <span v-if="alerts.heard" class="heard">“{{ alerts.heard }}”</span>
                </span>
                <span v-else-if="alerts.listening === 'starting'"><i class="fa-solid fa-microphone me-2" aria-hidden="true"></i>{{ t('assistant.notification.listenStarting') }}</span>
                <button v-else type="button" class="btn-outline theme-secondary" @click="listen(true)">
                    <i class="fa-solid fa-microphone me-2" aria-hidden="true"></i>{{ alerts.listening === 'error' ? t('assistant.notification.listenAgain') : t('assistant.notification.listen') }}
                </button>
            </div>
            <div v-if="error" class="alert theme-danger mb-0" role="alert">{{ error }}</div>
        </div>
    </div>

    <div v-if="others.length || alerts.away.length" class="toast-stack" aria-live="polite">
        <section v-if="alerts.away.length" class="toast-card" role="status">
            <div class="d-flex align-items-start gap-2">
                <i class="fa-solid fa-clock-rotate-left mt-1" aria-hidden="true"></i>
                <div class="flex-grow-1 min-w-0">
                    <div class="fw-semibold">{{ t('assistant.notification.away', { count: alerts.away.length }) }}</div>
                    <ul class="away-list">
                        <li v-for="item in alerts.away.slice(0, 6)" :key="item._id">
                            <span class="fg-2 me-1">{{ whenText(item.createdAt) }}</span>
                            <span v-if="item.title" class="fw-semibold me-1">{{ item.title }}</span>
                            <span>{{ item.text }}</span>
                        </li>
                    </ul>
                    <RouterLink v-if="alerts.away.length > 6" :to="{ name: 'assistant-notification' }" class="text-sm">{{
                        t('assistant.notification.awayMore', { count: alerts.away.length - 6 })
                    }}</RouterLink>
                </div>
            </div>
            <div class="d-flex gap-2 mt-2">
                <button type="button" class="btn-solid theme-primary btn-sm" @click="run(clearAway)">{{ t('assistant.notification.awaySeen') }}</button>
            </div>
        </section>
        <section v-for="item in others" :key="item._id" class="toast-card" role="status">
            <div class="d-flex align-items-start gap-2">
                <i class="fa-solid fa-bell mt-1" aria-hidden="true"></i>
                <div class="flex-grow-1 min-w-0">
                    <div v-if="item.title" class="fw-semibold">{{ item.title }}</div>
                    <div class="toast-text">{{ item.text }}</div>
                </div>
                <button v-if="!item.repeat" type="button" class="btn-close" :aria-label="t('assistant.notification.close')" @click="closeAlert(item._id)"></button>
            </div>
            <div v-if="item.repeat" class="d-flex gap-2 mt-2">
                <button type="button" class="btn-solid theme-success btn-sm" @click="run(() => acknowledgeAlert(item._id))">
                    <i class="fa-solid fa-check me-1" aria-hidden="true"></i>{{ t('assistant.notification.acknowledge') }}
                </button>
                <button v-if="item.snooze" type="button" class="btn-outline theme-secondary btn-sm" @click="run(() => snoozeAlert(item._id))">
                    <i class="fa-solid fa-moon me-1" aria-hidden="true"></i>{{ snoozeLabel(item) }}
                </button>
            </div>
        </section>
        <div v-if="error && !ringing.length" class="alert theme-danger mb-0" role="alert">{{ error }}</div>
    </div>
</template>

<style scoped>
.alert-backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--bs-z-dialog, 1055);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 1rem;
    background: rgb(0 0 0 / 0.55);
}

.ringing-stack {
    display: grid;
    gap: 1rem;
    width: min(32rem, 100%);
    max-height: 100%;
    overflow-y: auto;
}

.ringing-card {
    display: grid;
    gap: 0.75rem;
    justify-items: center;
    text-align: center;
    padding: 2rem 1.5rem;
    border: 2px solid var(--bs-danger-border);
    border-radius: 1rem;
    background: var(--bs-bg-1);
    color: var(--bs-fg-1);
    box-shadow: var(--bs-box-shadow-xl);
    animation: pulse 1.4s ease-in-out infinite;
}

.bell {
    font-size: 3rem;
    color: var(--bs-danger-base);
    animation: ring 0.7s ease-in-out infinite;
}

.ringing-title {
    margin: 0;
    font-size: 2rem;
    overflow-wrap: anywhere;
}

.ringing-text {
    margin: 0;
    font-size: 1.15rem;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
}

.toast-stack {
    position: fixed;
    right: 1rem;
    bottom: 1rem;
    z-index: var(--bs-z-toast, 1090);
    display: grid;
    gap: 0.5rem;
    width: min(22rem, calc(100vw - 2rem));
}

.toast-card {
    padding: 0.75rem 1rem;
    border: 1px solid var(--bs-border-color);
    border-radius: 0.75rem;
    background: var(--bs-bg-1);
    color: var(--bs-fg-1);
    box-shadow: var(--bs-box-shadow-lg);
}

.away-list {
    margin: 0.25rem 0 0;
    padding-left: 1rem;
    max-height: 12rem;
    overflow-y: auto;
    font-size: 0.875rem;
}

.away-list li {
    overflow-wrap: anywhere;
}

.listening {
    color: #fff;
}

.listening-on {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 0.25rem;
}

.listening-on .fa-microphone {
    animation: listen 1.2s ease-in-out infinite;
}

.heard {
    opacity: 0.8;
    font-style: italic;
}

@keyframes listen {
    50% {
        opacity: 0.4;
    }
}

.toast-text {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
}

@keyframes ring {
    0%,
    100% {
        transform: rotate(0);
    }
    25% {
        transform: rotate(-18deg);
    }
    75% {
        transform: rotate(18deg);
    }
}

@keyframes pulse {
    50% {
        box-shadow:
            0 0 0 0.5rem rgb(220 53 69 / 0.25),
            var(--bs-box-shadow-xl);
    }
}

@media (prefers-reduced-motion: reduce) {
    .ringing-card,
    .bell {
        animation: none;
    }
}
</style>
