<script setup lang="ts">
import { ref } from 'vue';
import type { ConfigIssue, ConfigSetting } from '@jarvis/api';
import { t } from '../../i18n/index.ts';
import ChangedBadge from './ChangedBadge.vue';
import { isCollapsed, toggleCollapsed } from './common/config-collapse.ts';
import { changedCount, defaultText, formatPath, fromInput, isReference, issuesAt, newListItem, toInput, valueAt, type SettingPath } from './common/config-editor.ts';

// The Configuration page's form (docs/config-editor.md): one row per setting, a nested block per section, and a block
// per item of a list. Recursive. Every change is emitted as the setting's path and its new value (undefined: remove it).

const props = defineProps<{
    fields: ConfigSetting[];
    /** The path of the section or list item these fields are in. */
    base: SettingPath;
    /** The whole file, parsed. */
    root: Record<string, unknown>;
    issues: ConfigIssue[];
    disabled?: boolean;
}>();

const emit = defineEmits<{ set: [path: SettingPath, value: unknown] }>();

function pathOf(field: ConfigSetting): SettingPath {
    return [...props.base, field.key];
}

function valueOf(field: ConfigSetting): unknown {
    return valueAt(props.root, pathOf(field));
}

function itemsOf(field: ConfigSetting): unknown[] {
    const value = valueOf(field);
    return Array.isArray(value) ? value : [];
}

function selectValue(value: unknown): string {
    return value === undefined ? '' : String(value);
}

function onSelect(field: ConfigSetting, input: string) {
    if (input === '') emit('set', pathOf(field), undefined);
    else if (field.kind === 'bool') emit('set', pathOf(field), input === 'true');
    else emit('set', pathOf(field), input);
}

/** The list items that are collapsed, by their path. */
const collapsed = ref(new Set<string>());
function itemKey(field: ConfigSetting, index: number): string {
    return formatPath([...pathOf(field), index]);
}
function toggleItem(key: string) {
    if (!collapsed.value.delete(key)) collapsed.value.add(key);
}

function addItem(field: ConfigSetting) {
    const items = itemsOf(field);
    emit('set', pathOf(field), [...items, newListItem(field, items)]);
}

function removeItem(field: ConfigSetting, index: number) {
    const items = itemsOf(field).filter((_item, at) => at !== index);
    // The items after this one move up a place, so the collapsed ones no longer match: open them.
    collapsed.value.clear();
    emit('set', pathOf(field), items.length > 0 ? items : undefined);
}

/** A list item's label: its name when it has one (an engine's), else its place in the list. */
function itemLabel(field: ConfigSetting, index: number): string {
    const item = itemsOf(field)[index];
    const name = item !== null && typeof item === 'object' ? (item as Record<string, unknown>).name : undefined;
    return typeof name === 'string' && name.trim() !== '' ? name : t('system.config.item', { index: index + 1 });
}

function defaultLabel(field: ConfigSetting): string {
    return field.default === undefined ? t('system.config.none') : t('system.config.defaultValue', { value: String(field.default) });
}

/** A section's key in the remembered collapsed set: its path, as in an issue (`auth.user`). */
function sectionKey(field: ConfigSetting): string {
    return formatPath(pathOf(field));
}

/** The DOM id of a setting's row, so an issue in the list can scroll to it. */
function rowId(field: ConfigSetting): string {
    return `cfg-${formatPath(pathOf(field))}`;
}
function inputId(field: ConfigSetting): string {
    return `cfg-input-${formatPath(pathOf(field))}`;
}
</script>

