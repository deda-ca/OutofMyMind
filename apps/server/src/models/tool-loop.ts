import type { A2uiAction, SurfaceMessage } from '@jarvis/a2ui';
import type { ToolForm } from '@jarvis/plugin';
import { AppError } from '../utility/index.ts';
import type { ChatPiece, ChatStats, ChatToolCall } from '../utility/engine.ts';
import { ToolMarkupFilter } from '../utility/tool-markup.ts';
import { TOOL_ARGS_MAX, TOOL_CALLS_MAX, TOOL_ROUNDS_MAX, type ConversationMessage, type ToolApprovalDecision, type ToolCallView, type ToolFormOutcome } from '../types/index.ts';
import { splitToolName, toolName, type ToolRun, type Toolset } from '../tools/index.ts';
import type { ChatMessage, ChatOptions } from './engine.ts';

/** One request to the model: its messages and options, streamed back. */
export type ChatRound = (messages: ChatMessage[], options: ChatOptions) => AsyncIterable<ChatPiece>;

/** What the loop yields: text, the model's thinking, a tool call as it starts and ends, and the reply's stats (after each round, added up). */
export type LoopPiece = { text: string } | { thinking: string } | { toolCall: ToolCallView } | { stats: ChatStats };

/**
 * Asks the owner about a call that asks first (docs/tools.md, Asking before acting) and resolves with their answer.
 * Absent: there is no one to ask (a scheduled task), and such a call isn't done.
 */
export type AskOwner = (call: OwnerQuestion, signal: AbortSignal) => Promise<OwnerAnswer>;

/** What the owner is asked: the call, what it will do, the Always it offers, and the form it asks with (`ToolAskAnswer.form`). */
export interface OwnerQuestion {
    id: string;
    summary: string;
    always: string | null;
    form?: { title: string; surface: SurfaceMessage };
}

/** The owner's answer: a decision, or with a form, the decision and the form's answer (its data checked, and the secrets typed in it). */
export type OwnerDecision = 'allowed' | 'always' | 'denied' | 'expired';
export interface OwnerForm {
    action: A2uiAction;
    data?: Record<string, unknown>;
    secrets?: Record<string, string>;
}
export type OwnerAnswer = OwnerDecision | { decision: OwnerDecision; form?: OwnerForm };

/** What the model is told when a call that asked isn't done. */
const NOT_ALLOWED: Record<Exclude<ToolApprovalDecision, 'allowed'>, string> = {
    denied: 'Not done: the user said no. Don’t try it another way; ask them what they want instead.',
    expired: 'Not done: the user didn’t answer in time. Tell them what you were going to do, so they can ask again.',
    unattended: 'Not done: this needs the user’s OK first, and no one is here to give it (a scheduled task). Say what you would have done.',
    stopped: 'Stopped before it ran.'
};

/** Said when tool-call markup turned up in the text and the reply can't go on. */
export const LEAKED_NOTE = 'I couldn’t finish that in one go: ask me again and I’ll pick it up.';

/**
 * A reply with tools (docs/tools.md, The loop): asks the model; runs the tools it calls, in order, and gives it the
 * results; and asks again, until it answers in words or `TOOL_ROUNDS_MAX` rounds are used (the last can't call tools).
 * Text streams as it comes. Aborting `signal` ends it quietly after the piece or call under way.
 */
