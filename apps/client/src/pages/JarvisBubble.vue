<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { useRoute, useRouter, type RouteLocationRaw } from 'vue-router';
import type { HeardLine, Id, MessageSpeaker, MessageVoice, ToolCallView } from '@jarvis/api';
import { api } from '../api/index.ts';
import { errorMessage } from '../api/errors.ts';
import MarkdownText from '../components/MarkdownText.vue';
import { BUBBLE_SIZE, DRAG_SLOP, besideBubble, chipBeside, facing, parsePlace, pixelsToPlace, placeToPixels, snapToEdge, type BubblePlace } from '../components/bubble.ts';
import { Dictation } from '../components/dictation.ts';
import { useModalHost } from '../components/modal-host.ts';
import type { ReadSource } from '../components/read-aloud.ts';
import { ReadingHold } from '../components/reading-hold.ts';
import { messageKey } from './assistant/common/conversation.ts';
import { LIVE, ensureConversation, openConversation, rememberConversation, setSpeak, useConversations } from '../conversations.ts';
import { onHandsFree, restoreHandsFree, useHandsFree } from '../hands-free.ts';
import { t } from '../i18n/index.ts';
import { capturePage, currentScreen, routeScreen, screenLine } from '../screen.ts';
import { followActions } from '../screen-action.ts';
import { openedPlace, placeRoute } from '../screen-place.ts';
import { useSpeech } from '../speech.ts';
import { conversationLabel } from './assistant/common/conversation-format.ts';
import HandsFreeButton from './HandsFreeButton.vue';
import BubbleArc from './bubble/BubbleArc.vue';
import BubbleChip from './bubble/BubbleChip.vue';
import BubbleReadingInfo from './bubble/BubbleReadingInfo.vue';
import BubbleRing from './bubble/BubbleRing.vue';
import { useArcOpen } from './bubble/arc-open.ts';
import { useBubbleReading } from './bubble/reading.ts';
import ToolApproval from './assistant/ToolApproval.vue';
import { addText, caret, placeCaret, edited, moveCursor, setPartial, startDictation, type DictationText } from './assistant/common/dictation-text.ts';

/**
 * The Jarvis bubble (docs/bubble.md): one round button over every screen, dragged anywhere and kept there on this device.
 * Tap it and talk: its panel opens and what is heard is written in the panel's box, however long you pause, and sent only
 * when you say so (Send, Enter, or the bubble tapped again), with what the screen shows and what is selected
 * (`screen.ts`), to the conversation open last (`conversations.ts`, shared with Conversations). The reply is said aloud
 * when the speaker is on, and then it listens again. Tap it while Jarvis writes or speaks to stop. The small button on
 * it opens the panel: the last messages, the box, the speaker, and New. It is the app's one voice: a text being read
 * shows as a ring round it, a title chip beside it and an arc of buttons on hover or a long press (`bubble/`); a tap
 * pauses the reading, and it goes on once Jarvis has answered (`ReadingHold`).
 */
const store = useConversations();
const state = store.state;
const { reader, voice } = useSpeech();
const route = useRoute();
const router = useRouter();
// Hands-free (docs/hands-free.md): what it hears shows here, and its requests are sent as the bubble sends.
const handsFree = useHandsFree();
const handsFreeOn = computed(() => handsFree.status.value === 'listening' || handsFree.status.value === 'waiting');
/** A tap while hands-free listens (`wake` mode): the next phrase is for Jarvis, without its name. */
const forYou = handsFree.forYou;
/** The modes (docs/hands-free.md, Modes): the bubble is the button in `button` and `hold`; asleep, the microphone is off. */
const buttonMode = computed(() => handsFreeOn.value && handsFree.mode.value !== 'wake');
const asleep = computed(() => buttonMode.value && !handsFree.awake.value);
// Over an open modal dialog the bubble lives inside it, so it can still be used (docs/bubble.md, Over a dialog).
const { host: modalHost, refresh: refreshModalHost } = useModalHost();
watch(
    () => route.fullPath,
    () => void nextTick(refreshModalHost)
);

// ------------------------------------------------------------------ where it is

const PLACE_KEY = 'jarvis.bubble.place';
const place = shallowRef<BubblePlace>(readPlace());
const viewport = ref({ width: window.innerWidth, height: window.innerHeight });
/** While dragged: where it is, in px; null otherwise. */
const dragAt = shallowRef<{ left: number; top: number } | null>(null);

function readPlace(): BubblePlace {
    try {
        return parsePlace(localStorage.getItem(PLACE_KEY));
    } catch {
        return parsePlace(null);
    }
}

