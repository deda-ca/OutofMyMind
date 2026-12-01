import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { McpClient, McpError } from '../../src/utility/mcp.ts';
import { natureFromHints } from '../../src/tools/mcp.ts';
import { createLogger } from '../../src/utility/index.ts';

// The small MCP client against the fake MCP server (tests/fixtures/fake-mcp.ts), run as a real process.

const FAKE = path.join(import.meta.dirname, '../fixtures/fake-mcp.ts');
const clients: McpClient[] = [];

function client(options: string[] = [], env: Record<string, string> = {}): McpClient {
    const made = new McpClient({ command: process.execPath, args: [FAKE, ...options], env: { PATH: process.env.PATH ?? '', ...env } }, createLogger({ console: false }));
    clients.push(made);
    return made;
}

afterEach(() => {
    for (const item of clients.splice(0)) item.close();
});

const signal = () => new AbortController().signal;

describe('McpClient', () => {
    it('starts a server, lists its tools across pages, and calls them', async () => {
        const mcp = client(['--instructions', 'Be nice.'], { FAKE_SECRET: 's3' });
        const info = await mcp.start();
        expect(info).toMatchObject({ name: 'fake-mcp', version: '1.0.0', instructions: 'Be nice.' });
        expect(info.tools.map((tool) => tool.name)).toEqual(['echo', 'fail', 'slow', 'crash']);
        expect(info.tools[0]!.inputSchema).toMatchObject({ type: 'object', required: ['text'] });
        // Only the hints, and only those given.
        expect(info.tools.map((tool) => tool.annotations)).toEqual([
            { readOnlyHint: true, openWorldHint: false },
            { destructiveHint: false },
            {},
            { readOnlyHint: false, destructiveHint: true, openWorldHint: false }
        ]);

        expect(await mcp.call('echo', { text: 'hi' }, signal(), 5000)).toEqual({ text: 'echo: hi secret=s3 home-secret=no', isError: false });
        expect(await mcp.call('fail', {}, signal(), 5000)).toEqual({ text: 'it failed', isError: true });
        await expect(mcp.call('nope', {}, signal(), 5000)).rejects.toThrow('Unknown tool nope');
    });

    it('gives up on a slow call, and on one that is cancelled', async () => {
        const mcp = client();
        await mcp.start();
        await expect(mcp.call('slow', { ms: 2000 }, signal(), 100)).rejects.toThrow(/longer than/);
        const abort = new AbortController();
        const call = mcp.call('slow', { ms: 2000 }, abort.signal, 5000);
        abort.abort();
        await expect(call).rejects.toThrow('Cancelled.');
        // Still usable afterwards.
        expect((await mcp.call('echo', { text: 'after' }, signal(), 5000)).text).toMatch(/^echo: after/);
    });

    it('says why a server stopped, and fails what was waiting', async () => {
        const mcp = client();
        const exits: string[] = [];
        mcp.onExit((reason) => exits.push(reason));
        await mcp.start();
        await expect(mcp.call('crash', {}, signal(), 5000)).rejects.toThrow(/exited \(code 4\).*crashing/);
        expect(exits).toHaveLength(1);
        await expect(mcp.call('echo', { text: 'x' }, signal(), 5000)).rejects.toBeInstanceOf(McpError);
    });

    it('fails to start a server that exits or cannot run', async () => {
        await expect(client(['--exit']).start()).rejects.toThrow(/exited \(code 2\).*told to exit/);
        const missing = new McpClient({ command: '/no/such/program', args: [], env: {} }, createLogger({ console: false }));
        clients.push(missing);
        await expect(missing.start()).rejects.toThrow(/could not be started/);
    });
});

describe('natureFromHints', () => {
    it("reads MCP's hints with MCP's defaults: saying nothing is destructive and external", () => {
        expect(natureFromHints({})).toEqual({ effect: 'destructive', external: true });
        expect(natureFromHints({ readOnlyHint: true })).toEqual({ effect: 'read', external: true });
        expect(natureFromHints({ readOnlyHint: true, destructiveHint: true, openWorldHint: false })).toEqual({ effect: 'read', external: false });
        expect(natureFromHints({ destructiveHint: false })).toEqual({ effect: 'write', external: true });
        expect(natureFromHints({ readOnlyHint: false, destructiveHint: true, openWorldHint: false })).toEqual({ effect: 'destructive', external: false });
    });
});