export async function* runToolLoop(chat: ChatRound, messages: ChatMessage[], toolset: Toolset, signal: AbortSignal, maxRounds = TOOL_ROUNDS_MAX, askOwner?: AskOwner): AsyncGenerator<LoopPiece> {
    const tools = toolset.chatTools();
    if (tools.length === 0) {
        for await (const piece of chat(messages, {})) if (!('toolCalls' in piece)) yield piece;
        return;
    }

    const transcript = [...messages];
    /** Everything said so far, across rounds. */
    let said = '';
    let callCount = 0;
    let stats: ChatStats = {};
    let outputTokens = 0;

    for (let round = 1; round <= maxRounds; round++) {
        const last = round === maxRounds;
        const filter = new ToolMarkupFilter();
        let roundText = '';
        /** What the model thought this round: given back with its calls, for models that think between them. */
        let roundThinking = '';
        let calls: ChatToolCall[] = [];
        let cutOff = false;
        /** The turn as an Anthropic engine sent it, to give back as it was (docs/engines.md, The Anthropic dialect). */
        let replay: Record<string, unknown>[] | undefined;
        /** Text of this round, joined to the last round's with a space when neither side has one. */
        const emit = (text: string): LoopPiece | null => {
            if (!text) return null;
            const joined = said !== '' && roundText === '' && !/\s$/.test(said) && !/^\s/.test(text) ? ` ${text}` : text;
            roundText += joined;
            said += joined;
            return { text: joined };
        };

        // The tools are sent on the last round too (with `none`), so the prompt is the same and the engine's cache holds.
        // An engine that refuses tools (llama.cpp without --jinja, some other servers) refuses the first request before it
        // says anything: then the reply is asked for again without them, rather than failing every reply.
        let rounds: AsyncIterable<ChatPiece> = chat(transcript, { tools, toolChoice: last ? 'none' : 'auto' });
        if (round === 1) rounds = withoutToolsOnRefusal(rounds, () => chat(messages, {}));
        for await (const piece of rounds) {
            if ('text' in piece) {
                const out = emit(filter.push(piece.text));
                if (out) yield out;
            } else if ('thinking' in piece) {
                roundThinking += piece.thinking;
                yield piece;
            } else if ('toolCalls' in piece) {
                calls = piece.toolCalls;
                cutOff = piece.cutOff;
                replay = piece.replay;
            } else {
                outputTokens += piece.stats.outputTokens ?? 0;
                stats = { ...stats, ...piece.stats, ...(outputTokens ? { outputTokens } : {}) };
                yield { stats };
            }
        }
        const rest = emit(filter.flush());
        if (rest) yield rest;
        if (signal.aborted) return;

        if (filter.leaked) {
            const note = emit(`${said.trim() ? ' ' : ''}${LEAKED_NOTE}`);
            if (note) yield note;
            return;
        }
        if (last || calls.length === 0) return;

        // A call whose arguments aren't JSON (usually cut off by the length limit) isn't run, and goes in the history as
        // `{}`: llama.cpp reads the history's arguments again and fails the whole request on a broken one.
        const broken = new Set(calls.filter((call) => !isJsonObjectText(call.function.arguments)).map((call) => call.id));
        transcript.push({
            role: 'assistant',
            content: roundText || null,
            ...(roundThinking ? { reasoning_content: roundThinking } : {}),
            ...(replay ? { replay } : {}),
            tool_calls: calls.map((call) => (broken.has(call.id) ? { ...call, function: { ...call.function, arguments: '{}' } } : call))
        });
        for (const call of calls) {
            if (callCount >= TOOL_CALLS_MAX) {
                transcript.push({ role: 'tool', tool_call_id: call.id, content: 'Error: too many tool calls in one reply; answer with what you have.' });
                continue;
            }
            callCount++;
            const name = call.function.name;
            const provider = toolset.providerOf(name);
            const base: ToolCallView = {
                id: call.id,
                round,
                at: said.length,
                provider: provider?.id ?? '',
                tool: provider ? splitToolName(name).tool : name,
                args: (broken.has(call.id) ? '{}' : call.function.arguments).slice(0, TOOL_ARGS_MAX),
                result: '',
                isError: false,
                durationMs: 0,
                status: 'running',
                providerName: (provider?.name ?? name).slice(0, 200),
                providerIcon: provider?.icon ?? ''
            };
            // A call that asks the owner first waits for their answer (shown as `waiting`), then runs or isn't done.
            const asked = signal.aborted || broken.has(call.id) ? null : await toolset.approval(name, call.function.arguments);
            let approval: ToolCallView['approval'];
            /** What was typed in the ask's form's `SecretField`s: for the tool's run only, never in a record. */
            let secret: Record<string, string> | undefined;
            let args = call.function.arguments;
            if (asked !== null) {
                const offer = asked.always ? { alwaysLabel: asked.always } : {};
                const form = asked.form ? { title: asked.form.title, surface: asked.form.surface } : undefined;
                yield { toolCall: { ...base, status: 'waiting', approval: { summary: asked.summary, ...offer }, ...(form ? { form } : {}) } };
                const question = { id: call.id, summary: asked.summary, always: asked.always, ...(form ? { form } : {}) };
                const raw: OwnerAnswer | 'unattended' = askOwner ? await Promise.race([askOwner(question, signal), whenAborted(signal)]) : 'unattended';
                const answer: { decision: OwnerDecision | 'unattended'; form?: OwnerForm } = typeof raw === 'string' ? { decision: raw } : raw;
                // Always is an allow: the tool saves its own rule.
                const decision: ToolApprovalDecision = signal.aborted ? 'stopped' : answer.decision === 'always' ? 'allowed' : answer.decision;
                const answered = answer.form;
                secret = decision === 'allowed' && answered?.secrets && Object.keys(answered.secrets).length ? answered.secrets : undefined;
                approval = {
                    summary: asked.summary,
                    ...offer,
                    decision,
                    ...(answer.decision === 'always' && !signal.aborted ? { always: true } : {}),
                    at: new Date(),
                    ...(secret ? { secret: true } : {})
                };
                if (form) {
                    const outcome: ToolFormOutcome =
                        decision === 'allowed' ? 'answered' : decision === 'denied' ? (answered ? 'cancelled' : 'stopped') : decision === 'expired' ? 'expired' : 'stopped';
                    base.form = { ...form, ...(answered ? { answer: answered.action } : {}), outcome };
                }
                // The form's values replace the model's arguments of the same name (checked again by the tool), so the record keeps what ran.
                if (decision === 'allowed' && answered?.data) {
                    args = JSON.stringify({ ...(parseObject(args) ?? {}), ...answered.data });
                    base.args = args.slice(0, TOOL_ARGS_MAX);
                }
            }
            if (approval) base.approval = approval;
            if (approval && approval.decision !== 'allowed') {
                const result = NOT_ALLOWED[approval.decision as Exclude<ToolApprovalDecision, 'allowed'>];
                yield { toolCall: { ...base, result, isError: true, status: 'done' } };
                transcript.push({ role: 'tool', tool_call_id: call.id, content: `Error: ${result}` });
                if (signal.aborted) return;
                continue;
            }
            yield { toolCall: base };
            const started = performance.now();
            /** The form the tool showed (`form__ask`), as it last said. */
            let shown: ToolForm | undefined;
            // Stopped since: not run.
            const outcome = signal.aborted
                ? { result: 'Stopped before it ran.', isError: true }
                : broken.has(call.id)
                  ? {
                        result: cutOff
                            ? `Not done: this call was cut off because it was too long for one reply, so nothing was changed. Split the work into smaller calls.`
                            : `The arguments were not valid JSON, so nothing was done: ${call.function.arguments.slice(0, 200)}. Send the call again with valid JSON.`,
                        isError: true
                    }
                  : yield* runShowingForms(
                        (onForm) =>
                            toolset.run(name, args, signal, approval?.decision === 'allowed' ? (approval.always ? 'always' : 'once') : false, call.id, { onForm, ...(secret ? { secret } : {}) }),
                        (form) => {
                            shown = form;
                            return { ...base, status: 'waiting', form: { title: form.title, surface: form.surface } };
                        }
                    );
            secret = undefined;
            const done: ToolCallView = { ...base, result: outcome.result, isError: outcome.isError, durationMs: Math.round(performance.now() - started), status: 'done' };
            if (shown) done.form = { title: shown.title, surface: shown.surface, ...(shown.answer ? { answer: shown.answer } : {}), outcome: shown.outcome ?? 'stopped' };
            yield { toolCall: done };
            transcript.push({ role: 'tool', tool_call_id: call.id, content: outcome.isError ? `Error: ${outcome.result}` : outcome.result });
            if (signal.aborted) return;
        }
    }
}

