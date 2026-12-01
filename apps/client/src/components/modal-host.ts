import { onBeforeUnmount, onMounted, shallowRef, type ShallowRef } from 'vue';

// A modal dialog (`showModal()`) makes everything outside it inert, and paints over it, so the Jarvis bubble would be
// out of reach while a skill or a to-do is open (docs/bubble.md, Over a dialog). The bubble moves into the dialog that is
// open, as a child, so it can be used there, and back out when the dialog closes.

/** The modal dialog on top (the last one opened) under `root`, or null when none is open. */
export function topModal(root: ParentNode = document): HTMLDialogElement | null {
    let top: HTMLDialogElement | null = null;
    for (const dialog of root.querySelectorAll('dialog[open]')) {
        if (isModal(dialog as HTMLDialogElement)) top = dialog as HTMLDialogElement;
    }
    return top;
}

/** `:modal` is what `showModal()` sets, and not `show()`; a browser that doesn't know the selector counts every open dialog. */
function isModal(dialog: HTMLDialogElement): boolean {
    try {
        return dialog.matches(':modal');
    } catch {
        return true;
    }
}

/** In a component's setup: the modal dialog open now, kept up to date; null when there is none. */
export function useModalHost(): { host: ShallowRef<HTMLDialogElement | null>; refresh: () => void } {
    const host = shallowRef<HTMLDialogElement | null>(null);
    function refresh(): void {
        const next = topModal();
        if (next !== host.value) host.value = next;
    }
    // A dialog opening or closing changes its `open` attribute, wherever it is in the page.
    const observer = new MutationObserver(refresh);
    onMounted(() => {
        observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'] });
        refresh();
    });
    onBeforeUnmount(() => observer.disconnect());
    return { host, refresh };
}