const pixels = computed(() => dragAt.value ?? placeToPixels(place.value, viewport.value.width, viewport.value.height));
const bubbleStyle = computed(() => ({ left: `${pixels.value.left}px`, top: `${pixels.value.top}px` }));
const besideStyle = computed(() => besideBubble(pixels.value.left, pixels.value.top, viewport.value.width, viewport.value.height));
const chipStyle = computed(() => chipBeside(pixels.value.left, pixels.value.top, viewport.value.width));
const toward = computed(() => facing(pixels.value.left, pixels.value.top, viewport.value.width, viewport.value.height));

function onResize(): void {
    viewport.value = { width: window.innerWidth, height: window.innerHeight };
}

/** A press on the bubble: a drag once it moves past `DRAG_SLOP`, else a tap (the click that follows). */
let press: { x: number; y: number; left: number; top: number; id: number } | null = null;
/** The press was a drag: the click that ends it isn't a tap. */
let dragged = false;

function onPointerDown(event: PointerEvent): void {
    if (event.button !== 0) return;
    press = { x: event.clientX, y: event.clientY, left: pixels.value.left, top: pixels.value.top, id: event.pointerId };
    dragged = false;
    // A long press on a touch screen opens the reading's buttons (a mouse has hover).
    arc.pressed(event);
    // Hold to talk: held from the press (a drag lets go of it at its end).
    if (buttonMode.value && handsFree.mode.value === 'hold') {
        reader.unlock();
        handsFree.press();
    }
}

