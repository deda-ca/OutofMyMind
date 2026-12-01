import { reactive } from 'vue';
import type {
    Agent,
    ApiClient,
    Attachment,
    Conversation,
    ConversationMessage,
    ConversationSummary,
    EngineListView,
    EngineModelInfo,
    EngineStatus,
    Id,
    ModelTask,
    ReplyAudio,
    ReplyEnd,
    ReplyHandlers,
    VoiceInfo
} from '@jarvis/api';
import { errorMessage } from '../../../api/errors.ts';
import { sortSummaries } from './conversation-format.ts';

// The Conversations screen's state and actions (docs/conversations.md): the list, the open conversation, its model, and
// sending, with the reply streamed in. No Vue components here, so it can be tested with a fake API.

/** The calls this screen makes: `api.conversation`. */
export type ConversationApi = ApiClient['conversation'];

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

/** "1.2×". */
export function speedLabel(speed: number): string {
    return `${speed}×`;
}

/** The voice calls the voice pickers make: `api.voice.list` and `choose`. */
export type VoiceApi = Pick<ApiClient['voice'], 'list' | 'choose'>;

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
}

/** An engine's chat models, for one group of the picker. */
export interface ModelGroup {
    engine: string;
    name: string;
    status: EngineStatus;
    models: ModelChoice[];
}

/** The models of every engine that do `task` (chat, or speaking: `tts`), by engine, for a picker. Engines that list none are left out. */
export function modelGroups(view: EngineListView, task: ModelTask = 'chat'): ModelGroup[] {
    return view.engines
        .map((engine) => ({
            engine: engine.id,
            name: engine.name,
            status: engine.status,
            models: engine.models.filter((model) => model.task === task && model.enabled !== false).map((model) => ({ ref: model.ref, name: model.name, state: model.state }))
        }))
        .filter((group) => group.models.length > 0);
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
}

/** What the page does with a reply: play its spoken sentences, and follow it once it is saved (it is read aloud by its id). */
export interface ConversationHooks {
    audio?(audio: ReplyAudio): void;
    /** A reply written here was saved: it is now in the messages, as `message`. */
    replied?(message: ConversationMessage): void;
}

export type ConversationStore = ReturnType<typeof createConversationStore>;

