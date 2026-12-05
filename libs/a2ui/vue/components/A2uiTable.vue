<script setup lang="ts">
import { computed } from 'vue';

import { getAt, resolvePath, type Scope } from '../../core/data.ts';
import { formatValue, groupRows, total, type GroupBy, type ValueFormat } from '../../core/format.ts';
import { isBinding } from '../../core/functions.ts';
import type { A2uiComponent } from '../../core/types.ts';
import { ariaOf, useSurface } from '../context.ts';
import { iconClass } from '../icons.ts';

/**
 * Table (Jarvis's catalog): records from a list, by column; grouped by a day, week, month or value, each group's totals
 * in its heading; a grand total; buttons on each row, whose bindings are relative to the row; a row selected on a click.
 */
interface Column {
    field: string;
    label: string;
    format?: ValueFormat;
    total?: 'sum' | 'avg' | 'min' | 'max' | 'count';
}
interface RowAction {
    icon: string;
    label: string;
    action: unknown;
}

const props = defineProps<{ component: A2uiComponent; scope: Scope }>();
const surface = useSurface();
const where = computed(() => ({ locale: surface.locale.value, timeZone: surface.timeZone.value }));
const columns = computed(() => (props.component.columns ?? []) as Column[]);
const actions = computed(() => (props.component.rowActions ?? []) as RowAction[]);
const rowsPath = computed(() => (isBinding(props.component.rows) ? resolvePath(props.component.rows['@path'], props.scope) : ''));
const rows = computed(() => {
    const list = rowsPath.value ? getAt(surface.data.value, rowsPath.value) : undefined;
    return Array.isArray(list) ? (list.filter((row) => row !== null && typeof row === 'object') as Record<string, unknown>[]) : [];
});
const groupBy = computed(() => props.component.groupBy as { field: string; by?: GroupBy; order?: 'asc' | 'desc' } | undefined);
const groups = computed(() => groupRows(rows.value, groupBy.value, where.value));
const hasTotals = computed(() => columns.value.some((column) => column.total));
const span = computed(() => columns.value.length + (actions.value.length ? 1 : 0));

function cell(row: Record<string, unknown>, column: Column): string {
    return formatValue(row[column.field], column.format, where.value);
}

function totalOf(entries: { row: Record<string, unknown> }[], column: Column): string {
    if (!column.total) return '';
    const value = total(
        entries.map((entry) => entry.row[column.field]),
        column.total
    );
    if (value === null) return '';
    return formatValue(column.total === 'avg' ? Math.round(value * 10) / 10 : value, column.format === 'minutes' ? 'minutes' : 'number', where.value);
}

const tableId = computed(() => props.component.id);
function select(row: Record<string, unknown>, index: number): void {
    if (props.component.selectable !== true) return;
    const key = row._id ?? index;
    surface.selected[tableId.value] = surface.selected[tableId.value] === key ? undefined : key;
}
function isSelected(row: Record<string, unknown>, index: number): boolean {
    return props.component.selectable === true && surface.selected[tableId.value] !== undefined && surface.selected[tableId.value] === (row._id ?? index);
}
</script>

<template>
    <div class="table-responsive" v-bind="ariaOf(surface, component, scope)">
        <table class="table table-sm align-middle mb-0 text-sm">
            <thead>
                <tr>
                    <th v-for="column in columns" :key="column.field" scope="col" :class="{ 'text-end': column.format === 'number' || column.total }">{{ column.label }}</th>
                    <th v-if="actions.length" scope="col">
                        <span class="visually-hidden">{{ surface.t.value('table.actions') }}</span>
                    </th>
                </tr>
            </thead>
            <tbody v-for="group in groups" :key="group.key">
                <tr v-if="groupBy" class="bg-1">
                    <th :colspan="1" scope="rowgroup" class="fw-semibold">{{ group.label }}</th>
                    <td v-for="column in columns.slice(1)" :key="column.field" class="fw-semibold" :class="{ 'text-end': column.format === 'number' || column.total }">
                        {{ totalOf(group.rows, column) }}
                    </td>
                    <td v-if="actions.length"></td>
                </tr>
                <tr
                    v-for="entry in group.rows"
                    :key="String(entry.row._id ?? entry.index)"
                    :class="{ 'table-active': isSelected(entry.row, entry.index), 'a2ui-selectable': component.selectable === true }"
                    :aria-selected="component.selectable === true ? isSelected(entry.row, entry.index) : undefined"
                    @click="select(entry.row, entry.index)"
                >
                    <td v-for="column in columns" :key="column.field" :class="{ 'text-end': column.format === 'number' || column.total }">{{ cell(entry.row, column) }}</td>
                    <td v-if="actions.length" class="text-end text-nowrap">
                        <button
                            v-for="action in actions"
                            :key="action.label"
                            type="button"
                            class="btn-text btn-icon btn-sm"
                            :title="action.label"
                            :aria-label="action.label"
                            :disabled="surface.readonly.value"
                            @click.stop="surface.press(component, { base: `${rowsPath}/${entry.index}`, index: entry.index }, action.action)"
                        >
                            <i :class="iconClass(action.icon)" aria-hidden="true"></i>
                        </button>
                    </td>
                </tr>
            </tbody>
            <tbody v-if="rows.length === 0">
                <tr>
                    <td :colspan="span" class="fg-2">{{ (component.empty as string | undefined) || surface.t.value('table.empty') }}</td>
                </tr>
            </tbody>
            <tfoot v-if="component.totals === true && hasTotals && rows.length">
                <tr>
                    <th scope="row">{{ surface.t.value('table.total') }}</th>
                    <td v-for="column in columns.slice(1)" :key="column.field" class="fw-semibold" :class="{ 'text-end': column.format === 'number' || column.total }">
                        {{
                            totalOf(
                                rows.map((row) => ({ row })),
                                column
                            )
                        }}
                    </td>
                    <td v-if="actions.length"></td>
                </tr>
            </tfoot>
        </table>
    </div>
</template>

<style scoped>
.a2ui-selectable {
    cursor: pointer;
}
</style>