function onPointerMove(event: PointerEvent): void {
    if (!press || event.pointerId !== press.id) return;
    const dx = event.clientX - press.x;
    const dy = event.clientY - press.y;
    if (!dragAt.value && Math.hypot(dx, dy) < DRAG_SLOP) return;
    arc.cancelPress();
    if (!dragAt.value) (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    dragged = true;
    const { width, height } = viewport.value;
    dragAt.value = {
        left: Math.min(Math.max(0, press.left + dx), width - BUBBLE_SIZE),
        top: Math.min(Math.max(0, press.top + dy), height - BUBBLE_SIZE)
    };
}

function onPointerUp(event: PointerEvent): void {
    if (!press || event.pointerId !== press.id) return;
    press = null;
    arc.cancelPress();
    if (handsFree.mode.value === 'hold') handsFree.unpress();
    const at = dragAt.value;
    if (!at) return;
    dragAt.value = null;
    // Let go near an edge: against it.
    const { width, height } = viewport.value;
    const rest = snapToEdge(at.left, at.top, width, height);
    place.value = pixelsToPlace(rest.left, rest.top, width, height);
    try {
        localStorage.setItem(PLACE_KEY, JSON.stringify(place.value));
    } catch {
        // Kept until reload.
    }
}

// ------------------------------------------------------------------ a reading: the ring, the chip, the arc of buttons

const reading = useBubbleReading();
const bubble = useTemplateRef<HTMLElement>('bubble');
/** The arc of buttons: hover with a mouse, or a long press. */
const arc = useArcOpen(bubble, reading);
const arcOpen = arc.open;

/** The ring: a reading's progress, or whole while a reply is said; pulsing while Jarvis speaks. */
const ring = computed(() => reading.progress ?? (speaking.value ? 1 : null));
const ringPulsing = computed(() => reading.playing || (speaking.value && !reader.paused.value));

// Tap means talk: a reading is held while the bubble listens and Jarvis answers, and goes on after (docs/bubble.md, Step 4).
const hold = new ReadingHold(reader);

// ------------------------------------------------------------------ what it is doing

/** A message of a conversation is being said (a reply, or one said again). */
const speaking = computed(() => typeof reader.key.value === 'string' && reader.key.value.startsWith('message:'));
const canListen = computed(() => voice.listener() !== null);
const canSpeak = computed(() => voice.speaker() !== null);

/** Where the dictated words go in the box; null when not listening. */
let dictated: DictationText | null = null;
/** The recordings of what is in the box, sent with it. */
let draftDictations: Id[] = [];
const micError = ref('');

const dictation = new Dictation(
    { open: () => api.dictation.open() },
    {
        ready: (id) => draftDictations.push(id),
        text: (text) => {
            if (dictated) showDictated(addText(dictated, text));
            idleSoon();
        },
        partial: (text) => {
            if (dictated) showDictated(setPartial(dictated, text));
            idleSoon();
        },
        ended: (error) => {
            clearIdle();
            dictated = null;
            micError.value = error ?? '';
        }
    }
);
const listening = computed(() => dictation.state.value !== 'idle');

type Phase = 'idle' | 'listening' | 'thinking' | 'writing' | 'speaking';
const phase = computed<Phase>(() => {
    if (listening.value) return 'listening';
    if (state.sending) return state.streaming ? 'writing' : 'thinking';
    return speaking.value ? 'speaking' : 'idle';
});
/** Idle with hands-free in `button` or `hold`: an ear, deaf while asleep. */
const icon = computed(() => (phase.value === 'idle' && buttonMode.value ? (asleep.value ? 'fa-ear-deaf' : 'fa-ear-listen') : PHASE_ICON[phase.value]));
const PHASE_ICON: Record<Phase, string> = {
    idle: 'fa-microphone',
    listening: 'fa-microphone-lines',
    thinking: 'fa-ellipsis',
    writing: 'fa-stop',
    speaking: 'fa-stop'
};
const PHASE_LABEL = computed(() => {
    switch (phase.value) {
        case 'listening':
            return t('ui.bubble.listening');
        case 'thinking':
        case 'writing':
            return t('ui.bubble.stopReply');
        case 'speaking':
            return t('ui.bubble.stopSpeaking');
        default:
            if (buttonMode.value)
                return handsFree.mode.value === 'hold'
                    ? t('ui.handsFree.holdToTalk', { key: handsFree.key.value })
                    : asleep.value
                      ? t('ui.handsFree.pressToWake', { key: handsFree.key.value })
                      : t('ui.handsFree.pressToSleep', { key: handsFree.key.value });
            return canListen.value ? (reading.source ? t('ui.bubble.talkReading') : t('ui.bubble.talk')) : t('ui.bubble.open');
    }
});

// ------------------------------------------------------------------ listening: into the box, sent when you say so

/** No words this long: the microphone stops, and what was said stays in the box. */
const IDLE_MS = 60_000;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function clearIdle(): void {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
}

function idleSoon(): void {
    clearIdle();
    idleTimer = setTimeout(() => dictation.stop(), IDLE_MS);
}

/** Opens the panel and listens into its box, at the cursor (or the end). */
async function startListening(): Promise<void> {
    // So the microphone doesn't hear it.
    hold.hold();
    micError.value = '';
    panelOpen.value = true;
    await ensureConversation();
    await nextTick();
    const element = box.value;
    dictated = startDictation(draft.value, element && document.activeElement === element ? element.selectionEnd : draft.value.length);
    element?.focus();
    idleSoon();
    void dictation.start();
}

/** Stops listening; the words still on their way go in the box. */
function stopListening(): void {
    clearIdle();
    dictation.stop();
}

/** The box with the dictated words, and the cursor after them (or where it was moved to). */
function showDictated(next: DictationText): void {
    dictated = next;
    draft.value = next.text;
    void nextTick(() => {
        const at = caret(next);
        if (box.value) placeCaret(box.value, at);
    });
}

/** Typed in while listening: what is said next goes at the cursor (`edited`). */
function onInput(): void {
    const element = box.value;
    if (!dictated || !element) return;
    dictated = edited(dictated, element.value, element.selectionEnd);
    if (dictated.text === element.value) return;
    const { text, at } = dictated;
    draft.value = text;
    void nextTick(() => box.value?.setSelectionRange(at, at));
}

/** The cursor moved (a click, an arrow key) while listening. */
function onCursor(): void {
    if (dictated && box.value) dictated = moveCursor(dictated, box.value.selectionStart);
}

/** The panel's microphone: listen, or stop (keeping the words). */
function toggleMic(): void {
    reader.unlock();
    relisten = false;
    if (listening.value) return stopListening();
    void startListening();
}

/** The bubble was tapped (or pressed with a key): talk, send what is in the box, or stop Jarvis. */
function tap(): void {
    if (arc.tookClick() || dragged) {
        dragged = false;
        return;
    }
    // A tap: the moment the browser lets sound start, for the reply said later.
    reader.unlock();
    if (listening.value) return sendDraft();
    // Hold to talk: the press and the let-go did it.
    if (buttonMode.value && handsFree.mode.value === 'hold') return;
    if (state.sending || speaking.value) return stopJarvis();
    // The button: wakes or sleeps (`button`); in `wake` mode, the next phrase is for Jarvis.
    if (handsFreeOn.value) return handsFree.press();
    if (!canListen.value) {
        panelOpen.value = true;
        return void nextTick(() => box.value?.focus());
    }
    void startListening();
}

function stopJarvis(): void {
    relisten = false;
    if (speaking.value) reader.stop();
    if (state.sending) void store.stop();
}

// ------------------------------------------------------------------ sending

/** The reply as the reader takes it: named after the conversation, and linked to it. */
function source(): ReadSource {
    const conversation = state.conversation;
    return {
        key: LIVE,
        title: title.value,
        route: conversation ? { name: 'assistant-conversation', params: { id: conversation._id } } : { name: 'assistant-conversation' },
        error: (error) => (state.speechError = errorMessage(error))
    };
}

// After a message sent by voice it listens again, once the reply is written and said (so it doesn't hear Jarvis).
/** Listen again when Jarvis is done. Stopping Jarvis, closing the panel or the microphone button cancels it. */
let relisten = false;
/** A send is under way (from before the reply starts to after it ends). */
let inFlight = false;

/** Jarvis is done (the reply written and said, or listening stopped): listen again, or else let a reading held go on. */
function settle(): void {
    if (inFlight || phase.value !== 'idle') return;
    if (relisten) {
        relisten = false;
        if (panelOpen.value && canListen.value) return void startListening();
    }
    hold.release();
}
watch(phase, settle);

/** Sends what is in the box (Send, Enter, or the bubble tapped while listening); what is still being said isn't waited for. */
function sendDraft(): void {
    const text = draft.value.trim();
    if (!text || state.sending) return;
    reader.unlock();
    relisten = listening.value;
    clearIdle();
    dictation.cancel();
    dictated = null;
    const spoken = draftDictations;
    draftDictations = [];
    draft.value = '';
    void send(text, spoken);
}

// Opening places (docs/bubble.md, Step 3): when Jarvis's screen__open ends without an error, this tab goes there. Only
// this tab: the call comes on this reply's stream, not on the event stream every open tab hears.
/** A conversation other than the bubble's that Jarvis opened: opened once the reply is over, as opening it now would take the screen off this reply (and stop it being said). */
let openAfter: RouteLocationRaw | null = null;

/** A tool call of the reply: one that opened a place moves this tab there. */
function openPlace(call: ToolCallView): void {
    const place = openedPlace(call);
    if (!place) return;
    const to = placeRoute(place, state.conversation?._id ?? null);
    if (place.place === 'conversation' && place.id !== state.conversation?._id) openAfter = to;
    else void router.push(to);
}

/** Sends to the conversation open last, with the screen; what couldn't be sent goes back in the panel's box. */
async function send(text: string, spoken: Id[], about: { speaker?: MessageSpeaker; voice?: MessageVoice; heard?: HeardLine[] } = {}): Promise<void> {
    inFlight = true;
    try {
        await sendNow(text, spoken, about);
    } finally {
        inFlight = false;
    }
    settle();
}

/** What the page shows, or, when it says nothing, which screen it is (from the route), so Jarvis can open places from any page. */
function screenOfPage() {
    return currentScreen(routeScreen(route.name, route.meta.title ? t(route.meta.title) : ''));
}

async function sendNow(text: string, spoken: Id[], about: { speaker?: MessageSpeaker; voice?: MessageVoice; heard?: HeardLine[] } = {}): Promise<void> {
    await ensureConversation();
    if (speaking.value) reader.stop();
    // A reading is held through the reply; one that is said takes the reader, and the reading is read on from its place after.
    hold.hold();
    const speak = state.speak && canSpeak.value;
    if (speak) hold.giveWay();
    const feed = speak ? reader.follow(source()) : null;
    const screen = screenOfPage();
    // The page's actions run on the page showing now, while it still is (docs/bubble.md, Step 5).
    const actOn = followActions(capturePage(), (id, callId, outcome) => api.conversation.actionResult(id, callId, outcome));
    openAfter = null;
    const result = await store.send(text, {
        dictations: spoken,
        ...(screen ? { screen } : {}),
        onTool: (call, conversationId) => {
            openPlace(call);
            actOn(call, conversationId);
        },
        // Hands-free: who said it (someone let in) and what others said nearby (docs/hands-free.md).
        ...(about.speaker ? { speaker: about.speaker } : {}),
        ...(about.voice ? { voice: about.voice } : {}),
        ...(about.heard?.length ? { heard: about.heard } : {}),
        // Conversations open on a new conversation: it shows the one just made.
        onCreated: (id) => {
            if (route.name === 'assistant-conversation' && !route.params.id) void router.replace({ name: 'assistant-conversation', params: { id } });
        }
    });
    feed?.end();
    if (openAfter) {
        const to = openAfter;
        openAfter = null;
        void router.push(to);
    }
    if (!result.sent) {
        relisten = false;
        if (!draft.value) draft.value = text;
        draftDictations = [...spoken, ...draftDictations];
        panelOpen.value = true;
    }
}

// ------------------------------------------------------------------ the panel

const panelOpen = ref(false);
const draft = ref('');
const box = useTemplateRef<HTMLTextAreaElement>('box');
/** The last few messages, as the panel shows them. */
const recent = computed(() => state.messages.slice(-4));
const screenNow = computed(() => screenOfPage());

const title = computed(() => {
    const conversation = state.conversation;
    if (!conversation) return t('ui.bubble.newConversation');
    const summary = state.list.find((entry) => entry._id === conversation._id);
    return conversationLabel({ title: conversation.title, preview: summary?.preview ?? '' }).text || t('assistant.conversation.untitled');
});
const conversationRoute = computed(() => (state.conversation ? { name: 'assistant-conversation', params: { id: state.conversation._id } } : { name: 'assistant-conversation' }));
const errors = computed(() => [state.error, state.replyError, state.speechError, micError.value, handsFree.error.value].filter(Boolean));

/** Under the messages while hands-free is on: what is being heard, or what Jarvis is listening for. */
const handsFreeLine = computed(() => {
    if (!handsFreeOn.value) return '';
    if (handsFree.status.value === 'waiting') return t('ui.handsFree.waiting');
    if (handsFree.hearing.value) return handsFree.hearing.value;
    if (handsFree.speech.value) return t('ui.handsFree.hearing');
    if (forYou.value) return t('ui.bubble.forYou');
    const key = handsFree.key.value;
    const status = buttonMode.value
        ? handsFree.mode.value === 'hold'
            ? asleep.value
                ? t('ui.handsFree.holdAsleep', { key })
                : t('ui.handsFree.holding')
            : asleep.value
              ? t('ui.handsFree.asleep', { key })
              : t('ui.handsFree.awake', { key })
        : handsFree.state.value === 'conversation'
          ? handsFree.nameOnly.value
              ? t('ui.handsFree.nameOnly')
              : t('ui.handsFree.conversation')
          : t('ui.handsFree.idle');
    const last = lastSpeaker.value;
    return last ? `${status} · ${last}` : status;
});

/** Who said the last phrase, and how close to each voice: for tuning the voice match (docs/hands-free.md). */
const lastSpeaker = computed(() => {
    const speaker = handsFree.heard.value.at(-1)?.speaker;
    if (!speaker) return '';
    const who =
        speaker.who === 'person' && speaker.person
            ? t('ui.handsFree.whoPerson', { name: speaker.person.name })
            : t(
                  speaker.who === 'owner'
                      ? 'ui.handsFree.whoOwner'
                      : speaker.who === 'jarvis'
                        ? 'ui.handsFree.whoJarvis'
                        : speaker.who === 'other'
                          ? 'ui.handsFree.whoOther'
                          : 'ui.handsFree.whoUnknown'
              );
    if (speaker.owner === null) return t('ui.handsFree.last', { who });
    return t('ui.handsFree.lastScores', { who, owner: speaker.owner.toFixed(2), jarvis: speaker.jarvis === null ? '–' : speaker.jarvis.toFixed(2) });
});

async function togglePanel(): Promise<void> {
    if (panelOpen.value) return closePanel();
    panelOpen.value = true;
    await ensureConversation();
    await nextTick();
    box.value?.focus();
}

/** Closing the panel stops listening; what was said stays in the box. */
function closePanel(): void {
    relisten = false;
    stopListening();
    panelOpen.value = false;
}

function onBoxKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        sendDraft();
    }
}

