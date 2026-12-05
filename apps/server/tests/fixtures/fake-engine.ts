// A stand-in AI engine for the engine tests (docs/engines.md): an HTTP server with `/health` and `/v1/models`, started
// by the engine model like a real one. Options:
//   --port <n>            where it listens (required)
//   --models <a,b>        the model ids it reports (default "fake-model"), with `status.value` from --loaded
//   --loaded <a>          which reported model is loaded (the rest are unloaded)
//   --health-delay <ms>   /health answers 503 until this long after the start
//   --ignore-term         SIGTERM is ignored (so a stop has to SIGKILL)
//   --child               starts a child process in its group and prints `child <pid>`
//   --exit-after <ms>     exits with code 3 after this long
// Chat (`POST /v1/chat/completions`, streamed; a model named "missing" gets a 404, and one named "oom" a 500 after llama.cpp's
// out-of-memory line in the log) and `GET /props` (`n_ctx`):
//   --reply <text>        what it replies, a word per chunk (default "Hello from the fake engine.")
//   --chat-delay <ms>     the wait before each chunk
//   --no-timings          the last chunk has `usage` but not llama.cpp's `timings`
//   --ctx <n>             the context size /props reports (default 8192)
//   --effort-levels <a,b> the effort levels /props says the chat template lists (default none: a model that only thinks or not)
//   --reply-system        replies with the system message it was sent ("(no system message)" without one)
//   --cut                 ends the stream after the words, with no finish and no [DONE], as a crashed model does
//   --reply-last          replies with the last message's content, as JSON (to see files and images as sent)
// Speech (`POST /v1/audio/speech`): a WAV of 16-bit PCM at 24 kHz, one sample per character of `input`, each the
// input's length. It prints `speech <voice>: <input>`.
//   --need-voice          refuses a request with no `voice`, as Qwen3-TTS Base does
//   --speech-delay <ms>   the wait before answering
// --tool-call <name> <json>: when it is offered tools, it calls this one first (saying "Let me check."); given the result,
// it replies "The tool said: <result>".
// `/echo…` (any method) answers with what it was sent: `{ method, url, headers, body }`.
// It prints `chat <model>: <n> messages` for each chat request, `tuning <json>` when it carries effort or temperature fields,
// and `chat cancelled` when one is cut off.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const option = (name: string, fallback?: string) => {
    const at = args.indexOf(`--${name}`);
    return at >= 0 ? args[at + 1] : fallback;
};
const flag = (name: string) => args.includes(`--${name}`);

const port = Number(option('port'));
// `--config <file>`: a JSON file `{ models: [{ alias }] }`, as a plugin's kind writes it (docs/engine-plugins.md): its models'
// aliases are the models served, in place of `--models`. The last `--config` wins, as Basalt's does. Another file (audio.cpp's,
// whose models have no alias) is left to `--models`.
const configFile = args.lastIndexOf('--config') >= 0 ? args[args.lastIndexOf('--config') + 1] : undefined;
const configModels = configFile ? (JSON.parse(readFileSync(configFile, 'utf8')) as { models?: { alias?: unknown }[] }).models : undefined;
const configured = configModels?.length && configModels.every((model) => typeof model.alias === 'string') ? configModels.map((model) => model.alias as string) : null;
const models = configured ?? (option('models', 'fake-model') ?? '').split(',').filter(Boolean);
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
const effortLevels = (option('effort-levels', '') ?? '').split(',').filter(Boolean);
/** The request fields effort and temperature set (docs/effort-and-sampling.md). */
const TUNING_KEYS = ['reasoning_effort', 'chat_template_kwargs', 'thinking_budget_tokens', 'reasoning_budget_message', 'temperature'];