/**
 * A saved reply as the model is given it again (docs/tools.md, What is saved): for each round of tool calls, an
 * assistant message with the text since the last round and its calls, then a `tool` message per result; then the text
 * after the last round. A reply without tools is one assistant message.
 */
export function replyHistory(message: ConversationMessage): ChatMessage[] {
    const tools = message.tools ?? [];
    if (tools.length === 0) return message.text === '' ? [] : [{ role: 'assistant', content: message.text }];
    const rounds = new Map<number, typeof tools>();
    for (const call of tools) rounds.set(call.round, [...(rounds.get(call.round) ?? []), call]);
    const out: ChatMessage[] = [];
    let from = 0;
    for (const calls of [...rounds.entries()].sort(([a], [b]) => a - b).map(([, list]) => list)) {
        const at = Math.min(Math.max(calls[0]!.at, from), message.text.length);
        const text = message.text.slice(from, at).trim();
        from = at;
        out.push({
            role: 'assistant',
            content: text || null,
            tool_calls: calls.map((call) => ({ id: call.id, type: 'function', function: { name: call.provider ? toolName(call.provider, call.tool) : call.tool, arguments: call.args } }))
        });
        for (const call of calls) out.push({ role: 'tool', tool_call_id: call.id, content: call.isError ? `Error: ${call.result}` : call.result });
    }
    const end = message.text.slice(from).trim();
    if (end) out.push({ role: 'assistant', content: end });
    return out;
}