/** New: a new conversation, here and in Conversations. */
function newConversation(): void {
    // New is the last conversation opened, on every screen and device.
    rememberConversation(null);
    if (route.name === 'assistant-conversation') void router.push({ name: 'assistant-conversation' });
    else void openConversation(null);
    box.value?.focus();
}

/** "Say that again": the last reply, said again as its ▶ in Conversations does. */
async function repeat(): Promise<void> {
    const last = [...state.messages].reverse().find((message) => message.role === 'assistant');
    if (!last || !canSpeak.value) return;
    const feed = reader.follow({ ...source(), key: messageKey(last._id) });
    await store.replay(last._id);
    feed.end();
}

function toggleSpeak(): void {
    setSpeak(!state.speak);
    if (!state.speak && speaking.value) reader.stop();
}

/** The tool the reply is waiting on, as a line ("📅 Schedule: list…"); empty when none is running. */
const toolLine = computed(() => {
    if (!state.sending) return '';
    const call = [...state.streamingTools].reverse().find((item) => item.status === 'running');
    return call ? t('ui.bubble.usingTool', { icon: call.providerIcon, provider: call.providerName || call.provider, tool: call.tool }).trim() : '';
});

/** The calls waiting for the owner's Allow or Deny (docs/tools.md, Asking before acting). One that starts waiting opens the panel, where the buttons are. */
const waitingCalls = computed(() => (state.sending ? state.streamingTools.filter((item) => item.status === 'waiting') : []));
watch(
    () => waitingCalls.value.length,
    (count, before) => {
        if (count > (before ?? 0)) panelOpen.value = true;
    }
);

