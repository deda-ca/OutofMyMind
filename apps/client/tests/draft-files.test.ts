import { describe, expect, it, vi } from 'vitest';
import { ApiError, ATTACHMENT_MAX_BYTES, type Attachment } from '@jarvis/api';
import { createDraftFiles, type AttachmentApi } from '../src/pages/assistant/common/draft-files.ts';

const kept = (id: number, name: string): Attachment => ({ _id: id, name, type: 'text/plain', size: 1, kind: 'text', createdAt: '2026-11-30T12:00:00.000Z' });
const file = (name: string, size = 1) => {
    const made = new File(['x'], name, { type: 'text/plain' });
    if (size !== 1) Object.defineProperty(made, 'size', { value: size });
    return made;
};

function fakeApi(overrides: Partial<AttachmentApi> = {}): AttachmentApi {
    let id = 0;
    return {
        add: vi.fn(async (_blob: Blob, name: string) => kept(++id, name)),
        delete: vi.fn(async () => ({ success: true as const })),
        ...overrides
    };
}

describe('createDraftFiles', () => {
    it('sends each file to the server as it is added, then hands them over for the message', async () => {
        const api = fakeApi();
        const files = createDraftFiles(api);
        const adding = files.add([file('a.txt'), file('b.txt')]);
        expect(files.state.files.map((item) => [item.name, item.attachment])).toEqual([
            ['a.txt', null],
            ['b.txt', null]
        ]);
        expect(files.uploading()).toBe(true);
        await adding;
        expect(files.uploading()).toBe(false);
        expect(files.take().map((item) => item.name)).toEqual(['a.txt', 'b.txt']);
        expect(files.state.files).toEqual([]);
        files.restore([kept(1, 'a.txt')]);
        expect(files.state.files.map((item) => item.attachment?._id)).toEqual([1]);
    });

    it('leaves out a file too large, or past ten, and says why', async () => {
        const api = fakeApi();
        const files = createDraftFiles(api);
        await files.add([file('big.bin', ATTACHMENT_MAX_BYTES + 1)]);
        expect(api.add).not.toHaveBeenCalled();
        expect(files.state.errors).toEqual(['big.bin: That file is too large: a file can be up to 20 MB.']);
        await files.add(Array.from({ length: 11 }, (_, i) => file(`${i}.txt`)));
        expect(files.state.files).toHaveLength(10);
        expect(files.state.errors).toEqual(['A message can carry up to 10 files.']);
    });

    it('drops a file the server refused, with its reason', async () => {
        const files = createDraftFiles(fakeApi({ add: vi.fn(async () => Promise.reject(new ApiError(422, 'api.attachment.empty'))) }));
        await files.add([file('empty.txt')]);
        expect(files.state.files).toEqual([]);
        expect(files.state.errors).toEqual(['empty.txt: That file is empty.']);
    });

    it('forgets a file taken off, on the server too, even one still being sent', async () => {
        let finish: (attachment: Attachment) => void = () => undefined;
        const api = fakeApi({ add: vi.fn(() => new Promise<Attachment>((resolve) => (finish = resolve))) });
        const files = createDraftFiles(api);
        const adding = files.add([file('a.txt')]);
        files.remove(files.state.files[0]!.key);
        expect(files.state.files).toEqual([]);
        finish(kept(5, 'a.txt'));
        await adding;
        expect(api.delete).toHaveBeenCalledWith(5);

        const done = createDraftFiles(fakeApi());
        await done.add([file('b.txt')]);
        done.remove(done.state.files[0]!.key);
        expect(done.state.files).toEqual([]);
    });
});
