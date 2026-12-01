// A stand-in AI engine for the engine tests (docs/engines.md): an HTTP server with `/health` and `/v1/models`, started
// by the engine model like a real one. Options:
//   --port <n>            where it listens (required)
//   --models <a,b>        the model ids it reports (default "fake-model"), with `status.value` from --loaded
//   --loaded <a>          which reported model is loaded (the rest are unloaded)
//   --health-delay <ms>   /health answers 503 until this long after the start
//   --ignore-term         SIGTERM is ignored (so a stop has to SIGKILL)
//   --child               starts a child process in its group and prints `child <pid>`
//   --exit-after <ms>     exits with code 3 after this long
// Chat (`POST /v1/chat/completions`, streamed; a model named "missing" gets a 404) and `GET /props` (`n_ctx`):
//   --reply <text>        what it replies, a word per chunk (default "Hello from the fake engine.")
//   --chat-delay <ms>     the wait before each chunk
//   --no-timings          the last chunk has `usage` but not llama.cpp's `timings`
//   --ctx <n>             the context size /props reports (default 8192)
//   --reply-system        replies with the system message it was sent ("(no system message)" without one)
// It prints `chat <model>: <n> messages` for each chat request, and `chat cancelled` when one is cut off.
import http from 'node:http';
import { spawn } from 'node:child_process';

const args = process.argv.slice(2);
const option = (name: string, fallback?: string) => {
    const at = args.indexOf(`--${name}`);
    return at >= 0 ? args[at + 1] : fallback;
};
const flag = (name: string) => args.includes(`--${name}`);

const port = Number(option('port'));
const models = (option('models', 'fake-model') ?? '').split(',').filter(Boolean);
const loaded = option('loaded');
const healthDelay = Number(option('health-delay', '0'));
const started = Date.now();

if (flag('ignore-term')) process.on('SIGTERM', () => console.log('SIGTERM ignored'));
else
    process.on('SIGTERM', () => {
        console.log('SIGTERM: stopping');
        process.exit(0);
    });

if (flag('child')) {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    console.log(`child ${child.pid}`);
}

const exitAfter = option('exit-after');
if (exitAfter) setTimeout(() => process.exit(3), Number(exitAfter));

const reply = option('reply', 'Hello from the fake engine.')!;
const chatDelay = Number(option('chat-delay', '0'));
const contextSize = Number(option('ctx', '8192'));

/** Streams a chat reply as llama.cpp does: a word per chunk, then `usage` (and `timings`), then `[DONE]`. */
async function chat(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    let raw = '';
    for await (const chunk of request) raw += String(chunk);
    const body = JSON.parse(raw) as { model: string; messages: { role: string; content: string }[]; stream?: boolean };
    console.log(`chat ${body.model}: ${body.messages.length} messages`);
    if (body.model === 'missing') {
        response.writeHead(404, { 'Content-Type': 'application/json' });
        return void response.end(JSON.stringify({ error: { code: 404, message: 'model not found', type: 'not_found_error' } }));
    }
    let cancelled = false;
    response.on('close', () => {
        if (!response.writableFinished) {
            cancelled = true;
            console.log('chat cancelled');
        }
    });
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const text = flag('reply-system') ? (body.messages.find((message) => message.role === 'system')?.content ?? '(no system message)') : reply;
    const words = text.split(/(?<= )/);
    const event = (data: unknown) => response.write(`data: ${JSON.stringify(data)}\n\n`);
    for (const word of words) {
        if (chatDelay) await new Promise((resolve) => setTimeout(resolve, chatDelay));
        if (cancelled) return;
        event({ choices: [{ index: 0, delta: { content: word }, finish_reason: null }], object: 'chat.completion.chunk' });
    }
    event({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], object: 'chat.completion.chunk' });
    event({
        choices: [],
        object: 'chat.completion.chunk',
        usage: { prompt_tokens: 20, completion_tokens: words.length, total_tokens: 20 + words.length },
        ...(flag('no-timings') ? {} : { timings: { prompt_n: 20, cache_n: 0, predicted_n: words.length, predicted_per_second: 42.5 } })
    });
    response.end('data: [DONE]\n\n');
}

http.createServer((request, response) => {
    const send = (status: number, body: unknown) => {
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(body));
    };
    if (request.method === 'POST' && request.url === '/v1/chat/completions') return void chat(request, response);
    if (request.url?.startsWith('/props')) return send(200, { default_generation_settings: { n_ctx: contextSize } });
    if (request.url === '/health') return Date.now() - started < healthDelay ? send(503, { status: 'loading' }) : send(200, { status: 'ok' });
    if (request.url === '/v1/models') {
        return send(200, { object: 'list', data: models.map((id) => ({ id, object: 'model', ...(loaded ? { status: { value: id === loaded ? 'loaded' : 'unloaded' } } : {}) })) });
    }
    send(404, { error: { message: 'not found' } });
}).listen(port, '127.0.0.1', () => console.log(`fake engine listening on ${port}`));
