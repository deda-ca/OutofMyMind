// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import ReadAloudText from '../src/components/ReadAloudText.vue';
import { ReadAloud } from '../src/components/read-aloud.ts';
import type { SoundPlayer } from '../src/components/speech-player.ts';

// The text read aloud on screen (docs/read-aloud.md): the sentence and word marked as the reader moves, the words found
// again when the text changes, and a double click asking to read from a word.

let app: App | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
    app?.unmount();
    host?.remove();
    app = host = null;
});

const silent: SoundPlayer = { playing: ref(false), unlock() {}, play: () => null, now: () => 0, pause() {}, resume() {}, stop() {}, close() {} };

function mount(initial: string, seekable = true) {
    const reader = new ReadAloud({ player: silent, speak: () => new Promise(() => undefined) });
    const text = ref(initial);
    const seeks: number[] = [];
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({ render: () => h(ReadAloudText, { text: text.value, reader, readKey: 4, seekable, onSeek: (word: number) => seeks.push(word) }) });
    app.mount(host);
    return { reader, text, seeks, root: host };
}

const marked = (root: HTMLElement, name: string) => [...root.querySelectorAll(`[data-word].${name}`)].map((span) => span.textContent);

describe('ReadAloudText', () => {
    it('marks the sentence being read lightly and the word being said more, as the reader moves', async () => {
        const { reader, root } = mount('One **two**. Three four five.');
        expect(root.textContent?.trim()).toBe('One two. Three four five.');
        void reader.readFrom(4, 4);
        await nextTick();
        expect(marked(root, 'read-sentence')).toEqual(['Three', 'four', 'five.']);
        expect(marked(root, 'read-word')).toEqual(['four']);
        // The spaces between the sentence's words are marked too, so it is one band.
        expect(root.querySelectorAll('[data-space].read-sentence')).toHaveLength(2);
        reader.stop();
        await nextTick();
        expect(root.querySelectorAll('.read-sentence, .read-word')).toHaveLength(0);
    });

    it('marks text of another key not at all', async () => {
        const { reader, root } = mount('One two.');
        reader.attach('other', { words: ['x'], spaced: [false], starts: [0] });
        void reader.readFrom('other', 0);
        await nextTick();
        expect(root.querySelectorAll('.read-sentence')).toHaveLength(0);
    });

    it('finds the words again when the text grows, keeping the mark', async () => {
        const { reader, text, root } = mount('One two.');
        void reader.readFrom(4, 1);
        text.value = 'One two. Three.';
        await nextTick();
        await nextTick();
        expect(root.querySelectorAll('[data-word]')).toHaveLength(3);
        expect(marked(root, 'read-word')).toEqual(['two.']);
    });

    it('asks to read from a word double-clicked, when it may', async () => {
        const { root, seeks } = mount('One two. Three.');
        root.querySelectorAll<HTMLElement>('[data-word]')[2]!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        expect(seeks).toEqual([2]);

        app!.unmount();
        host!.remove();
        const fixed = mount('One two.', false);
        fixed.root.querySelector<HTMLElement>('[data-word]')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        expect(fixed.seeks).toEqual([]);
    });
});
