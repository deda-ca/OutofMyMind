<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { RouterLink } from 'vue-router';
import type { Id, Notification, NotificationListView } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { onScreenEvent, screenSettings } from '../../alerts.ts';
import { errorMessage } from '../../api/errors.ts';
import PageHeader from '../../components/PageHeader.vue';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import { SOURCE_LABEL, STATUS_LABEL, STATUS_LOOK, canSnooze, intervalText, isOpen, sendCount, whenText } from './common/notification.ts';

/**
 * Assistant → Notifications (docs/notifications.md): the channels (Telegram) with a test, and what was sent, newest
 * first, with ✓ Got it and Stop on those still repeating. Notifications are set up by talking to Jarvis; this is for
 * seeing what happened. The list reloads every 10 seconds while the screen is open.
 */
const RELOAD_MS = 10_000;

const view = ref<NotificationListView | null>(null);
const error = ref('');
const note = ref('');
const busy = ref(false);
const open = ref(new Set<Id>());
let timer: ReturnType<typeof setInterval> | null = null;
let off: (() => void) | null = null;

async function load(): Promise<void> {
    try {
        view.value = await api.notification.list();
        error.value = '';
    } catch (caught) {
        error.value = errorMessage(caught);
    }
}

onMounted(() => {
    void load();
    timer = setInterval(() => void load(), RELOAD_MS);
    // Told by the event stream: shown at once.
    off = onScreenEvent('notification', () => void load());
});
onUnmounted(() => {
    if (timer) clearInterval(timer);
    off?.();
});

/** Runs an action, then reloads; its error is shown. */
async function act(run: () => Promise<unknown>, done = ''): Promise<void> {
    busy.value = true;
    note.value = '';
    try {
        await run();
        note.value = done;
    } catch (caught) {
        error.value = errorMessage(caught);
    } finally {
        busy.value = false;
        await load();
    }
}

function toggle(id: Id): void {
    const next = new Set(open.value);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    open.value = next;
}

function progress(item: Notification): string {
    return item.repeat ? t('assistant.notification.sentCount', { count: sendCount(item), times: item.repeat.times }) : '';
}

async function copy(text: string): Promise<void> {
    await navigator.clipboard.writeText(text).catch(() => undefined);
}
</script>