/** Beside the bubble while the panel is closed: the reply as it comes, or the tool it is waiting on. */
const caption = computed(() => {
    if (panelOpen.value) return '';
    if (phase.value === 'idle' && handsFree.hearing.value) return handsFree.hearing.value;
    if (phase.value === 'idle' && forYou.value) return t('ui.bubble.forYou');
    if (waitingCalls.value.length) return t('assistant.tool.approvalTitle');
    if (toolLine.value) return toolLine.value;
    if (phase.value === 'thinking') return t('ui.bubble.thinking');
    if (phase.value === 'writing') return state.streaming.length > 160 ? `…${state.streaming.slice(-160)}` : state.streaming;
    return micError.value || '';
});

function onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || !panelOpen.value) return;
    // The bubble has the key: an open dialog keeps open.
    event.preventDefault();
    // Esc stops listening first (the words stay), then closes the panel.
    if (listening.value) {
        relisten = false;
        return stopListening();
    }
    closePanel();
}

onMounted(() => {
    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKeydown);
    void voice.load();
    // Hands-free's requests are sent from here, the bubble being on every screen; and it is back on if it was.
    onHandsFree({ request: (text, recordings, about) => send(text, recordings, about), newConversation, repeat });
    restoreHandsFree();
});
onUnmounted(() => {
    window.removeEventListener('resize', onResize);
    window.removeEventListener('keydown', onKeydown);
    clearIdle();
    dictation.cancel();
});
</script>

