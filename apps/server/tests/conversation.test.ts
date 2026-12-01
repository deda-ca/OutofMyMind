import net from 'node:net';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { startTestServer, type TestServer } from './helpers.ts';

// The conversation routes (docs/conversations.md) on a real server, replying through the fake engine
// (tests/fixtures/fake-engine.ts), run here as an engine Jarvis only talks to.

const FAKE = path.join(import.meta.dirname, 'fixtures/fake-engine.ts');

let t: TestServer;
let jwt: string;
let engine: ChildProcess | null = null;

afterEach(async () => {
    await t?.close();
    engine?.kill('SIGKILL');
    engine = null;
});

/** A free TCP port. */
async function freePort(): Promise<number> {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    await new Promise((resolve) => server.close(resolve));
    return port;
}

/** Starts the fake engine and waits for it to answer. Its `url`. */
async function startEngine(options: string[] = []): Promise<string> {
    const port = await freePort();
    engine = spawn(process.execPath, [FAKE, '--port', String(port), ...options], { stdio: 'ignore' });
    const url = `http://127.0.0.1:${port}`;
    for (let tries = 0; tries < 100; tries++) {
        if (
            await fetch(`${url}/health`).then(
                (response) => response.ok,
                () => false
            )
        )
            return url;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('The fake engine did not start.');
}

/** A server whose default model is on the fake engine (or with no engine: no model). */
async function setup(options: { engine?: string[] | false; voice?: Record<string, unknown> } = {}): Promise<void> {
    const ai =
        options.engine === false
            ? {}
            : {
                  ai: {
                      defaultModel: 'fake/fake-model',
                      ...(options.voice ? { voice: options.voice } : {}),
                      engines: [{ id: 'fake', name: 'Fake', kind: 'llamacpp', url: await startEngine(options.engine ?? ['--reply', 'Hello there.']) }]
                  }
              };
    t = await startTestServer(ai);
    const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
    jwt = ((await (await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } })).json()) as { jwt: string }).jwt;
}

const call = (path: string, init: { method?: string; body?: unknown; token?: boolean } = {}) =>
    fetch(`${t.url}/assistant/conversation${path}`, {
        method: init.method ?? 'GET',
        headers: { 'Content-Type': 'application/json', ...(init.token === false ? {} : { authorization: `Bearer ${jwt}` }) },
        body: init.body === undefined ? undefined : JSON.stringify(init.body)
    });

interface Event {
    event: string;
    data: Record<string, unknown>;
}

/** A reply stream's events, read to the end. */
async function events(response: Response): Promise<Event[]> {
    expect(response.status).toBe(201);
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    const text = await response.text();
    return text
        .split('\n\n')
        .filter((block) => block.trim() && !block.startsWith(':'))
        .map((block) => {
            const lines = block.split('\n');
            return { event: lines.find((line) => line.startsWith('event: '))!.slice(7), data: JSON.parse(lines.find((line) => line.startsWith('data: '))!.slice(6)) as Record<string, unknown> };
        });
}

const deltas = (list: Event[]) => list.filter((item) => item.event === 'delta').map((item) => item.data.text);

