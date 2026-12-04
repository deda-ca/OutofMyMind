<script setup lang="ts">
import { computed, ref } from 'vue';
import type { ToolListView, ToolProviderView, ToolView } from '@jarvis/api';
import { t } from '../../i18n/index.ts';
import { EFFECT_HINT, EFFECT_LABEL, EFFECT_THEME, effectAllowed, goneTools, pickerProviders, shortcutTools, toolsMode, type ToolsMode } from './common/tools.ts';

/**
 * Chooses a list of tools (docs/tools.md, The tool picker), for an agent and for a skill: **All tools**, **No tools**, or
 * **Only these**, which opens every provider with a checkbox per tool, its effect as a pill, and shortcuts to tick all the
 * read-only tools, all of them, or none. The list is the tools' full names, as the agent and skill store it. "All" is every
 * tool there is now (a tool added later isn't in it until it is picked, docs/agents.md).
 *
 * Parents give it a `:key` that changes when they open a record, so it starts from that record's list.
 */
const props = defineProps<{ modelValue: string[]; tools: ToolListView | null; hintNone: string; hintSome: string }>();
const emit = defineEmits<{ 'update:modelValue': [names: string[]] }>();

/** Set once the list is being picked from, so it stays open when the picks happen to be none or all. */
const picking = ref(false);
const mode = computed<ToolsMode>(() => (picking.value ? 'only' : toolsMode(props.tools, props.modelValue)));
/** The tools the list has that no provider has any more: still shown, so saving doesn't drop them unseen. */
const gone = computed(() => goneTools(props.tools, props.modelValue));

const MODES: { mode: ToolsMode; label: Parameters<typeof t>[0] }[] = [
    { mode: 'all', label: 'assistant.toolPicker.all' },
    { mode: 'none', label: 'assistant.toolPicker.none' },
    { mode: 'only', label: 'assistant.toolPicker.only' }
];

/** Why a tool won't be offered even when it is picked, or ''. */
function note(tool: ToolView): string {
    if (!tool.enabled) return t('assistant.toolPicker.off');
    if (props.tools && !effectAllowed(tool, props.tools.effects)) return t('assistant.toolPicker.blocked');
    return '';
}

function choose(next: ToolsMode): void {
    picking.value = next === 'only';
    if (next === 'all') emit('update:modelValue', [...shortcutTools(props.tools, 'all'), ...gone.value]);
    else if (next === 'none') emit('update:modelValue', []);
}

function toggle(name: string, on: boolean): void {
    picking.value = true;
    const list = props.modelValue.filter((item) => item !== name);
    emit('update:modelValue', on ? [...list, name] : list);
}

/** The providers opened in the tree: it starts with all of them closed, so a provider can be ticked without its tools in the way. */
const opened = ref(new Set<string>());
const isOpen = (provider: ToolProviderView): boolean => opened.value.has(provider.id);
function toggleOpen(provider: ToolProviderView): void {
    const next = new Set(opened.value);
    if (!next.delete(provider.id)) next.add(provider.id);
    opened.value = next;
}

/** How many of a provider's tools are picked: all of them ticks its checkbox, some of them make it a dash. */
function picked(provider: ToolProviderView): number {
    return provider.tools.filter((tool) => props.modelValue.includes(tool.name)).length;
}

/** Ticks or unticks every tool of one provider. */
function selectProvider(provider: ToolProviderView, on: boolean): void {
    picking.value = true;
    const names = new Set(provider.tools.map((tool) => tool.name));
    const rest = props.modelValue.filter((name) => !names.has(name));
    emit('update:modelValue', on ? [...rest, ...names] : rest);
}

/** The shortcuts under the list: every read-only tool, every tool, or none (tools that are gone stay until unticked). */
function select(which: 'read' | 'all' | 'none'): void {
    picking.value = true;
    emit('update:modelValue', [...(which === 'none' ? [] : shortcutTools(props.tools, which)), ...gone.value]);
}
</script>

