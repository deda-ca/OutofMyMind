import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Database } from '../../src/db/index.ts';
import { RecordModel } from '../../src/models/record.ts';
import { runToolLoop, type AskOwner, type ChatRound, type LoopPiece } from '../../src/models/tool-loop.ts';
import { RecordsProvider, Toolset } from '../../src/tools/index.ts';
import type { ToolCallView } from '../../src/types/index.ts';
import type { ChatPiece } from '../../src/utility/engine.ts';
import { createLogger } from '../../src/utility/index.ts';

// 🗂️ Records (docs/records.md, The tools), through the tool loop: the model's calls as it would make them, the answers it
// reads, the asks and the refusals after reading from outside.

beforeAll(() => vi.stubEnv('TZ', 'America/Toronto'));
afterAll(() => vi.unstubAllEnvs());

/** Saturday 5 December 2026, 17:04 in Toronto. */
const NOW = new Date('2026-12-05T22:04:00.000Z');
const logger = createLogger({ console: false });

let dir: string;
let db: Database;
let records: RecordModel;
let provider: RecordsProvider;

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-records-tools-'));
    db = new Database(path.join(dir, 'db.ledger'), logger);
    await db.connect();
    records = new RecordModel({ logger, db, now: () => NOW });
    provider = new RecordsProvider(() => records);
});

