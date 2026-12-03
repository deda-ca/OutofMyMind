import z from 'zod';
import { describe, expect, it } from 'vitest';

import { runToolLoop, type AskOwner, type ChatRound, type LoopPiece } from '../../src/models/tool-loop.ts';
import { BuiltInProvider, Toolset, defineTool, type Tool, type ToolProvider } from '../../src/tools/index.ts';
import type { ChatPiece } from '../../src/utility/engine.ts';
import type { ToolCallView } from '../../src/types/index.ts';

// Asking before acting (docs/tools.md): a call that asks the owner first waits for their answer, then runs or isn't done.

/** `buy` asks for every call over 10, saying what it buys; `note` never asks unless the owner set it to. */
class ShopProvider extends BuiltInProvider {
    readonly id = 'shop';
    readonly name = 'Shop';
    readonly icon = '🛒';
    readonly description = 'Buys.';
    readonly instructions = '';
    bought: number[] = [];
    noted = 0;
    protected makeTools(): Tool[] {
        return [
            defineTool({
                name: 'buy',
                effect: 'write',
                external: true,
                description: 'Buys.',
                args: z.object({ amount: z.number() }),
                ask: ({ amount }) => (amount > 10 ? `Buy for $${amount}` : null),
                run: async ({ amount }) => {
                    this.bought.push(amount);
                    return 'bought';
                }
            }),
            defineTool({
                name: 'note',
                effect: 'write',
                description: 'Notes.',
                args: z.object({}),
                run: async () => {
                    this.noted++;
                    return 'noted';
                }
            })
        ];
    }
}

function toolsetOf(provider: ToolProvider, ask: Record<string, 'always' | 'never'> = {}): Toolset {
    return new Toolset({ tools: provider.tools().map((tool) => ({ provider, tool, ...(ask[tool.name] ? { ask: ask[tool.name] } : {}) })) });
}

const call = (id: string, name: string, args: string) => ({ id, type: 'function' as const, function: { name, arguments: args } });

/** The model calls `calls`, then says "Done."; what it was given back is kept. */
function model(...calls: ReturnType<typeof call>[]): { chat: ChatRound; sent: string[] } {
    const sent: string[] = [];
    let round = 0;
    const chat: ChatRound = async function* (messages) {
        round++;
        if (round === 1) yield { toolCalls: calls, cutOff: false } as ChatPiece;
        else {
            for (const message of messages) if (message.role === 'tool') sent.push(String(message.content));
            yield { text: 'Done.' };
        }
    };
    return { chat, sent };
}

async function collect(pieces: AsyncIterable<LoopPiece>): Promise<ToolCallView[]> {
    const calls: ToolCallView[] = [];
    for await (const piece of pieces) if ('toolCall' in piece) calls.push(structuredClone(piece.toolCall));
    return calls;
}

const user = [{ role: 'user' as const, content: 'Buy it.' }];

