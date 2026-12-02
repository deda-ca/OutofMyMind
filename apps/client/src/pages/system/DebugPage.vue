<script setup lang="ts">
import { reactive, ref } from 'vue';
import { ApiError, type DebugResponse } from '@jarvis/api';
import { errorMessage } from '../../api/errors.ts';
import PageHeader from '../../components/PageHeader.vue';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import {
    contentText,
    lastUserText,
    parseReply,
    pretty,
    requestMessages,
    requestText,
    requestTools,
    responseText,
    systemPrompt,
    useDebugStream,
    type DebugExchange,
    type DebugReply
} from './common/debug.ts';

/**
 * System → Debug (docs/debug.md): each request to a model and its answer, exactly as the server sent and received them,
 * while this page is open with Capture on. Nothing is kept: the list is gone when the page is left.
 */
const { capture, exchanges, live, error, clear } = useDebugStream();

/** Which exchanges are open, and which of their parts (`<id>:<part>`). */
const open = reactive<Record<string, boolean>>({});
const toggle = (key: string) => (open[key] = !open[key]);

/** The reply read back from the raw answer, once: an answer doesn't change. */
const replies = new WeakMap<DebugResponse, DebugReply>();
function reply(exchange: DebugExchange): DebugReply | null {
    const response = exchange.response;
    if (!response) return null;
    let found = replies.get(response);
    if (!found) replies.set(response, (found = parseReply(response.raw)));
    return found;
}

function status(exchange: DebugExchange): { label: string; theme: string } {
    const response = exchange.response;
    if (!response) return { label: t('system.debug.waiting'), theme: 'theme-secondary' };
    if (response.ended === 'stopped') return { label: t('system.debug.stopped'), theme: 'theme-warning' };
    if (response.ended === 'noAnswer') return { label: t('system.debug.noAnswer'), theme: 'theme-danger' };
    if (response.status === 0 || response.status >= 400 || response.ended === 'failed') return { label: response.status ? `HTTP ${response.status}` : t('system.debug.failed'), theme: 'theme-danger' };
    return { label: String(response.status), theme: 'theme-success' };
}

/** Why it failed, as the reply's error says it. */
function failure(response: DebugResponse): string {
    return response.error ? errorMessage(new ApiError(0, response.error.key, { params: response.error.params })) : '';
}

const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const number = (value: number) => value.toLocaleString();

/** The parts of an exchange, with what each holds. */
function parts(exchange: DebugExchange) {
    const read = reply(exchange);
    const system = systemPrompt(exchange.request);
    const body = JSON.stringify(exchange.request.body).length;
    return [
        { key: 'system', label: t('system.debug.system'), count: system ? t('system.debug.chars', { count: number(system.length) }) : t('system.debug.none') },
        { key: 'messages', label: t('system.debug.messages'), count: String(requestMessages(exchange.request).length) },
        { key: 'tools', label: t('system.debug.tools'), count: String(requestTools(exchange.request).length) },
        {
            key: 'reply',
            label: t('system.debug.reply'),
            count: read ? t('system.debug.replyCount', { chars: number(read.text.length), calls: read.toolCalls.length }) : '…'
        },
        { key: 'request', label: t('system.debug.request'), count: t('system.debug.bytes', { count: number(body) }) },
        { key: 'response', label: t('system.debug.response'), count: exchange.response ? t('system.debug.bytes', { count: number(exchange.response.raw.length) }) : '…' }
    ];
}

/** What was copied last, by its key, to say so on its button. */
const copied = ref('');
async function copy(key: string, text: string): Promise<void> {
    try {
        await navigator.clipboard.writeText(text);
        copied.value = key;
        setTimeout(() => copied.value === key && (copied.value = ''), 1500);
    } catch {
        copied.value = '';
    }
}
</script>