<template>
    <div>
        <div class="btn-group mb-1" role="group" :aria-label="t('assistant.toolPicker.label')">
            <button
                v-for="option in MODES"
                :key="option.mode"
                type="button"
                class="btn-sm"
                :class="mode === option.mode ? 'btn-solid theme-secondary' : 'btn-outline theme-secondary'"
                :aria-pressed="mode === option.mode"
                @click="choose(option.mode)"
            >
                {{ t(option.label) }}
            </button>
        </div>
        <div class="form-text text-xs mb-2">
            <template v-if="mode === 'none'">{{ hintNone }}</template>
            <template v-else-if="mode === 'all'">{{ t('assistant.toolPicker.allHint') }}</template>
            <template v-else>{{ hintSome }}</template>
        </div>
        <template v-if="mode === 'only'">
            <div class="border rounded p-2 mb-2 overflow-auto" style="max-height: 20rem">
                <div v-for="provider in pickerProviders(tools)" :key="provider.id" class="mb-2">
                    <div class="d-flex align-items-center gap-2 text-sm fw-semibold">
                        <button
                            type="button"
                            class="btn-text btn-sm theme-secondary d-flex align-items-center justify-content-center p-0"
                            style="width: 1.25rem; height: 1.25rem"
                            :aria-expanded="isOpen(provider)"
                            :aria-label="t(isOpen(provider) ? 'assistant.toolPicker.collapse' : 'assistant.toolPicker.expand', { name: provider.name })"
                            @click="toggleOpen(provider)"
                        >
                            <i class="fa-solid fa-fw" :class="isOpen(provider) ? 'fa-caret-down' : 'fa-caret-right'" aria-hidden="true"></i>
                        </button>
                        <label class="d-flex align-items-center gap-2 flex-grow-1 mb-0" :title="t('assistant.toolPicker.selectProvider', { name: provider.name })">
                            <input
                                type="checkbox"
                                class="check"
                                :checked="picked(provider) === provider.tools.length"
                                :indeterminate="picked(provider) > 0 && picked(provider) < provider.tools.length"
                                @change="selectProvider(provider, ($event.target as HTMLInputElement).checked)"
                            />
                            <span v-if="provider.icon" aria-hidden="true">{{ provider.icon }}</span>
                            <span>{{ provider.name }}</span>
                            <span class="text-xs fg-2 fw-normal ms-auto">{{ picked(provider) }}/{{ provider.tools.length }}</span>
                        </label>
                    </div>
                    <ul v-if="isOpen(provider)" class="list-unstyled d-grid gap-1 mt-1 mb-0" style="padding-left: 3.5rem">
                        <li v-for="tool in provider.tools" :key="tool.name">
                            <label class="d-flex flex-wrap align-items-center gap-2" :class="{ 'fg-2': note(tool) }">
                                <input type="checkbox" class="check" :checked="modelValue.includes(tool.name)" @change="toggle(tool.name, ($event.target as HTMLInputElement).checked)" />
                                <span class="font-monospace text-sm">{{ tool.tool }}</span>
                                <span class="badge" :class="EFFECT_THEME[tool.effect]" :title="t(EFFECT_HINT[tool.effect])">{{ t(EFFECT_LABEL[tool.effect]) }}</span>
                                <span v-if="tool.external" class="badge theme-info" :title="t(EFFECT_HINT.external)">{{ t(EFFECT_LABEL.external) }}</span>
                                <span v-if="note(tool)" class="text-xs">({{ note(tool) }})</span>
                                <span v-if="tool.description" class="text-xs fg-2 w-100" style="padding-left: 1.75rem">{{ tool.description }}</span>
                            </label>
                        </li>
                    </ul>
                </div>
                <ul v-if="gone.length" class="list-unstyled d-grid gap-1 mb-2" style="padding-left: 1.75rem">
                    <li v-for="name in gone" :key="name">
                        <label class="d-flex align-items-center gap-2 fg-2">
                            <input type="checkbox" class="check" checked @change="toggle(name, false)" /><span class="font-monospace text-sm">{{ name }}</span> ({{ t('assistant.toolPicker.gone') }})
                        </label>
                    </li>
                </ul>
            </div>
            <div class="d-flex flex-wrap gap-2">
                <button type="button" class="btn-outline theme-secondary btn-sm" @click="select('read')">{{ t('assistant.toolPicker.selectRead') }}</button>
                <button type="button" class="btn-outline theme-secondary btn-sm" @click="select('all')">{{ t('assistant.toolPicker.selectAll') }}</button>
                <button type="button" class="btn-outline theme-secondary btn-sm" @click="select('none')">{{ t('assistant.toolPicker.selectNone') }}</button>
            </div>
        </template>
    </div>
</template>