/**
 * The first round's pieces; if the engine refuses the request (`api.engine.replyFailed`) before any piece arrives, the
 * pieces of `fallback` instead (the same request without tools), with no tool calls in them.
 */
async function* withoutToolsOnRefusal(first: AsyncIterable<ChatPiece>, fallback: () => AsyncIterable<ChatPiece>): AsyncGenerator<ChatPiece> {
    let started = false;
    try {
        for await (const piece of first) {
            started = true;
            yield piece;
        }
    } catch (error) {
        if (started || !(error instanceof AppError) || error.key !== 'api.engine.replyFailed') throw error;
        for await (const piece of fallback()) if (!('toolCalls' in piece)) yield piece;
    }
}

/**
 * Runs a call whose tool may show a form while it runs (`ToolContext.form`): each form it shows that is still waiting is
 * yielded as the call `waiting` with it (`view`), as it comes; the run's outcome is returned. A tool's later word on the
 * form (how it ended) only updates what `view` was given.
 */
async function* runShowingForms(run: (onForm: (form: ToolForm) => void) => Promise<ToolRun>, view: (form: ToolForm) => ToolCallView): AsyncGenerator<LoopPiece, { result: string; isError: boolean }> {
    const waiting: ToolForm[] = [];
    let wake: (() => void) | null = null;
    let finished: ToolRun | undefined;
    const running = run((form) => {
        view(form);
        if (form.outcome === undefined) waiting.push(form);
        wake?.();
    }).then(
        (outcome) => (finished = outcome),
        (error: unknown) => (finished = { provider: null, tool: '', result: `The tool failed: ${(error as Error).message}`, isError: true })
    );
    while (finished === undefined) {
        const form = waiting.shift();
        if (form) {
            yield { toolCall: view(form) };
            continue;
        }
        await new Promise<void>((resolve) => {
            wake = resolve;
            if (finished !== undefined || waiting.length) resolve();
            else void running.then(() => resolve());
        });
        wake = null;
    }
    return { result: finished.result, isError: finished.isError };
}

/** A JSON object's text parsed, or null. */
function parseObject(text: string): Record<string, unknown> | null {
    try {
        const value: unknown = text.trim() ? JSON.parse(text) : {};
        return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
    } catch {
        return null;
    }
}

/** Resolves `denied` once `signal` is aborted (at once if it is): a stopped reply stops waiting, whoever was asked. */
function whenAborted(signal: AbortSignal): Promise<'denied'> {
    return new Promise((resolve) => {
        if (signal.aborted) resolve('denied');
        else signal.addEventListener('abort', () => resolve('denied'), { once: true });
    });
}

/** Whether a call's arguments are a JSON object (or nothing, read as `{}`). */
function isJsonObjectText(text: string): boolean {
    if (!text.trim()) return true;
    try {
        const value: unknown = JSON.parse(text);
        return typeof value === 'object' && value !== null && !Array.isArray(value);
    } catch {
        return false;
    }
}
