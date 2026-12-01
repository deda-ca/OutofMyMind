import { afterEach, describe, expect, it } from 'vitest';
import type { MonitorView } from '../src/types/index.ts';
import { startTestServer, type TestServer } from './helpers.ts';

// GET /system/monitor on a real server. The cards depend on the host, so only the shape is checked.

let t: TestServer;

afterEach(async () => {
    await t?.close();
});

async function token(): Promise<string> {
    t = await startTestServer();
    const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
    const refresh = await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } });
    return ((await refresh.json()) as { jwt: string }).jwt;
}

describe('GET /system/monitor', () => {
    it('needs the access token', async () => {
        await token();
        expect((await fetch(`${t.url}/system/monitor`)).status).toBe(401);
    });

    it('returns the machine and the graphics cards', async () => {
        const jwt = await token();
        const response = await fetch(`${t.url}/system/monitor`, { headers: { authorization: `Bearer ${jwt}` } });
        expect(response.status).toBe(200);
        const view = (await response.json()) as MonitorView;
        expect(view.system.cpu.perCore.length).toBe(view.system.cpu.coreCount);
        expect(view.system.ram.totalBytes).toBeGreaterThan(0);
        expect(view.system.disk.totalBytes).toBeGreaterThan(0);
        expect(Array.isArray(view.gpus)).toBe(true);
        for (const gpu of view.gpus) expect(gpu.id).toBe(`${gpu.vendor}:${gpu.index}`);
    });
});
