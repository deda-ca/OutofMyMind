import { reactive } from 'vue';
import { ATTACHMENT_MAX_BYTES, MESSAGE_ATTACHMENTS_MAX, type ApiClient, type Attachment } from '@jarvis/api';
import { errorMessage } from '../../../api/errors.ts';
import { t } from '../../../i18n/index.ts';

// The files on the message box (docs/attachments.md): each is sent to the server as soon as it is dropped or chosen, so
// Send only has to name them. No Vue components here, so it can be tested with a fake API.

export type AttachmentApi = Pick<ApiClient['attachment'], 'add' | 'delete'>;

/** A file on the message box: being sent to the server, or kept there (`attachment`). */
export interface DraftFile {
    /** Stays the same while it uploads and after. */
    key: number;
    name: string;
    size: number;
    /** Kept on the server: what it is. Null while it uploads. */
    attachment: Attachment | null;
}

export type DraftFiles = ReturnType<typeof createDraftFiles>;

export function createDraftFiles(api: AttachmentApi) {
    const state = reactive({
        files: [] as DraftFile[],
        /** Why the last files added weren't all taken: one line per file. */
        errors: [] as string[]
    });
    /** The uploads under way, to cancel one taken off. */
    const uploads = new Map<number, AbortController>();
    let lastKey = 0;

    /** Adds files: each is sent to the server now. One too large, or past the limit, is left out and said why. */
    function add(files: Iterable<File>): Promise<void> {
        state.errors = [];
        const started: Promise<void>[] = [];
        for (const file of files) {
            if (state.files.length >= MESSAGE_ATTACHMENTS_MAX) {
                state.errors.push(t('assistant.attachment.tooMany', { count: MESSAGE_ATTACHMENTS_MAX }));
                break;
            }
            if (file.size > ATTACHMENT_MAX_BYTES) {
                state.errors.push(t('assistant.attachment.failed', { name: file.name, error: t('api.attachment.tooLarge', { size: ATTACHMENT_MAX_BYTES / 1024 / 1024 }) }));
                continue;
            }
            started.push(upload(file));
        }
        return Promise.all(started).then(() => undefined);
    }

    async function upload(file: File): Promise<void> {
        const draft: DraftFile = { key: ++lastKey, name: file.name, size: file.size, attachment: null };
        state.files.push(draft);
        const controller = new AbortController();
        uploads.set(draft.key, controller);
        try {
            const attachment = await api.add(file, file.name, controller.signal);
            const shown = state.files.find((item) => item.key === draft.key);
            // Taken off while it was being sent: it isn't wanted.
            if (shown) shown.attachment = attachment;
            else void api.delete(attachment._id).catch(() => undefined);
        } catch (error) {
            if (controller.signal.aborted) return;
            state.files = state.files.filter((item) => item.key !== draft.key);
            state.errors.push(t('assistant.attachment.failed', { name: file.name, error: errorMessage(error) }));
        } finally {
            uploads.delete(draft.key);
        }
    }

    /** Takes a file off: its upload stops, and the server forgets it. */
    function remove(key: number): void {
        const draft = state.files.find((item) => item.key === key);
        if (!draft) return;
        state.files = state.files.filter((item) => item.key !== key);
        uploads.get(key)?.abort();
        if (draft.attachment) void api.delete(draft.attachment._id).catch(() => undefined);
    }

    /** Some file is still being sent to the server: the message can't go yet. */
    function uploading(): boolean {
        return state.files.some((item) => item.attachment === null);
    }

    /** The files kept, to send with the message: the box is emptied of them. */
    function take(): Attachment[] {
        const taken = state.files.flatMap((item) => (item.attachment ? [item.attachment] : []));
        state.files = state.files.filter((item) => item.attachment === null);
        state.errors = [];
        return taken;
    }

    /** The files of a message that wasn't sent, back on the box. */
    function restore(attachments: Attachment[]): void {
        state.files = [...attachments.map((attachment) => ({ key: ++lastKey, name: attachment.name, size: attachment.size, attachment })), ...state.files];
    }

    return { state, add, remove, uploading, take, restore };
}
