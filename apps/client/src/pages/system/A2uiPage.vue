<script setup lang="ts">
import { ref } from 'vue';
import type { A2uiAction, CallAgentFunctionMessage } from '@jarvis/a2ui';
import { A2uiSurface } from '@jarvis/a2ui/vue';
import { t, locale, type TranslationKey } from '../../i18n/index.ts';
import PageHeader from '../../components/PageHeader.vue';
import { a2uiDiagram, a2uiMarkdown, a2uiText } from '../../components/a2ui.ts';
import { ICONS } from '../../icons.ts';
import { A2UI_EXAMPLES, type A2uiExample } from './a2ui-examples.ts';

/**
 * System → A2UI (docs/a2ui.md, What to try): every component of Jarvis's catalog, drawn by `@jarvis/a2ui`'s renderer from
 * fixed examples: a model's form, a tool's form with a password box, the Meals view, a view with tabs, charts. Nothing is
 * sent: what a button would send (an answer, a record function, a place to open) is listed under them. A password typed
 * is never shown, only counted.
 */
const TEXT: Record<A2uiExample['key'], { title: TranslationKey; hint: TranslationKey }> = {
    form: { title: 'system.a2ui.form', hint: 'system.a2ui.formHint' },
    ask: { title: 'system.a2ui.ask', hint: 'system.a2ui.askHint' },
    meals: { title: 'system.a2ui.meals', hint: 'system.a2ui.mealsHint' },
    weight: { title: 'system.a2ui.weight', hint: 'system.a2ui.weightHint' },
    calories: { title: 'system.a2ui.calories', hint: 'system.a2ui.caloriesHint' }
};

interface Sent {
    no: number;
    line: string;
    json: string;
}

const sent = ref<Sent[]>([]);
let count = 0;

function log(line: string, value: unknown): void {
    sent.value = [{ no: ++count, line, json: JSON.stringify(value, null, 2) }, ...sent.value].slice(0, 20);
}

function onAction(action: A2uiAction, secrets: Record<string, string>): void {
    const typed = Object.keys(secrets).length;
    log(`${t('system.a2ui.action', { name: action.name, surface: action.surfaceId })}${typed ? ` · ${t('system.a2ui.secrets', { count: typed })}` : ''}`, action);
}

function onCall(message: CallAgentFunctionMessage): void {
    log(t('system.a2ui.call', { name: message.callAgentFunction.callFunction['@call'], surface: message.callAgentFunction.surfaceId }), message.callAgentFunction);
}

function onOpen(place: Record<string, unknown>): void {
    log(t('system.a2ui.open', { place: String(place.place ?? '') }), place);
}
</script>

<template>
    <PageHeader :title="t('system.a2ui.title')" :icon="ICONS.a2ui" />
    <p class="fg-2 text-sm mb-3">{{ t('system.a2ui.lead') }}</p>

    <div class="grid grid-cols-1 xl:grid-cols-2 gap-3">
        <section
            v-for="example in A2UI_EXAMPLES"
            :key="example.key"
            class="min-w-0"
            :class="example.key === 'form' || example.key === 'ask' ? '' : 'grid-cols-fill'"
            :aria-labelledby="`a2ui-${example.key}`"
        >
            <div class="card h-100">
                <div class="card-header">
                    <h2 :id="`a2ui-${example.key}`" class="h6 mb-0">{{ t(TEXT[example.key].title) }}</h2>
                    <div class="text-xs fg-2">{{ t(TEXT[example.key].hint) }}</div>
                </div>
                <div class="card-body">
                    <A2uiSurface :surface="example.surface" :t="a2uiText" :markdown="a2uiMarkdown" :draw-diagram="a2uiDiagram" :locale="locale" @action="onAction" @call="onCall" @open="onOpen" />
                </div>
            </div>
        </section>

        <section class="grid-cols-fill" aria-labelledby="a2ui-sent">
            <div class="card">
                <div class="card-header flex-row align-items-center justify-content-between gap-2">
                    <h2 id="a2ui-sent" class="h6 mb-0">{{ t('system.a2ui.sent') }}</h2>
                    <button v-if="sent.length" type="button" class="btn-text btn-sm" @click="sent = []">{{ t('system.a2ui.clear') }}</button>
                </div>
                <div class="card-body" aria-live="polite">
                    <p v-if="!sent.length" class="fg-2 text-sm mb-0">{{ t('system.a2ui.sentNone') }}</p>
                    <details v-for="item in sent" :key="item.no" class="text-sm mb-1">
                        <summary>{{ item.line }}</summary>
                        <pre class="font-monospace text-xs mb-0 a2ui-sent">{{ item.json }}</pre>
                    </details>
                </div>
            </div>
        </section>
    </div>
</template>

<style scoped>
.a2ui-sent {
    max-height: 16rem;
    overflow: auto;
    white-space: pre-wrap;
}
</style>
