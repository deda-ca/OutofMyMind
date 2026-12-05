import { reactive } from 'vue';
import { CANCEL_EVENT, type A2uiAction } from '@jarvis/a2ui';
import type {
    Agent,
    ApiClient,
    Attachment,
    Conversation,
    ConversationMessage,
    ConversationSummary,
    Effort,
    EngineListView,
    EngineModelInfo,
    EngineStatus,
    Id,
    ModelTask,
    ReplyAudio,
    ReplyEnd,
    ReplyHandlers,
    ScreenContext,
    HeardLine,
    LiveReply,
    MessageSpeaker,
    MessageVoice,
    ToolCallRecord,
    ToolCallView
} from '@jarvis/api';
import { errorMessage } from '../../../api/errors.ts';
import { sortSummaries } from './conversation-format.ts';

// The Conversations screen's state and actions (docs/conversations.md): the list, the open conversation, its model, and
// sending, with the reply streamed in. No Vue components here, so it can be tested with a fake API.

/** The calls this screen makes: `api.conversation` (the last conversation opened is `conversations.ts`'s). */
export type ConversationApi = Omit<ApiClient['conversation'], 'last' | 'setLast'>;

/** The engine call the model picker makes: `api.engine.list`. */
export type ModelApi = Pick<ApiClient['engine'], 'list'>;

/** The agent call the agent picker makes: `api.agent.list`. */
export type AgentApi = Pick<ApiClient['agent'], 'list'>;

/** The speeds the pickers offer: 1 is as the model speaks. */
export const SPEEDS = [0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.75, 2];

/** The speeds to offer: `SPEEDS`, with `current` among them when it is another (set elsewhere). */
export function speedChoices(current: number): number[] {
    return SPEEDS.includes(current) ? SPEEDS : [...SPEEDS, current].sort((a, b) => a - b);
}

/** The speed of `SPEEDS` one step slower (`delta` -1) or faster (1) than `current`; `current` itself at either end. */
export function nextSpeed(current: number, delta: -1 | 1): number {
    const next = delta > 0 ? SPEEDS.find((speed) => speed > current) : SPEEDS.findLast((speed) => speed < current);
    return next ?? current;
}

/** "1.2×". */
export function speedLabel(speed: number): string {
    return `${speed}×`;
}

/** What says whether replies can be spoken: the app's voice settings (`speech.ts`). */
export interface Speaker {
    /** The model that speaks; null: none, so nothing is spoken. */
    speaker(): string | null;
}

/** A message, to the app's reader (`speech.ts`): by its id, or `live`, the reply being written. */
export function messageKey(id: Id | 'live'): string {
    return `message:${id}`;
}

/** A message on screen: saved, or `pending` (sent, not yet confirmed by the server). */
export interface ShownMessage extends ConversationMessage {
    pending?: boolean;
}

/** The open conversation, without its messages (those are `messages`, with any pending ones). */
export type OpenConversation = Omit<Conversation, 'messages'>;

/** A chat model in the picker. */
export interface ModelChoice {
    ref: string;
    name: string;
    state: EngineModelInfo['state'];
    /** Its default effort (docs/effort-and-sampling.md); null for none. */
    effort: Effort | null;
}

/** Where the effort or temperature of the next reply comes from (docs/effort-and-sampling.md); null: nowhere, so nothing is sent. */
export type TuningSource = 'conversation' | 'agent' | 'model' | null;

/** A setting of the next reply, and where it comes from. */
export interface Tuning<T> {
    value: T | null;
    from: TuningSource;
}

/** An engine's chat models, for one group of the picker. */
export interface ModelGroup {
    engine: string;
    name: string;
    status: EngineStatus;
    /** A cloud engine's provider (docs/engines.md, Cloud engines): its models are marked ☁️. Absent for a local engine. */
    cloud?: string;
    models: ModelChoice[];
}