<template>
    <Teleport :to="modalHost ?? 'body'" :disabled="!modalHost">
        <div
            ref="bubble"
            class="jarvis-bubble"
            :class="[
                `is-${phase}`,
                { 'is-dragging': dragAt, 'is-hands-free': handsFreeOn, 'is-asleep': asleep, 'is-awake': buttonMode && !asleep, 'is-hearing': handsFreeOn && handsFree.speech.value }
            ]"
            :style="bubbleStyle"
            @pointerenter="arc.hover($event, true)"
            @pointerleave="arc.hover($event, false)"
        >
            <BubbleRing v-if="ring !== null" :progress="ring" :pulsing="ringPulsing" />
            <button
                type="button"
                class="bubble-main rounded-circle"
                :title="PHASE_LABEL"
                :aria-label="PHASE_LABEL"
                :aria-pressed="buttonMode ? !asleep : listening"
                @pointerdown="onPointerDown"
                @pointermove="onPointerMove"
                @pointerup="onPointerUp"
                @pointercancel="onPointerUp"
                @contextmenu.prevent
                @click="tap"
            >
                <i class="fa-solid" :class="icon" aria-hidden="true"></i>
            </button>
            <button
                type="button"
                class="bubble-more rounded-circle bg-body border"
                :title="panelOpen ? t('ui.bubble.closePanel') : t('ui.bubble.openPanel')"
                :aria-label="panelOpen ? t('ui.bubble.closePanel') : t('ui.bubble.openPanel')"
                :aria-expanded="panelOpen"
                @click="togglePanel"
            >
                <i class="fa-solid" :class="panelOpen ? 'fa-xmark' : 'fa-comment-dots'" aria-hidden="true"></i>
            </button>
            <BubbleArc v-if="reading.source" :reading="reading" :toward="toward" :open="arcOpen" />
        </div>

        <BubbleChip v-if="reading.chip && !arcOpen && !panelOpen" :reading="reading" :style="chipStyle" />

        <div v-if="caption" class="bubble-caption bg-body border shadow-lg rounded-3 px-3 py-2 text-sm" :style="besideStyle" role="status" aria-live="polite">{{ caption }}</div>

        <aside v-if="panelOpen" class="bubble-panel bg-body border shadow-lg rounded-3 d-flex flex-column" :style="besideStyle" :aria-label="t('ui.bubble.panelLabel')">
            <div class="d-flex align-items-center gap-1 px-2 py-1 border-bottom">
                <router-link :to="conversationRoute" class="text-sm fw-semibold text-truncate flex-grow-1 min-w-0" :title="t('ui.bubble.openConversation')">{{ title }}</router-link>
                <HandsFreeButton v-if="canListen || handsFree.status.value !== 'off'" button />
                <button
                    v-if="canSpeak"
                    type="button"
                    class="btn-text btn-icon btn-sm"
                    :aria-pressed="state.speak"
                    :title="state.speak ? t('ui.bubble.speakOn') : t('ui.bubble.speakOff')"
                    :aria-label="state.speak ? t('ui.bubble.speakOn') : t('ui.bubble.speakOff')"
                    @click="toggleSpeak"
                >
                    <i class="fa-solid" :class="state.speak ? 'fa-volume-high' : 'fa-volume-xmark fg-2'" aria-hidden="true"></i>
                </button>
                <button type="button" class="btn-text btn-sm" :title="t('ui.bubble.newTitle')" :disabled="state.sending" @click="newConversation">
                    <i class="fa-solid fa-plus me-1" aria-hidden="true"></i>{{ t('ui.bubble.new') }}
                </button>
            </div>
            <BubbleReadingInfo v-if="reading.source || reading.failed" :reading="reading" />
            <div class="bubble-messages flex-grow-1 px-2 py-2 text-sm">
                <p v-if="!recent.length && !state.sending" class="fg-2 mb-0">{{ t('ui.bubble.empty') }}</p>
                <div v-for="message in recent" :key="message._id" class="mb-2" :class="message.role === 'user' ? 'text-end' : ''">
                    <div v-if="message.role === 'user'" class="d-inline-block bg-subtle-primary rounded-3 px-2 py-1 text-start">
                        <div v-if="message.screen" class="text-xs fg-2"><i class="fa-solid fa-location-dot me-1" aria-hidden="true"></i>{{ screenLine(message.screen) }}</div>
                        <div v-else-if="message.device" class="text-xs fg-2" :title="t('assistant.conversation.deviceTitle')">📱 {{ message.device.name }}</div>
                        <div v-else-if="message.messenger" class="text-xs fg-2" :title="t('assistant.conversation.viaMessenger', { name: message.messenger.name })">
                            {{ message.messenger.icon ?? '💬' }} {{ message.messenger.name }}
                        </div>
                        {{ message.text }}
                    </div>
                    <MarkdownText v-else :text="message.text" />
                </div>
                <MarkdownText v-if="state.sending && state.streaming" :text="state.streaming" />
                <ToolApproval
                    v-for="call in waitingCalls"
                    :key="call.id"
                    :call="call"
                    :answered="state.answered.includes(call.id)"
                    @answer="(allow, always) => store.approve(call, allow, always)"
                    @form="(action, secrets) => store.answerForm(call, action, secrets)"
                />
                <p v-if="toolLine" class="fg-2 mb-0" role="status">{{ toolLine }}</p>
                <p v-else-if="state.sending && !state.streaming" class="fg-2 mb-0">{{ t('ui.bubble.thinking') }}</p>
            </div>
            <div v-if="handsFreeLine" class="px-2 pb-1 text-xs fg-2 text-truncate" role="status" aria-live="polite">
                <i class="fa-solid fa-ear-listen me-1" aria-hidden="true"></i>{{ handsFreeLine }}
            </div>
            <div v-for="error in errors" :key="error" class="alert theme-danger text-xs mx-2 mb-1 py-1 px-2" role="alert">{{ error }}</div>
            <div class="border-top px-2 py-2">
                <div v-if="screenNow" class="text-xs fg-2 text-truncate mb-1" :title="t('ui.bubble.screenTitle')">
                    <i class="fa-solid fa-location-dot me-1" aria-hidden="true"></i>{{ screenLine(screenNow) }}
                </div>
                <form class="d-flex gap-1 align-items-end" @submit.prevent="sendDraft">
                    <textarea
                        ref="box"
                        v-model="draft"
                        class="form-control form-control-sm bubble-box"
                        :class="{ 'is-listening': listening }"
                        rows="3"
                        maxlength="32000"
                        :placeholder="listening ? t('ui.bubble.placeholderListening') : t('ui.bubble.placeholder')"
                        :aria-label="t('ui.bubble.placeholder')"
                        @input="onInput"
                        @keydown="onBoxKeydown"
                        @keyup="onCursor"
                        @pointerup="onCursor"
                    ></textarea>
                    <div class="d-flex flex-column gap-1">
                        <button
                            v-if="canListen || listening"
                            type="button"
                            class="btn-sm btn-icon"
                            :class="listening ? 'btn-solid theme-danger' : 'btn-text'"
                            :aria-pressed="listening"
                            :title="listening ? t('ui.bubble.micStop') : t('ui.bubble.micStart')"
                            :aria-label="listening ? t('ui.bubble.micStop') : t('ui.bubble.micStart')"
                            @click="toggleMic"
                        >
                            <i class="fa-solid" :class="dictation.state.value === 'starting' || dictation.state.value === 'finishing' ? 'fa-spinner fa-spin' : 'fa-microphone'" aria-hidden="true"></i>
                        </button>
                        <button type="submit" class="btn-solid theme-primary btn-sm btn-icon" :disabled="!draft.trim() || state.sending" :title="t('ui.bubble.send')" :aria-label="t('ui.bubble.send')">
                            <i class="fa-solid fa-paper-plane" aria-hidden="true"></i>
                        </button>
                    </div>
                </form>
            </div>
        </aside>
    </Teleport>
