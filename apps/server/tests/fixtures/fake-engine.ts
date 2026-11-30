// A stand-in AI engine for the engine tests (docs/engines.md): an HTTP server with `/health` and `/v1/models`, started
// by the engine model like a real one. Options:
//   --port <n>            where it listens (required)
//   --models <a,b>        the model ids it reports (default "fake-model"), with `status.value` from --loaded
//   --loaded <a>          which reported model is loaded (the rest are unloaded)
//   --health-delay <ms>   /health answers 503 until this long after the start
//   --ignore-term         SIGTERM is ignored (so a stop has to SIGKILL)
//   --child               starts a child process in its group and prints `child <pid>`
//   --exit-after <ms>     exits with code 3 after this long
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

http.createServer((request, response) => {
    const send = (status: number, body: unknown) => {
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(body));
    };
    if (request.url === '/health') return Date.now() - started < healthDelay ? send(503, { status: 'loading' }) : send(200, { status: 'ok' });
    if (request.url === '/v1/models') {
        return send(200, { object: 'list', data: models.map((id) => ({ id, object: 'model', ...(loaded ? { status: { value: id === loaded ? 'loaded' : 'unloaded' } } : {}) })) });
    }
    send(404, { error: { message: 'not found' } });
}).listen(port, '127.0.0.1', () => console.log(`fake engine listening on ${port}`));
