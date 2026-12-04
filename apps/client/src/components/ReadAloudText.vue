<script setup lang="ts">
import { onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue';
import MarkdownText from './MarkdownText.vue';
import type { ReadAloud, ReadKey } from './read-aloud.ts';
import { sentenceWords, wrapWords, type SpokenWords, type WordSpans } from './spoken-words.ts';

/**
 * Text that can be read aloud (docs/read-aloud.md): Markdown, with the sentence being read lightly highlighted and the
 * word being said more strongly, moving along as `reader` reads it. A double click on a word asks to read from there
 * (`seek`); the page decides what that does (`reader.readFrom`). The words are found again whenever the text changes, so
 * a reply can be read while it is still being written.
 */
const props = defineProps<{
    text: string;
    reader: ReadAloud;
    /** Which text this is, to the reader. */
    readKey: ReadKey;
    /** A double click reads from the word clicked. Off: a double click selects, as usual. */
    seekable?: boolean;
    /** A file's text: images at a path are left as placeholders for the page to fill, tasks can be ticked (docs/workspace.md). */
    file?: boolean;
}>();
/** `seek`: a word was double-clicked. `rendered`: the text is on screen again (its HTML was replaced). */
const emit = defineEmits<{ seek: [word: number]; rendered: [root: HTMLElement] }>();

const root = useTemplateRef<HTMLDivElement>('root');
let spoken: SpokenWords | null = null;
let spans: WordSpans = { words: [], spaces: [] };
/** What is highlighted now. */
let marked: HTMLElement[] = [];
let wordShown: HTMLElement | null = null;

/** Finds the words again (the HTML was replaced), and tells the reader. */
function wrap(): void {
    const element = root.value;
    if (!element) return;
    if (spoken) props.reader.detach(props.readKey, spoken);
    ({ spoken, spans } = wrapWords(element));
    marked = [];
    wordShown = null;
    props.reader.attach(props.readKey, spoken);
    paint();
    emit('rendered', element);
}

/** Highlights the reader's sentence and word, when they are in this text. */
function paint(): void {
    for (const element of marked) element.classList.remove('read-sentence', 'read-word');
    marked = [];
    const mark = props.reader.mark.value;
    if (!mark || mark.key !== props.readKey || !spoken || !spans.words.length) {
        wordShown = null;
        return;
    }
    const [from, to] = sentenceWords(spoken, mark.sentence);
    for (let index = from; index < to; index++) {
        marked.push(spans.words[index]!);
        // The spaces between its words, so the sentence is one band, not patches.
        const space = index + 1 < to ? spans.spaces[index] : null;
        if (space) marked.push(space);
    }
    for (const element of marked) element.classList.add('read-sentence');
    const word = spans.words[Math.min(mark.word, spans.words.length - 1)]!;
    word.classList.add('read-word');
    marked.push(word);
    follow(word);
}

/** Keeps the word being said in view, if the word before it was: someone who scrolled away isn't pulled back. */
function follow(word: HTMLElement): void {
    const before = wordShown;
    wordShown = word;
    if (before === word) return;
    const scroller = scrollParent(word);
    if (!scroller || (before && !inView(before, scroller)) || inView(word, scroller)) return;
    if (!before && !inView(root.value!, scroller)) return;
    // Only the text's own scroller moves (scrollIntoView would move every scrolling parent, the page's too).
    const box = word.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    scroller.scrollBy({ top: box.top - view.top - (view.height - box.height) / 2, behavior: 'smooth' });
}

function scrollParent(element: HTMLElement): HTMLElement | null {
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) return parent;
    }
    return null;
}

function inView(element: HTMLElement, scroller: HTMLElement): boolean {
    const box = element.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    return box.bottom > view.top && box.top < view.bottom;
}

function onDblclick(event: MouseEvent): void {
    if (!props.seekable) return;
    const word = (event.target as Element | null)?.closest<HTMLElement>('[data-word]');
    if (!word || !root.value?.contains(word)) return;
    // The browser selected the word: reading from it is what was asked.
    window.getSelection()?.removeAllRanges();
    emit('seek', Number(word.dataset.word));
}

onMounted(wrap);
// MarkdownText replaced its HTML: after it renders, find the words again.
watch(() => props.text, wrap, { flush: 'post' });
watch(
    () => props.readKey,
    (key, before) => {
        if (spoken) props.reader.detach(before, spoken);
        if (spoken) props.reader.attach(key, spoken);
        paint();
    }
);
watch(props.reader.mark, paint);
onBeforeUnmount(() => {
    if (spoken) props.reader.detach(props.readKey, spoken);
});
</script>

<template>
    <div ref="root" class="read-aloud" @dblclick="onDblclick">
        <MarkdownText :text="text" :file="file" />
    </div>
</template>

<style scoped>
.read-aloud :deep(.read-sentence) {
    background: var(--bs-primary-bg-subtle);
    box-decoration-break: clone;
}

.read-aloud :deep(.read-word) {
    background: var(--bs-primary-bg-muted);
    border-radius: 0.2em;
}
</style>
