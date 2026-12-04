import type { DeviceMessageFromServer } from '@jarvis/api';
import { messageImagePath } from '@jarvis/shared';
import { markMissing } from '../assistant/common/workspace.ts';
import type { MessageImages } from '../../components/message-images.ts';

// Workspace images on the `/android` page (docs/android.md, Images). The page has no credential to fetch them: the server
// pushes the ones its messages and the reply show over the phone's socket (`image`), and the shell passes them on. Each is
// kept as an object URL by its path, and fills the placeholders that show it (`MESSAGE_IMAGES`): until it comes a
// placeholder waits, `missing` shows the missing mark, and one sent again (the file changed) replaces it everywhere.

/** The socket's `image` message. */
export type PushedImage = Extract<DeviceMessageFromServer, { type: 'image' }>;

/** The images pushed to this page, for `MESSAGE_IMAGES`; `clear` when the page closes frees them. */
export function createPhoneImages(): MessageImages & { receive(image: PushedImage): void; clear(): void } {
    /** By path: its object URL, or null when it is missing. */
    const urls = new Map<string, string | null>();
    /** By path: the placeholders that show it (those no longer on the page are dropped as it is sent again). */
    const holders = new Map<string, Set<HTMLElement>>();

    function show(holder: HTMLElement, url: string | null | undefined): void {
        holder.classList.remove('is-waiting', 'is-missing');
        holder.removeAttribute('title');
        if (url === undefined) {
            holder.replaceChildren();
            holder.classList.add('is-waiting');
        } else if (url === null) {
            holder.replaceChildren();
            markMissing(holder);
        } else {
            const image = document.createElement('img');
            image.src = url;
            image.alt = holder.getAttribute('aria-label') ?? '';
            holder.replaceChildren(image);
        }
    }

    function fill(holder: HTMLElement): void {
        const path = messageImagePath(holder.dataset.src ?? '');
        if (!path) return markMissing(holder);
        let shown = holders.get(path);
        if (!shown) holders.set(path, (shown = new Set()));
        shown.add(holder);
        show(holder, urls.get(path));
    }

    function receive(image: PushedImage): void {
        const old = urls.get(image.path);
        if (old) URL.revokeObjectURL(old);
        let url: string | null = null;
        if (!('missing' in image)) {
            try {
                const bytes = Uint8Array.from(atob(image.data), (char) => char.charCodeAt(0));
                url = URL.createObjectURL(new Blob([bytes], { type: image.mime }));
            } catch {
                // Not base64: shown as missing.
            }
        }
        urls.set(image.path, url);
        const shown = holders.get(image.path);
        for (const holder of shown ?? []) {
            if (holder.isConnected) show(holder, url);
            else shown!.delete(holder);
        }
    }

    function clear(): void {
        for (const url of urls.values()) if (url) URL.revokeObjectURL(url);
        urls.clear();
        holders.clear();
    }

    return { fill, receive, clear };
}
