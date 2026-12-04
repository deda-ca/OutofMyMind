// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, provide, ref, type App } from 'vue';
import MarkdownText from '../src/components/MarkdownText.vue';
import { MESSAGE_IMAGES } from '../src/components/message-images.ts';
import { createMessageImages } from '../src/pages/assistant/common/workspace.ts';

// Workspace images in a conversation's messages (docs/workspace.md, In a conversation): shown from the workspace under a
// page that provides them, a link anywhere else; fetched once each; a missing one says what it was.

describe('workspace images in messages', () => {
    let app: App | null = null;
    let host: HTMLElement | null = null;

    afterEach(() => {
        app?.unmount();
        host?.remove();
        app = host = null;
        vi.unstubAllGlobals();
    });

    function mount(text: string, withImages: boolean) {
        let made = 0;
        vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => `blob:${++made}`), revokeObjectURL: vi.fn() });
        const load = vi.fn(async (path: string) => {
            if (path !== 'recipes/images/soup.jpg') throw new Error('notFound');
            return new ArrayBuffer(4);
        });
        const images = createMessageImages(load);
        const shown = ref(text);
        const Page = defineComponent({
            setup() {
                if (withImages) provide(MESSAGE_IMAGES, images);
                return () => h(MarkdownText, { text: shown.value });
            }
        });
        host = document.createElement('div');
        document.body.append(host);
        app = createApp(Page);
        app.mount(host);
        return { root: host, load, images, shown };
    }

    const settle = async () => {
        for (let i = 0; i < 5; i++) await nextTick();
    };

    it('shows an image at a workspace path, and a web image as a link', async () => {
        const { root, load } = mount('![Soup](recipes/images/soup.jpg) ![web](https://example.com/a.png)', true);
        await settle();
        const image = root.querySelector<HTMLImageElement>('.md-image img')!;
        expect(image.getAttribute('src')).toBe('blob:1');
        expect(image.alt).toBe('Soup');
        expect(load).toHaveBeenCalledWith('recipes/images/soup.jpg');
        expect(root.querySelector('a')?.getAttribute('href')).toBe('https://example.com/a.png');
        expect(root.querySelectorAll('img')).toHaveLength(1);
    });

    it('fetches an image once across re-renders, from the top of the workspace', async () => {
        const { root, load, shown } = mount('![Soup](recipes/images/soup.jpg)', true);
        await settle();
        shown.value = 'Here it is again: ![Soup](/recipes/images/soup.jpg)';
        await settle();
        expect(root.querySelector('.md-image img')?.getAttribute('src')).toBe('blob:1');
        expect(load).toHaveBeenCalledTimes(1);
    });

    it('marks one that is missing, outside the workspace or not an image, without fetching what it needn’t', async () => {
        const { root, load } = mount('![A cat](photos/cat.jpg) ![up](../secret.png) ![notes](recipes/soup.md)', true);
        await settle();
        const missing = [...root.querySelectorAll<HTMLElement>('.md-image.is-missing')];
        expect(missing.map((holder) => holder.getAttribute('aria-label'))).toEqual(['A cat', 'up', 'notes']);
        expect(missing[0]!.title).toContain('photos/cat.jpg');
        expect(load).toHaveBeenCalledTimes(1);
        expect(root.querySelector('img')).toBeNull();
    });

    it('frees the images when cleared', async () => {
        const { images } = mount('![Soup](recipes/images/soup.jpg)', true);
        await settle();
        images.clear();
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:1');
    });

    it('keeps every image a link where the page doesn’t show them (the phone, the bubble)', async () => {
        const { root, load } = mount('![Soup](recipes/images/soup.jpg)', false);
        await settle();
        expect(root.querySelector('.md-image')).toBeNull();
        expect(root.querySelector('a')?.getAttribute('href')).toBe('recipes/images/soup.jpg');
        expect(load).not.toHaveBeenCalled();
    });
});
