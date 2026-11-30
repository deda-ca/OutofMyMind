import { describe, expect, it } from 'vitest';
import { buildConfig } from '../src/config.ts';
import { createLogger } from '../src/utility/index.ts';
import { createModels } from '../src/models/index.ts';
import { Routes } from '../src/router.ts';
import { Server } from '../src/server.ts';
import { toAppError, StatusCode } from '../src/utility/index.ts';

const config = () => buildConfig({ env: 'test', tls: false, port: 6080, log: { console: false } }, { baseDir: '/tmp' });

describe('config', () => {
    it('applies defaults', () => {
        const c = buildConfig({}, { baseDir: '/tmp/jarvis' });
        expect(c.port).toBe(6080);
        expect(c.dataDir).toBe('/tmp/jarvis');
        expect(c.tlsPath).toBe('/tmp/jarvis/tls/server');
    });

    it('rejects invalid values', () => {
        expect(() => buildConfig({ port: 'abc' })).toThrow(/Invalid configuration/);
    });
});

describe('models', () => {
    it('reports system info', () => {
        const c = config();
        const model = createModels(c, createLogger({ console: false }), '1.2.3');
        expect(model.system.info()).toMatchObject({ name: 'jarvis', version: '1.2.3', env: 'test' });
    });
});

describe('server', () => {
    it('serves the health route', async () => {
        const c = config();
        const server = new Server({ config: c });
        expect(server.routes).toBeInstanceOf(Routes);
        server.httpServer = null;
        const http = (await import('node:http')).createServer(server.express);
        await new Promise<void>((resolve) => http.listen(0, resolve));
        const { port } = http.address() as { port: number };
        const res = await fetch(`http://localhost:${port}/api/v1/health`);
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ status: 'ok' });
        const info = (await (await fetch(`http://localhost:${port}/api/v1/system/info`)).json()) as { name: string };
        expect(info.name).toBe('jarvis');
        await new Promise((resolve) => http.close(resolve));
        await server.logger.$shutdown();
    });
});

describe('errors', () => {
    it('turns unknown errors into server errors', () => {
        expect(toAppError(new Error('x')).statusCode).toBe(StatusCode.ServerError);
    });
});
