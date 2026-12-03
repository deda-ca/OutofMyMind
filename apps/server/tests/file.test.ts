import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startTestServer, type TestServer } from './helpers.ts';

// The Files screen's routes (docs/files.md) on a real server, over the data folder's files/.

let t: TestServer;
let jwt: string;
let files: string;

afterEach(async () => {
    await t?.close();
});

async function setup(): Promise<void> {
    t = await startTestServer();
    const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
    jwt = ((await (await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } })).json()) as { jwt: string }).jwt;
    files = path.join(t.dir, 'files');
    fs.mkdirSync(path.join(files, 'recipes/old'), { recursive: true });
    fs.mkdirSync(path.join(files, 'empty'));
    fs.writeFileSync(path.join(files, 'shopping.md'), '# Shopping\n- milk\n');
    fs.writeFileSync(path.join(files, 'recipes/soup.md'), 'Leek and potato.');
    fs.writeFileSync(path.join(files, '.hidden.md'), 'secret');
}

const call = (route: string, init: { method?: string; body?: unknown; token?: boolean } = {}) =>
    fetch(`${t.url}/assistant/file${route}`, {
        method: init.method ?? 'GET',
        headers: { 'Content-Type': 'application/json', ...(init.token === false ? {} : { authorization: `Bearer ${jwt}` }) },
        body: init.body === undefined ? undefined : JSON.stringify(init.body)
    });
const read = (name: string) => call(`/content?path=${encodeURIComponent(name)}`);
const keyOf = async (response: Response) => ((await response.json()) as { key: string }).key;

describe('/assistant/file', () => {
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
        expect(await keyOf(refused)).toBe('api.file.changed');
        expect(fs.readFileSync(path.join(files, 'recipes/soup.md'), 'utf8')).toBe('Written by Jarvis.');

        // Keep mine: saved without the time, over it.
        expect((await call('/content', { method: 'PUT', body: { path: 'recipes/soup.md', text: 'Mine.' } })).status).toBe(200);
        expect(fs.readFileSync(path.join(files, 'recipes/soup.md'), 'utf8')).toBe('Mine.');
    });

    it('takes a file past the default 100 KB body limit', async () => {
        await setup();
        const text = 'A line of the file.\n'.repeat(10_000);
        expect((await call('/content', { method: 'PUT', body: { path: 'shopping.md', text } })).status).toBe(200);
        expect(((await (await read('shopping.md')).json()) as { text: string }).text).toBe(text);
    });

    it('never leaves the files folder', async () => {
        await setup();
        fs.writeFileSync(path.join(t.dir, 'secret.md'), 'secret');
        fs.symlinkSync(t.dir, path.join(files, 'out'));
        for (const bad of ['../secret.md', '/etc/passwd', 'recipes/../../secret.md', 'out/secret.md', '.hidden.md']) {
            const response = await read(bad);
            expect(response.status, bad).toBe(400);
            expect(await keyOf(response)).toBe('api.file.badPath');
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
        expect(await keyOf(await call('/image?path=evil.svg'))).toBe('api.file.notImage');
        expect(await keyOf(await call('/image?path=shopping.md'))).toBe('api.file.notImage');
        expect(await keyOf(await call('/image?path=nope.png'))).toBe('api.file.notFound');
        expect(await keyOf(await call(`/image?path=${encodeURIComponent('../x.png')}`))).toBe('api.file.badPath');
        expect((await call('/image?path=recipes/images/soup.jpg', { token: false })).status).toBe(401);
    });

    it('says when a file is missing, a folder, too large, or not text', async () => {
        await setup();
        expect(await keyOf(await read('nope.md'))).toBe('api.file.notFound');
        expect(await keyOf(await read('recipes'))).toBe('api.file.notFound');
        // Saving makes no file: only one that is there.
        expect(await keyOf(await call('/content', { method: 'PUT', body: { path: 'new.md', text: 'x' } }))).toBe('api.file.notFound');
        expect(fs.existsSync(path.join(files, 'new.md'))).toBe(false);
        fs.writeFileSync(path.join(files, 'photo.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x10]));
        expect(await keyOf(await read('photo.jpg'))).toBe('api.file.notText');
        fs.writeFileSync(path.join(files, 'big.txt'), 'x'.repeat(300 * 1024));
        expect(await keyOf(await read('big.txt'))).toBe('api.file.tooLarge');
        expect((await read('')).status).toBe(400);
    });
});
