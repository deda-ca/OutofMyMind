import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { changesBy } from '../src/db/index.ts';
import { startTestServer, type TestServer } from './helpers.ts';

// The Workspace screen's routes (docs/workspace.md) on a real server, over the data folder's workspace/.

let t: TestServer;
let jwt: string;
let files: string;
let cookie: string;

afterEach(async () => {
    await t?.close();
});

async function setup(): Promise<void> {
    t = await startTestServer();
    const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
    cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
    jwt = ((await (await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } })).json()) as { jwt: string }).jwt;
    files = path.join(t.dir, 'workspace');
    fs.mkdirSync(path.join(files, 'recipes/old'), { recursive: true });
    fs.mkdirSync(path.join(files, 'empty'));
    fs.writeFileSync(path.join(files, 'shopping.md'), '# Shopping\n- milk\n');
    fs.writeFileSync(path.join(files, 'recipes/soup.md'), 'Leek and potato.');
    fs.writeFileSync(path.join(files, '.hidden.md'), 'secret');
}

const call = (route: string, init: { method?: string; body?: unknown; token?: boolean } = {}) =>
    fetch(`${t.url}/assistant/workspace${route}`, {
        method: init.method ?? 'GET',
        headers: { 'Content-Type': 'application/json', ...(init.token === false ? {} : { authorization: `Bearer ${jwt}` }) },
        body: init.body === undefined ? undefined : JSON.stringify(init.body)
    });
const read = (name: string) => call(`/content?path=${encodeURIComponent(name)}`);
const keyOf = async (response: Response) => ((await response.json()) as { key: string }).key;