</template>

<style scoped>
/* Over every page. Let go, it glides to where it rests (against an edge it was let go near). */
.jarvis-bubble {
    position: fixed;
    z-index: 1030;
    width: 56px;
    height: 56px;
    touch-action: none;
    user-select: none;
    -webkit-touch-callout: none;
    transition:
        left 0.2s ease,
        top 0.2s ease;
}

.jarvis-bubble.is-dragging {
    transition: none;
}

.bubble-main {
    width: 100%;
    height: 100%;
    border: 0;
    --pulse: var(--bs-primary-bg);
    /* A soft sphere: lit from the top left, in its colour. */
    background: radial-gradient(circle at 32% 28%, color-mix(in srgb, var(--pulse) 70%, white), var(--pulse) 72%);
    color: var(--bs-primary-contrast);
    font-size: 1.35rem;
    cursor: grab;
    transition: transform 0.15s;
    /* A shadow all the way round (no offset, so it is a circle) and a gentle glow in its colour, to lift it off the page. */
    --halo: 0 0 0 1px color-mix(in srgb, var(--pulse) 40%, transparent), 0 0 12px 1px rgb(0 0 0 / 0.25), 0 0 24px 6px color-mix(in srgb, var(--pulse) 40%, transparent);
    box-shadow: var(--halo);
}

