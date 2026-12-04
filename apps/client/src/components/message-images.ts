import type { InjectionKey } from 'vue';

/**
 * Workspace images in messages (docs/workspace.md, In a conversation). A page that can show them provides one: the
 * conversation screen, signed in, fetches them; the phone's `/android` page shows the ones the server pushed on its
 * socket (docs/android.md, Images). `MarkdownText` under it then leaves an image at a path as a placeholder
 * (`<span class="md-image" data-src="…">`, markdown.ts) and hands each placeholder here to be filled. Without one (the
 * bubble) every image stays a link.
 */
export interface MessageImages {
    /** Fills a placeholder with its image, or marks it missing. Called once for each. */
    fill(holder: HTMLElement): void;
}

export const MESSAGE_IMAGES: InjectionKey<MessageImages> = Symbol('messageImages');
