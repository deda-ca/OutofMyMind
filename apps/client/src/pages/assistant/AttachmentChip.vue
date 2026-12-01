<script setup lang="ts">
import { computed } from 'vue';
import type { AttachmentKind } from '@jarvis/api';
import { t } from '../../i18n/index.ts';
import { formatBytes } from '../system/common/maintenance.ts';

/**
 * A file, as a small pill: its kind's icon, its name and size. On the message box it can be taken off (`remove`), and
 * shows a spinner while it is sent to the server (no `kind` yet); in the transcript, clicking it saves it (`open`).
 */
const props = defineProps<{
    name: string;
    size: number;
    /** Absent: still being sent to the server. */
    kind?: AttachmentKind;
    /** A PDF's page count. */
    pages?: number;
    removable?: boolean;
    /** Clicking the name saves the file. */
    openable?: boolean;
}>();
const emit = defineEmits<{ remove: []; open: [] }>();

const KIND_TITLES = {
    text: 'assistant.attachment.kindText',
    image: 'assistant.attachment.kindImage',
    pdf: 'assistant.attachment.kindPdf',
    other: 'assistant.attachment.kindOther'
} as const satisfies Record<AttachmentKind, string>;

const ICONS: Record<AttachmentKind, string> = {
    text: 'fa-file-lines',
    image: 'fa-file-image',
    pdf: 'fa-file-pdf',
    other: 'fa-file'
};

const details = computed(() => {
    const size = formatBytes(props.size);
    return props.pages !== undefined ? t('assistant.attachment.pdfDetails', { size, pages: props.pages }) : size;
});

const title = computed(() => {
    if (!props.kind) return t('assistant.attachment.uploading', { name: props.name });
    return t(KIND_TITLES[props.kind]);
});
</script>

<template>
    <span class="attachment-chip d-inline-flex align-items-center gap-1 rounded-pill border bg-1 px-2 py-1 text-xs min-w-0" :title="title">
        <span v-if="!kind" class="spinner-border spinner-sm" aria-hidden="true"></span>
        <i v-else class="fa-solid fg-2" :class="ICONS[kind]" aria-hidden="true"></i>
        <button v-if="openable" type="button" class="btn-link-plain text-truncate" :title="t('assistant.attachment.save', { name })" @click="emit('open')">{{ name }}</button>
        <span v-else class="text-truncate">{{ name }}</span>
        <span class="fg-2 text-nowrap">{{ details }}</span>
        <button
            v-if="removable"
            type="button"
            class="btn-text btn-icon btn-sm remove"
            :title="t('assistant.attachment.remove', { name })"
            :aria-label="t('assistant.attachment.remove', { name })"
            @click="emit('remove')"
        >
            <i class="fa-solid fa-xmark" aria-hidden="true"></i>
        </button>
    </span>
</template>

<style scoped>
.attachment-chip {
    max-width: 18rem;
}

.btn-link-plain {
    background: none;
    border: 0;
    padding: 0;
    color: inherit;
    text-decoration: underline dotted;
    cursor: pointer;
}

.remove {
    margin: -0.25rem -0.375rem -0.25rem 0;
}
</style>
