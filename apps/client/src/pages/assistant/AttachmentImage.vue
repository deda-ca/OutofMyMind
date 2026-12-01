<script setup lang="ts">
import { onMounted, onUnmounted, ref, useTemplateRef } from 'vue';
import type { Attachment } from '@jarvis/api';
import { t } from '../../i18n/index.ts';
import type { ImageCache } from './common/attachment-images.ts';

/**
 * An image a message carries, as a thumbnail: fetched when it first scrolls into view, and opened at full size in a new
 * tab when clicked. Until it is loaded (or if it can't be), a placeholder of the same size shows its name.
 */
const props = defineProps<{ attachment: Attachment; images: ImageCache }>();

const box = useTemplateRef<HTMLElement>('box');
const src = ref<string | null>(null);
const failed = ref(false);
let observer: IntersectionObserver | null = null;

async function load(): Promise<void> {
    try {
        src.value = await props.images.url(props.attachment);
    } catch {
        failed.value = true;
    }
}

onMounted(() => {
    if (typeof IntersectionObserver === 'undefined') return void load();
    observer = new IntersectionObserver(
        (entries) => {
            if (!entries.some((entry) => entry.isIntersecting)) return;
            observer?.disconnect();
            void load();
        },
        { rootMargin: '200px' }
    );
    if (box.value) observer.observe(box.value);
});
onUnmounted(() => observer?.disconnect());

function open(): void {
    if (src.value) window.open(src.value, '_blank', 'noopener');
}
</script>

<template>
    <button ref="box" type="button" class="thumbnail rounded-2 border bg-2 p-0 overflow-hidden" :title="t('assistant.attachment.openImage', { name: attachment.name })" :disabled="!src" @click="open">
        <img v-if="src" :src="src" :alt="attachment.name" class="d-block" />
        <span v-else class="d-flex flex-column align-items-center justify-content-center h-100 px-2 text-xs fg-2">
            <i class="fa-solid fa-image mb-1" :class="{ 'fg-3': failed }" aria-hidden="true"></i>
            <span class="text-truncate name">{{ attachment.name }}</span>
        </span>
    </button>
</template>

<style scoped>
.thumbnail {
    width: 9rem;
    height: 7rem;
}

.thumbnail:not(:disabled) {
    cursor: zoom-in;
}

.name {
    max-width: 100%;
}

.thumbnail img {
    width: 100%;
    height: 100%;
    object-fit: cover;
}
</style>