describe('/assistant/conversation', () => {
    it('needs the access token', async () => {
        await setup({ engine: false });
        for (const [path, method] of [
            ['', 'GET'],
            ['', 'POST'],
            ['/1', 'GET'],
            ['/1', 'PUT'],
            ['/1', 'DELETE'],
            ['/1/message', 'POST'],
            ['/1/reply', 'POST'],
            ['/1/stop', 'POST']
        ] as const) {
            expect((await call(path, { method, body: method === 'GET' || method === 'DELETE' ? undefined : {}, token: false })).status).toBe(401);
        }
    });

    it('creates and sends with the reply streamed, then lists, renames, pins, picks a model and deletes', async () => {
        await setup();
        const created = await events(await call('', { method: 'POST', body: { text: '  Hello **Jarvis**  ' } }));
        expect(created.map((item) => item.event)).toEqual(['message', 'delta', 'delta', 'done']);
        const _id = created[0]!.data.conversationId as number;
        expect(created[0]!.data.message).toMatchObject({ role: 'user', text: 'Hello **Jarvis**' });
        expect(deltas(created)).toEqual(['Hello ', 'there.']);
        const reply = created[3]!.data.message as { role: string; text: string; model: string; createdAt: string; stats: Record<string, number> };
        expect(reply).toMatchObject({ role: 'assistant', text: 'Hello there.', model: 'fake/fake-model' });
        expect(reply.stats).toMatchObject({ inputTokens: 20, outputTokens: 2, tokensPerSecond: 42.5, contextSize: 8192 });
        expect(new Date(reply.createdAt).toISOString()).toBe(reply.createdAt);

        const sent = await events(await call(`/${_id}/message`, { method: 'POST', body: { text: 'Again' } }));
        expect(sent.map((item) => item.event)).toEqual(['message', 'delta', 'delta', 'done']);

        expect((await call(`/${_id}`, { method: 'PUT', body: { title: 'Greetings', pinned: true, model: 'fake/other' } })).status).toBe(200);
        const list = (await (await call('')).json()) as { _id: number; title: string; pinned: boolean; messageCount: number; preview: string }[];
        expect(list).toEqual([expect.objectContaining({ _id, title: 'Greetings', pinned: true, messageCount: 4, preview: 'Hello **Jarvis**' })]);

        const conversation = (await (await call(`/${_id}`)).json()) as { model: string; messages: { stats?: unknown }[] };
        expect(conversation.model).toBe('fake/other');
        expect(conversation.messages).toHaveLength(4);
        expect(conversation.messages[1]!.stats).toEqual(reply.stats);

        // Answered: nothing to retry, as JSON, since no stream started.
        const retry = await call(`/${_id}/reply`, { method: 'POST' });
        expect(retry.status).toBe(409);
        expect(((await retry.json()) as { key: string }).key).toBe('api.conversation.nothingToRetry');
        expect(await (await call(`/${_id}/stop`, { method: 'POST' })).json()).toEqual({ success: true, stopped: false });

        expect((await call(`/${_id}`, { method: 'DELETE' })).status).toBe(200);
        const gone = await call(`/${_id}`);
        expect(gone.status).toBe(404);
        expect(((await gone.json()) as { key: string }).key).toBe('api.conversation.notFound');
        expect((await call(`/${_id}/message`, { method: 'POST', body: { text: 'x' } })).status).toBe(404);
    });

    it("replies as the conversation's agent: its system message reaches the engine, and the reply records it", async () => {
        await setup({ engine: ['--reply-system'] });
        const agentCall = (path: string, method: string, body?: unknown) =>
            fetch(`${t.url}/assistant/agent${path}`, {
                method,
                headers: { 'Content-Type': 'application/json', authorization: `Bearer ${jwt}` },
                body: body === undefined ? undefined : JSON.stringify(body)
            });
        await agentCall('/shared-prompt', 'PUT', { text: 'You help {{user}}.' });
        // No skills: the system message is only the instructions (the skills' lines are tested with the tool loop).
        const chef = ((await (await agentCall('', 'POST', { name: 'Chef', icon: '👨‍🍳', prompt: 'You are {{agent}}.', skills: [] })).json()) as { _id: number })._id;

        const created = await events(await call('', { method: 'POST', body: { text: 'Hello', agent: chef } }));
        const reply = created.at(-1)!.data.message as { text: string; agent: unknown; model: string };
        // The system message is the instructions, then the memory tools' line (every agent has them, docs/memory.md).
        expect(reply).toMatchObject({ agent: { _id: chef, name: 'Chef', icon: '👨‍🍳' }, model: 'fake/fake-model' });
        expect(reply.text).toMatch(/^You help Ada\.\n\nYou are Chef\.\n\nYou have tools\./);
        expect(reply.text).toContain('- Memory: memory__ tools keep what Ada asks you to remember.');
        const _id = created[0]!.data.conversationId as number;
        expect(((await (await call(`/${_id}`)).json()) as { agent: number }).agent).toBe(chef);

        // An agent that doesn't exist is refused before anything is saved.
        const missing = await call(`/${_id}`, { method: 'PUT', body: { agent: 1 } });
        expect(missing.status).toBe(404);
        expect(((await missing.json()) as { key: string }).key).toBe('api.agent.notFound');
    });

    it('speaks a reply when asked: an audio event per sentence, then done', async () => {
        await setup({ engine: ['--reply', 'Hello there. How are you?', '--need-voice'], voice: { tts: 'fake/tts', ttsOptions: { voice: 'jarvis' } } });
        const spoken = await events(await call('', { method: 'POST', body: { text: 'Hi', speak: true } }));
        expect(spoken.map((item) => item.event)).toEqual(['message', 'delta', 'delta', 'delta', 'delta', 'delta', 'audio', 'audio', 'done']);
        expect(spoken.filter((item) => item.event === 'audio').map((item) => item.data)).toEqual([
            { seq: 0, rate: 24000, channels: 1, pcm: expect.any(String), text: 'Hello there.' },
            { seq: 1, rate: 24000, channels: 1, pcm: expect.any(String), text: 'How are you?' }
        ]);
        expect(Buffer.from(spoken[6]!.data.pcm as string, 'base64').length).toBe('Hello there.'.length * 2);
    });

    it('says once that speaking failed, and goes on in text', async () => {
        await setup({ engine: ['--reply', 'One. Two.', '--need-voice'], voice: { tts: 'fake/tts' } });
        const spoken = await events(await call('', { method: 'POST', body: { text: 'Hi', speak: true } }));
        const failed = spoken.filter((item) => item.event === 'audio-error');
        expect(failed).toEqual([
            { event: 'audio-error', data: expect.objectContaining({ key: 'api.engine.speechFailed', params: { name: 'Fake', reason: 'Qwen3 base TTS requires voice clone reference audio' } }) }
        ]);
        expect(spoken.at(-1)).toEqual({ event: 'done', data: { message: expect.objectContaining({ text: 'One. Two.' }) } });
    });

    it('says a saved reply again on its play button: audio events, then done', async () => {
        await setup({ engine: ['--reply', 'Hello there. How are you?', '--need-voice'], voice: { tts: 'fake/tts', ttsOptions: { voice: 'jarvis' } } });
        const created = await events(await call('', { method: 'POST', body: { text: 'Hi' } }));
        const _id = created[0]!.data.conversationId as number;
        const reply = created.at(-1)!.data.message as { _id: number };
        const spoken = await events(await call(`/${_id}/message/${reply._id}/speak`, { method: 'POST' }));
        expect(spoken).toEqual([
            { event: 'audio', data: { seq: 0, rate: 24000, channels: 1, pcm: expect.any(String), text: 'Hello there.' } },
            { event: 'audio', data: { seq: 1, rate: 24000, channels: 1, pcm: expect.any(String), text: 'How are you?' } },
            { event: 'done', data: { message: null } }
        ]);

        // Not a reply: a JSON error before any stream.
        const user = created[0]!.data.message as { _id: number };
        const wrong = await call(`/${_id}/message/${user._id}/speak`, { method: 'POST' });
        expect(wrong.status).toBe(404);
        expect(((await wrong.json()) as { key: string }).key).toBe('api.conversation.messageNotFound');
        expect((await call(`/${_id}/message/${reply._id}/speak`, { method: 'POST', token: false })).status).toBe(401);
    });

    it('ends a replay with the error when the engine cannot speak', async () => {
        await setup({ engine: ['--reply', 'One. Two.', '--need-voice'], voice: { tts: 'fake/tts' } });
        const created = await events(await call('', { method: 'POST', body: { text: 'Hi' } }));
        const reply = created.at(-1)!.data.message as { _id: number };
        const spoken = await events(await call(`/${created[0]!.data.conversationId as number}/message/${reply._id}/speak`, { method: 'POST' }));
        expect(spoken).toEqual([{ event: 'error', data: expect.objectContaining({ key: 'api.engine.speechFailed' }) }]);
    });

    it('keeps the message when there is no model to reply, and retries it once there is', async () => {
        await setup({ engine: false });
        const created = await events(await call('', { method: 'POST', body: { text: 'Hello' } }));
        expect(created.map((item) => item.event)).toEqual(['message', 'error']);
        expect(created[1]!.data).toMatchObject({ statusCode: 409, key: 'api.conversation.noModel' });
        const _id = created[0]!.data.conversationId as number;

        const retried = await events(await call(`/${_id}/reply`, { method: 'POST' }));
        expect(retried).toEqual([{ event: 'error', data: expect.objectContaining({ key: 'api.conversation.noModel' }) }]);
        expect(((await (await call(`/${_id}`)).json()) as { messages: unknown[] }).messages).toHaveLength(1);
    });

    it('says a reply was cut off when the stream ends before it does (the model crashed), and keeps what was written', async () => {
        await setup({ engine: ['--cut', '--reply', 'Hello there.'] });
        const created = await events(await call('', { method: 'POST', body: { text: 'Hello' } }));
        expect(deltas(created).join('')).toBe('Hello there.');
        expect(created.at(-1)).toEqual({
            event: 'error',
            data: expect.objectContaining({ statusCode: 502, key: 'api.engine.replyCut', params: { name: 'Fake' }, message: expect.objectContaining({ text: 'Hello there.', stopped: true }) })
        });
    });

    it("passes on the engine's refusal", async () => {
        await setup();
        const created = await events(await call('', { method: 'POST', body: { text: 'Hello', model: 'fake/missing' } }));
        expect(created[1]).toEqual({ event: 'error', data: expect.objectContaining({ statusCode: 502, key: 'api.engine.replyFailed', params: { name: 'Fake', reason: 'model not found' } }) });
    });

    it('stops a reply on request: the stream ends with what was written, saved', async () => {
        await setup({ engine: ['--reply', 'one two three four five six seven eight', '--chat-delay', '100'] });
        const response = await call('', { method: 'POST', body: { text: 'Count' } });
        const reader = response.body!.getReader();
        const decoder = new TextDecoder();
        let text = '';
        let stopped = false;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            text += decoder.decode(value, { stream: true });
            const id = /"conversationId":(\d+)/.exec(text)?.[1];
            if (!stopped && id && text.includes('event: delta')) {
                stopped = true;
                expect(await (await call(`/${id}/stop`, { method: 'POST' })).json()).toEqual({ success: true, stopped: true });
            }
        }
        const done = JSON.parse(/event: done\ndata: (.*)\n/.exec(text)![1]!) as { message: { text: string; stopped: boolean } };
        expect(done.message.stopped).toBe(true);
        expect(done.message.text.length).toBeGreaterThan(0);
        expect(done.message.text.length).toBeLessThan('one two three four five six seven eight'.length);
    });

    it('stops a reply when the client goes away, and saves what was written', async () => {
        await setup({ engine: ['--reply', 'one two three four five six seven eight', '--chat-delay', '100'] });
        const controller = new AbortController();
        const response = await fetch(`${t.url}/assistant/conversation`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', authorization: `Bearer ${jwt}` },
            body: JSON.stringify({ text: 'Count' }),
            signal: controller.signal
        });
        const reader = response.body!.getReader();
        let text = '';
        while (!text.includes('event: delta')) text += new TextDecoder().decode((await reader.read()).value);
        controller.abort();
        const id = /"conversationId":(\d+)/.exec(text)![1];
        let messages: { role: string; stopped?: boolean }[] = [];
        for (let tries = 0; tries < 50 && messages.length < 2; tries++) {
            await new Promise((resolve) => setTimeout(resolve, 50));
            messages = ((await (await call(`/${id}`)).json()) as { messages: typeof messages }).messages;
        }
        expect(messages.map((message) => [message.role, message.stopped])).toEqual([
            ['user', undefined],
            ['assistant', true]
        ]);
    });

    it('refuses an empty or too long message, a bad model, and a bad id', async () => {
        await setup({ engine: false });
        // No text and no files: refused by the model, with its own message.
        for (const body of [{ text: '' }, { text: '   ' }, { text: '', attachments: [] }]) {
            const response = await call('', { method: 'POST', body });
            expect(response.status).toBe(422);
            expect(((await response.json()) as { key: string }).key).toBe('api.conversation.emptyMessage');
        }
        for (const body of [
            { text: 'x'.repeat(32_001) },
            { text: 'hi', model: 'no-slash' },
            { text: 'hi', attachments: Array.from({ length: 11 }, (_, i) => i + 1) },
            { text: 'hi', screen: { title: 'No app' } },
            { text: 'hi', screen: { app: 'todo', title: 'To-do', view: 'x'.repeat(8_001) } },
            { text: 'hi', screen: { app: 'todo', title: 'To-do', selected: [{ kind: 'todo', _id: 'abc', label: 'x' }] } }
        ]) {
            const response = await call('', { method: 'POST', body });
            expect(response.status).toBe(400);
            expect(((await response.json()) as { key: string }).key).toBe('api.error.validation');
        }
        // A file that isn't kept.
        const missing = await call('', { method: 'POST', body: { text: 'hi', attachments: [123] } });
        expect(missing.status).toBe(404);
        expect(((await missing.json()) as { key: string }).key).toBe('api.attachment.notFound');
        expect((await call('/abc')).status).toBe(400);
        expect((await call('/1', { method: 'PUT', body: { title: 'x'.repeat(121) } })).status).toBe(400);
        expect((await call('/1', { method: 'PUT', body: { model: 'Bad Engine/x' } })).status).toBe(400);
        expect((await call('')).status).toBe(200);
    });
});