describe('asking before acting', () => {
    it('waits for the owner, runs the call when allowed, and records the answer', async () => {
        const shop = new ShopProvider();
        const asked: { id: string; summary: string }[] = [];
        const askOwner: AskOwner = async (request) => {
            asked.push(request);
            return 'allowed';
        };
        const { chat } = model(call('c1', 'shop__buy', '{"amount":50}'));
        const calls = await collect(runToolLoop(chat, user, toolsetOf(shop), new AbortController().signal, undefined, askOwner));
        expect(asked).toEqual([{ id: 'c1', summary: 'Buy for $50' }]);
        expect(calls.map((item) => item.status)).toEqual(['waiting', 'running', 'done']);
        expect(calls[0]!.approval).toEqual({ summary: 'Buy for $50' });
        expect(calls[2]).toMatchObject({ result: 'bought', isError: false, approval: { summary: 'Buy for $50', decision: 'allowed' } });
        expect(shop.bought).toEqual([50]);
    });

    it('doesn’t run a call the owner denied, didn’t answer, or that no one could be asked about, and tells the model', async () => {
        const cases = [
            ['denied', 'denied', 'the user said no'],
            ['expired', 'expired', 'didn’t answer in time'],
            [null, 'unattended', 'no one is here']
        ] as const;
        for (const [answer, decision, words] of cases) {
            const shop = new ShopProvider();
            const { chat, sent } = model(call('c1', 'shop__buy', '{"amount":50}'));
            const askOwner: AskOwner | undefined = answer ? async () => answer : undefined;
            const calls = await collect(runToolLoop(chat, user, toolsetOf(shop), new AbortController().signal, undefined, askOwner));
            expect(shop.bought).toEqual([]);
            expect(calls.at(-1)).toMatchObject({ status: 'done', isError: true, approval: { decision } });
            expect(sent[0]).toContain(words);
        }
    });

    it('stops waiting when the reply is stopped, and records it as stopped', async () => {
        const shop = new ShopProvider();
        const controller = new AbortController();
        const askOwner: AskOwner = (_request, signal) => new Promise((resolve) => signal.addEventListener('abort', () => resolve('denied'), { once: true }));
        const { chat } = model(call('c1', 'shop__buy', '{"amount":50}'));
        const calls: ToolCallView[] = [];
        for await (const piece of runToolLoop(chat, user, toolsetOf(shop), controller.signal, undefined, askOwner)) {
            if (!('toolCall' in piece)) continue;
            calls.push(piece.toolCall);
            if (piece.toolCall.status === 'waiting') controller.abort();
        }
        expect(calls.at(-1)).toMatchObject({ status: 'done', approval: { decision: 'stopped' } });
        expect(shop.bought).toEqual([]);
    });

    it('asks only for the calls that ask: by the tool’s own rule, or as the owner set the tool', async () => {
        const shop = new ShopProvider();
        expect(await toolsetOf(shop).approval('shop__buy', '{"amount":5}')).toBeNull();
        expect(await toolsetOf(shop).approval('shop__buy', '{"amount":50}')).toBe('Buy for $50');
        expect(await toolsetOf(shop).approval('shop__note', '{}')).toBeNull();
        // Set to always: every call asks, with the call itself as the summary when the tool gives none.
        expect(await toolsetOf(shop, { note: 'always' }).approval('shop__note', '{}')).toBe('Shop: note {}');
        expect(await toolsetOf(shop, { buy: 'always' }).approval('shop__buy', '{"amount":5}')).toBe('Shop: buy {"amount":5}');
        // Set to never: none does.
        expect(await toolsetOf(shop, { buy: 'never' }).approval('shop__buy', '{"amount":50}')).toBeNull();
        // Refused arguments and unknown tools don't ask: they fail as they would.
        expect(await toolsetOf(shop).approval('shop__buy', '{"amount":"lots"}')).toBeNull();
        expect(await toolsetOf(shop).approval('shop__nope', '{}')).toBeNull();
    });

    it('asks for a tool that always asks even when the owner set it to never, and when its own rule says not to', async () => {
        const send = defineTool({
            name: 'send',
            effect: 'write',
            external: true,
            description: 'Sends.',
            args: z.object({ to: z.string() }),
            alwaysAsks: true,
            ask: ({ to }) => (to ? `Send to ${to}` : null),
            run: async () => 'sent'
        });
        const provider = { ...new ShopProvider(), id: 'mail', name: 'Mail', tools: () => [send] } as unknown as ToolProvider;
        expect(send.alwaysAsks).toBe(true);
        expect(await toolsetOf(provider, { send: 'never' }).approval('mail__send', '{"to":"maria"}')).toBe('Send to maria');
        expect(await toolsetOf(provider).approval('mail__send', '{"to":""}')).toBe('Mail: send {"to":""}');
    });

    it('refuses a call that asks when it is run without the owner’s OK', async () => {
        const shop = new ShopProvider();
        const toolset = toolsetOf(shop);
        expect(await toolset.run('shop__buy', '{"amount":50}', new AbortController().signal)).toMatchObject({ isError: true, result: expect.stringContaining('needs the owner’s OK') });
        expect(shop.bought).toEqual([]);
        expect(await toolset.run('shop__buy', '{"amount":50}', new AbortController().signal, true)).toMatchObject({ isError: false });
        expect(await toolset.run('shop__buy', '{"amount":5}', new AbortController().signal)).toMatchObject({ isError: false });
        expect(shop.bought).toEqual([50, 5]);
    });
});
