<script setup lang="ts">
import { computed, nextTick, useTemplateRef, watch } from 'vue';
import { t } from '../../i18n/index.ts';
import { buildTree, isImage, mediaKind, visibleRows, type FileNode, type WorkspaceStore } from './common/workspace.ts';

/**
 * The workspace as a tree, in the Files page's right-hand panel (docs/workspace.md): folders first, then files. A click on
 * a folder opens or closes it (the page remembers which are open); a click on a file opens it.
 */
const props = defineProps<{ store: WorkspaceStore; expanded: ReadonlySet<string>; activePath: string | null }>();
/** `open`: a file was picked. `toggle`: a folder was opened or closed. */
const emit = defineEmits<{ open: [path: string]; toggle: [path: string] }>();

const rows = computed(() => visibleRows(buildTree(props.store.state.entries), props.expanded));

// The open file's row stays in view: a link in a file can open one far down the tree.
const list = useTemplateRef<HTMLElement>('list');
watch(
    () => [props.activePath, rows.value.length] as const,
    async () => {
        await nextTick();
        list.value?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
    },
    { immediate: true }
);

function pick(node: FileNode): void {
    if (node.folder) emit('toggle', node.path);
    else emit('open', node.path);
}

function icon(node: FileNode): string {
    if (node.folder) return props.expanded.has(node.path) ? 'fa-folder-open' : 'fa-folder';
    const media = mediaKind(node.path);
    if (media) return media === 'video' ? 'fa-file-video' : 'fa-file-audio';
    return isImage(node.path) ? 'fa-image' : 'fa-file-lines';
}
</script>

<template>
    <div v-if="store.state.listError" class="alert theme-danger m-2 text-sm" role="alert">{{ store.state.listError }}</div>
    <p v-else-if="store.state.listLoaded && !rows.length" class="text-sm fg-2 m-3">{{ t('assistant.workspace.noFiles') }}</p>
    <ul ref="list" class="list-unstyled m-0 py-1" role="tree" :aria-label="t('assistant.workspace.treeLabel')">
        <li v-for="row in rows" :key="row.node.path" role="treeitem" :aria-expanded="row.node.folder ? expanded.has(row.node.path) : undefined" :aria-level="row.depth + 1">
            <button
                type="button"
                class="file-row d-flex align-items-center gap-2 w-100 text-start"
                :class="{ 'is-active': row.node.path === activePath }"
                :style="{ paddingInlineStart: `${0.75 + row.depth * 1.1}rem` }"
                :aria-current="row.node.path === activePath ? 'true' : undefined"
                :title="row.node.path"
                @click="pick(row.node)"
            >
                <i class="fa-solid fa-chevron-right text-xs fg-2 file-chevron" :class="{ 'is-open': expanded.has(row.node.path), invisible: !row.node.folder }" aria-hidden="true"></i>
                <i class="fa-solid fg-2" :class="icon(row.node)" aria-hidden="true"></i>
                <span class="text-truncate">{{ row.node.name }}</span>
            </button>
        </li>
    </ul>
</template>

<style scoped>
.file-row {
    background: none;
    border: 0;
    padding-block: 0.3rem;
    padding-inline-end: 0.75rem;
    color: inherit;
    cursor: pointer;
}

.file-row:hover {
    background: var(--bs-bg-2);
}

.file-row.is-active {
    background: var(--bs-bg-3);
    box-shadow: inset 3px 0 0 var(--bs-primary-bg);
}

.file-chevron {
    width: 0.75rem;
    transition: transform 0.15s;
}

.file-chevron.is-open {
    transform: rotate(90deg);
}
</style>