describe('/assistant/attachment', () => {
    const upload = (name: string, body: Uint8Array | string, type = 'application/octet-stream', token = true) =>
        fetch(`${t.url}/assistant/attachment?name=${encodeURIComponent(name)}`, {
            method: 'POST',
            headers: { 'Content-Type': type, ...(token ? { authorization: `Bearer ${jwt}` } : {}) },
            body
        });
    const file = (path: string, method = 'GET') => fetch(`${t.url}/assistant/attachment${path}`, { method, headers: { authorization: `Bearer ${jwt}` } });
    const added = async (response: Response) => {
        expect(response.status).toBe(201);
        return ((await response.json()) as { attachment: { _id: number; name: string; kind: string; type: string; size: number } }).attachment;
    };
    /** The reply's text: the fake engine's `--reply-last` gives back the last message's content, as JSON. */
    const replied = (list: Event[]) => JSON.parse(deltas(list).join('')) as unknown;

    it('needs the access token', async () => {
        await setup({ engine: false });
        expect((await upload('a.txt', 'a', 'text/plain', false)).status).toBe(401);
        for (const [path, method] of [
            ['/1', 'GET'],
            ['/1/content', 'GET'],
            ['/1', 'DELETE']
        ] as const) {
            expect((await fetch(`${t.url}/assistant/attachment${path}`, { method })).status).toBe(401);
        }
    });

    it('keeps a file, sends it to the model with the message, and deletes it with its conversation', async () => {
        await setup({ engine: ['--reply-last'] });
        const notes = await added(await upload('notes.md', '# Plan\nShip it.', 'text/markdown'));
        expect(notes).toMatchObject({ name: 'notes.md', kind: 'text', type: 'text/markdown', size: 15 });
        expect(await (await file(`/${notes._id}`)).json()).toMatchObject({ _id: notes._id, name: 'notes.md' });
        const download = await file(`/${notes._id}/content`);
        expect(download.headers.get('content-disposition')).toBe('attachment; filename=notes.md');
        expect(download.headers.get('x-content-type-options')).toBe('nosniff');
        expect(await download.text()).toBe('# Plan\nShip it.');

        const created = await events(await call('', { method: 'POST', body: { text: 'Summarize.', attachments: [notes._id] } }));
        const saved = created.find((item) => item.event === 'message')!.data;
        expect(saved.message).toMatchObject({ role: 'user', text: 'Summarize.', attachments: [{ _id: notes._id, name: 'notes.md', kind: 'text' }] });
        expect(replied(created)).toBe(`<file id="${notes._id}" name="notes.md" type="text/markdown" size="15 bytes">\n# Plan\nShip it.\n</file>\n\nSummarize.`);

        // Only an image: the text is the file's note, and the image goes as an image part.
        const id = saved.conversationId as number;
        const png = await added(await upload('photo.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])));
        expect(png).toMatchObject({ kind: 'image', type: 'image/png' });
        const sent = await events(await call(`/${id}/message`, { method: 'POST', body: { text: '', attachments: [png._id] } }));
        expect(replied(sent)).toEqual([
            { type: 'text', text: `<file id="${png._id}" name="photo.png" type="image/png" size="9 bytes">\n[An image: it is sent with this message.]\n</file>` },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgoA' } }
        ]);
        const list = (await (await call('')).json()) as { preview: string }[];
        expect(list[0]!.preview).toBe('Summarize.');

        expect((await call(`/${id}`, { method: 'DELETE' })).status).toBe(200);
        for (const attachment of [notes, png]) expect((await file(`/${attachment._id}`)).status).toBe(404);
    });

    it('refuses an empty or too large file, and deletes one not sent', async () => {
        await setup({ engine: false });
        const empty = await upload('a.txt', '');
        expect(empty.status).toBe(422);
        expect(((await empty.json()) as { key: string }).key).toBe('api.attachment.empty');
        const large = await upload('big.bin', new Uint8Array(20 * 1024 * 1024 + 1));
        expect(large.status).toBe(413);
        expect(((await large.json()) as { key: string }).key).toBe('api.attachment.tooLarge');
        expect((await upload('', 'a')).status).toBe(400);

        const kept = await added(await upload('a.zip', new Uint8Array([0x50, 0x4b, 3, 4, 0])));
        expect(kept.kind).toBe('other');
        expect((await file(`/${kept._id}`, 'DELETE')).status).toBe(200);
        expect((await file(`/${kept._id}`)).status).toBe(404);
        expect((await file('/abc')).status).toBe(400);
    });
});
