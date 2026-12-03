<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, useTemplateRef } from 'vue';

/**
 * The Browser panel (docs/browser.md, Seeing it from the browser you are in): the tab Jarvis is using, live, and your
 * clicks, scrolls and keys played back into it, from any Jarvis screen (your phone too); and what Jarvis did. It
 * imports nothing of the client: its text, its socket and its way back come in as props (docs/modules.md, Its screen).
 */
const props = defineProps<{
    /** The client's `t`, for this module's keys (`module.browser.…`). */
    t: (key: string, params?: Record<string, string | number>) => string;
    /** Opens the module's socket. */
    connect: () => Promise<WebSocket>;
}>();

type Phase = 'closed' | 'downloading' | 'starting' | 'open' | 'signingIn' | 'failed';

interface ActivityItem {
    at: string;
    text: string;
}

const state = reactive({
    connection: 'connecting' as 'connecting' | 'open' | 'closed',
    phase: 'closed' as Phase,
    url: null as string | null,
    title: null as string | null,
    viewport: null as { width: number; height: number } | null,
    tabs: 0,
    activity: [] as ActivityItem[],
    frame: '' as string,
    address: '',
    typing: ''
});

const screen = useTemplateRef<HTMLImageElement>('screen');
const addressFocused = ref(false);
let socket: WebSocket | null = null;
let closed = false;
let retry: ReturnType<typeof setTimeout> | null = null;

/** What the panel says when it has no page to show. */
const PHASE_KEY: Record<Phase, string> = {
    closed: 'module.browser.panelClosed',
    downloading: 'module.browser.panelDownloading',
    starting: 'module.browser.panelStarting',
    open: 'module.browser.panelStarting',
    signingIn: 'module.browser.signingIn',
    failed: 'module.browser.panelFailed'
};

const live = computed(() => state.connection === 'open' && state.phase === 'open' && state.frame !== '');

async function open(): Promise<void> {
    state.connection = 'connecting';
    try {
        socket = await props.connect();
    } catch {
        return again();
    }
    socket.onopen = () => (state.connection = 'open');
    socket.onmessage = (event) => {
        if (typeof event.data !== 'string') return showFrame(event.data as ArrayBuffer);
        const message = JSON.parse(event.data) as { type: string } & Record<string, unknown>;
        if (message.type === 'activity') state.activity = message.items as ActivityItem[];
        else if (message.type === 'state') {
            state.phase = message.phase as Phase;
            state.url = message.url as string | null;
            state.title = message.title as string | null;
            state.viewport = message.viewport as { width: number; height: number } | null;
            state.tabs = message.tabs as number;
            if (!addressFocused.value) state.address = state.url ?? '';
            if (state.phase !== 'open') clearFrame();
        }
    };
    socket.onclose = () => {
        socket = null;
        state.connection = 'closed';
        again();
    };
}

/** Connects again after a moment while the panel is shown (Jarvis restarted, the network blinked). */
function again(): void {
    if (closed || retry) return;
    retry = setTimeout(() => {
        retry = null;
        void open();
    }, 2000);
}

function showFrame(data: ArrayBuffer): void {
    const old = state.frame;
    state.frame = URL.createObjectURL(new Blob([data], { type: 'image/jpeg' }));
    if (old) URL.revokeObjectURL(old);
}

function clearFrame(): void {
    if (state.frame) URL.revokeObjectURL(state.frame);
    state.frame = '';
}