describe('/assistant/workspace', () => {
    it('needs the access token', async () => {
        await setup();
        expect((await call('', { token: false })).status).toBe(401);
        expect((await call('/content?path=shopping.md', { token: false })).status).toBe(401);
    });

    it('lists the files and folders, not the dot names', async () => {
        await setup();
        const list = (await (await call('')).json()) as { path: string; folder: boolean; bytes: number }[];
        expect(list.map((entry) => [entry.path, entry.folder])).toEqual([
            ['empty', true],
            ['recipes', true],
            ['recipes/old', true],
            ['recipes/soup.md', false],
            // Made at start (docs/scripts.md): the folder for dropping things in for scripts, and the scripts.
            ['sandbox', true],
            ['scripts', true],
            ['shopping.md', false]
        ]);
        expect(list.find((entry) => entry.path === 'shopping.md')!.bytes).toBe(18);
    });

    it('reads a file and saves it, refusing a save over a change made since', async () => {
        await setup();
        const opened = (await (await read('recipes/soup.md')).json()) as { text: string; updatedAt: string };
        expect(opened.text).toBe('Leek and potato.');

        const saved = await call('/content', { method: 'PUT', body: { path: 'recipes/soup.md', text: 'Leek, potato, cream.', updatedAt: opened.updatedAt } });
        expect(saved.status).toBe(200);
        const { updatedAt } = (await saved.json()) as { updatedAt: string };
        expect(fs.readFileSync(path.join(files, 'recipes/soup.md'), 'utf8')).toBe('Leek, potato, cream.');

        // Jarvis writes it meanwhile: a save from the old time is refused, and nothing is lost.
        const later = new Date(Date.parse(updatedAt) + 5000);
        fs.writeFileSync(path.join(files, 'recipes/soup.md'), 'Written by Jarvis.');
        fs.utimesSync(path.join(files, 'recipes/soup.md'), later, later);
        const refused = await call('/content', { method: 'PUT', body: { path: 'recipes/soup.md', text: 'Mine.', updatedAt } });
        expect(refused.status).toBe(409);
        expect(await keyOf(refused)).toBe('api.workspace.changed');
        expect(fs.readFileSync(path.join(files, 'recipes/soup.md'), 'utf8')).toBe('Written by Jarvis.');

        // Keep mine: saved without the time, over it.
        expect((await call('/content', { method: 'PUT', body: { path: 'recipes/soup.md', text: 'Mine.' } })).status).toBe(200);
        expect(fs.readFileSync(path.join(files, 'recipes/soup.md'), 'utf8')).toBe('Mine.');
    });

    it('saves a version you mean, gives a file’s record and one version, and makes a version when a file is left', async () => {
        await setup();
        /** The file's versions, newest first, as its History lists them. */
        const versions = async (id: number) => {
            const response = await fetch(`${t.url}/system/change?collection=workspace.file&id=${id}`, { headers: { authorization: `Bearer ${jwt}` } });
            return ((await response.json()) as { changes: { version: number }[] }).changes.map((change) => change.version);
        };
        const saved = await call('/content', { method: 'PUT', body: { path: 'shopping.md', text: 'One.', version: true } });
        expect(saved.status).toBe(200);
        const info = (await (await call('/file?path=shopping.md')).json()) as { id: number; path: string; type: string; kept: boolean };
        expect(info).toMatchObject({ path: 'shopping.md', type: 'text/markdown', kept: true });
        const latest = (await versions(info.id))[0]!;
        expect(await (await call(`/file/${info.id}/version/${latest}`)).json()).toMatchObject({ version: latest, path: 'shopping.md', deleted: false, text: 'One.' });
        // An autosave, then the file left: a version.
        await call('/content', { method: 'PUT', body: { path: 'shopping.md', text: 'One. Two.' } });
        expect(await (await call('/version', { method: 'POST', body: { path: 'shopping.md' } })).json()).toEqual({ success: true, versioned: true });
        expect(await (await call('/version', { method: 'POST', body: { path: 'shopping.md' } })).json()).toEqual({ success: true, versioned: false });
        expect((await versions(info.id))[0]).toBe(latest + 1);
        expect(((await (await call(`/file/${info.id}/version/${latest + 1}`)).json()) as { text: string }).text).toBe('One. Two.');
        expect(await keyOf(await call(`/file/${info.id}/version/99`))).toBe('api.workspace.versionGone');
        expect(await keyOf(await call('/file?path=nothing.md'))).toBe('api.workspace.noHistory');
    });

    it('lists the trash, restores a file (asking for another name when its path is taken), and empties it', async () => {
        await setup();
        type Item = { id: number; path: string; bytes: number; by: string };
        const trash = async () => (await (await call('/trash')).json()) as Item[];
        // Deleted by Jarvis: a text file (kept in its history) and an image (moved to the trash folder).
        const history = t.server.model.workspace.history;
        const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
        await changesBy({ by: 'jarvis', conversationId: 3 }, async () => {
            await history.write('shopping.md', fs.readFileSync(path.join(files, 'shopping.md')));
            await history.write('cat.png', png);
            await history.remove('shopping.md');
            await history.remove('cat.png');
        });
        expect(fs.existsSync(path.join(files, 'cat.png'))).toBe(false);
        expect(fs.readdirSync(path.join(t.dir, 'system', 'trash'))).toHaveLength(1);
        const items = await trash();
        expect(items.map((item) => item.path).sort()).toEqual(['cat.png', 'shopping.md']);
        expect(items.find((item) => item.path === 'shopping.md')).toMatchObject({ bytes: 18, by: 'jarvis' });
        const shopping = items.find((item) => item.path === 'shopping.md')!;
        const cat = items.find((item) => item.path === 'cat.png')!;

        // Its path taken: 409, then restored under another name.
        fs.writeFileSync(path.join(files, 'shopping.md'), 'Another list.\n');
        const taken = await call(`/trash/${shopping.id}/restore`, { method: 'POST', body: {} });
        expect(taken.status).toBe(409);
        expect(await taken.json()).toMatchObject({ key: 'api.workspace.pathTaken', params: { name: 'shopping.md' } });
        expect(await keyOf(await call(`/trash/${shopping.id}/restore`, { method: 'POST', body: { as: '../out.md' } }))).toBe('api.workspace.badPath');
        expect(await (await call(`/trash/${shopping.id}/restore`, { method: 'POST', body: { as: 'shopping (restored).md' } })).json()).toEqual({
            success: true,
            path: 'shopping (restored).md'
        });
        expect(fs.readFileSync(path.join(files, 'shopping (restored).md'), 'utf8')).toBe('# Shopping\n- milk\n');
        expect(await keyOf(await call(`/trash/${shopping.id}/restore`, { method: 'POST', body: {} }))).toBe('api.workspace.notInTrash');
        expect((await trash()).map((item) => item.id)).toEqual([cat.id]);

        // Empty trash: for good.
        expect(await (await call('/trash', { method: 'DELETE' })).json()).toEqual({ success: true, removed: 1 });
        expect(await trash()).toEqual([]);
        expect(fs.readdirSync(path.join(t.dir, 'system', 'trash'))).toEqual([]);
    });

    it('takes a file past the default 100 KB body limit', async () => {
        await setup();
        const text = 'A line of the file.\n'.repeat(10_000);
        expect((await call('/content', { method: 'PUT', body: { path: 'shopping.md', text } })).status).toBe(200);
        expect(((await (await read('shopping.md')).json()) as { text: string }).text).toBe(text);
    });

    it('never leaves the workspace', async () => {
        await setup();
        fs.writeFileSync(path.join(t.dir, 'secret.md'), 'secret');
        fs.symlinkSync(t.dir, path.join(files, 'out'));
        for (const bad of ['../secret.md', '/etc/passwd', 'recipes/../../secret.md', 'out/secret.md', '.hidden.md']) {
            const response = await read(bad);
            expect(response.status, bad).toBe(400);
            expect(await keyOf(response)).toBe('api.workspace.badPath');
            expect((await call('/content', { method: 'PUT', body: { path: bad, text: 'x' } })).status, bad).toBe(400);
        }
        expect(fs.readFileSync(path.join(t.dir, 'secret.md'), 'utf8')).toBe('secret');
    });

    it('sends an image, and nothing that isn’t one', async () => {
        await setup();
        const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
        fs.mkdirSync(path.join(files, 'recipes/images'));
        fs.writeFileSync(path.join(files, 'recipes/images/soup.jpg'), jpeg);
        const image = await call(`/image?path=${encodeURIComponent('recipes/images/soup.jpg')}`);
        expect(image.status).toBe(200);
        expect(image.headers.get('content-type')).toBe('image/jpeg');
        expect(image.headers.get('x-content-type-options')).toBe('nosniff');
        expect(Buffer.from(await image.arrayBuffer())).toEqual(jpeg);
        fs.writeFileSync(path.join(files, 'evil.svg'), '<svg onload="alert(1)"/>');
        expect(await keyOf(await call('/image?path=evil.svg'))).toBe('api.workspace.notImage');
        expect(await keyOf(await call('/image?path=shopping.md'))).toBe('api.workspace.notImage');
        expect(await keyOf(await call('/image?path=nope.png'))).toBe('api.workspace.notFound');
        expect(await keyOf(await call(`/image?path=${encodeURIComponent('../x.png')}`))).toBe('api.workspace.badPath');
        expect((await call('/image?path=recipes/images/soup.jpg', { token: false })).status).toBe(401);
    });

    it('plays audio and video from a link for that one file, in pieces', async () => {
        await setup();
        const video = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
        fs.mkdirSync(path.join(files, 'clips'));
        fs.writeFileSync(path.join(files, 'clips/talk.mp4'), video);
        fs.writeFileSync(path.join(files, 'song.mp3'), Buffer.from([1, 2, 3]));
        const linkOf = async (name: string) => (await (await call(`/media-link?path=${encodeURIComponent(name)}`)).json()) as { token: string; expireAt: string };
        const media = (name: string, token?: string, headers: Record<string, string> = {}) =>
            fetch(`${t.url}/assistant/workspace/media?path=${encodeURIComponent(name)}${token === undefined ? '' : `&token=${encodeURIComponent(token)}`}`, { headers });

        // The link needs the access token, and is only for audio and video that is there.
        expect((await call('/media-link?path=clips/talk.mp4', { token: false })).status).toBe(401);
        expect(await keyOf(await call('/media-link?path=shopping.md'))).toBe('api.workspace.notMedia');
        expect(await keyOf(await call('/media-link?path=nope.mp4'))).toBe('api.workspace.notFound');
        expect(await keyOf(await call(`/media-link?path=${encodeURIComponent('../x.mp4')}`))).toBe('api.workspace.badPath');

        const { token, expireAt } = await linkOf('clips/talk.mp4');
        expect(new Date(expireAt).getTime()).toBeGreaterThan(Date.now() + 60 * 60_000);
        const whole = await media('clips/talk.mp4', token);
        expect(whole.status).toBe(200);
        expect(whole.headers.get('content-type')).toBe('video/mp4');
        expect(whole.headers.get('x-content-type-options')).toBe('nosniff');
        expect(whole.headers.get('content-security-policy')).toContain('sandbox');
        expect(whole.headers.get('accept-ranges')).toBe('bytes');
        expect(Buffer.from(await whole.arrayBuffer())).toEqual(video);

        // A piece, as a player asks when it seeks.
        const piece = await media('clips/talk.mp4', token, { Range: 'bytes=100-199' });
        expect(piece.status).toBe(206);
        expect(piece.headers.get('content-range')).toBe('bytes 100-199/1000');
        expect(Buffer.from(await piece.arrayBuffer())).toEqual(video.subarray(100, 200));

        // No token, a wrong one, one for another file, or the access token: refused.
        expect(await keyOf(await media('clips/talk.mp4'))).toBe('api.auth.missingToken');
        expect(await keyOf(await media('clips/talk.mp4', 'nonsense'))).toBe('api.auth.invalidToken');
        expect(await keyOf(await media('song.mp3', token))).toBe('api.auth.invalidToken');
        expect(await keyOf(await media('clips/talk.mp4', jwt))).toBe('api.auth.invalidToken');
        // Nor is a link token taken as an access token.
        expect((await fetch(`${t.url}/assistant/workspace`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);

        // Audio has its own type.
        const song = await media('song.mp3', (await linkOf('song.mp3')).token);
        expect(song.headers.get('content-type')).toBe('audio/mpeg');

        // Signing out ends the link too.
        await fetch(`${t.url}/auth/sign-out`, { method: 'DELETE', headers: { Cookie: cookie } });
        expect((await media('clips/talk.mp4', token)).status).toBe(401);
    });

    it('says when a file is missing, a folder, too large, or not text', async () => {
        await setup();
        expect(await keyOf(await read('nope.md'))).toBe('api.workspace.notFound');
        expect(await keyOf(await read('recipes'))).toBe('api.workspace.notFound');
        // Saving makes no file: only one that is there.
        expect(await keyOf(await call('/content', { method: 'PUT', body: { path: 'new.md', text: 'x' } }))).toBe('api.workspace.notFound');
        expect(fs.existsSync(path.join(files, 'new.md'))).toBe(false);
        fs.writeFileSync(path.join(files, 'photo.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x10]));
        expect(await keyOf(await read('photo.jpg'))).toBe('api.workspace.notText');
        fs.writeFileSync(path.join(files, 'big.txt'), 'x'.repeat(300 * 1024));
        expect(await keyOf(await read('big.txt'))).toBe('api.workspace.tooLarge');
        expect((await read('')).status).toBe(400);
    });
});
