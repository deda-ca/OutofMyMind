<script setup lang="ts">
import { computed, provide, reactive, ref, watch } from 'vue';

import { CANCEL_EVENT, failedChecks } from '../core/checks.ts';
import { applyUpdate, copy, type Scope } from '../core/data.ts';
import { BASIC_FUNCTIONS, callFunction } from '../core/functions.ts';
import { INPUT_NAMES } from '../core/schema.ts';
import {
    A2UI_VERSION,
    CATALOG_ID,
    type A2uiAction,
    type A2uiComponent,
    type ActionEvent,
    type CallAgentFunctionMessage,
    type CreateSurfaceMessage,
    type FunctionCall,
    type Surface,
    type UpdateDataModelMessage
} from '../core/types.ts';
import { SURFACE, evalContext, ownText, textOf, valueOf, type DrawDiagram, type RenderMarkdown, type SurfaceContext, type Translate } from './context.ts';
import A2uiNode from './components/A2uiNode.vue';

/**
 * Draws a surface (docs/a2ui.md, The renderer): its components from `root`, bound to its data model, which inputs write
 * to as the user types. A button's event becomes an `action` (emitted with the secrets typed in the surface's
 * SecretFields, which never enter the data model); a function the renderer runs, it runs; `openPlace` goes to the host
 * (`open`); any other function is sent on as `callAgentFunction` (`call`). Read-only, it shows the data as it is (an
 * answered form) and nothing can be pressed.
 */
const props = defineProps<{
    surface: Surface | CreateSurfaceMessage;
    /** The host's text; without, the package's own English. */
    t?: Translate;
    readonly?: boolean;
    /** Data shown in place of the surface's own (an answered form, as it was answered). */
    data?: Record<string, unknown>;
    /** The host's Markdown for Text: safe HTML with no links, images or HTML. Without, plain text. */
    markdown?: RenderMarkdown;
    /** The host's drawing of a chart's Mermaid source. Without, a chart is a small table. */
    drawDiagram?: DrawDiagram;
    locale?: string;
    timeZone?: string;
    /** Something is being sent: buttons wait. */
    busy?: boolean;
}>();

const emit = defineEmits<{
    action: [action: A2uiAction, secrets: Record<string, string>];
    call: [message: CallAgentFunctionMessage];
    open: [place: Record<string, unknown>];
}>();

const inner = computed<Surface>(() => {
    const surface = 'createSurface' in props.surface ? props.surface.createSurface : props.surface;
    return { ...surface, components: surface.components ?? [], dataModel: surface.dataModel ?? {} };
});
const data = ref<Record<string, unknown>>(copy(props.data ?? inner.value.dataModel));
const secrets = reactive<Record<string, string>>({});
const tried = ref(false);
const touched = reactive(new Set<string>());
const selected = reactive<Record<string, unknown>>({});
let calls = 0;

// Another surface, or other data to show: start again from its data.
watch(
    () => [inner.value.surfaceId, props.data] as const,
    () => {
        data.value = copy(props.data ?? inner.value.dataModel);
        for (const key of Object.keys(secrets)) delete secrets[key];
        tried.value = false;
        touched.clear();
    }
);

const context: SurfaceContext = {
    surfaceId: computed(() => inner.value.surfaceId),
    byId: computed(() => new Map(inner.value.components.map((component) => [component.id, component]))),
    data,
    secrets,
    readonly: computed(() => props.readonly === true || props.busy === true),
    t: computed(() => props.t ?? ownText),
    markdown: computed(() => props.markdown ?? null),
    drawDiagram: computed(() => props.drawDiagram ?? null),
    locale: computed(() => props.locale ?? 'en'),
    timeZone: computed(() => props.timeZone),
    tried,
    touched,
    selected,
    press
};
provide(SURFACE, context);

/** The inputs whose checks fail now. */
function failingInputs(): A2uiComponent[] {
    return inner.value.components.filter((component) => (INPUT_NAMES as readonly string[]).includes(component.component) && failedChecks(component, evalContext(context)).length > 0);
}

/** A button's text, for an action's `userMessage` when its event gives none. */
function buttonText(component: A2uiComponent, scope: Scope): string {
    const child = context.byId.value.get(String(component.child));
    return child?.component === 'Text' ? textOf(context, child.text, scope).replace(/^#+\s*/, '') : component.id;
}

/** A button pressed: its event sent, or its function run or sent on. */
function press(component: A2uiComponent, scope: Scope, action: unknown): void {
    if (context.readonly.value || !action || typeof action !== 'object') return;
    if ('event' in action) {
        const event = (action as { event: ActionEvent }).event;
        const cancel = event.name === CANCEL_EVENT;
        if (!cancel && (failingInputs().length > 0 || failedChecks(component, evalContext(context, scope)).length > 0)) {
            tried.value = true;
            return;
        }
        const resolved: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(event.context ?? {})) resolved[key] = copy(valueOf(context, value, scope));
        const userMessage = event.userMessage !== undefined ? textOf(context, event.userMessage, scope) : buttonText(component, scope);
        emit(
            'action',
            {
                name: event.name,
                surfaceId: inner.value.surfaceId,
                sourceComponentId: component.id,
                timestamp: new Date().toISOString(),
                context: resolved,
                ...(userMessage ? { userMessage } : {})
            },
            cancel ? {} : { ...secrets }
        );
        return;
    }
    if (!('functionCall' in action)) return;
    const call = (action as { functionCall: FunctionCall }).functionCall;
    const name = call['@call'];
    if (name in BASIC_FUNCTIONS) {
        callFunction(call, evalContext(context, scope));
        return;
    }
    const args = (valueOf(context, call.args ?? {}, scope) as Record<string, unknown>) ?? {};
    if (name === 'openPlace') {
        if (args.place && typeof args.place === 'object') emit('open', args.place as Record<string, unknown>);
        return;
    }
    emit('call', {
        version: A2UI_VERSION,
        callAgentFunction: { surfaceId: inner.value.surfaceId, functionCallId: `c${++calls}`, callFunction: { '@call': name, catalogId: call.catalogId ?? inner.value.catalogId ?? CATALOG_ID, args } }
    });
}

/** Applies an `updateDataModel` (a view's data after its function ran). */
function update(message: UpdateDataModelMessage): void {
    if (message.updateDataModel.surfaceId !== inner.value.surfaceId) return;
    data.value = applyUpdate(data.value, message.updateDataModel.path, copy(message.updateDataModel.value));
}

/** Puts a path back to its starting value (`addRecord`'s `clear`), or the whole data model. */
function reset(path?: string): void {
    if (!path || path === '/') {
        data.value = copy(inner.value.dataModel);
        return;
    }
    const start = valueOf({ ...context, data: ref(inner.value.dataModel) }, { '@path': path });
    data.value = applyUpdate(data.value, path, start === undefined ? null : copy(start));
}

defineExpose({ update, reset });
</script>

<template>
    <div class="a2ui-surface d-grid gap-2" role="group" :aria-label="context.t.value('surface.label')">
        <A2uiNode id="root" :scope="{ base: '' }" />
    </div>
</template>