<template>
    <template v-for="field in fields" :key="field.key">
        <!-- A section: its settings, nested -->
        <fieldset v-if="field.kind === 'section'" class="border rounded p-3 mb-3">
            <legend class="h6 float-none w-auto px-2 mb-0">
                <button type="button" class="btn-text btn-sm fw-semibold" :aria-expanded="!isCollapsed(sectionKey(field))" @click="toggleCollapsed(sectionKey(field))">
                    <i class="fa-solid fa-fw me-1" :class="isCollapsed(sectionKey(field)) ? 'fa-caret-right' : 'fa-caret-down'" aria-hidden="true"></i><code>{{ field.key }}</code>
                </button>
                <ChangedBadge :count="changedCount(field.fields ?? [], root, pathOf(field))" />
            </legend>
            <div v-show="!isCollapsed(sectionKey(field))">
                <p v-if="field.description" class="text-sm fg-2">{{ field.description }}</p>
                <ConfigFields :fields="field.fields ?? []" :base="pathOf(field)" :root="root" :issues="issues" :disabled="disabled" @set="(path, value) => emit('set', path, value)" />
            </div>
        </fieldset>

        <!-- A list: a block per item -->
        <div v-else-if="field.kind === 'list'" :id="rowId(field)" class="mb-3">
            <div class="d-flex align-items-center justify-content-between gap-2">
                <code>{{ field.key }}</code>
                <button type="button" class="btn-outline theme-primary btn-sm" :disabled="disabled" @click="addItem(field)">
                    <i class="fa-solid fa-plus me-1" aria-hidden="true"></i>{{ t('system.config.add') }}
                </button>
            </div>
            <p v-if="field.description" class="text-sm fg-2 mb-2">{{ field.description }}</p>
            <div v-for="issue in issuesAt(issues, pathOf(field))" :key="issue.message" class="text-sm" :class="issue.level === 'error' ? 'fg-danger' : 'fg-warning'">
                {{ issue.message }}
            </div>
            <fieldset v-for="(_item, index) in itemsOf(field)" :id="`cfg-${itemKey(field, index)}`" :key="index" class="border rounded p-3 mb-2">
                <legend class="h6 float-none w-auto px-2 mb-0 d-flex align-items-center gap-2">
                    <button type="button" class="btn-text btn-sm fw-semibold" :aria-expanded="!collapsed.has(itemKey(field, index))" @click="toggleItem(itemKey(field, index))">
                        <i class="fa-solid fa-fw me-1" :class="collapsed.has(itemKey(field, index)) ? 'fa-caret-right' : 'fa-caret-down'" aria-hidden="true"></i>{{ itemLabel(field, index) }}
                    </button>
                    <button type="button" class="btn-text theme-danger btn-sm" :disabled="disabled" @click="removeItem(field, index)">{{ t('system.config.remove') }}</button>
                </legend>
                <div v-show="!collapsed.has(itemKey(field, index))">
                    <ConfigFields :fields="field.fields ?? []" :base="[...pathOf(field), index]" :root="root" :issues="issues" :disabled="disabled" @set="(path, value) => emit('set', path, value)" />
                </div>
            </fieldset>
        </div>

        <!-- A setting -->
        <div v-else :id="rowId(field)" class="row g-2 mb-3" :class="{ 'opacity-50': valueOf(field) === undefined && issuesAt(issues, pathOf(field)).length === 0 }">
            <div class="col-12 md:col-5">
                <label :for="inputId(field)" class="form-label mb-0">
                    <code>{{ field.key }}</code>
                    <span v-if="field.required" class="badge theme-secondary ms-1">{{ t('system.config.required') }}</span>
                    <span v-if="field.ownerOnly" class="badge theme-secondary ms-1" :title="t('system.config.ownerOnlyTitle')">{{ t('system.config.ownerOnly') }}</span>
                </label>
                <div v-if="field.description" class="text-sm fg-2">{{ field.description }}</div>
            </div>
            <div class="col-12 md:col-7">
                <div class="input-group input-group-sm">
                    <!-- A ${NAME} reference: shown as is, read-only until reset. -->
                    <template v-if="isReference(valueOf(field))">
                        <span class="input-group-text">{{ t('system.config.fromEnv') }}</span>
                        <input :id="inputId(field)" type="text" class="form-control font-monospace" :value="String(valueOf(field))" readonly />
                    </template>
                    <select
                        v-else-if="field.kind === 'bool' || field.kind === 'enum'"
                        :id="inputId(field)"
                        class="form-control"
                        :value="selectValue(valueOf(field))"
                        :disabled="disabled"
                        @change="onSelect(field, ($event.target as HTMLSelectElement).value)"
                    >
                        <option value="">{{ defaultLabel(field) }}</option>
                        <template v-if="field.kind === 'bool'">
                            <option value="true">true</option>
                            <option value="false">false</option>
                        </template>
                        <option v-for="option in field.options ?? []" v-else :key="option" :value="option">{{ option }}</option>
                    </select>
                    <input
                        v-else
                        :id="inputId(field)"
                        type="text"
                        class="form-control font-monospace"
                        :inputmode="field.kind === 'int' ? 'numeric' : field.kind === 'number' ? 'decimal' : undefined"
                        :value="toInput(field, valueOf(field))"
                        :placeholder="defaultText(field)"
                        :disabled="disabled"
                        @change="emit('set', pathOf(field), fromInput(field, ($event.target as HTMLInputElement).value))"
                    />
                    <button
                        v-if="valueOf(field) !== undefined"
                        type="button"
                        class="btn-outline theme-secondary"
                        :title="t('system.config.resetTitle')"
                        :disabled="disabled"
                        @click="emit('set', pathOf(field), undefined)"
                    >
                        {{ t('system.config.reset') }}
                    </button>
                </div>
                <div v-for="issue in issuesAt(issues, pathOf(field))" :key="issue.message" class="text-sm mt-1" :class="issue.level === 'error' ? 'fg-danger' : 'fg-warning'">
                    {{ issue.message }}
                </div>
            </div>
        </div>
    </template>
</template>
