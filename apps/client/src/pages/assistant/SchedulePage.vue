<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { RouterLink } from 'vue-router';
import type { Id, Schedule, ScheduleListView } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { onScreenEvent } from '../../alerts.ts';
import { errorMessage } from '../../api/errors.ts';
import PageHeader from '../../components/PageHeader.vue';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import { whenText } from './common/notification.ts';
import { KIND_ICON, KIND_LABEL, NOTIFY_ON_LABEL, clockText, groups, isDone, progress, timeLeft } from './common/schedule.ts';

/**
 * Assistant → Schedules (docs/schedules.md): timers counting down, alarms, reminders and tasks, soonest first. They are
 * made by talking to Jarvis; here they are paused, resumed, run now, given more time (timers) and deleted. The list
 * reloads every 10 seconds; the countdowns tick every second.
 */
const RELOAD_MS = 10_000;

const view = ref<ScheduleListView | null>(null);
const error = ref('');
const busy = ref(false);
const now = ref(Date.now());
const open = ref(new Set<Id>());
let reload: ReturnType<typeof setInterval> | null = null;
let ticker: ReturnType<typeof setInterval> | null = null;
const offs: (() => void)[] = [];

async function load(): Promise<void> {
    try {
        view.value = await api.schedule.list();
        error.value = '';
    } catch (caught) {
        error.value = errorMessage(caught);
    }
}

onMounted(() => {
    void load();
    reload = setInterval(() => void load(), RELOAD_MS);
    ticker = setInterval(() => (now.value = Date.now()), 1000);
    // Told by the event stream: a schedule set in a conversation, gone off, stopped or snoozed shows at once.
    offs.push(
        onScreenEvent('schedule', () => void load()),
        onScreenEvent('notification', () => void load())
    );
});
onUnmounted(() => {
    for (const off of offs) off();
    if (reload) clearInterval(reload);
    if (ticker) clearInterval(ticker);
});

/** Runs an action, then reloads; its error is shown. */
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

function toggle(id: Id): void {
    const next = new Set(open.value);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    open.value = next;
}

/** When it goes off next, in words: a time, paused, or done. */
function whenLine(item: Schedule): string {
    if (!item.enabled) return t('assistant.schedule.paused');
    if (isDone(item)) return item.last ? t('assistant.schedule.doneAt', { at: whenText(item.last.at) }) : t('assistant.schedule.done');
    return item.next ? whenText(item.next) : '';
}

function lastLine(item: Schedule): string {
    if (!item.last) return '';
    return t('assistant.schedule.last', {
        at: whenText(item.last.at),
        result: t(`assistant.schedule.result${item.last.result[0]!.toUpperCase()}${item.last.result.slice(1)}` as 'assistant.schedule.resultSent')
    });
}
</script>

