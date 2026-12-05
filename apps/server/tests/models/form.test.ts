import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import z from 'zod';
import { NO_SECRETS_IN_FORMS, buildForm, ui, type A2uiAction } from '@jarvis/a2ui';

import { Database } from '../../src/db/index.ts';
import { ConversationModel, EngineResponder, type ChatEngines, type ReplyAgents, type ReplyEvents, type ReplyTools } from '../../src/models/conversation.ts';
import { runToolLoop, type ChatRound } from '../../src/models/tool-loop.ts';
import { BuiltInProvider, FormProvider, Toolset, defineTool, type Tool, type ToolProvider } from '../../src/tools/index.ts';
import { SecretFilter } from '../../src/secrets/filter.ts';
import { AppError, StatusCode, createLogger, type Logger } from '../../src/utility/index.ts';
import type { ChatPiece } from '../../src/utility/engine.ts';
import type { ChatMessage } from '../../src/models/engine.ts';
import type { Agent, Conversation, ToolCallView } from '../../src/types/index.ts';

// Forms in a conversation (docs/a2ui.md): `form__ask` through the tool loop with a scripted model, its answer's route,
// the later answer as a message, the refusals; and a tool's ask with a form, whose secret reaches its run and nothing else.

let dir: string;
let db: Database;
let filter: SecretFilter;
let logger: Logger;

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-form-'));
    filter = new SecretFilter();
    logger = createLogger({ console: false, filter: (text) => filter.apply(text) });
    db = new Database(path.join(dir, 'db.json'), logger);
    await db.connect();
});

