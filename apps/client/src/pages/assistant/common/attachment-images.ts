import type { Attachment, Id } from '@jarvis/api';

// The images messages carry, shown as thumbnails in the transcript (docs/attachments.md, Client). The file routes need
// the access token, which an <img> can't send, so each image is fetched once and shown from an object URL. The page
// makes one cache and clears it when it closes, which frees them all.

export type ImageCache = ReturnType<typeof createImageCache>;

export function createImageCache(load: (id: Id) => Promise<ArrayBuffer>) {
    const urls = new Map<Id, Promise<string>>();
    const made: string[] = [];

    /** The image's object URL: fetched the first time it is asked for. A failed fetch is tried again next time. */
    function url(attachment: Attachment): Promise<string> {
        let found = urls.get(attachment._id);
        if (!found) {
            found = load(attachment._id).then((bytes) => {
                const url = URL.createObjectURL(new Blob([bytes], { type: attachment.type }));
                made.push(url);
                return url;
            });
            found.catch(() => urls.delete(attachment._id));
            urls.set(attachment._id, found);
        }
        return found;
    }

    /** Frees every image. */
    function clear(): void {
        for (const url of made) URL.revokeObjectURL(url);
        made.length = 0;
        urls.clear();
    }

    return { url, clear };
}