/** One screen's state. Made by the page when it opens, so leaving the page leaves nothing behind. */
export function createConversationStore(api: ConversationApi, engines?: ModelApi, agentApi?: AgentApi, hooks: ConversationHooks = {}, voiceApi?: VoiceApi) {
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
        /** Stop was pressed: waiting for the reply to end. */
        stopping: false,
        /** Opening or sending failed: shown above the message box. */
        error: '',
        /** The last reply failed (or none came): why, shown under it. Empty: no reason known. */
        replyError: '',
        /** The chat models, by engine; and the one a conversation uses when it names none. */
        models: [] as ModelGroup[],
        defaultModel: null as string | null,
        modelsError: '',
        /** The model picked for a new conversation; null: the agent's, else the default. */
        newModel: null as string | null,
        /** The agents, the built-in one first. */
        agents: [] as Agent[],
        /** The agent picked for a new conversation; null: the default agent. */
        newAgent: null as Id | null,
        /** Replies are spoken (the speaker button), when there is a voice model. */
        speak: true,
        /** The text-to-speech model that speaks: the one chosen, else `ai.voice.tts`; null: none, so nothing is spoken and the speaker button is hidden. */
        voiceTts: null as string | null,
        /** The default text-to-speech model (`ai.voice.tts`), and the one chosen instead (null: the default). */
        ttsDefault: null as string | null,
        ttsChoice: null as string | null,
        /** The text-to-speech models, by engine, for the speech model picker. */
        ttsModels: [] as ModelGroup[],
        /** The voice library, and the voice chosen (null: the engine's own). */
        voices: [] as VoiceInfo[],
        voice: null as string | null,
        /** How fast Jarvis speaks: 1 as the model speaks. */
        speed: 1,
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

    /** The model that speaks: the one chosen, else the default. */
    function refreshTts(): void {
        state.voiceTts = state.ttsChoice ?? state.ttsDefault;
    }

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
            state.ttsDefault = view.voice?.tts ?? null;
            refreshTts();
            state.models = modelGroups(view);
            state.ttsModels = modelGroups(view, 'tts');
            state.modelsError = '';
        } catch (error) {
            state.modelsError = errorMessage(error);
        }
    }

    /** The voices, and the speech model and voice chosen, for their pickers. */
    async function loadVoices(): Promise<void> {
        if (!voiceApi) return;
        try {
            const view = await voiceApi.list();
            state.voices = view.voices;
            state.voice = view.voice;
            state.speed = view.speed;
            state.ttsChoice = view.model;
            state.ttsDefault = view.defaultModel;
            refreshTts();
        } catch (error) {
            state.speechError = errorMessage(error);
        }
    }

    /** Chooses the voice (null: the engine's own), for every reply from now on, on every device. */
    async function chooseVoice(name: string | null): Promise<void> {
        if (!voiceApi) return;
        const before = state.voice;
        state.voice = name;
        try {
            await voiceApi.choose({ voice: name });
            state.speechError = '';
        } catch (error) {
            state.voice = before;
            state.speechError = errorMessage(error);
        }
    }

    /** Chooses how fast Jarvis speaks, for every reply from now on. */
    async function chooseSpeed(speed: number): Promise<void> {
        if (!voiceApi) return;
        const before = state.speed;
        state.speed = speed;
        try {
            await voiceApi.choose({ speed });
            state.speechError = '';
        } catch (error) {
            state.speed = before;
            state.speechError = errorMessage(error);
        }
    }

    /** Chooses the model that speaks (null: the default), for every reply from now on. */
    async function chooseTts(ref: string | null): Promise<void> {
        if (!voiceApi) return;
        const before = state.ttsChoice;
        state.ttsChoice = ref;
        refreshTts();
        try {
            await voiceApi.choose({ model: ref });
            state.speechError = '';
        } catch (error) {
            state.ttsChoice = before;
            refreshTts();
            state.speechError = errorMessage(error);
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

    /** Picks the agent: saved on the open conversation, or kept for a new one. It clears a model picked before, so the agent's applies. */
    async function chooseAgent(id: Id): Promise<void> {
        const conversation = state.conversation;
        if (!conversation) {
            state.newAgent = id;
            state.newModel = null;
            return;
        }
        const before = { agent: conversation.agent, model: conversation.model };
        conversation.agent = id;
        delete conversation.model;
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
    function ended(end: ReplyEnd): void {
        if (end.message) {
            state.messages = [...state.messages, end.message];
            hooks.replied?.(end.message);
        }
        if (end.error) state.replyError = errorMessage(end.error);
    }

    /** Whether the next reply is spoken: the speaker is on, and there is a voice model. */
    function speaking(): boolean {
        return state.speak && state.voiceTts !== null;
    }

    /** What a reply's pieces do on screen while `token` is still the open conversation: the text, and its audio to the page. */
    function streamInto(token: number): Pick<ReplyHandlers, 'delta' | 'audio' | 'audioError'> {
        return {
            delta: (text) => {
                if (token === openToken) state.streaming += text;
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
        if ((!trimmed && !attachments.length) || state.sending) return { sent: false };
        const token = openToken;
        const mine = ++replyToken;
        stopReplay();
        const pending: ShownMessage = {
            _id: pendingId--,
            role: 'user',
            text: trimmed,
            createdAt: new Date().toISOString(),
            pending: true,
            ...(attachments.length ? { attachments } : {})
        };
        state.sending = true;
        state.streaming = '';
        state.error = '';
        state.replyError = '';
        state.speechError = '';
        state.messages.push(pending);
        let saved = false;
        let createdId: Id | undefined;
        const handlers: ReplyHandlers = {
            ...streamInto(token),
            saved: (message, conversationId) => {
                saved = true;
                if (token !== openToken) return;
                state.messages = state.messages.map((shown) => (shown === pending || shown._id === pending._id ? message : shown));
                if (!state.conversation) {
                    createdId = conversationId;
                    state.conversation = {
                        _id: conversationId,
                        title: '',
                        pinned: false,
                        ...(state.newModel ? { model: state.newModel } : {}),
                        ...(state.newAgent !== null ? { agent: state.newAgent } : {}),
                        createdAt: message.createdAt,
                        updatedAt: message.createdAt
                    };
                    state.newModel = null;
                    state.newAgent = null;
                    options.onCreated?.(conversationId);
                }
            }
        };
        try {
            const conversation = state.conversation;
            const model = state.newModel;
            const agent = state.newAgent;
            const speak = speaking() ? { speak: true } : {};
            const files = attachments.length ? { attachments: attachments.map((attachment) => attachment._id) } : {};
            const end = conversation
                ? await api.send(conversation._id, { text: trimmed, ...files, ...speak }, handlers)
                : await api.create({ text: trimmed, ...files, ...(model ? { model } : {}), ...(agent !== null ? { agent } : {}), ...speak }, handlers);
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

    /** The reply is over: nothing is being written any more. */
    function settle(): void {
        state.sending = false;
        state.stopping = false;
        state.streaming = '';
    }

    /** The last message is the user's, with no reply (and none is on its way). */
    function unanswered(): boolean {
        const last = state.messages[state.messages.length - 1];
        return !state.sending && last?.role === 'user' && !last.pending;
    }

    /** Asks again for the reply to the last message. */
    async function retry(): Promise<void> {
        const conversation = state.conversation;
        if (!conversation || state.sending) return;
        const token = openToken;
        const mine = ++replyToken;
        state.sending = true;
        state.streaming = '';
        state.replyError = '';
        state.speechError = '';
        try {
            const end = await api.retry(conversation._id, streamInto(token), { speak: speaking() });
            if (token === openToken) ended(end);
            void loadList();
        } catch (error) {
            if (token === openToken) state.replyError = errorMessage(error);
        } finally {
            if (mine === replyToken) settle();
        }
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
        loadVoices,
        currentAgent,
        currentModel,
        chooseAgent,
        chooseModel,
        chooseVoice,
        chooseSpeed,
        chooseTts,
        open,
        send,
        unanswered,
        retry,
        stop,
        replay,
        stopReplay,
        rename,
        setPinned,
        remove
    };
}