/**
 * The models of every engine that do `task` (chat, speaking: `tts`, or listening: `stt`, the models that can be dictated
 * to), by engine, for a picker. Engines that list none are left out, and so are the engines turned off (docs/engines.md,
 * Turning an engine off): their models can't be chosen.
 */
export function modelGroups(view: EngineListView, task: ModelTask = 'chat'): ModelGroup[] {
    const does = (model: EngineListView['engines'][number]['models'][number]) => (task === 'stt' ? model.listens : model.task === task);
    return view.engines
        .filter((engine) => engine.enabled !== false)
        .map((engine) => ({
            engine: engine.id,
            name: engine.name,
            status: engine.status,
            ...(engine.cloud ? { cloud: engine.cloud } : {}),
            models: engine.models.filter((model) => does(model) && model.enabled !== false).map((model) => ({ ref: model.ref, name: model.name, state: model.state, effort: model.effort ?? null }))
        }))
        .filter((group) => group.models.length > 0);
}

/** The ids of the engines turned off: a choice of one of their models is kept, and marked as such (`engineOff`). */
export function disabledEngines(view: Pick<EngineListView, 'engines'>): string[] {
    return view.engines.filter((engine) => engine.enabled === false).map((engine) => engine.id);
}

/** Whether a model reference (`<engine>/<model>`) is on an engine that is turned off. */
export function engineOff(ref: string | null | undefined, disabled: readonly string[]): boolean {
    if (!ref) return false;
    const at = ref.indexOf('/');
    return disabled.includes(at < 0 ? ref : ref.slice(0, at));
}

export interface SendResult {
    /** The message was saved (the reply may still have failed: see `replyError`). */
    sent: boolean;
    /** A conversation this message started, still on screen. */
    createdId?: Id;
}

export interface SendOptions {
    /** A new conversation was saved with this message: called as soon as its id is known, so the page can show it in the URL. */
    onCreated?(id: Id): void;
    /** The files sent with it, already kept on the server (docs/attachments.md). */
    attachments?: Attachment[];
    /** The dictations it was spoken in (docs/dictation.md), by id: it is marked as spoken. */
    dictations?: Id[];
    /** The screen it was sent from (the bubble, docs/bubble.md). */
    screen?: ScreenContext;
    /** Hands-free (docs/hands-free.md): who said it when not the owner (a person let in), and what others said nearby. */
    speaker?: MessageSpeaker;
    voice?: MessageVoice;
    heard?: HeardLine[];
    /**
     * Each of the reply's tool calls as it starts and ends, with the conversation it is in, even once another conversation
     * is open: the bubble opens the places `screen__open` opened (docs/bubble.md, Step 3) and runs the page's actions (Step 5).
     */
    onTool?(call: ToolCallView, conversationId: Id): void;
    /** A form answered after its call expired (docs/a2ui.md): the call and its title, and the answer. The text may be empty. */
    form?: { callId: string; title: string; action: A2uiAction };
}

/** What the page does with a reply: play its spoken sentences, and follow it once it is saved (it is read aloud by its id). */
export interface ConversationHooks {
    audio?(audio: ReplyAudio): void;
    /** A reply written here was saved: it is now in the messages, as `message`. */
    replied?(message: ConversationMessage): void;
}

export type ConversationStore = ReturnType<typeof createConversationStore>;

/**
 * The screen's state and actions. The page makes one for the app (in its plugin), so a reply goes on being written and
 * said while another page is open, and coming back finds it; a test makes its own.
 */
