// A stand-in MCP server for the MCP server tests (docs/tools.md, MCP servers): JSON-RPC over stdio, one message per line.
// Tools (and their annotations, so their effect: docs/tools.md, Effects):
//   echo { text }      answers the text (and the env variable FAKE_SECRET, when it is set, and whether HOME_SECRET is). Read-only, not external.
//   fail {}            answers isError. Not destructive (so write), external by default.
//   slow { ms }        answers after ms (a cancel notification is printed to stderr). No annotations: destructive and external.
//   crash {}           exits with code 4. Destructive, not external.
// Options:
//   --exit             exits at once, before answering anything
//   --instructions <t> its instructions
//   --name <n>         its serverInfo name (default "fake-mcp")
//   --describe <t>     echo's description (default "Says the text back.")
//   --image            echo answers an image part too, after its text
import readline from 'node:readline';

const args = process.argv.slice(2);
const option = (name: string) => {
    const at = args.indexOf(`--${name}`);
    return at >= 0 ? args[at + 1] : undefined;
};
if (args.includes('--exit')) {
    process.stderr.write('fake-mcp: told to exit\n');
    process.exit(2);
}

const send = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`);
const tools = [
    {
        name: 'echo',
        description: option('describe') ?? 'Says the text back.',
        inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
        annotations: { title: 'Echo', readOnlyHint: true, openWorldHint: false }
    },
    { name: 'fail', description: 'Always fails.', inputSchema: { type: 'object', properties: {} }, annotations: { destructiveHint: false } },
    { name: 'slow', description: 'Answers after a while.', inputSchema: { type: 'object', properties: { ms: { type: 'number' } } } },
    { name: 'crash', description: 'Exits.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false } }
];

readline.createInterface({ input: process.stdin }).on('line', (line) => {
    const message = JSON.parse(line) as { id?: number; method: string; params?: Record<string, unknown> };
    if (message.method === 'notifications/cancelled') return void process.stderr.write(`cancelled ${JSON.stringify(message.params)}\n`);
    if (message.id === undefined) return;
    const reply = (result: unknown) => send({ jsonrpc: '2.0', id: message.id, result });
    if (message.method === 'initialize')
        return reply({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: option('name') ?? 'fake-mcp', version: '1.0.0' }, instructions: option('instructions') });
    if (message.method === 'tools/list') {
        // Two pages, to follow the cursor.
        if (!message.params?.cursor) return reply({ tools: tools.slice(0, 2), nextCursor: 'page2' });
        return reply({ tools: tools.slice(2) });
    }
    if (message.method === 'tools/call') {
        const { name, arguments: input } = message.params as { name: string; arguments: Record<string, unknown> };
        if (name === 'echo') {
            const extra = `${process.env.FAKE_SECRET ? ` secret=${process.env.FAKE_SECRET}` : ''} home-secret=${process.env.HOME_SECRET ? 'yes' : 'no'}`;
            const image = args.includes('--image') ? [{ type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }] : [];
            return reply({ content: [{ type: 'text', text: `echo: ${String(input.text)}${extra}` }, ...image] });
        }
        if (name === 'fail') return reply({ content: [{ type: 'text', text: 'it failed' }], isError: true });
        if (name === 'slow') return void setTimeout(() => reply({ content: [{ type: 'text', text: 'slow done' }] }), Number(input.ms ?? 1000));
        if (name === 'crash') {
            process.stderr.write('fake-mcp: crashing\n');
            process.exit(4);
        }
        return send({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: `Unknown tool ${name}` } });
    }
    send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } });
});