<template>
    <PageHeader :title="t('menu.item.debug')" :icon="ICONS.debug">
        <span v-if="capture" class="text-sm text-nowrap" :class="live ? 'fg-success' : 'fg-warning'">
            <i class="fa-solid fa-circle me-1 text-xs" aria-hidden="true"></i>{{ live ? t('system.debug.live') : t('system.debug.reconnecting') }}
        </span>
        <label class="d-flex align-items-center gap-2 text-sm text-nowrap m-0">
            <span class="switch"><input v-model="capture" type="checkbox" role="switch" /></span>{{ t('system.debug.capture') }}
        </label>
        <button type="button" class="btn-outline theme-secondary btn-sm text-nowrap" :disabled="!exchanges.length" @click="clear">
            <i class="fa-solid fa-trash-can me-1" aria-hidden="true"></i>{{ t('system.debug.clear') }}
        </button>
    </PageHeader>

    <p class="text-sm fg-2">{{ t('system.debug.lead') }}</p>
    <div v-if="error" class="alert theme-danger" role="alert">{{ error }}</div>

    <p v-if="!capture" class="fg-2">{{ t('system.debug.off') }}</p>
    <p v-else-if="!exchanges.length" class="fg-2">{{ t('system.debug.empty') }}</p>

    <section v-for="exchange in exchanges" :key="exchange.request.id" class="card mb-2">
        <button type="button" class="card-header exchange-head text-start" :aria-expanded="!!open[exchange.request.id]" @click="toggle(String(exchange.request.id))">
            <span class="d-flex align-items-center gap-2 flex-wrap w-100">
                <i class="fa-solid fg-2" :class="open[exchange.request.id] ? 'fa-chevron-down' : 'fa-chevron-right'" aria-hidden="true"></i>
                <span class="fw-semibold">#{{ exchange.request.id }}</span>
                <span class="text-sm fg-2 font-monospace">{{ time(exchange.request.at) }}</span>
                <span class="badge theme-secondary">{{ exchange.request.engine }} / {{ exchange.request.model }}</span>
                <span class="badge" :class="status(exchange).theme">{{ status(exchange).label }}</span>
                <span v-if="exchange.response" class="text-sm fg-2">
                    {{ t('system.debug.timing', { first: exchange.response.firstByteMs === null ? '—' : number(exchange.response.firstByteMs), total: number(exchange.response.durationMs) }) }}
                </span>
                <span class="text-sm fg-2 ms-auto">{{ t('system.debug.counts', { messages: requestMessages(exchange.request).length, tools: requestTools(exchange.request).length }) }}</span>
            </span>
            <span class="d-block text-sm text-truncate mt-1">{{ lastUserText(exchange.request) || t('system.debug.noUser') }}</span>
        </button>

        <div v-if="open[exchange.request.id]" class="card-body d-flex flex-column gap-2">
            <div v-if="exchange.response?.error" class="alert theme-danger py-2 mb-0" role="status">{{ failure(exchange.response) }}</div>
            <div v-for="part in parts(exchange)" :key="part.key">
                <button type="button" class="btn-text btn-sm part-head" :aria-expanded="!!open[`${exchange.request.id}:${part.key}`]" @click="toggle(`${exchange.request.id}:${part.key}`)">
                    <i class="fa-solid me-1" :class="open[`${exchange.request.id}:${part.key}`] ? 'fa-chevron-down' : 'fa-chevron-right'" aria-hidden="true"></i>{{ part.label }}
                    <span class="fg-2">({{ part.count }})</span>
                </button>

                <div v-if="open[`${exchange.request.id}:${part.key}`]" class="part-body">
                    <template v-if="part.key === 'system'">
                        <pre class="debug-pre">{{ systemPrompt(exchange.request) || t('system.debug.none') }}</pre>
                    </template>

                    <template v-else-if="part.key === 'messages'">
                        <div v-for="(message, index) in requestMessages(exchange.request)" :key="index" class="mb-2">
                            <div class="d-flex align-items-center gap-2 mb-1">
                                <span class="badge theme-secondary">{{ message.role }}</span>
                                <span v-if="message.tool_call_id" class="text-xs fg-2 font-monospace">{{ message.tool_call_id }}</span>
                            </div>
                            <pre v-if="contentText(message.content)" class="debug-pre">{{ contentText(message.content) }}</pre>
                            <pre v-for="(call, at) in message.tool_calls ?? []" :key="at" class="debug-pre">{{ call.function?.name }}({{ pretty(call.function?.arguments ?? '') }})</pre>
                        </div>
                    </template>

                    <template v-else-if="part.key === 'tools'">
                        <div class="d-flex flex-wrap gap-1">
                            <span v-for="name in requestTools(exchange.request)" :key="name" class="badge theme-secondary font-monospace">{{ name }}</span>
                            <span v-if="!requestTools(exchange.request).length" class="fg-2 text-sm">{{ t('system.debug.none') }}</span>
                        </div>
                    </template>

                    <template v-else-if="part.key === 'reply'">
                        <p v-if="!reply(exchange)" class="fg-2 text-sm mb-0">{{ t('system.debug.waiting') }}</p>
                        <template v-else>
                            <template v-if="reply(exchange)!.thinking">
                                <div class="text-sm fw-semibold mb-1">{{ t('system.debug.thinking') }}</div>
                                <pre class="debug-pre">{{ reply(exchange)!.thinking }}</pre>
                            </template>
                            <div class="text-sm fw-semibold mb-1">{{ t('system.debug.text') }}</div>
                            <pre class="debug-pre">{{ reply(exchange)!.text || t('system.debug.none') }}</pre>
                            <template v-if="reply(exchange)!.toolCalls.length">
                                <div class="text-sm fw-semibold mb-1">{{ t('system.debug.toolCalls') }}</div>
                                <pre v-for="call in reply(exchange)!.toolCalls" :key="call.id || call.name" class="debug-pre">{{ call.name }}({{ pretty(call.arguments) }})</pre>
                            </template>
                            <div v-if="reply(exchange)!.error" class="text-sm fw-semibold mb-1">{{ t('system.debug.engineError') }}</div>
                            <pre v-if="reply(exchange)!.error" class="debug-pre">{{ reply(exchange)!.error }}</pre>
                            <p class="text-sm fg-2 mb-1">{{ t('system.debug.finish', { reason: reply(exchange)!.finishReason ?? '—' }) }}</p>
                            <pre v-if="reply(exchange)!.usage || reply(exchange)!.timings" class="debug-pre">{{ pretty({ usage: reply(exchange)!.usage, timings: reply(exchange)!.timings }) }}</pre>
                        </template>
                    </template>

                    <template v-else-if="part.key === 'request'">
                        <button type="button" class="btn-outline theme-secondary btn-sm mb-1" @click="copy(`${exchange.request.id}:request`, requestText(exchange.request))">
                            <i class="fa-solid fa-copy me-1" aria-hidden="true"></i>{{ copied === `${exchange.request.id}:request` ? t('system.debug.copied') : t('system.debug.copy') }}
                        </button>
                        <pre class="debug-pre">{{ requestText(exchange.request) }}</pre>
                    </template>

                    <template v-else-if="part.key === 'response'">
                        <p v-if="!exchange.response" class="fg-2 text-sm mb-0">{{ t('system.debug.waiting') }}</p>
                        <template v-else>
                            <button type="button" class="btn-outline theme-secondary btn-sm mb-1" @click="copy(`${exchange.request.id}:response`, responseText(exchange.response))">
                                <i class="fa-solid fa-copy me-1" aria-hidden="true"></i>{{ copied === `${exchange.request.id}:response` ? t('system.debug.copied') : t('system.debug.copy') }}
                            </button>
                            <p v-if="exchange.response.truncated" class="text-sm fg-warning mb-1">{{ t('system.debug.truncated') }}</p>
                            <pre class="debug-pre">{{ responseText(exchange.response) }}</pre>
                        </template>
                    </template>
                </div>
            </div>
        </div>
    </section>
</template>

<style scoped>
.exchange-head {
    display: block;
    width: 100%;
    border: 0;
    background: none;
    color: inherit;
    cursor: pointer;
}

.part-head {
    padding-inline: 0;
}

.part-body {
    padding-inline-start: 1.25rem;
}

.debug-pre {
    max-height: 32rem;
    margin-bottom: 0.5rem;
    padding: 0.5rem 0.75rem;
    overflow: auto;
    border-radius: 0.375rem;
    font-size: 0.8rem;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    background: color-mix(in oklab, currentColor 6%, transparent);
}
</style>