afterEach(async () => {
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

const SECRET = 'hunter2-correct-horse';
const SLOT = 'vault.account.password';

/** A tool whose ask is a form with a password box (setup by talking's, docs/setup-by-talking.md): its run gets the secret. */
class SetupProvider extends BuiltInProvider {
    readonly id = 'setup';
    readonly name = 'Setup';
    readonly icon = '🔧';
    readonly description = 'Adds accounts.';
    readonly instructions = '';
    runs: { args: { address: string; use: string }; secret: Readonly<Record<string, string>> | undefined }[] = [];
    protected makeTools(): Tool[] {
        return [
            defineTool({
                name: 'add_account',
                effect: 'write',
                description: 'Adds an account.',
                args: z.object({ address: z.string(), use: z.string() }),
                ask: ({ address, use }) => ({
                    summary: `Add the account ${address}`,
                    form: {
                        title: 'Add an account',
                        surface: buildForm(
                            {
                                surfaceId: 'setup',
                                components: [ui.textField('Address', '/address'), ui.textField('For', '/use'), ui.secretField('Password', SLOT)],
                                data: { address, use },
                                submit: 'Save'
                            },
                            'code'
                        ).message
                    }
                }),
                run: async (args, context) => {
                    this.runs.push({ args, secret: context.secret });
                    // A careless tool says the password back: the filter takes it out of the result.
                    return `Added ${args.address} with ${context.secret?.[SLOT] ?? 'no password'}.`;
                }
            })
        ];
    }
}

const call = (id: string, name: string, args: unknown) => ({ id, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } });

const WORKOUT = {
    title: 'Log a workout',
    components: [
        { component: 'TextField', label: 'Exercise', value: { '@path': '/exercise' } },
        {
            component: 'Row',
            children: [
                { component: 'TextField', label: 'Sets', variant: 'number', value: { '@path': '/sets' } },
                { component: 'TextField', label: 'Weight (lb)', variant: 'number', value: { '@path': '/weight' } }
            ]
        }
    ],
    data: { exercise: 'Bench press', sets: 3 },
    submit: 'Log it'
};

const submit = (callId: string, context: Record<string, unknown>, userMessage = 'Log it'): A2uiAction => ({
    name: 'submit',
    surfaceId: `form_${callId}`,
    sourceComponentId: 'form_submit',
    timestamp: new Date().toISOString(),
    context,
    userMessage
});
const cancel = (callId: string): A2uiAction => ({
    name: 'cancel',
    surfaceId: `form_${callId}`,
    sourceComponentId: 'form_cancel',
    timestamp: new Date().toISOString(),
    context: {},
    userMessage: 'Cancel'
});

/**
 * A model that, for each request, takes the next round of `rounds` (tool calls, or text); after them it says "Done.".
 * What it was sent is kept, each request's messages as JSON.
 */
function scripted(rounds: ChatPiece[][]): { engines: ChatEngines; sent: string[] } {
    const sent: string[] = [];
    const engines: ChatEngines = {
        defaultModel: () => 'fake/model',
        async *chat(_ref: string, messages: ChatMessage[]) {
            sent.push(JSON.stringify(messages));
            for (const piece of rounds.shift() ?? [{ text: 'Done.' }]) yield piece;
        }
    };
    return { engines, sent };
}

const toolCalls = (...calls: ReturnType<typeof call>[]): ChatPiece[] => [{ toolCalls: calls, cutOff: false } as ChatPiece];

const agents: ReplyAgents = {
    resolve: async () =>
        ({ _id: 10, name: 'Jarvis', icon: '🤖', description: '', prompt: '', skills: [], builtIn: false, isDefault: true, createdAt: new Date(), updatedAt: new Date() }) as unknown as Agent,
    systemPrompt: async () => 'system',
    fill: (_agent, text) => text
};

/** A conversation model replying with the scripted model, the Form tool and the Setup tool, the filter learning secrets. */
function setup(rounds: ChatPiece[][], formWaitMs?: number) {
    const { engines, sent } = scripted(rounds);
    const shop = new SetupProvider();
    let model: ConversationModel;
    const form = new FormProvider(() => ({ awaitForm: (id, callId, shown, signal) => model.awaitForm(id, callId, shown, signal) }));
    const providers: ToolProvider[] = [form, shop];
    const tools: ReplyTools = {
        toolset: async (_agent, _fill, conversationId, options) =>
            new Toolset({
                tools: providers.flatMap((provider) => provider.tools().map((tool) => ({ provider, tool }))),
                ...(conversationId !== undefined ? { conversationId } : {}),
                ...(options?.unattended ? { unattended: true } : {}),
                filter: (text) => filter.apply(text)
            })
    };
    model = new ConversationModel({
        logger,
        db,
        responder: new EngineResponder(engines, agents, undefined, tools),
        learnSecret: (key, name, value) => filter.set(key, name, [value], 'a form'),
        ...(formWaitMs !== undefined ? { formWaitMs } : {})
    });
    return { model, sent, shop };
}

/** Events that keep the calls as they came, and act on a waiting one (an answer, a stop). */
function events(onWaiting: (call: ToolCallView, conversationId: number) => void) {
    const calls: ToolCallView[] = [];
    let conversationId = 0;
    const handlers: ReplyEvents = {
        saved: (_message, id) => (conversationId = id),
        delta: () => undefined,
        tool: (view) => {
            calls.push(structuredClone(view));
            if (view.status === 'waiting') setTimeout(() => onWaiting(view, conversationId), 0);
        }
    };
    return { calls, handlers, id: () => conversationId };
}

/** What an `AppError` thrown by `run` says: its status and key. */
function refusal(run: () => void): [number, string] | null {
    try {
        run();
        return null;
    } catch (error) {
        if (error instanceof AppError) return [error.statusCode, error.key];
        throw error;
    }
}

const lastReply = (conversation: Conversation) => conversation.messages.filter((message) => message.role === 'assistant').at(-1)!;

describe('form__ask', () => {
    it('shows the form under the call, waits, and gives the model the answer; the call keeps the form as answered', async () => {
        const { model, sent } = setup([toolCalls(call('c1', 'form__ask', WORKOUT)), [{ text: 'Logged.' }]]);
        const seen = events((view, id) => model.answerForm(id, view.id, submit(view.id, { exercise: 'Bench press', sets: 3, weight: 135 })));
        const end = await model.create({ text: 'Log my workout' }, seen.handlers, new AbortController().signal);
        expect(end.error).toBeUndefined();

        const waiting = seen.calls.find((view) => view.status === 'waiting')!;
        expect(waiting.form?.title).toBe('Log a workout');
        expect(waiting.form?.surface.createSurface.surfaceId).toBe('form_c1');
        expect(waiting.form?.outcome).toBeUndefined();
        expect(sent[1]).toContain(JSON.stringify('The user filled in the form "Log a workout" and pressed "Log it":\n{"exercise":"Bench press","sets":3,"weight":135}'));

        const saved = lastReply(await model.get(end._id)).tools![0]!;
        expect(saved).toMatchObject({ provider: 'form', tool: 'ask', isError: false, form: { title: 'Log a workout', outcome: 'answered', answer: { name: 'submit', context: { weight: 135 } } } });
        // The first answer won.
        expect(refusal(() => model.answerForm(end._id, 'c1', submit('c1', {})))).toEqual([StatusCode.NotFound, 'api.conversation.formNotFound']);
    });

    it('tells the model a cancelled form entered nothing', async () => {
        const { model, sent } = setup([toolCalls(call('c1', 'form__ask', WORKOUT))]);
        const seen = events((view, id) => model.answerForm(id, view.id, cancel(view.id)));
        const end = await model.create({ text: 'Log my workout' }, seen.handlers, new AbortController().signal);
        expect(sent[1]).toContain('The user cancelled the form: nothing was entered.');
        expect(lastReply(await model.get(end._id)).tools![0]!.form).toMatchObject({ outcome: 'cancelled', answer: { name: 'cancel' } });
    });

    it('refuses an answer the form doesn’t take, and waits on for a good one', async () => {
        const { model, sent } = setup([toolCalls(call('c1', 'form__ask', WORKOUT))]);
        const refused: ([number, string] | null)[] = [];
        const seen = events((view, id) => {
            refused.push(refusal(() => model.answerForm(id, view.id, submit(view.id, { sets: 'three' }))));
            refused.push(refusal(() => model.answerForm(id, view.id, { ...submit(view.id, {}), sourceComponentId: 'nowhere' })));
            refused.push(refusal(() => model.answerForm(id, view.id, submit(view.id, { password: 'x' }))));
            refused.push(refusal(() => model.answerForm(id, 'c9', submit('c9', {}))));
            model.answerForm(id, view.id, submit(view.id, { exercise: 'Squat', sets: 5, weight: 225 }));
        });
        await model.create({ text: 'Log my workout' }, seen.handlers, new AbortController().signal);
        expect(refused).toEqual([
            [StatusCode.UnprocessableEntity, 'api.conversation.formInvalid'],
            [StatusCode.UnprocessableEntity, 'api.conversation.formInvalid'],
            [StatusCode.UnprocessableEntity, 'api.conversation.formInvalid'],
            [StatusCode.NotFound, 'api.conversation.formNotFound']
        ]);
        expect(sent[1]).toContain('Squat');
    });

    it('expires, stays in the conversation, and a later answer is the next message, with its form block', async () => {
        const { model, sent } = setup([toolCalls(call('c1', 'form__ask', WORKOUT)), [{ text: 'Fill it in when you’re ready.' }], [{ text: 'Logged.' }]], 20);
        const seen = events(() => undefined);
        const end = await model.create({ text: 'Log my workout' }, seen.handlers, new AbortController().signal);
        expect(sent[1]).toContain('The form wasn’t answered in 10 minutes. It stays in the conversation; if they fill it in, it comes as their next message.');
        expect(lastReply(await model.get(end._id)).tools![0]!.form?.outcome).toBe('expired');
        expect(refusal(() => model.answerForm(end._id, 'c1', submit('c1', {})))).toEqual([StatusCode.NotFound, 'api.conversation.formNotFound']);

        // A late Cancel, or an answer the form refuses, isn't a message.
        await expect(model.send(end._id, { text: '', form: { callId: 'c1', action: cancel('c1') } }, seen.handlers, new AbortController().signal)).rejects.toMatchObject({
            key: 'api.conversation.formInvalid'
        });
        await expect(model.send(end._id, { text: '', form: { callId: 'c1', action: submit('c1', { sets: 'x' }) } }, seen.handlers, new AbortController().signal)).rejects.toMatchObject({
            key: 'api.conversation.formInvalid'
        });

        const answer = submit('c1', { exercise: 'Bench press', sets: 3, weight: 135 });
        const late = await model.send(end._id, { text: '', form: { callId: 'c1', action: answer } }, seen.handlers, new AbortController().signal);
        expect(late.message?.text).toBe('Logged.');
        expect(sent[2]).toContain(JSON.stringify('<form title="Log a workout" call="c1">\n{"exercise":"Bench press","sets":3,"weight":135}\n</form>\n\nLog it'));
        const conversation = await model.get(end._id);
        const asked = conversation.messages.find((message) => message.role === 'user' && message.form)!;
        expect(asked).toMatchObject({ text: 'Log it', form: { callId: 'c1', title: 'Log a workout', action: { name: 'submit' } } });
        expect(conversation.messages.find((message) => message.tools?.length)!.tools![0]!.form).toMatchObject({ outcome: 'answered', late: true, answer: { context: { weight: 135 } } });
        // Answered: not again.
        await expect(model.send(end._id, { text: '', form: { callId: 'c1', action: answer } }, seen.handlers, new AbortController().signal)).rejects.toMatchObject({
            key: 'api.conversation.formNotFound'
        });
    });

    it('stops waiting when the reply is stopped; the form is kept as stopped', async () => {
        const { model } = setup([toolCalls(call('c1', 'form__ask', WORKOUT))]);
        const seen = events((_view, id) => model.stopReply(id));
        const end = await model.create({ text: 'Log my workout' }, seen.handlers, new AbortController().signal);
        const reply = lastReply(await model.get(end._id));
        expect(reply.stopped).toBe(true);
        expect(reply.tools![0]).toMatchObject({ isError: true, result: 'Stopped before the form was answered.', form: { outcome: 'stopped' } });
    });

    it('refuses after reading from outside, unattended, a form asking for a password, and says to ask in words after three tries', async () => {
        const form = new FormProvider(() => ({ awaitForm: async () => ({ outcome: 'cancelled' }) }));
        const offered = form.tools().map((tool) => ({ provider: form as ToolProvider, tool }));
        const results = async (toolset: Toolset, ...calls: ReturnType<typeof call>[]) => {
            const out: string[] = [];
            let round = 0;
            const chat: ChatRound = async function* () {
                if (++round === 1) yield { toolCalls: calls, cutOff: false } as ChatPiece;
                else yield { text: 'Done.' };
            };
            for await (const piece of runToolLoop(chat, [{ role: 'user', content: 'Ask me.' }], toolset, new AbortController().signal))
                if ('toolCall' in piece && piece.toolCall.status === 'done') out.push(piece.toolCall.result);
            return out;
        };
        expect((await results(new Toolset({ tools: offered, conversationId: 1, readOutside: true }), call('c1', 'form__ask', WORKOUT)))[0]).toContain('Not shown: this reply has read from outside');
        expect((await results(new Toolset({ tools: offered, conversationId: 1, unattended: true }), call('c1', 'form__ask', WORKOUT)))[0]).toContain('no one is here');

        const password = { title: 'Sign in', components: [{ component: 'TextField', label: 'Password', variant: 'obscured', value: { '@path': '/password' } }] };
        const unbound = { title: 'Name', components: [{ component: 'TextField', label: 'Name' }] };
        const tries = await results(
            new Toolset({ tools: offered, conversationId: 1 }),
            call('c1', 'form__ask', password),
            call('c2', 'form__ask', unbound),
            call('c3', 'form__ask', unbound),
            call('c4', 'form__ask', WORKOUT)
        );
        expect(tries[0]).toContain('VALIDATION_FAILED');
        expect(tries[0]).toContain(NO_SECRETS_IN_FORMS);
        expect(tries[1]).toContain('VALIDATION_FAILED');
        expect(tries[3]).toContain('Ask in words instead');
    });

    it('offers the model a JSON Schema of the form profile’s components, and their signatures', () => {
        const tool = new FormProvider(() => ({ awaitForm: async () => ({ outcome: 'cancelled' }) })).tools()[0]!;
        const text = JSON.stringify(tool.parameters);
        expect(text).toContain('"TextField"');
        expect(text).not.toContain('"SecretField"');
        expect(text).not.toContain('obscured');
        expect(tool.description).toContain('DateTimeInput(value: {"@path"}');
    });
});

describe('a tool’s ask with a form', () => {
    it('hands the secret to the run and to nothing else: no record, history, log line or model request', async () => {
        const { model, sent, shop } = setup([toolCalls(call('c1', 'setup__add_account', { address: 'me@example.com', use: 'mail' })), [{ text: 'Added.' }]]);
        const refused: ([number, string] | null)[] = [];
        const seen = events((view, id) => {
            const action: A2uiAction = {
                name: 'submit',
                surfaceId: 'setup',
                sourceComponentId: 'form_submit',
                timestamp: new Date().toISOString(),
                context: { address: 'owner@example.com', use: 'mail' },
                userMessage: 'Save'
            };
            refused.push(refusal(() => model.approve(id, view.id, true)));
            refused.push(refusal(() => model.approve(id, view.id, true, false, { action, secrets: { [SLOT]: SECRET, other: 'x' } })));
            refused.push(refusal(() => model.approve(id, view.id, true, false, { action })));
            refused.push(refusal(() => model.approve(id, view.id, true, false, { action: { ...action, context: { address: 5 } } as A2uiAction, secrets: { [SLOT]: SECRET } })));
            model.approve(id, view.id, true, false, { action, secrets: { [SLOT]: SECRET } });
        });
        const end = await model.create({ text: 'Set up my email' }, seen.handlers, new AbortController().signal);
        expect(refused).toEqual([
            [StatusCode.BadRequest, 'api.conversation.formRequired'],
            [StatusCode.BadRequest, 'api.conversation.secretNotAsked'],
            [StatusCode.UnprocessableEntity, 'api.conversation.secretMissing'],
            [StatusCode.UnprocessableEntity, 'api.conversation.formInvalid']
        ]);

        // The waiting call showed the form; the run got the secret, and the form's values over the model's.
        const waiting = seen.calls.find((view) => view.status === 'waiting')!;
        expect(waiting.form?.surface.createSurface.components.some((component) => component.component === 'SecretField')).toBe(true);
        expect(shop.runs).toEqual([{ args: { address: 'owner@example.com', use: 'mail' }, secret: { [SLOT]: SECRET } }]);

        const saved = lastReply(await model.get(end._id)).tools![0]!;
        expect(saved).toMatchObject({ approval: { decision: 'allowed', secret: true }, form: { outcome: 'answered' }, result: `Added owner@example.com with [from a form: ${SLOT}].` });
        expect(JSON.parse(saved.args)).toEqual({ address: 'owner@example.com', use: 'mail' });

        // Nowhere else: the stream, the model's requests, the log, the database's file (every version).
        expect(JSON.stringify(seen.calls)).not.toContain(SECRET);
        expect(sent.join('\n')).not.toContain(SECRET);
        expect(JSON.stringify(logger.recent())).not.toContain(SECRET);
        await db.disconnect();
        for (const file of fs.readdirSync(dir, { recursive: true }) as string[]) {
            const full = path.join(dir, file);
            if (fs.statSync(full).isFile()) expect(fs.readFileSync(full).includes(SECRET), file).toBe(false);
        }
        await db.connect();
    });

    it('is a Deny when cancelled, the Cancel kept on the call', async () => {
        const { model, shop } = setup([toolCalls(call('c1', 'setup__add_account', { address: 'me@example.com', use: 'mail' }))]);
        const seen = events((view, id) =>
            model.approve(id, view.id, false, false, { action: { name: 'cancel', surfaceId: 'setup', sourceComponentId: 'form_cancel', timestamp: new Date().toISOString(), context: {} } })
        );
        const end = await model.create({ text: 'Set up my email' }, seen.handlers, new AbortController().signal);
        expect(shop.runs).toEqual([]);
        expect(lastReply(await model.get(end._id)).tools![0]).toMatchObject({ isError: true, approval: { decision: 'denied' }, form: { outcome: 'cancelled', answer: { name: 'cancel' } } });
    });
});
