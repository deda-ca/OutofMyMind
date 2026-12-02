import { describe, expect, it, vi } from 'vitest';
import { DEBUG_RAW_MAX, DEBUG_STREAMS, DebugModel, debugCopy, debugHeaders, shortenDataUrls, type DebugEvent } from '../../src/models/debug.ts';
import { createLogger } from '../../src/utility/index.ts';

// System → Debug (docs/debug.md): requests to the models, live to the pages listening, nothing kept.

const newModel = () => new DebugModel({ logger: createLogger({ console: false }) });
const request = {
    engine: 'Llama',
    model: 'qwen',
    url: 'http://127.0.0.1:8080/v1/chat/completions',
    headers: { Authorization: 'Bearer secret', 'Content-Type': 'application/json' },
    body: { model: 'qwen' }
};

describe('DebugModel', () => {
    it('follows nothing while no page listens', () => {
        expect(newModel().begin(request)).toBeNull();
    });

    it('tells the pages listening the request, keys hidden, then its answer once it ended', () => {
        const model = newModel();
        const events: DebugEvent[] = [];
        const stop = model.listen(
            (event) => events.push(event),
            () => {}
        )!;
        const exchange = model.begin(request)!;
        exchange.answered(200, new Headers({ 'content-type': 'text/event-stream', 'set-cookie': 'a=b' }));
        exchange.received('data: {"x":1}\n\n');
        exchange.received('data: [DONE]\n\n');
        exchange.end('done');
        exchange.end('stopped');
        expect(events).toHaveLength(2);
        expect(events[0]).toMatchObject({
            type: 'request',
            request: { id: 1, engine: 'Llama', model: 'qwen', method: 'POST', headers: { Authorization: '(hidden)', 'Content-Type': 'application/json' }, body: { model: 'qwen' } }
        });
        expect(events[1]).toMatchObject({
            type: 'response',
            response: {
                id: 1,
                status: 200,
                headers: { 'content-type': 'text/event-stream', 'set-cookie': '(hidden)' },
                raw: 'data: {"x":1}\n\ndata: [DONE]\n\n',
                ended: 'done',
                error: null,
                truncated: false
            }
        });
        stop();
        expect(model.begin(request)).toBeNull();
    });

    it('says why it failed, with no answer at all', () => {
        const model = newModel();
        const events: DebugEvent[] = [];
        model.listen(
            (event) => events.push(event),
            () => {}
        );
        model.begin(request)!.end('failed', { key: 'api.engine.unreachable', params: { name: 'Llama', url: 'x' } });
        expect(events[1]).toMatchObject({ response: { status: 0, raw: '', firstByteMs: null, ended: 'failed', error: { key: 'api.engine.unreachable' } } });
    });

    it('cuts a very long answer', () => {
        const model = newModel();
        const events: DebugEvent[] = [];
        model.listen(
            (event) => events.push(event),
            () => {}
        );
        const exchange = model.begin(request)!;
        exchange.received('x'.repeat(DEBUG_RAW_MAX));
        exchange.received('more');
        exchange.end('done');
        const response = (events[1] as Extract<DebugEvent, { type: 'response' }>).response;
        expect(response.raw).toHaveLength(DEBUG_RAW_MAX);
        expect(response.truncated).toBe(true);
    });

    it('lets a few pages listen, and ends their streams when it stops', () => {
        const model = newModel();
        const ends = Array.from({ length: DEBUG_STREAMS }, () => vi.fn());
        for (const end of ends) expect(model.listen(() => {}, end)).not.toBeNull();
        expect(
            model.listen(
                () => {},
                () => {}
            )
        ).toBeNull();
        model.stop();
        for (const end of ends) expect(end).toHaveBeenCalledOnce();
        expect(model.count).toBe(0);
    });
});

describe('the helpers', () => {
    it('hides keys and tokens', () => {
        expect(debugHeaders({ 'x-api-key': 'k', Cookie: 'c', Accept: 'a' })).toEqual({ 'x-api-key': '(hidden)', Cookie: '(hidden)', Accept: 'a' });
    });

    it('shows a long data URL by its type and size, the rest as it is', () => {
        const image = `data:image/jpeg;base64,${'A'.repeat(4096)}`;
        const body = {
            messages: [
                {
                    role: 'user',
                    content: [
                        { type: 'text', text: 'What is it?' },
                        { type: 'image_url', image_url: { url: image } }
                    ]
                }
            ],
            short: 'data:text/plain,hi'
        };
        expect(shortenDataUrls(body)).toEqual({
            messages: [
                {
                    role: 'user',
                    content: [
                        { type: 'text', text: 'What is it?' },
                        { type: 'image_url', image_url: { url: '[image/jpeg, 3 KB]' } }
                    ]
                }
            ],
            short: 'data:text/plain,hi'
        });
    });

    it('passes a body on as it is, copying its text', async () => {
        const received: string[] = [];
        const exchange = { answered: () => {}, received: (text: string) => received.push(text), end: () => {} };
        const bytes = new TextEncoder().encode('héllo');
        async function* body() {
            yield bytes.slice(0, 2);
            yield bytes.slice(2);
        }
        const out: Uint8Array[] = [];
        for await (const chunk of debugCopy(body(), exchange)) out.push(chunk);
        expect(Buffer.concat(out).toString()).toBe('héllo');
        expect(received.join('')).toBe('héllo');
    });
});