.is-dragging .bubble-main {
    cursor: grabbing;
    transform: scale(1.08);
}

.is-listening .bubble-main {
    --pulse: var(--bs-danger-bg);
    color: var(--bs-danger-contrast);
    animation: bubble-pulse 1.2s ease-in-out infinite;
}

.is-thinking .bubble-main,
.is-writing .bubble-main,
.is-speaking .bubble-main {
    animation: bubble-pulse 2s ease-in-out infinite;
}

/* Hands-free on: a ring round the bubble; it pulses while someone is talking. */
.is-hands-free.is-idle .bubble-main {
    --halo: 0 0 0 3px var(--bs-primary-border), 0 0 14px 2px rgb(0 0 0 / 0.35), 0 0 26px 6px color-mix(in srgb, var(--pulse) 45%, transparent);
}

.is-hands-free.is-hearing.is-idle .bubble-main {
    animation: bubble-pulse 0.9s ease-in-out infinite;
}

/* Button and hold modes, asleep: the microphone is off; a greyed bubble with a thin, plain ring. */
.is-hands-free.is-asleep.is-idle .bubble-main {
    --pulse: var(--bs-secondary-bg);
    color: var(--bs-secondary-contrast);
    --halo: 0 0 0 2px var(--bs-border-color), 0 0 14px 2px rgb(0 0 0 / 0.35);
    opacity: 0.85;
}

/* Awake: lit, in the success colour, with a wide ring. */
.is-hands-free.is-awake.is-idle .bubble-main {
    --pulse: var(--bs-success-bg);
    color: var(--bs-success-contrast);
    --halo: 0 0 0 4px var(--bs-success-border), 0 0 14px 2px rgb(0 0 0 / 0.35), 0 0 26px 8px color-mix(in srgb, var(--pulse) 55%, transparent);
}

@keyframes bubble-pulse {
    50% {
        box-shadow:
            var(--halo),
            0 0 0 10px color-mix(in srgb, var(--pulse) 30%, transparent);
    }
}

/* The panel's button, on the bubble's top corner. */
.bubble-more {
    position: absolute;
    top: -6px;
    right: -6px;
    width: 24px;
    height: 24px;
    padding: 0;
    font-size: 0.7rem;
    color: inherit;
    cursor: pointer;
}

.bubble-caption {
    position: fixed;
    z-index: 1030;
    max-width: min(22rem, calc(100vw - 24px));
    overflow-wrap: anywhere;
}

.bubble-panel {
    position: fixed;
    z-index: 1030;
    width: min(24rem, calc(100vw - 24px));
    max-height: min(32rem, 70vh);
}

.bubble-box {
    resize: none;
}

.bubble-box.is-listening {
    border-color: var(--bs-danger-border);
}

.bubble-messages {
    overflow-y: auto;
    min-height: 4rem;
}

@media (prefers-reduced-motion: reduce) {
    .jarvis-bubble,
    .bubble-main {
        animation: none !important;
        transition: none;
    }
}
</style>
