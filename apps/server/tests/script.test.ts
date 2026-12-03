import { afterEach, describe, expect, it } from 'vitest';

import { startTestServer, type TestServer } from './helpers.ts';
import { checkSandbox } from '../src/utility/script-sandbox.ts';
import type { ScriptListView, ScriptRun } from '../src/types/index.ts';

// Scripts through the API (docs/scripts.md, Routes): what the screen does. The rules are tested in
// tests/models/script.test.ts with a fake sandbox; the runs here use the real one, and skip where it can't start.

const sandbox = checkSandbox();
if (!sandbox.ok) console.warn(`Script route runs skipped: ${sandbox.error}`);

let t: TestServer | null = null;

afterEach(async () => {
    await t?.close();
    t = null;
});

async function signedIn(): Promise<{ t: TestServer; call: (method: string, path: string, body?: unknown) => Promise<{ status: number; json: Record<string, unknown> }> }> {
    t = await startTestServer();
    const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
    const jwt = ((await (await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } })).json()) as { jwt: string }).jwt;
    const headers = { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' };
    const url = t.url;
    return {
        t,
        call: async (method, path, body) => {
            const response = await fetch(`${url}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
            return { status: response.status, json: (await response.json()) as Record<string, unknown> };
        }
    };
}

const SUM = `/**
 * Adds the numbers given.
 * @arg a    A number.
 * @arg [b]  Another.
 */
const total = process.argv.slice(2).reduce((sum, n) => sum + Number(n), 0);
console.log(\`total \${total}\`);
`;

describe('script routes', () => {
    it('needs the access token', async () => {
        t = await startTestServer();
        expect((await fetch(`${t.url}/assistant/script`)).status).toBe(401);
    });

    it('lists the scripts, sandbox/ as the allowed folder, and whether the sandbox works', async () => {
        const { t, call } = await signedIn();
        await t.server.model.script.save('sum', { code: SUM });
        const { status, json } = await call('GET', '/assistant/script');
        expect(status).toBe(200);
        const list = json as unknown as ScriptListView;
        expect(list.scripts.map((script) => script.name)).toEqual(['sum']);
        expect(list.scripts[0]).toMatchObject({ path: 'scripts/sum.ts', description: 'Adds the numbers given.', missing: { programs: [], network: false } });
        expect(list.folders).toMatchObject([{ path: 'sandbox', access: 'write' }]);
        expect(list.sandbox.ok).toBe(sandbox.ok);
    });

    it('reads a script with its code and versions; restores one', async () => {
        const { t, call } = await signedIn();
        await t.server.model.script.save('sum', { code: SUM });
        await t.server.model.script.save('sum', { code: SUM.replace('`total ', '`sum ') });
        const detail = await call('GET', '/assistant/script/sum');
        expect(detail.status).toBe(200);
        expect(detail.json.code).toContain('sum ${total}');
        const versions = detail.json.versions as { id: string }[];
        expect(versions).toHaveLength(1);
        expect((await call('POST', '/assistant/script/sum/restore', { version: versions[0]!.id })).json).toEqual({ success: true });
        expect((await call('GET', '/assistant/script/sum')).json.code).toContain('total ${total}');
        expect((await call('POST', '/assistant/script/sum/restore', { version: '1' })).json).toMatchObject({ statusCode: 404, key: 'api.script.versionNotFound' });
    });

    it('answers the expected failures with their keys', async () => {
        const { call } = await signedIn();
        expect((await call('GET', '/assistant/script/nothing')).json).toMatchObject({ statusCode: 404, key: 'api.script.notFound' });
        expect((await call('GET', '/assistant/script/Bad%20Name')).json).toMatchObject({ statusCode: 404, key: 'api.script.notFound' });
        expect((await call('POST', '/assistant/script/nothing/run', {})).json).toMatchObject({ statusCode: 404, key: 'api.script.notFound' });
        expect((await call('GET', '/assistant/script/run/123')).json).toMatchObject({ statusCode: 404, key: 'api.script.runNotFound' });
        expect((await call('POST', '/assistant/script/run/123/stop')).json).toMatchObject({ statusCode: 404, key: 'api.script.runNotFound' });
        expect((await call('POST', '/assistant/script/run/123/undo')).json).toMatchObject({ statusCode: 404, key: 'api.script.runNotFound' });
        expect((await call('DELETE', '/assistant/script/rule/123')).json).toMatchObject({ statusCode: 404, key: 'api.script.ruleNotFound' });
        expect((await call('GET', '/assistant/script/rule')).json).toEqual({ rules: [] });
        expect((await call('GET', '/assistant/script/run')).json).toEqual({ runs: [] });
    });

    it.skipIf(!sandbox.ok)('runs a script from the screen, and lists the run with its output', async () => {
        const { t, call } = await signedIn();
        await t.server.model.script.save('sum', { code: SUM });
        const started = await call('POST', '/assistant/script/sum/run', { args: ['2', '3'] });
        expect(started.status, JSON.stringify(started.json)).toBe(200);
        const run = started.json.run as ScriptRun;
        expect(run).toMatchObject({ kind: 'script', script: 'sum', args: ['2', '3'], by: { kind: 'screen' }, approval: { how: 'screen' } });
        await t.server.model.script.wait(run._id, 20_000);
        const detail = await call('GET', `/assistant/script/run/${run._id}`);
        expect(detail.json.run).toMatchObject({ status: 'done', exitCode: 0, output: 'total 5\n' });
        expect(detail.json.output).toContain('total 5');
        const runs = (await call('GET', '/assistant/script/run?script=sum&kind=script')).json.runs as ScriptRun[];
        expect(runs.map((item) => item._id)).toEqual([run._id]);
        expect((await call('GET', '/assistant/script/run?kind=command')).json.runs).toEqual([]);
        expect((await call('POST', `/assistant/script/run/${run._id}/stop`)).json).toEqual({ success: true });
    });
});