<template>
    <PageHeader :title="t('menu.item.schedule')" :icon="ICONS.schedule">
        <RouterLink :to="{ name: 'assistant-schedule-timers' }" class="btn-outline theme-secondary btn-sm text-nowrap" :title="t('assistant.schedule.boardTitle')">
            <i class="fa-solid fa-tablet-screen-button me-1" aria-hidden="true"></i>{{ t('assistant.schedule.board') }}
        </RouterLink>
        <RouterLink :to="{ name: 'system-config', query: { focus: 'schedule' } }" class="btn-outline theme-secondary btn-sm text-nowrap" :title="t('assistant.schedule.settingsTitle')">
            <i class="fa-solid fa-gear me-1" aria-hidden="true"></i>{{ t('assistant.schedule.settings') }}
        </RouterLink>
    </PageHeader>

    <p class="fg-2 text-sm mb-3">{{ t('assistant.schedule.intro') }}</p>
    <div v-if="error" class="alert theme-danger" role="alert">{{ error }}</div>
    <p v-if="!view && !error" class="fg-2">{{ t('assistant.schedule.loading') }}</p>
    <p v-else-if="view && view.schedules.length === 0" class="fg-2">{{ t('assistant.schedule.empty') }}</p>

    <section v-for="group in view ? groups(view.schedules) : []" :key="group.key" class="mb-4">
        <h2 class="h6 mb-2">{{ t(group.title) }}</h2>
        <ul class="list-group">
            <li v-for="item in group.items" :key="item._id" class="list-group-item d-grid gap-2" :class="{ 'is-ringing': item.ringing?.status === 'waiting' }">
                <div class="d-flex align-items-center gap-3">
                    <i :class="[KIND_ICON[item.kind], 'kind-icon']" :title="t(KIND_LABEL[item.kind])" aria-hidden="true"></i>
                    <button type="button" class="row-toggle flex-grow-1 min-w-0 text-start" :aria-expanded="open.has(item._id)" @click="toggle(item._id)">
                        <span class="fw-semibold me-2">{{ item.title }}</span>
                        <span v-if="item.kind === 'script' && item.title !== item.script" class="font-monospace text-xs fg-2 me-2">{{ item.script }}</span>
                        <span v-if="item.ringing" class="badge me-2" :class="item.ringing.status === 'waiting' ? 'theme-danger' : 'theme-info'">
                            {{ item.ringing.status === 'waiting' ? t('assistant.schedule.ringing') : t('assistant.schedule.snoozed') }}
                        </span>
                        <span class="d-flex flex-wrap gap-2 text-xs fg-2 mt-1">
                            <template v-if="item.kind === 'timer' && !isDone(item)">
                                <span class="font-monospace countdown">{{ clockText(timeLeft(item, now) ?? 0) }}</span>
                                <span>{{ item.pausedLeft !== null ? t('assistant.schedule.paused') : t('assistant.schedule.of', { length: clockText(item.duration ?? 0) }) }}</span>
                            </template>
                            <span v-else>{{ whenLine(item) }}</span>
                            <span v-if="item.repeatText">· {{ item.repeatText }}</span>
                            <span v-if="item.notify.untilAcknowledged">· {{ t('assistant.schedule.untilGotIt') }}</span>
                        </span>
                    </button>
                    <div class="d-flex gap-1 flex-shrink-0">
                        <template v-if="item.kind === 'timer' && !isDone(item)">
                            <button
                                v-if="item.pausedLeft === null"
                                type="button"
                                class="btn-outline theme-secondary btn-sm"
                                :disabled="busy"
                                :title="t('assistant.schedule.pause')"
                                @click="act(() => api.schedule.update(item._id, { pause: true }))"
                            >
                                <i class="fa-solid fa-pause" aria-hidden="true"></i><span class="visually-hidden">{{ t('assistant.schedule.pause') }}</span>
                            </button>
                            <button
                                v-else
                                type="button"
                                class="btn-outline theme-secondary btn-sm"
                                :disabled="busy"
                                :title="t('assistant.schedule.resume')"
                                @click="act(() => api.schedule.update(item._id, { resume: true }))"
                            >
                                <i class="fa-solid fa-play" aria-hidden="true"></i><span class="visually-hidden">{{ t('assistant.schedule.resume') }}</span>
                            </button>
                            <button type="button" class="btn-outline theme-secondary btn-sm text-nowrap" :disabled="busy" @click="act(() => api.schedule.update(item._id, { add: 60_000 }))">
                                {{ t('assistant.schedule.addMinute') }}
                            </button>
                        </template>
                        <template v-else-if="item.kind !== 'timer'">
                            <button
                                type="button"
                                class="btn-outline theme-secondary btn-sm"
                                :disabled="busy"
                                :title="item.enabled ? t('assistant.schedule.pause') : t('assistant.schedule.resume')"
                                @click="act(() => api.schedule.update(item._id, { enabled: !item.enabled }))"
                            >
                                <i :class="item.enabled ? 'fa-solid fa-pause' : 'fa-solid fa-play'" aria-hidden="true"></i>
                                <span class="visually-hidden">{{ item.enabled ? t('assistant.schedule.pause') : t('assistant.schedule.resume') }}</span>
                            </button>
                            <button type="button" class="btn-outline theme-secondary btn-sm" :disabled="busy" :title="t('assistant.schedule.runNow')" @click="act(() => api.schedule.run(item._id))">
                                <i class="fa-solid fa-forward" aria-hidden="true"></i><span class="visually-hidden">{{ t('assistant.schedule.runNow') }}</span>
                            </button>
                        </template>
                        <button type="button" class="btn-outline theme-danger btn-sm" :disabled="busy" :title="t('assistant.schedule.delete')" @click="act(() => api.schedule.delete(item._id))">
                            <i class="fa-solid fa-trash" aria-hidden="true"></i><span class="visually-hidden">{{ t('assistant.schedule.delete') }}</span>
                        </button>
                    </div>
                </div>
                <div
                    v-if="item.kind === 'timer' && !isDone(item)"
                    class="progress timer-bar"
                    role="progressbar"
                    :aria-valuenow="Math.round(progress(item, now) * 100)"
                    aria-valuemin="0"
                    aria-valuemax="100"
                >
                    <div class="progress-bar" :style="{ width: `${progress(item, now) * 100}%` }"></div>
                </div>
                <div v-if="open.has(item._id)" class="details text-sm d-grid gap-1">
                    <div v-if="item.message" class="text-pre">{{ item.message }}</div>
                    <div v-if="item.instructions" class="text-pre">{{ item.instructions }}</div>
                    <div v-if="item.kind === 'script'">
                        {{ t('assistant.schedule.script', { name: item.script }) }}
                        <template v-if="item.args.length"> {{ t('assistant.schedule.scriptArgs', { args: item.args.join(' ') }) }}</template>
                        · {{ t(NOTIFY_ON_LABEL[item.notifyOn]) }}
                        <template v-if="item.failures"> · {{ t('assistant.schedule.failures', { count: item.failures }) }}</template>
                    </div>
                    <div class="fg-2">
                        {{ t(KIND_LABEL[item.kind]) }} · {{ t('assistant.schedule.snoozeLength', { minutes: Math.round(item.snooze / 60_000) }) }}
                        <template v-if="item.allowChanges"> · {{ t('assistant.schedule.allowChanges') }}</template>
                    </div>
                    <div v-if="item.last" class="fg-2">
                        {{ lastLine(item) }}<template v-if="item.last.note"> ({{ item.last.note }})</template>
                    </div>
                    <div class="d-flex flex-wrap gap-3">
                        <RouterLink v-if="item.source.kind === 'conversation' && item.source.id" :to="{ name: 'assistant-conversation', params: { id: item.source.id } }">{{
                            t('assistant.schedule.madeIn')
                        }}</RouterLink>
                        <RouterLink v-if="item.conversationId" :to="{ name: 'assistant-conversation', params: { id: item.conversationId } }">{{ t('assistant.schedule.runs') }}</RouterLink>
                        <RouterLink v-if="item.kind === 'script'" :to="{ name: 'assistant-script', query: { script: item.script } }">{{ t('assistant.schedule.openScript') }}</RouterLink>
                        <RouterLink :to="{ name: 'assistant-notification' }">{{ t('assistant.schedule.notifications') }}</RouterLink>
                    </div>
                </div>
            </li>
        </ul>
    </section>
</template>

<style scoped>
.kind-icon {
    width: 1.25rem;
    text-align: center;
}

.row-toggle {
    background: none;
    border: 0;
    padding: 0;
    color: inherit;
}

.countdown {
    font-size: 1rem;
    font-weight: 600;
}

.timer-bar {
    height: 0.25rem;
    margin-left: 2.25rem;
}

.is-ringing .kind-icon {
    animation: ring 1s ease-in-out infinite;
}

@keyframes ring {
    50% {
        transform: rotate(-15deg);
    }
}

.text-pre {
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