/** Streams a chat reply as llama.cpp does: a word per chunk, then `usage` (and `timings`), then `[DONE]`. */
async function chat(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    let raw = '';
    for await (const chunk of request) raw += String(chunk);
    const body = JSON.parse(raw) as { model: string; messages: { role: string; content: unknown }[]; stream?: boolean; tools?: { function: { name: string } }[]; tool_choice?: string };
    console.log(`chat ${body.model}: ${body.messages.length} messages${body.tools ? `, ${body.tools.length} tools (${body.tool_choice})` : ''}`);
    const tuning = Object.fromEntries(Object.entries(body).filter(([key]) => TUNING_KEYS.includes(key)));
    if (Object.keys(tuning).length > 0) console.log(`tuning ${JSON.stringify(tuning)}`);
    if (body.model === 'oom') {
        console.log('ggml_backend_cuda_buffer_type_alloc_buffer: allocating 10745.20 MiB on device 2: cudaMalloc failed: out of memory');
        response.writeHead(500, { 'Content-Type': 'application/json' });
        return void response.end(JSON.stringify({ error: { code: 500, message: 'model name=oom failed to load', type: 'server_error' } }));
    }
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
    const event = (data: unknown) => response.write(`data: ${JSON.stringify(data)}\n\n`);
    // --tool-call <name> <json>: with tools offered, and no result yet, it calls the tool (the arguments in two pieces).
    const toolCall = option('tool-call');
    const toolArgs = args[args.indexOf('--tool-call') + 2] ?? '{}';
    const lastRole = body.messages.at(-1)?.role;
    if (toolCall && body.tools?.length && body.tool_choice !== 'none' && lastRole !== 'tool') {
        const half = Math.floor(toolArgs.length / 2);
        event({ choices: [{ index: 0, delta: { content: 'Let me check.' }, finish_reason: null }] });
        event({
            choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: toolCall, arguments: toolArgs.slice(0, half) } }] }, finish_reason: null }]
        });
        event({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: toolArgs.slice(half) } }] }, finish_reason: null }] });
        event({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
        event({ choices: [], usage: { prompt_tokens: 30, completion_tokens: 12, total_tokens: 42 } });
        return void response.end('data: [DONE]\n\n');
    }
    const text =
        lastRole === 'tool' && toolCall
            ? `The tool said: ${String(body.messages.at(-1)?.content)}`
            : flag('reply-system')
              ? String(body.messages.find((message) => message.role === 'system')?.content ?? '(no system message)')
              : flag('reply-last')
                ? JSON.stringify(body.messages.at(-1)?.content)
                : reply;
    const words = text.split(/(?<= )/);
    for (const word of words) {
        if (chatDelay) await new Promise((resolve) => setTimeout(resolve, chatDelay));
        if (cancelled) return;
        event({ choices: [{ index: 0, delta: { content: word }, finish_reason: null }], object: 'chat.completion.chunk' });
    }
    if (flag('cut')) return void response.end();
    event({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], object: 'chat.completion.chunk' });
    event({
        choices: [],
        object: 'chat.completion.chunk',
        usage: { prompt_tokens: 20, completion_tokens: words.length, total_tokens: 20 + words.length },
        ...(flag('no-timings') ? {} : { timings: { prompt_n: 20, cache_n: 0, predicted_n: words.length, predicted_per_second: 42.5 } })
    });
    response.end('data: [DONE]\n\n');
}

/** Answers a speech request with a WAV, as audio.cpp does. */
async function speech(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    let raw = '';
    for await (const chunk of request) raw += String(chunk);
    const body = JSON.parse(raw) as { input: string; voice?: string; reference_text?: string; voice_ref?: { data?: string }; speaker_ref_text?: string; speaker_ref_b64?: string };
    // A voice by name (audio.cpp's voice_dir), or sent inline: audio.cpp's voice_ref, llama.cpp's speaker_ref_b64.
    const inline = body.voice_ref?.data
        ? `ref(${Buffer.from(body.voice_ref.data, 'base64').length}):${body.reference_text}`
        : body.speaker_ref_b64
          ? `spk(${Buffer.from(body.speaker_ref_b64, 'base64').length}):${body.speaker_ref_text}`
          : null;
    const voice = body.voice ?? inline;
    console.log(`speech ${voice ?? '-'}: ${body.input}`);
    if (flag('need-voice') && !voice) {
        response.writeHead(500, { 'Content-Type': 'application/json' });
        return void response.end(JSON.stringify({ error: { message: 'Qwen3 base TTS requires voice clone reference audio', type: 'server_error' } }));
    }
    const delay = Number(option('speech-delay', '0'));
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    const data = Buffer.alloc(body.input.length * 2);
    for (let i = 0; i < body.input.length; i++) data.writeInt16LE(body.input.length, i * 2);
    const header = Buffer.alloc(44);
    header.write('RIFF', 0, 'ascii');
    header.writeUInt32LE(36 + data.length, 4);
    header.write('WAVEfmt ', 8, 'ascii');
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(24000, 24);
    header.writeUInt32LE(48000, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36, 'ascii');
    header.writeUInt32LE(data.length, 40);
    response.writeHead(200, { 'Content-Type': 'audio/wav' });
    response.end(Buffer.concat([header, data]));
}

http.createServer((request, response) => {
    const send = (status: number, body: unknown) => {
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(body));
    };
    if (request.method === 'POST' && request.url === '/v1/chat/completions') return void chat(request, response);
    if (request.method === 'POST' && request.url === '/v1/audio/speech') return void speech(request, response);
    // What it was sent, for the gateway's tests: the method, the path, the headers and the body.
    if (request.url?.startsWith('/echo')) {
        let raw = '';
        request.on('data', (chunk) => (raw += String(chunk)));
        request.on('end', () => send(200, { method: request.method, url: request.url, headers: request.headers, body: raw }));
        return;
    }
    if (request.url?.startsWith('/props'))
        return send(200, {
            default_generation_settings: { n_ctx: contextSize },
            chat_template_caps: { supports_reasoning_effort: effortLevels.length > 0, reasoning_effort_levels: effortLevels, reasoning_effort_rejected: [] }
        });
    if (request.url === '/health') return Date.now() - started < healthDelay ? send(503, { status: 'loading' }) : send(200, { status: 'ok' });
    if (request.url === '/v1/models') {
        return send(200, { object: 'list', data: models.map((id) => ({ id, object: 'model', ...(loaded ? { status: { value: id === loaded ? 'loaded' : 'unloaded' } } : {}) })) });
    }
    send(404, { error: { message: 'not found' } });
}).listen(port, '127.0.0.1', () => console.log(`fake engine listening on ${port}`));