function send(message: Record<string, unknown>): void {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

/** Where on the page a point on the picture is, in the page's own pixels. */
function pagePoint(event: MouseEvent): { x: number; y: number } | null {
    const image = screen.value;
    if (!image || !state.viewport) return null;
    const box = image.getBoundingClientRect();
    return { x: Math.round(((event.clientX - box.left) / box.width) * state.viewport.width), y: Math.round(((event.clientY - box.top) / box.height) * state.viewport.height) };
}

function click(event: MouseEvent, button: 'left' | 'right' = 'left'): void {
    const point = pagePoint(event);
    if (point) send({ type: 'click', ...point, button, count: event.detail === 2 ? 2 : 1 });
}

/** Scrolls, a few times a second at most. */
let wheelDelta = { dx: 0, dy: 0 };
let wheelAt: { x: number; y: number } | null = null;
let wheelTimer: ReturnType<typeof setTimeout> | null = null;
function wheel(event: WheelEvent): void {
    wheelAt = pagePoint(event) ?? wheelAt;
    wheelDelta = { dx: wheelDelta.dx + event.deltaX, dy: wheelDelta.dy + event.deltaY };
    wheelTimer ??= setTimeout(() => {
        wheelTimer = null;
        if (wheelAt) send({ type: 'wheel', ...wheelAt, dx: Math.round(wheelDelta.dx), dy: Math.round(wheelDelta.dy) });
        wheelDelta = { dx: 0, dy: 0 };
    }, 120);
}

const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock']);

/** A key on the picture: a character is typed; a named key (Enter, Backspace, Control+a) is pressed. */
function key(event: KeyboardEvent): void {
    if (event.isComposing || MODIFIERS.has(event.key)) return;
    event.preventDefault();
    const shortcut = event.ctrlKey || event.metaKey || event.altKey;
    if (event.key.length === 1 && !shortcut) return send({ type: 'text', text: event.key });
    const name = event.key === ' ' ? 'Space' : event.key;
    if (!/^[A-Za-z0-9]{1,12}$/.test(name)) return;
    const mods = `${event.ctrlKey ? 'Control+' : ''}${event.altKey ? 'Alt+' : ''}${event.metaKey ? 'Meta+' : ''}${event.shiftKey && name.length > 1 ? 'Shift+' : ''}`;
    send({ type: 'key', key: `${mods}${name}` });
}

function paste(event: ClipboardEvent): void {
    const text = event.clipboardData?.getData('text/plain');
    if (text) {
        event.preventDefault();
        send({ type: 'text', text: text.slice(0, 2000) });
    }
}

/** On a phone: type in the box, then send it to the field in focus on the page. */
function typeText(): void {
    if (!state.typing) return;
    send({ type: 'text', text: state.typing });
    state.typing = '';
}

function go(): void {
    if (state.address.trim()) send({ type: 'navigate', url: state.address.trim() });
}

function time(at: string): string {
    return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

onMounted(() => void open());
onUnmounted(() => {
    closed = true;
    if (retry) clearTimeout(retry);
    if (wheelTimer) clearTimeout(wheelTimer);
    socket?.close();
    clearFrame();
});
</script>

<template>
    <div class="d-grid gap-3">
        <form class="d-flex gap-2 align-items-center" @submit.prevent="go">
            <button type="button" class="btn-outline theme-secondary btn-sm" :disabled="!live" :title="props.t('module.browser.panelBack')" @click="send({ type: 'back' })">
                <i class="fa-solid fa-arrow-left" aria-hidden="true"></i><span class="visually-hidden">{{ props.t('module.browser.panelBack') }}</span>
            </button>
            <input
                v-model="state.address"
                class="form-control form-control-sm flex-grow-1"
                type="text"
                inputmode="url"
                :disabled="!live"
                :aria-label="props.t('module.browser.panelAddress')"
                :placeholder="props.t('module.browser.panelAddress')"
                @focus="addressFocused = true"
                @blur="addressFocused = false"
            />
            <button type="submit" class="btn-solid theme-primary btn-sm" :disabled="!live">{{ props.t('module.browser.panelGo') }}</button>
        </form>

        <div v-if="state.connection !== 'open'" class="alert theme-secondary text-sm mb-0" role="status">
            {{ props.t(state.connection === 'connecting' ? 'module.browser.panelConnecting' : 'module.browser.panelDisconnected') }}
        </div>
        <div v-else-if="state.phase === 'signingIn'" class="alert theme-info text-sm mb-0" role="status">{{ props.t('module.browser.signingIn') }}</div>
        <div v-else-if="state.phase !== 'open'" class="alert theme-secondary text-sm mb-0 d-flex flex-wrap align-items-center gap-2" role="status">
            <span class="me-auto">{{ props.t(PHASE_KEY[state.phase]) }}</span>
            <button v-if="state.phase === 'closed' || state.phase === 'failed'" type="button" class="btn-solid theme-primary btn-sm" @click="send({ type: 'open' })">
                {{ props.t('module.browser.open') }}
            </button>
        </div>

        <div v-if="live" class="d-grid gap-2">
            <div class="text-xs fg-2 text-truncate">
                <span class="fw-semibold">{{ state.title || state.url }}</span>
                <span v-if="state.tabs > 1"> · {{ props.t('module.browser.panelTabs', { count: state.tabs }) }}</span>
            </div>
            <!-- The page: click, scroll and type on it. -->
            <div class="browser-screen border rounded-2" tabindex="0" :aria-label="props.t('module.browser.panelScreen')" @keydown="key" @paste="paste">
                <img ref="screen" :src="state.frame" :alt="state.title ?? ''" draggable="false" @click="click($event)" @contextmenu.prevent="click($event, 'right')" @wheel.prevent="wheel" />
            </div>
            <p class="text-xs fg-2 mb-0">{{ props.t('module.browser.panelHint') }}</p>
            <form class="d-flex gap-2" @submit.prevent="typeText">
                <input
                    v-model="state.typing"
                    class="form-control form-control-sm flex-grow-1"
                    type="text"
                    :placeholder="props.t('module.browser.panelTypeHere')"
                    :aria-label="props.t('module.browser.panelTypeHere')"
                />
                <button type="submit" class="btn-outline theme-secondary btn-sm">{{ props.t('module.browser.panelType') }}</button>
                <button v-for="name in ['Enter', 'Backspace', 'Tab']" :key="name" type="button" class="btn-outline theme-secondary btn-sm" @click="send({ type: 'key', key: name })">{{ name }}</button>
            </form>
        </div>

        <section>
            <h2 class="h6 fw-semibold mb-2">{{ props.t('module.browser.panelActivity') }}</h2>
            <p v-if="state.activity.length === 0" class="text-sm fg-2 mb-0">{{ props.t('module.browser.panelNoActivity') }}</p>
            <ol v-else class="list-unstyled text-sm mb-0 d-grid gap-1">
                <li v-for="item in [...state.activity].reverse()" :key="item.at + item.text" class="d-flex gap-2">
                    <span class="fg-2 text-xs text-nowrap pt-1">{{ time(item.at) }}</span>
                    <span class="text-break">{{ item.text }}</span>
                </li>
            </ol>
        </section>
    </div>
</template>

<style scoped>
.browser-screen {
    overflow: hidden;
    cursor: pointer;
    outline-offset: 2px;
}
.browser-screen img {
    display: block;
    width: 100%;
    height: auto;
    user-select: none;
}
</style>
