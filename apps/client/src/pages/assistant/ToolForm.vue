<script setup lang="ts">
import { computed } from 'vue';
import { FORM_BUTTON_IDS, copy, type A2uiAction, type Surface, type SurfaceMessage } from '@jarvis/a2ui';
import { A2uiSurface } from '@jarvis/a2ui/vue';
import type { ToolFormOutcome } from '@jarvis/api';
import { t, type TranslationKey } from '../../i18n/index.ts';
import { a2uiDiagram, a2uiMarkdown, a2uiText } from '../../components/a2ui.ts';
import { locale } from '../../i18n/index.ts';

/**
 * A form under a tool call (docs/a2ui.md, Forms in a conversation), drawn by `@jarvis/a2ui`'s renderer: `live` while
 * the call waits for it; `late` when it wasn't answered in time but can still be (Submit becomes Send, the Cancel goes,
 * and the answer is sent as the next message); `done` as it was answered, read-only. `busy`: its answer is being sent.
 */
const props = defineProps<{
    form: { title: string; surface: SurfaceMessage; answer?: A2uiAction; outcome?: ToolFormOutcome; late?: boolean };
    mode: 'live' | 'late' | 'done';
    busy?: boolean;
    /** Passwords were typed in it (a tool's ask): said under it, never shown. */
    secret?: boolean;
}>();
const emit = defineEmits<{ answer: [action: A2uiAction, secrets: Record<string, string>] }>();

const OUTCOME_LABEL: Record<ToolFormOutcome, TranslationKey> = {
    answered: 'assistant.form.answered',
    cancelled: 'assistant.form.cancelled',
    expired: 'assistant.form.expired',
    stopped: 'assistant.form.stopped'
};

/** The surface to draw: a late one with Send in place of Submit, and no Cancel (there is nothing to cancel any more). */
const surface = computed<Surface>(() => {
    const own = props.form.surface.createSurface;
    if (props.mode !== 'late') return own;
    const changed = copy(own) as Surface;
    const submit = changed.components.find((component) => component.id === FORM_BUTTON_IDS.submit);
    const label = submit && typeof submit.child === 'string' ? changed.components.find((component) => component.id === submit.child) : undefined;
    if (label) label.text = t('assistant.form.send');
    const row = changed.components.find((component) => component.id === FORM_BUTTON_IDS.row);
    if (row && Array.isArray(row.children)) row.children = (row.children as string[]).filter((id) => id !== FORM_BUTTON_IDS.cancel);
    return changed;
});

/** An answered form shows its answer: every input's value, by its top key. */
const data = computed<Record<string, unknown> | undefined>(() =>
    props.mode === 'done' && props.form.answer && props.form.answer.name !== 'cancel' ? { ...(props.form.surface.createSurface.dataModel ?? {}), ...props.form.answer.context } : undefined
);

const status = computed(() => {
    if (props.mode === 'live') return t('assistant.form.waiting');
    if (props.mode === 'late') return t('assistant.form.expired');
    if (props.form.late) return t('assistant.form.answeredLate');
    return props.form.outcome ? t(OUTCOME_LABEL[props.form.outcome]) : '';
});
</script>

<template>
    <section class="tool-form card mb-2" :aria-label="t('assistant.form.label', { title: form.title })">
        <div class="card-body d-grid gap-2 p-2">
            <div class="d-flex align-items-center gap-2 text-sm">
                <span aria-hidden="true">📝</span>
                <span class="fw-semibold">{{ form.title }}</span>
                <span class="badge text-xs ms-auto" :class="mode === 'done' && form.outcome === 'answered' ? 'theme-success' : mode === 'done' ? 'theme-secondary' : 'theme-warning'">{{
                    status
                }}</span>
            </div>
            <p v-if="mode === 'late'" class="text-xs fg-2 mb-0">{{ t('assistant.form.lateNote') }}</p>
            <A2uiSurface
                :surface="surface"
                :t="a2uiText"
                :markdown="a2uiMarkdown"
                :draw-diagram="a2uiDiagram"
                :locale="locale"
                :readonly="mode === 'done'"
                :busy="busy"
                v-bind="data ? { data } : {}"
                @action="(action, secrets) => emit('answer', action, secrets)"
            />
            <p v-if="secret" class="text-xs fg-2 mb-0"><i class="fa-solid fa-lock me-1" aria-hidden="true"></i>{{ t('assistant.form.secretNote') }}</p>
        </div>
    </section>
</template>

<style scoped>
.tool-form {
    max-width: 40rem;
}
</style>