export function createConversationStore(api: ConversationApi, engines?: ModelApi, agentApi?: AgentApi, hooks: ConversationHooks = {}, voice?: Speaker) {
    const state = reactive({
        /** The list, pinned first. */
        list: [] as ConversationSummary[],
        listError: '',
        /** The open conversation; null: a new one, not saved until its first message. */
        conversation: null as OpenConversation | null,
        messages: [] as ShownMessage[],
        loading: false,
        /** A message (or a retry) is on its way, and its reply is being written. */
        sending: false,
        /** The reply so far, while it is written. */
        streaming: '',
        /** What the model has thought so far, while the reply is written (docs/conversations.md, Thinking). */
        streamingThinking: '',
        /** The model is thinking now: thinking came last, not text or a tool call. */
        thinkingNow: false,
        /** The tools the reply being written has called so far, each as it started or ended (docs/skills.md). */
        streamingTools: [] as ToolCallView[],
        /** Stop was pressed: waiting for the reply to end. */
        stopping: false,
        /** The calls waiting for the owner that were answered here, by id: their buttons are off until the stream moves on. */
        answered: [] as string[],
        /** The stopped reply a retry or Go on is replacing: hidden while the new one is written; null: none. */
        replacing: null as Id | null,
        /** Opening or sending failed: shown above the message box. */
        error: '',
        /** The last reply failed (or none came): why, shown under it. Empty: no reason known. */
        replyError: '',
        /** The chat models, by engine; and the one a conversation uses when it names none. */
        models: [] as ModelGroup[],
        /** The engines turned off: a model of theirs chosen here is marked, not offered. */
        disabledEngines: [] as string[],
        defaultModel: null as string | null,
        modelsError: '',
        /** The model picked for a new conversation; null: the agent's, else the default. */
        newModel: null as string | null,
        /** The agents, the built-in one first. */
        agents: [] as Agent[],
        /** The agent picked for a new conversation; null: the default agent. */
        newAgent: null as Id | null,
        /** The effort and temperature picked for a new conversation; null: the agent's, else the model's. */
        newEffort: null as Effort | null,
        newTemperature: null as number | null,
        /** Replies are spoken (the speaker button), when there is a voice model. */
        speak: true,
        /** Speaking the last reply failed: why. */
        speechError: '',
        /** The reply being said again (its play button), while its audio streams in; null: none. */
        replaying: null as Id | null
    });

    /** Bumped each time another conversation is opened, so an answer for the one before is ignored. */
    let openToken = 0;
    /** Ids for pending messages: negative, so they never meet a real one. */
    let pendingId = -1;
    /** Bumped by each send or retry, and by opening another conversation: only the latest reply settles the screen. */
    let replyToken = 0;
    /** Stops the reply being said again. */
    let replayController: AbortController | null = null;
    /** The reply on screen is one written for a device (`follow`), not sent from here. */
    let following = false;

    function setConversation(conversation: Conversation | null): void {
        if (conversation) {
            const { messages, ...rest } = conversation;
            state.conversation = rest;
            state.messages = [...messages];
        } else {
            state.conversation = null;
            state.messages = [];
        }
    }

    async function loadList(): Promise<void> {
        try {
            state.list = sortSummaries(await api.list());
            state.listError = '';
        } catch (error) {
            state.listError = errorMessage(error);
        }
    }

    /** The chat models of every engine, for the picker. Engines that list none are left out. */
    async function loadModels(): Promise<void> {
        if (!engines) return;
        try {
            const view = await engines.list();
            state.defaultModel = view.defaultModel;
            state.models = modelGroups(view);
            state.disabledEngines = disabledEngines(view);
            state.modelsError = '';
        } catch (error) {
            state.modelsError = errorMessage(error);
        }
    }

    /**
     * Says a reply again (its play button): its audio goes to the page as it arrives. Another one being said stops first.
     * Resolves when all of it has arrived (the page may still be playing it), or when stopped.
     */
    async function replay(messageId: Id): Promise<void> {
        const conversation = state.conversation;
        if (!conversation) return;
        replayController?.abort();
        const controller = new AbortController();
        replayController = controller;
        const token = openToken;
        state.replaying = messageId;
        state.speechError = '';
        try {
            const end = await api.speak(
                conversation._id,
                messageId,
                {
                    audio: (audio) => {
                        if (token === openToken && !controller.signal.aborted) hooks.audio?.(audio);
                    }
                },
                controller.signal
            );
            if (end.error && token === openToken) state.speechError = errorMessage(end.error);
        } catch (error) {
            if (token === openToken && !controller.signal.aborted) state.speechError = errorMessage(error);
        } finally {
            if (replayController === controller) {
                replayController = null;
                state.replaying = null;
            }
        }
    }

    /** Stops the reply being said again from arriving (the page stops what is already playing). */
    function stopReplay(): void {
        replayController?.abort();
        replayController = null;
        state.replaying = null;
    }

    /** The agents, for the picker. */
    async function loadAgents(): Promise<void> {
        if (!agentApi) return;
        try {
            state.agents = (await agentApi.list()).agents;
        } catch (error) {
            state.modelsError = errorMessage(error);
        }
    }

    /** The agent the next reply comes from: the conversation's (or the one picked for a new one), else the default. */
    function currentAgent(): Agent | null {
        const id = state.conversation ? state.conversation.agent : state.newAgent;
        return state.agents.find((agent) => agent._id === id) ?? state.agents.find((agent) => agent.isDefault) ?? null;
    }

    /** The model the next reply comes from: the conversation's (or the one picked for a new one), else the agent's, else the default. */
    function currentModel(): string | null {
        const own = state.conversation ? state.conversation.model : state.newModel;
        return own ?? currentAgent()?.model ?? state.defaultModel;
    }

    /** The effort of the next reply: the conversation's (or the one picked for a new one), else the agent's, else the model's default. */
    function currentEffort(): Tuning<Effort> {
        const own = state.conversation ? state.conversation.effort : state.newEffort;
        if (own) return { value: own, from: 'conversation' };
        const agent = currentAgent()?.effort;
        if (agent) return { value: agent, from: 'agent' };
        const ref = currentModel();
        const model = state.models.flatMap((group) => group.models).find((choice) => choice.ref === ref)?.effort;
        return model ? { value: model, from: 'model' } : { value: null, from: null };
    }

    /** The temperature of the next reply: the conversation's, else the agent's; null: the model's own. */
    function currentTemperature(): Tuning<number> {
        const own = state.conversation ? state.conversation.temperature : state.newTemperature;
        if (own !== undefined && own !== null) return { value: own, from: 'conversation' };
        const agent = currentAgent()?.temperature;
        return agent !== undefined ? { value: agent, from: 'agent' } : { value: null, from: null };
    }

    /** Picks the agent: saved on the open conversation, or kept for a new one. It clears a model, effort and temperature picked before, so the agent's apply. */
    async function chooseAgent(id: Id): Promise<void> {
        const conversation = state.conversation;
        if (!conversation) {
            state.newAgent = id;
            state.newModel = null;
            state.newEffort = null;
            state.newTemperature = null;
            return;
        }
        const before = { agent: conversation.agent, model: conversation.model, effort: conversation.effort, temperature: conversation.temperature };
        conversation.agent = id;
        delete conversation.model;
        delete conversation.effort;
        delete conversation.temperature;
        try {
            await api.update(conversation._id, { agent: id });
            state.error = '';
        } catch (error) {
            if (state.conversation === conversation) Object.assign(conversation, before);
            state.error = errorMessage(error);
        }
    }

    /** Picks the model: saved on the open conversation, or kept for a new one until its first message. */
    async function chooseModel(ref: string): Promise<void> {
        const conversation = state.conversation;
        if (!conversation) {
            state.newModel = ref;
            return;
        }
        const before = conversation.model;
        conversation.model = ref;
        try {
            await api.update(conversation._id, { model: ref });
            state.error = '';
        } catch (error) {
            if (state.conversation === conversation) conversation.model = before;
            state.error = errorMessage(error);
        }
    }

    /** Picks the effort (null: the agent's, else the model's): saved on the open conversation, or kept for a new one. */
    async function chooseEffort(effort: Effort | null): Promise<void> {
        await chooseTuning('effort', effort);
    }

    /** Picks the temperature (null: the agent's, else the model's): saved on the open conversation, or kept for a new one. */
    async function chooseTemperature(temperature: number | null): Promise<void> {
        await chooseTuning('temperature', temperature);
    }

    async function chooseTuning<K extends 'effort' | 'temperature'>(field: K, value: OpenConversation[K] | null): Promise<void> {
        const conversation = state.conversation;
        if (!conversation) {
            if (field === 'effort') state.newEffort = value as Effort | null;
            else state.newTemperature = value as number | null;
            return;
        }
        const before = conversation[field];
        if (value === null) delete conversation[field];
        else conversation[field] = value;
        try {
            await api.update(conversation._id, { [field]: value });
            state.error = '';
        } catch (error) {
            if (state.conversation === conversation) {
                if (before === undefined) delete conversation[field];
                else conversation[field] = before;
            }
            state.error = errorMessage(error);
        }
    }

    /** Opens a conversation (null: a new one). Opening the one already open does nothing. */
    async function open(id: Id | null): Promise<void> {
        if (id !== null && state.conversation?._id === id) return;
        const token = ++openToken;
        // A reply still being written for the one before goes on (and is saved) without the screen.
        replyToken++;
        stopReplay();
        settle();
        state.error = '';
        state.replyError = '';
        if (id === null) {
            setConversation(null);
            state.loading = false;
            return;
        }
        state.loading = true;
        setConversation(null);
        try {
            const conversation = await api.get(id);
            if (token === openToken) setConversation(conversation);
        } catch (error) {
            if (token === openToken) state.error = errorMessage(error);
        } finally {
            if (token === openToken) state.loading = false;
        }
    }

    /** Shows how a reply ended, when its conversation is still on screen. */
    function ended(end: ReplyEnd, replaces: Id | null = null): void {
        if (end.message) {
            state.messages = [...state.messages.filter((message) => message._id !== replaces), end.message];
            hooks.replied?.(end.message);
        }
        if (end.error) state.replyError = errorMessage(end.error);
    }

    /** Whether the next reply is spoken: the speaker is on, and there is a voice model. */
    function speaking(): boolean {
        return state.speak && (voice?.speaker() ?? null) !== null;
    }

    /** What a reply's pieces do on screen while `token` is still the open conversation: the text, thinking and tool calls, and its audio to the page. */
    function streamInto(token: number): Pick<ReplyHandlers, 'delta' | 'thinking' | 'tool' | 'audio' | 'audioError'> {
        return {
            delta: (text) => {
                if (token !== openToken) return;
                state.streaming += text;
                state.thinkingNow = false;
            },
            thinking: (text) => {
                if (token !== openToken) return;
                state.streamingThinking += text;
                state.thinkingNow = true;
            },
            tool: (call) => {
                if (token !== openToken) return;
                state.thinkingNow = false;
                const at = state.streamingTools.findIndex((shown) => shown.id === call.id && shown.round === call.round);
                if (at >= 0) state.streamingTools.splice(at, 1, call);
                else state.streamingTools.push(call);
            },
            audio: (audio) => {
                if (token === openToken) hooks.audio?.(audio);
            },
            audioError: (error) => {
                if (token === openToken) state.speechError = errorMessage(error);
            }
        };
    }

    /**
     * Sends a message: shown at once as pending, replaced by what the server saved, then the reply as it is written. In a
     * new conversation this creates it. If the message couldn't be saved, it is taken back off the screen (the page puts
     * the text back in the box) and the error shows; if it was saved but the reply failed, it stays, and the reason shows.
     */
    async function send(text: string, options: SendOptions = {}): Promise<SendResult> {
        const trimmed = text.trim();
        const attachments = options.attachments ?? [];
        const dictations = options.dictations ?? [];
        if ((!trimmed && !attachments.length && !options.form) || state.sending || (options.form && !state.conversation)) return { sent: false };
        const token = openToken;
        const mine = ++replyToken;
        stopReplay();
        const pending: ShownMessage = {
            _id: pendingId--,
            role: 'user',
            text: trimmed,
            createdAt: new Date().toISOString(),
            pending: true,
            ...(attachments.length ? { attachments } : {}),
            ...(dictations.length ? { dictations } : {}),
            ...(options.screen ? { screen: options.screen } : {}),
            ...(options.speaker ? { speaker: options.speaker } : {}),
            ...(options.voice ? { voice: options.voice } : {}),
            ...(options.heard?.length ? { heard: options.heard } : {}),
            ...(options.form ? { form: options.form } : {})
        };
        state.sending = true;
        state.streaming = '';
        state.streamingTools = [];
        state.answered = [];
        state.streamingThinking = '';
        state.thinkingNow = false;
        state.error = '';
        state.replyError = '';
        state.speechError = '';
        state.messages.push(pending);
        let saved = false;
        let createdId: Id | undefined;
        /** The conversation the reply is in, once the message is saved (before any of its calls). */
        let replyIn: Id | null = null;
        const streamed = streamInto(token);
        const handlers: ReplyHandlers = {
            ...streamed,
            tool: (call) => {
                if (replyIn !== null) options.onTool?.(call, replyIn);
                streamed.tool?.(call);
            },
            saved: (message, conversationId) => {
                saved = true;
                replyIn = conversationId;
                if (token !== openToken) return;
                state.messages = state.messages.map((shown) => (shown === pending || shown._id === pending._id ? message : shown));
                if (options.form) answeredLate(options.form.callId, options.form.action);
                if (!state.conversation) {
                    createdId = conversationId;
                    state.conversation = {
                        _id: conversationId,
                        title: '',
                        pinned: false,
                        ...(state.newModel ? { model: state.newModel } : {}),
                        ...(state.newAgent !== null ? { agent: state.newAgent } : {}),
                        ...(state.newEffort !== null ? { effort: state.newEffort } : {}),
                        ...(state.newTemperature !== null ? { temperature: state.newTemperature } : {}),
                        createdAt: message.createdAt,
                        updatedAt: message.createdAt
                    };
                    state.newModel = null;
                    state.newAgent = null;
                    state.newEffort = null;
                    state.newTemperature = null;
                    options.onCreated?.(conversationId);
                }
            }
        };
        try {
            const conversation = state.conversation;
            const model = state.newModel;
            const agent = state.newAgent;
            const tuning = {
                ...(state.newEffort !== null ? { effort: state.newEffort } : {}),
                ...(state.newTemperature !== null ? { temperature: state.newTemperature } : {})
            };
            const speak = speaking() ? { speak: true } : {};
            const files = {
                ...(attachments.length ? { attachments: attachments.map((attachment) => attachment._id) } : {}),
                ...(dictations.length ? { dictations } : {}),
                ...(options.screen ? { screen: options.screen } : {}),
                ...(options.speaker ? { speaker: options.speaker } : {}),
                ...(options.voice ? { voice: options.voice } : {}),
                ...(options.heard?.length ? { heard: options.heard } : {}),
                ...(options.form ? { form: { callId: options.form.callId, action: options.form.action } } : {})
            };
            const end = conversation
                ? await api.send(conversation._id, { text: trimmed, ...files, ...speak }, handlers)
                : await api.create({ text: trimmed, ...files, ...(model ? { model } : {}), ...(agent !== null ? { agent } : {}), ...tuning, ...speak }, handlers);
            void loadList();
            // Another conversation was opened meanwhile: this one's reply isn't on screen.
            if (token === openToken) ended(end);
            return { sent: true, createdId };
        } catch (error) {
            if (saved) return { sent: true, createdId };
            if (token === openToken) {
                state.messages = state.messages.filter((message) => message._id !== pending._id);
                state.error = errorMessage(error);
            }
            return { sent: false };
        } finally {
            if (mine === replyToken) settle();
        }
    }

    /**
     * A reply written for a device (docs/android.md), as the event stream tells it: shown as it goes when its conversation
     * is on screen and no reply of this screen's is being written. Stop, and the buttons of a tool asking first, act on it
     * as on one sent from here. Once its text has ended, the conversation is loaded again, with the message and the reply.
     */
    function follow(reply: LiveReply): void {
        if (state.conversation?._id !== reply.conversation || (state.sending && !following)) return;
        if (reply.done) {
            if (following) settle();
            void reload(reply.conversation);
            return;
        }
        if (!following) {
            following = true;
            replyToken++;
            stopReplay();
            state.replyError = '';
            state.answered = [];
            // The device's message, saved before its reply started.
            void reload(reply.conversation);
        }
        state.sending = true;
        state.streaming = reply.text;
        state.streamingThinking = reply.thinking;
        state.streamingTools = reply.tools;
        state.thinkingNow = reply.thinking !== '' && reply.text === '' && reply.tools.length === 0;
        // A question answered here is settled once the call moves on.
        state.answered = state.answered.filter((id) => reply.tools.some((call) => call.id === id && call.status === 'waiting'));
    }

    /** The messages of the conversation on screen, loaded again (a reply written elsewhere). */
    async function reload(id: Id): Promise<void> {
        const token = openToken;
        try {
            const conversation = await api.get(id);
            if (token === openToken && state.conversation?._id === id) state.messages = [...conversation.messages];
        } catch {
            // Deleted meanwhile, or the server away: the screen stays as it is.
        }
    }

    /** The reply is over: nothing is being written any more. */
    function settle(): void {
        following = false;
        state.sending = false;
        state.stopping = false;
        state.streaming = '';
        state.streamingTools = [];
        state.answered = [];
        state.streamingThinking = '';
        state.thinkingNow = false;
        state.replacing = null;
    }

    /** The last message is the user's, with no reply (and none is on its way). */
    function unanswered(): boolean {
        const last = state.messages[state.messages.length - 1];
        return !state.sending && last?.role === 'user' && !last.pending;
    }

    /** The last message is a reply that was stopped (and none is on its way): Retry or Go on replaces it. */
    function stoppedLast(): boolean {
        const last = state.messages[state.messages.length - 1];
        return !state.sending && last?.role === 'assistant' && last.stopped === true;
    }

    /**
     * Asks again for the reply to the last message: one with none, or one whose reply was stopped, which the new one
     * replaces once it is saved. `goOn`: the model builds on the stopped reply, rather than starting over.
     */
    async function retry(goOn = false): Promise<void> {
        const conversation = state.conversation;
        if (!conversation || state.sending) return;
        const token = openToken;
        const mine = ++replyToken;
        const replaces = stoppedLast() ? state.messages[state.messages.length - 1]!._id : null;
        state.sending = true;
        state.replacing = replaces;
        state.streaming = '';
        state.streamingTools = [];
        state.answered = [];
        state.streamingThinking = '';
        state.thinkingNow = false;
        state.replyError = '';
        state.speechError = '';
        try {
            const end = await api.retry(conversation._id, streamInto(token), { speak: speaking(), ...(goOn && replaces !== null ? { goOn: true } : {}) });
            if (token === openToken) ended(end, replaces);
            void loadList();
        } catch (error) {
            if (token === openToken) state.replyError = errorMessage(error);
        } finally {
            if (mine === replyToken) settle();
        }
    }

    /**
     * Answers a call that asks the owner first (docs/tools.md, Asking before acting): the reply goes on. An answer that
     * comes too late (timed out, or the reply stopped) shows as the reply's error.
     */
    async function approve(call: ToolCallView, allow: boolean, always = false): Promise<void> {
        const conversation = state.conversation;
        if (!conversation || call.status !== 'waiting' || state.answered.includes(call.id)) return;
        state.answered.push(call.id);
        try {
            await api.approve(conversation._id, call.id, allow, always);
        } catch (error) {
            state.replyError = errorMessage(error);
        }
    }

    /**
     * Answers a form waiting under a call (docs/a2ui.md): `form__ask`'s, posted as its answer; or a call that asked with a
     * form, its Save an Allow and its Cancel a Deny, with what was typed in its password boxes (`secrets`, by slot, sent
     * once and kept nowhere here). A refused answer shows as the reply's error, and the form can be sent again.
     */
    async function answerForm(call: ToolCallView, action: A2uiAction, secrets: Record<string, string> = {}): Promise<void> {
        const conversation = state.conversation;
        if (!conversation || call.status !== 'waiting' || state.answered.includes(call.id)) return;
        state.answered.push(call.id);
        state.replyError = '';
        try {
            if (call.approval) {
                const allow = action.name !== CANCEL_EVENT;
                await api.approve(conversation._id, call.id, allow, false, { action, ...(allow && Object.keys(secrets).length ? { secrets } : {}) });
            } else await api.answerForm(conversation._id, call.id, action);
        } catch (error) {
            state.answered = state.answered.filter((id) => id !== call.id);
            state.replyError = errorMessage(error);
        }
    }

    /** A form whose call expired, answered now: sent as the next message, with the answer (docs/a2ui.md, answered later). */
    function sendForm(call: ToolCallRecord, action: A2uiAction): Promise<SendResult> {
        const title = call.form?.title ?? '';
        return send(action.userMessage ?? '', { form: { callId: call.id, title, action } });
    }

    /** The call whose form was answered late shows as answered, as the server saved it. */
    function answeredLate(callId: string, action: A2uiAction): void {
        state.messages = state.messages.map((message) =>
            message.tools?.some((call) => call.id === callId && call.form)
                ? {
                      ...message,
                      tools: message.tools.map((call) => (call.id === callId && call.form ? { ...call, form: { ...call.form, answer: action, outcome: 'answered' as const, late: true } } : call))
                  }
                : message
        );
    }

    /** Stops the reply being written. It ends with what was written so far, saved. */
    async function stop(): Promise<void> {
        const conversation = state.conversation;
        if (!conversation || !state.sending || state.stopping) return;
        state.stopping = true;
        try {
            await api.stop(conversation._id);
        } catch (error) {
            state.stopping = false;
            state.replyError = errorMessage(error);
        }
    }

    /** Applies a change to the list (and the open conversation) as the server made it, so it shows at once. */
    function changed(id: Id, change: Partial<Pick<ConversationSummary, 'title' | 'pinned' | 'updatedAt'>>): void {
        state.list = sortSummaries(state.list.map((summary) => (summary._id === id ? { ...summary, ...change } : summary)));
        if (state.conversation?._id === id) state.conversation = { ...state.conversation, ...change };
    }

    /** Renames a conversation. `true` when it worked; the error is in `listError` otherwise. */
    async function rename(id: Id, title: string): Promise<boolean> {
        try {
            await api.update(id, { title: title.trim() });
            changed(id, { title: title.trim(), updatedAt: new Date().toISOString() });
            state.listError = '';
            return true;
        } catch (error) {
            state.listError = errorMessage(error);
            return false;
        }
    }

    async function setPinned(id: Id, pinned: boolean): Promise<void> {
        try {
            await api.update(id, { pinned });
            changed(id, { pinned });
            state.listError = '';
        } catch (error) {
            state.listError = errorMessage(error);
        }
    }

    /** Deletes a conversation. `true` when it was the open one (the page then shows a new one). */
    async function remove(id: Id): Promise<boolean> {
        try {
            await api.delete(id);
            state.list = state.list.filter((summary) => summary._id !== id);
            state.listError = '';
        } catch (error) {
            state.listError = errorMessage(error);
            return false;
        }
        return state.conversation?._id === id;
    }

    return {
        state,
        loadList,
        loadModels,
        loadAgents,
        currentAgent,
        currentModel,
        currentEffort,
        currentTemperature,
        chooseAgent,
        chooseModel,
        chooseEffort,
        chooseTemperature,
        open,
        send,
        unanswered,
        stoppedLast,
        retry,
        stop,
        approve,
        answerForm,
        sendForm,
        follow,
        replay,
        stopReplay,
        rename,
        setPinned,
        remove
    };
}