afterEach(async () => {
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

const call = (id: string, name: string, args: unknown) => ({ id, type: 'function' as const, function: { name: `records__${name}`, arguments: JSON.stringify(args) } });

/** The model makes `calls` in one round, then says "Done."; what it read back, and each call's last state. */
async function run(
    calls: ReturnType<typeof call>[],
    options: { askOwner?: AskOwner; readOutside?: boolean; unattended?: boolean } = {}
): Promise<{ sent: string[]; calls: ToolCallView[]; asked: string[] }> {
    const sent: string[] = [];
    const asked: string[] = [];
    let round = 0;
    const chat: ChatRound = async function* (messages) {
        round++;
        if (round === 1) yield { toolCalls: calls, cutOff: false } as ChatPiece;
        else {
            for (const message of messages) if (message.role === 'tool') sent.push(String(message.content));
            yield { text: 'Done.' };
        }
    };
    const askOwner: AskOwner | undefined = options.askOwner
        ? async (request, signal) => {
              asked.push(request.summary);
              return options.askOwner!(request, signal);
          }
        : undefined;
    const toolset = new Toolset({
        tools: provider.tools().map((tool) => ({ provider, tool })),
        ...(options.readOutside ? { readOutside: true } : {}),
        ...(options.unattended ? { unattended: true } : {})
    });
    const last = new Map<string, ToolCallView>();
    const pieces: AsyncIterable<LoopPiece> = runToolLoop(chat, [{ role: 'user', content: 'Go.' }], toolset, new AbortController().signal, undefined, askOwner);
    for await (const piece of pieces) if ('toolCall' in piece) last.set(piece.toolCall.id, structuredClone(piece.toolCall));
    return { sent, calls: [...last.values()], asked };
}

const allow: AskOwner = async () => 'allowed';

async function oilChanges(): Promise<void> {
    const { sent } = await run([
        call('c1', 'create_collection', {
            name: 'oilChange',
            description: 'An oil change of the car.',
            icon: '🛢️',
            fields: [
                { name: 'on', kind: 'date', required: true, default: 'today' },
                { name: 'km', kind: 'number', unit: 'km' },
                { name: 'cost', kind: 'number', unit: '$' },
                { name: 'place', kind: 'text' }
            ]
        })
    ]);
    expect(sent[0]).toBe('Made the collection user.oilChange: on: date, required, default today · km: number (km) · cost: number ($) · place: text.');
}

describe('the Records tools', () => {
    it('make a collection without asking, list it in records__add’s description, and add records with dates as said', async () => {
        await oilChanges();
        const add = provider.tools().find((tool) => tool.name === 'add')!;
        expect(await add.describe!()).toContain('Collections: user.oilChange (An oil change of the car).');
        const { sent, asked } = await run(
            [
                call('c1', 'add', { collection: 'oilChange', records: [{ on: 'yesterday', km: 84200, cost: 79, place: 'Jiffy' }] }),
                call('c2', 'add', { collection: 'user.oilChange', records: [{ km: '85,000', cost: 81.5 }] })
            ],
            { askOwner: allow }
        );
        expect(asked).toEqual([]);
        expect(sent[0]).toMatch(/^Added to user\.oilChange: \d+ · Fri 4 Dec · 84,200 km · \$79 · Jiffy\.$/);
        expect(sent[1]).toMatch(/^Added to user\.oilChange: \d+ · Sat 5 Dec · 85,000 km · \$81\.5\.$/);
    });

    it('add a meal at "yesterday 7pm", said back in the owner’s time zone', async () => {
        await run([
            call('c1', 'create_collection', {
                name: 'meal',
                description: 'What was eaten.',
                fields: [
                    { name: 'at', kind: 'datetime', required: true, default: 'now' },
                    { name: 'food', kind: 'text', required: true },
                    { name: 'calories', kind: 'number', unit: 'kcal' }
                ]
            })
        ]);
        const { sent } = await run([
            call('c1', 'add', {
                collection: 'meal',
                records: [
                    { food: 'Soup', at: 'yesterday 7pm', calories: 300 },
                    { food: 'Apple', calories: 95 }
                ]
            })
        ]);
        expect(sent[0]).toMatch(/^Added to user\.meal: \d+ · Fri 4 Dec 19:00 · Soup · 300 kcal; \d+ · 17:04 today · Apple · 95 kcal\.$/);
        const found = await run([call('c1', 'find', { collection: 'meal', where: { at: { on: 'today' } }, sum: 'calories' })]);
        expect(found.sent[0]).toBe('Sum of calories in user.meal where {"at":{"on":"today"}}: 95 kcal, over 1 meal.');
    });

    it('find rows as lines with what is left, and a sum over every match; refusals in words', async () => {
        await oilChanges();
        await records.add('oilChange', [
            { on: '2026-03-01', cost: 70, place: 'Jiffy' },
            { on: '2026-07-01', cost: 75, place: 'Costco' },
            { on: '2026-12-01', cost: 91, place: 'Jiffy' }
        ]);
        const { sent } = await run([
            call('c1', 'find', { collection: 'oilChange', limit: 2 }),
            call('c2', 'find', { collection: 'oilChange', where: { on: { after: 'startOfYear' } }, sum: 'cost' }),
            call('c3', 'find', { collection: 'oilChange', count: true, where: { place: { contains: 'jiffy' } } }),
            call('c4', 'find', { collection: 'oilChanges' }),
            call('c5', 'find', { collection: 'oilChange', where: { place: { gt: 3 } } })
        ]);
        expect(sent[0]!.split('\n')).toEqual([
            expect.stringMatching(/^2 of 3 oil changes in user\.oilChange, by on, newest/),
            expect.stringMatching(/· Tue 1 Dec · \$91 · Jiffy$/),
            expect.stringMatching(/· Wed 1 Jul · \$75 · Costco$/),
            '2 of 3; the next with skip 2.'
        ]);
        expect(sent[1]).toBe('Sum of cost in user.oilChange where {"on":{"after":"startOfYear"}}: $236, over 3 oil changes.');
        expect(sent[2]).toBe('2 oil changes in user.oilChange where {"place":{"contains":"jiffy"}}.');
        expect(sent[3]).toBe('Error: No collection user.oilChanges: did you mean user.oilChange?');
        expect(sent[4]).toMatch(/^Error: Not done: .*gt/);
    });

    it('rename a field only after Allow, saying it can’t be undone; words alone don’t ask', async () => {
        await oilChanges();
        await records.add('oilChange', [{ km: 1 }]);
        const denied = await run([call('c1', 'change_collection', { collection: 'oilChange', renameFields: [['km', 'odometer']] })], { askOwner: async () => 'denied' });
        expect(denied.asked).toEqual(['In user.oilChange: renamed km to odometer (1 record). This can’t be undone with undo.']);
        expect((await records.collection('oilChange')).fields.map((field) => field.name)).toContain('km');
        const allowed = await run([call('c1', 'change_collection', { collection: 'oilChange', renameFields: [['km', 'odometer']] })], { askOwner: allow });
        expect(allowed.sent[0]).toBe('Changed user.oilChange: renamed km to odometer (1 record).');
        const words = await run([call('c1', 'change_collection', { collection: 'oilChange', description: 'The car’s oil changes.' })], { askOwner: allow });
        expect(words.asked).toEqual([]);
        expect(words.sent[0]).toBe('Changed user.oilChange: its description.');
        const renamed = await run([call('c1', 'change_collection', { collection: 'oilChange', rename: 'car' })], { askOwner: allow });
        expect(renamed.asked).toEqual(['Rename the collection user.oilChange to user.car.']);
        expect(renamed.sent[0]).toBe('Renamed user.oilChange to user.car. Undo puts the old name back.');
    });

    it('delete one without asking, two after asking with what they are; a collection always asks', async () => {
        await oilChanges();
        const [a, b, c] = await records.add('oilChange', [{ place: 'A' }, { place: 'B' }, { place: 'C' }]);
        const one = await run([call('c1', 'delete', { collection: 'oilChange', ids: [a!._id] })], { askOwner: allow });
        expect(one.asked).toEqual([]);
        expect(one.sent[0]).toMatch(/^Deleted from user\.oilChange: \d+ · Sat 5 Dec · A\. Undo brings it back\.$/);
        const two = await run([call('c1', 'delete', { collection: 'oilChange', ids: [b!._id, c!._id] })], { askOwner: allow });
        expect(two.asked).toEqual([expect.stringMatching(/^Delete 2 oil changes from user\.oilChange: .*B; .*C$/)]);
        const gone = await run([call('c1', 'delete_collection', { collection: 'oilChange' })], { askOwner: allow });
        expect(gone.asked).toEqual(['Delete the collection user.oilChange and its 0 oil changes (undone with undo).']);
        expect(gone.sent[0]).toBe('Deleted the collection user.oilChange and its 0 oil changes. Undo brings them back.');
    });

    it('after reading from outside: an add or a change asks, showing what it writes; deletes and the collection tools refuse', async () => {
        await oilChanges();
        const [a] = await records.add('oilChange', [{ place: 'A' }]);
        const writes = await run(
            [
                call('c1', 'add', { collection: 'oilChange', records: [{ place: 'Receipt', cost: 80 }] }),
                call('c2', 'change', { collection: 'oilChange', changes: [{ id: a!._id, fields: { cost: null } }] })
            ],
            { askOwner: allow, readOutside: true }
        );
        expect(writes.asked).toEqual(['Add to oilChange: place Receipt · cost 80', `Change oilChange: ${a!._id}: cost (empty)`]);
        expect(writes.sent[0]).toMatch(/^Added to user\.oilChange/);
        const refused = await run(
            [
                call('c1', 'delete', { collection: 'oilChange', ids: [a!._id] }),
                call('c2', 'create_collection', { name: 'x', description: 'x', fields: [{ name: 'a', kind: 'text' }] }),
                call('c3', 'change_collection', { collection: 'oilChange', drop: ['place'] }),
                call('c4', 'delete_collection', { collection: 'oilChange' })
            ],
            { askOwner: allow, readOutside: true }
        );
        expect(refused.asked).toEqual([]);
        for (const text of refused.sent) expect(text).toMatch(/^Error: Not done: this reply has read from outside/);
        expect((await records.collection('oilChange')).count).toBe(2);
    });

    it('unattended: a call that would ask isn’t run; the rest run', async () => {
        await oilChanges();
        const [a, b] = await records.add('oilChange', [{ place: 'A' }, { place: 'B' }]);
        const { calls } = await run([call('c1', 'delete', { collection: 'oilChange', ids: [a!._id, b!._id] }), call('c2', 'add', { collection: 'oilChange', records: [{ place: 'C' }] })], {
            unattended: true
        });
        expect(calls.map((item) => [item.status, item.isError])).toEqual([
            ['done', true],
            ['done', false]
        ]);
        expect((await records.collection('oilChange')).count).toBe(3);
    });

    it('collections in words, with their fields and their last record', async () => {
        await oilChanges();
        await records.add('oilChange', [{ place: 'A', km: 84200 }]);
        const { sent } = await run([call('c1', 'collections', {})]);
        // When it was added is the ledger's clock, not the model's: only its shape is checked.
        expect(sent[0]).toMatch(
            /^user\.oilChange 🛢️ An oil change of the car\. 1 record, the last (at \d\d:\d\d today|on .+)\.\n  on: date, required, default today · km: number \(km\) · cost: number \(\$\) · place: text$/
        );
    });
});