<template>
    <PageHeader :title="t('menu.item.notification')" :icon="ICONS.notification">
        <RouterLink :to="{ name: 'system-config', query: { focus: 'notification' } }" class="btn-outline theme-secondary btn-sm text-nowrap" :title="t('assistant.notification.settingsTitle')">
            <i class="fa-solid fa-gear me-1" aria-hidden="true"></i>{{ t('assistant.notification.settings') }}
        </RouterLink>
        <button
            type="button"
            class="btn-solid theme-primary btn-sm text-nowrap"
            :disabled="busy || !view?.channels.length"
            :title="t('assistant.notification.testTitle')"
            @click="act(() => api.notification.test(), t('assistant.notification.testSent'))"
        >
            <i class="fa-solid fa-paper-plane me-1" aria-hidden="true"></i>{{ t('assistant.notification.test') }}
        </button>
    </PageHeader>

    <p class="fg-2 text-sm mb-3">{{ t('assistant.notification.intro') }}</p>
    <div v-if="error" class="alert theme-danger" role="alert">{{ error }}</div>
    <div v-if="note" class="alert theme-success" role="status">{{ note }}</div>

    <h2 class="h6 mb-2">{{ t('assistant.notification.channels') }}</h2>
    <p v-if="view && view.channels.length === 0" class="alert theme-info">{{ t('assistant.notification.noChannel') }}</p>
    <ul v-else-if="view" class="list-group mb-4">
        <li v-for="channel in view.channels" :key="channel.id" class="list-group-item d-grid gap-1">
            <div class="d-flex flex-wrap align-items-center gap-2">
                <span class="channel-icon" aria-hidden="true">{{ channel.icon }}</span>
                <span class="fw-semibold">{{ channel.name }}</span>
                <span v-if="channel.target" class="text-sm fg-2">{{ channel.target }}</span>
                <span class="badge ms-auto" :class="channel.status === 'ready' ? 'theme-success' : channel.status === 'failed' ? 'theme-danger' : 'theme-secondary'">
                    {{ t(`assistant.notification.${channel.status}`) }}
                </span>
            </div>
            <div v-if="channel.error" class="text-sm fg-danger">{{ channel.error }}</div>
            <div v-if="channel.lastStranger" class="text-sm fg-2 d-flex flex-wrap align-items-center gap-2">
                <span>{{ t('assistant.notification.stranger', { name: channel.lastStranger.name || '?', chatId: channel.lastStranger.chatId, at: whenText(channel.lastStranger.at) }) }}</span>
                <button type="button" class="btn-outline theme-secondary btn-xs" @click="copy(channel.lastStranger.chatId)">{{ t('assistant.notification.copy') }}</button>
            </div>
        </li>
    </ul>

    <h2 class="h6 mb-2">{{ t('assistant.notification.screen') }}</h2>
    <div class="list-group mb-4">
        <div class="list-group-item d-flex align-items-start gap-2">
            <input id="screen-speak" v-model="screenSettings.speak" type="checkbox" class="check mt-1" />
            <label for="screen-speak">
                {{ t('assistant.notification.screenSpeak') }}
                <span class="d-block text-xs fg-2">{{ t('assistant.notification.screenSpeakHint') }}</span>
            </label>
        </div>
        <div class="list-group-item d-flex align-items-start gap-2">
            <input id="screen-listen" v-model="screenSettings.listen" type="checkbox" class="check mt-1" />
            <label for="screen-listen">
                {{ t('assistant.notification.screenListen') }}
                <span class="d-block text-xs fg-2">{{ t('assistant.notification.screenListenHint') }}</span>
            </label>
        </div>
    </div>

    <h2 class="h6 mb-2">{{ t('assistant.notification.history') }}</h2>
    <p v-if="!view && !error" class="fg-2">{{ t('assistant.notification.loading') }}</p>
    <p v-else-if="view && view.notifications.length === 0" class="fg-2">{{ t('assistant.notification.empty') }}</p>
    <ul v-if="view && view.notifications.length" class="list-group" :aria-label="t('assistant.notification.history')">
        <li v-for="item in view.notifications" :key="item._id" class="list-group-item d-grid gap-2">
            <div class="d-flex align-items-start gap-3">
                <i :class="[STATUS_LOOK[item.status].icon, 'status-icon', 'mt-1']" aria-hidden="true"></i>
                <button type="button" class="row-toggle flex-grow-1 min-w-0 text-start" :aria-expanded="open.has(item._id)" @click="toggle(item._id)">
                    <span v-if="item.title" class="fw-semibold me-2">{{ item.title }}</span>
                    <span class="notification-text">{{ item.text }}</span>
                    <span class="d-flex flex-wrap gap-2 text-xs fg-2 mt-1">
                        <span>{{ whenText(item.createdAt) }}</span>
                        <span class="badge" :class="STATUS_LOOK[item.status].theme">{{ t(STATUS_LABEL[item.status]) }}</span>
                        <span v-if="item.repeat && item.status !== 'snoozed'">{{ progress(item) }}</span>
                        <span v-if="item.status === 'snoozed' && item.nextAt">{{ t('assistant.notification.snoozedUntil', { at: whenText(item.nextAt) }) }}</span>
                    </span>
                </button>
                <div v-if="isOpen(item)" class="d-flex gap-1 flex-shrink-0">
                    <button type="button" class="btn-solid theme-success btn-sm" :disabled="busy" @click="act(() => api.notification.acknowledge(item._id))">
                        <i :class="item.ring ? 'fa-solid fa-stop' : 'fa-solid fa-check'" class="me-1" aria-hidden="true"></i
                        >{{ item.ring ? t('assistant.notification.stop') : t('assistant.notification.acknowledge') }}
                    </button>
                    <button v-if="canSnooze(item)" type="button" class="btn-outline theme-info btn-sm" :disabled="busy" @click="act(() => api.notification.snooze(item._id))">
                        <i class="fa-solid fa-moon me-1" aria-hidden="true"></i>{{ t('assistant.notification.snooze', { minutes: Math.round((item.snooze ?? 300_000) / 60_000) }) }}
                    </button>
                    <button
                        type="button"
                        class="btn-outline theme-secondary btn-sm"
                        :disabled="busy"
                        :title="t('assistant.notification.cancelTitle')"
                        @click="act(() => api.notification.cancel(item._id))"
                    >
                        {{ t('assistant.notification.cancel') }}
                    </button>
                </div>
            </div>
            <div v-if="open.has(item._id)" class="details text-sm d-grid gap-1">
                <div class="fg-2">
                    {{ t(SOURCE_LABEL[item.source.kind]) }}
                    <RouterLink v-if="item.source.kind === 'conversation' && item.source.id" :to="{ name: 'assistant-conversation', params: { id: item.source.id } }" class="ms-1">{{
                        t('assistant.notification.openConversation')
                    }}</RouterLink>
                    · {{ item.repeat ? t('assistant.notification.repeat', { every: intervalText(item.repeat.every), times: item.repeat.times }) : t('assistant.notification.once') }}
                </div>
                <div v-if="item.acknowledgedVia && item.endedAt" class="fg-2">{{ t('assistant.notification.via', { via: item.acknowledgedVia, at: whenText(item.endedAt) }) }}</div>
                <div class="fw-semibold">{{ t('assistant.notification.sends') }}</div>
                <ol class="mb-0 ps-3">
                    <li v-for="(send, index) in item.sends" :key="index" :class="{ 'fg-danger': !send.ok }">
                        {{ whenText(send.at) }} · {{ send.channel }} · {{ send.ok ? t('assistant.notification.sendOk') : t('assistant.notification.sendFailed', { error: send.error ?? '' }) }}
                    </li>
                </ol>
            </div>
        </li>
    </ul>
</template>

<style scoped>
.channel-icon {
    font-size: 1.25rem;
}

.status-icon {
    width: 1.25rem;
    text-align: center;
}

.row-toggle {
    background: none;
    border: 0;
    padding: 0;
    color: inherit;
}

.notification-text {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
}

.details {
    margin-left: 2.25rem;
    padding: 0.5rem 0.75rem;
    border-radius: 0.5rem;
    background: var(--bs-bg-2);
}
</style>
