import { formSummary } from '@jarvis/a2ui';
import type { Messenger, MessengerAnswer, MessengerHandlers, MessengerMessage, MessengerOutcome } from '@jarvis/plugin';
import { AppError, StatusCode, type Logger } from '../utility/index.ts';
import { SentenceCutter, toMono, type PcmAudio } from '../utility/speech.ts';
import { sorry } from '../utility/sorry.ts';
import { VOICE_NOTE_RATE, decodeOggOpus, encodeOggOpus, type DecodedVoice } from '../utility/ogg-opus.ts';
import type { Id, MessageMessenger, ToolCallView } from '../types/index.ts';
import type { ConversationModel, ReplyEnd, ReplyEvents } from './conversation.ts';
import type { LiveReply } from './listen-device.ts';

// Messengers (docs/messengers.md): the owner writes to Jarvis on a messaging app (Telegram) and Jarvis answers there. A
// plugin moves the messages (`Messenger`, `@jarvis/plugin`); this answers them: the owner only, a chat's messages one at
// a time, the commands, the message sent to the last conversation opened as a paired phone's is, the reply followed and
// shown live on the screens, sent back once written, a tool that asks first asked in the chat, and voice notes heard
// with the dictation model and answered by voice.

/** What Jarvis writes on a messenger: English text on the server, as a device's spoken words (`DEVICE_WORDS`). */
export const MESSENGER_WORDS = {
    newConversation: 'New conversation.',
    greeting: 'Hi, it’s Jarvis. Write to me or send a voice note, as you would ask me at home. /new starts a new conversation; /stop stops a reply.',
    nothingToStop: 'Nothing is being written.',
    stopped: '(stopped)',
    noAnswer: '(No answer was written.)',
    textOnly: 'I can only read text here.',
    voiceTooLong: 'That voice note is too long for me (5 minutes at most). Could you send a shorter one, or type it?',
    voiceEmpty: 'I couldn’t make out any words in that voice note. Could you type it?',
    askSuffix: 'Reply yes or no.',
    /** A form waits on the screens (docs/a2ui.md, On a phone, and on messengers): its title and fields follow. */
    formWaiting: '📝 A form is waiting on a Jarvis screen:'
} as const;

/** A message written longer ago than this when it arrives (Jarvis was off) isn't acted on: "turn off the oven" an hour late. */
export const MESSENGER_STALE_MS = 3_600_000;
/** The longest voice note heard, in seconds. */
export const VOICE_NOTE_MAX_S = 300;
/** The most of a reply said in its voice note (about 2 minutes); the text has all of it. */
const VOICE_REPLY_CHARS = 1800;
/** "typing…" lasts 5 s on Telegram: shown again this often while the reply is written. */
const TYPING_MS = 4500;
/** The reply so far goes to the screens at most this often. */
const PROGRESS_MS = 150;
/** Messages' ids remembered, so one handed twice is answered once. */
const SEEN_MAX = 500;
/** How many of a conversation's last messages are looked at for a message handed again after a restart. */
const KNOWN_LOOKBACK = 20;

/** What the messenger model needs of the conversations: `ConversationModel`. */
export type MessengerConversations = Pick<ConversationModel, 'lastOpened' | 'setLastOpened' | 'get' | 'create' | 'send' | 'approve'>;

/** What the messenger model needs to hear a voice note and answer by voice. */
export interface MessengerVoice {
    /** Keeps the voice note as a dictation's recording (16 kHz mono PCM): its id, on the message. */
    keep(pcm: Buffer): Promise<Id>;
    /** Transcribes it with the dictation model. Throws an `AppError`. */
    transcribe(pcm: Buffer, signal: AbortSignal): Promise<string>;
    /** A sentence in Jarvis's voice. Throws an `AppError`. */
    speak(text: string, signal: AbortSignal): Promise<PcmAudio>;
}

/** What the messenger model receives. */
export interface MessengerContext {
    logger: Logger;
    /** The conversations: a getter, as they are made after the plugins. */
    conversations: () => MessengerConversations;
    /** A reply as it is written, to the open screens (the event stream's `reply`), as a phone's is. */
    publish?: (reply: LiveReply) => void;
    /** "Yes", "go ahead" → true, "no" → false, else null (hands-free's phrases): a question answered in words. */
    answer?: (text: string) => boolean | null;
    /** Voice notes in and out. Absent: a voice note is answered "I can only read text here." */
    voice?: MessengerVoice;
    /** The Ogg Opus codec (tests may give their own). */
    codec?: { decode(data: Uint8Array): Promise<DecodedVoice>; encode(audio: PcmAudio): Promise<{ data: Uint8Array; seconds: number }> };
    /** "typing…" shown again this often (tests shorten it). */
    typingMs?: number;
}

/** A tool call asking the owner first, as its chat shows it. */
interface Question {
    id: string;
    conversation: Id;
    callId: string;
    chat: Chat;
    /** What the messenger sent; null until it has. */
    refs: string[] | null;
    /** How it ended, once it has; told to the messenger when its refs are known. */
    outcome: MessengerOutcome | null;
}

/** The reply being written for a chat. */
interface Turn {
    controller: AbortController;
    /** Known once the message is saved. */
    conversation: Id | null;
    text: string;
    thinking: string;
    tools: ToolCallView[];
    writing: boolean;
    timer: ReturnType<typeof setTimeout> | null;
    question: Question | null;
    /** The calls whose form was told in the chat already (once each). */
    forms?: Set<string>;
}

/** A chat on a messenger: its line of messages and the reply being written. */
interface Chat {
    messenger: Messenger;
    chat: string;
    /** The messages in line: each after the one before. */
    line: Promise<void>;
    /** Messages in line or being answered. */
    pending: number;
    turn: Turn | null;
}

/**
 * The messengers (docs/messengers.md): a plugin's are added as it starts and taken away as it stops; each is started
 * with handlers that bring its messages and its questions' answers here.
 */
export class MessengerModel {
    private readonly logger: Logger;
    private readonly ctx: MessengerContext;
    private readonly messengers = new Map<string, Messenger>();
    private readonly chats = new Map<string, Chat>();
    private readonly questions = new Map<string, Question>();
    private readonly seen = new Set<string>();
    private questionNo = 0;
    private started = false;

    constructor(ctx: MessengerContext) {
        this.ctx = ctx;
        this.logger = ctx.logger;
    }

    /** Starts the messengers added so far, and those added from now on. */
    public start(): void {
        this.started = true;
        for (const messenger of this.messengers.values()) this.startOne(messenger);
    }

    /** Stops the replies being written and the messengers. */
    public async stop(): Promise<void> {
        this.started = false;
        for (const chat of this.chats.values()) chat.turn?.controller.abort();
        await Promise.all([...this.messengers.values()].map((messenger) => this.stopOne(messenger)));
    }

    /** A plugin's messenger, as it starts: started now when the model is. */
    public add(messenger: Messenger): void {
        this.messengers.set(messenger.id, messenger);
        if (this.started) this.startOne(messenger);
    }

    /** A plugin's messenger, as it stops: its replies stop, and it is stopped. */
    public async remove(messenger: Messenger): Promise<void> {
        if (this.messengers.get(messenger.id) !== messenger) return;
        this.messengers.delete(messenger.id);
        for (const [key, chat] of this.chats) {
            if (chat.messenger !== messenger) continue;
            chat.turn?.controller.abort();
            this.chats.delete(key);
        }
        await this.stopOne(messenger);
    }

    /** The messengers' ids, as they are now. */
    public ids(): string[] {
        return [...this.messengers.keys()];
    }

    private startOne(messenger: Messenger): void {
        const handlers: MessengerHandlers = { received: (message) => this.received(messenger, message), answered: (id, answer) => this.answered(id, answer) };
        try {
            messenger.start(handlers);
            this.logger.info({ messenger: messenger.id }, 'Messenger started.');
        } catch (error) {
            this.logger.warn({ err: error, messenger: messenger.id }, 'A messenger could not start.');
        }
    }

    private async stopOne(messenger: Messenger): Promise<void> {
        try {
            await messenger.stop();
        } catch (error) {
            this.logger.warn({ err: error, messenger: messenger.id }, 'A messenger didn’t stop cleanly.');
        }
    }

    /**
     * A message from a messenger (docs/messengers.md, A message from the owner): the owner's only; one handed twice once;
     * `/stop` and a question's yes or no at once; the rest in the chat's line. Resolves once it is saved, or in line
     * behind another (so a button pressed meanwhile isn't held behind it).
     */
    public async received(messenger: Messenger, message: MessengerMessage): Promise<void> {
        if (!message.from.owner) {
            this.logger.info({ messenger: messenger.id, from: message.from.id }, 'A message from someone who isn’t the owner was ignored.');
            return;
        }
        if (this.seen.has(message.ref)) return;
        this.remember(message.ref);
        const chat = this.chatOf(messenger, message.chat);
        const text = message.text.trim();
        const command = message.voice || message.forwarded ? null : commandOf(text);
        if (command === 'stop') return this.stopReply(chat);
        const asked = chat.turn?.question;
        if (asked && !message.voice && !message.forwarded) {
            const yes = this.ctx.answer?.(text) ?? null;
            if (yes !== null) {
                this.approve(asked, yes, false);
                return;
            }
        }
        if (Date.now() - message.at.getTime() > MESSENGER_STALE_MS) {
            const said = text ? `“${text.length > 60 ? `${text.slice(0, 59)}…` : text}”` : 'that voice note';
            return this.say(chat, `I was off when you sent ${said}: send it again if you still need it.`);
        }
        return new Promise((resolve) => {
            const waits = chat.pending > 0;
            chat.pending++;
            chat.line = chat.line
                .then(() => this.handle(chat, message, command, resolve))
                .catch((error: unknown) => this.logger.error({ err: error, messenger: messenger.id }, 'A message could not be answered.'))
                .finally(() => {
                    chat.pending--;
                    resolve();
                });
            if (waits) resolve();
        });
    }

    /** A button under a question was pressed: the call waiting is answered. False when it no longer waits. */
    public async answered(id: string, answer: MessengerAnswer): Promise<boolean> {
        const question = this.questions.get(id);
        if (!question || question.outcome) return false;
        return this.approve(question, answer !== 'deny', answer === 'always');
    }

    private approve(question: Question, allow: boolean, always: boolean): boolean {
        try {
            this.ctx.conversations().approve(question.conversation, question.callId, allow, always);
            return true;
        } catch (error) {
            // Answered on a screen first, timed out, or Always not offered.
            this.logger.debug({ err: error }, 'An answer from a messenger came too late.');
            return false;
        }
    }

    /** `/stop`: the reply being written stops, and is saved as it is. */
    private async stopReply(chat: Chat): Promise<void> {
        if (!chat.turn) return this.say(chat, MESSENGER_WORDS.nothingToStop);
        chat.turn.controller.abort();
    }

    /** One message, in its turn: a command, or a message (a voice note heard first) answered. */
    private async handle(chat: Chat, message: MessengerMessage, command: string | null, saved: () => void): Promise<void> {
        const conversations = this.ctx.conversations();
        if (command === 'new') {
            await conversations.setLastOpened(null);
            return this.say(chat, MESSENGER_WORDS.newConversation);
        }
        if (command === 'start') return this.say(chat, MESSENGER_WORDS.greeting);
        if (await this.known(message)) return;
        let text = message.text.trim();
        let dictation: Id | null = null;
        if (message.voice) {
            const heard = await this.hear(chat, message.voice);
            if (!heard) return;
            text = heard.text;
            dictation = heard.recording;
        }
        await this.reply(chat, message, text, dictation, saved);
    }

    /** Already answered: its id is on one of the last messages of the conversation it would go to (a restart before the plugin confirmed it). */
    private async known(message: MessengerMessage): Promise<boolean> {
        const conversations = this.ctx.conversations();
        const last = await conversations.lastOpened().catch(() => null);
        if (last === null) return false;
        const found = await conversations.get(last).catch(() => null);
        return found?.messages.slice(-KNOWN_LOOKBACK).some((item) => item.messenger?.ref === message.ref) ?? false;
    }

    /**
     * A voice note heard: decoded to 16 kHz, kept as a dictation's recording, transcribed with the dictation model. Null
     * when it can't be (said why in the chat).
     */
    private async hear(chat: Chat, voice: NonNullable<MessengerMessage['voice']>): Promise<{ text: string; recording: Id } | null> {
        const helper = this.ctx.voice;
        if (!helper || !chat.messenger.abilities.voice) {
            await this.say(chat, MESSENGER_WORDS.textOnly);
            return null;
        }
        if (voice.seconds > VOICE_NOTE_MAX_S || voice.data.length === 0) {
            await this.say(chat, MESSENGER_WORDS.voiceTooLong);
            return null;
        }
        void chat.messenger.typing(chat.chat);
        try {
            const decoded = await (this.ctx.codec?.decode ?? decodeOggOpus)(voice.data);
            if (decoded.seconds > VOICE_NOTE_MAX_S + 5) {
                await this.say(chat, MESSENGER_WORDS.voiceTooLong);
                return null;
            }
            const pcm = toMono(decoded.audio, VOICE_NOTE_RATE).pcm;
            const recording = await helper.keep(pcm);
            const text = await helper.transcribe(pcm, AbortSignal.timeout((VOICE_NOTE_MAX_S + 120) * 1000));
            if (!text) {
                await this.say(chat, MESSENGER_WORDS.voiceEmpty);
                return null;
            }
            return { text, recording };
        } catch (error) {
            this.logger.warn({ err: error, messenger: chat.messenger.id }, 'A voice note could not be heard.');
            const why = error instanceof AppError ? heardFailure(error) : 'it couldn’t be read';
            await this.say(chat, `I couldn’t make out that voice note: ${why}. Could you type it?`);
            return null;
        }
    }

    /**
     * Sends the message to the last conversation opened (or a new one, which becomes the last opened), as a phone's request
     * is; follows the reply ("typing…", live on the screens, a question asked in the chat); sends it back once written,
     * then, when wanted, as a voice note.
     */
    private async reply(chat: Chat, message: MessengerMessage, text: string, dictation: Id | null, saved: () => void): Promise<void> {
        const messenger = chat.messenger;
        const conversations = this.ctx.conversations();
        const turn: Turn = { controller: new AbortController(), conversation: null, text: '', thinking: '', tools: [], writing: true, timer: null, question: null };
        chat.turn = turn;
        const on: MessageMessenger = {
            id: messenger.id,
            name: messenger.name,
            icon: messenger.icon,
            ref: message.ref,
            ...(message.forwarded ? { forwarded: { name: message.forwarded.name.slice(0, 120) } } : {})
        };
        const input = { text, ...(dictation !== null ? { dictations: [dictation] } : {}), messenger: on };
        let created = false;
        let end: ReplyEnd = {};
        const typing = messenger.abilities.typing ? setInterval(() => void messenger.typing(chat.chat), this.ctx.typingMs ?? TYPING_MS) : null;
        if (messenger.abilities.typing) void messenger.typing(chat.chat);
        const events: ReplyEvents = {
            saved: (_message, conversationId) => {
                turn.conversation = conversationId;
                // A new one is the last opened: the screens move to it.
                if (created) void conversations.setLastOpened(conversationId).catch((error: unknown) => this.logger.warn({ err: error }, 'The new conversation could not be made the last opened.'));
                saved();
                this.progress(turn, true);
            },
            delta: (piece) => {
                turn.text += piece;
                this.progress(turn);
            },
            thinking: (piece) => {
                turn.thinking += piece;
                this.progress(turn);
            },
            tool: (call) => {
                const at = turn.tools.findIndex((shown) => shown.id === call.id && shown.round === call.round);
                if (at >= 0) turn.tools.splice(at, 1, call);
                else turn.tools.push(call);
                this.toolCall(chat, turn, call);
                this.progress(turn, true);
            },
            written: (ended) => {
                end = ended;
                turn.writing = false;
                this.progress(turn, true);
            }
        };
        const signal = turn.controller.signal;
        try {
            const last = await conversations.lastOpened();
            if (last === null) {
                created = true;
                end = await conversations.create(input, events, signal);
            } else {
                try {
                    end = await conversations.send(last, input, events, signal);
                } catch (error) {
                    // Deleted meanwhile: a new one.
                    if (!(error instanceof AppError && error.key === 'api.conversation.notFound') || turn.conversation !== null) throw error;
                    created = true;
                    end = await conversations.create(input, events, signal);
                }
            }
        } catch (error) {
            const failure = error instanceof AppError ? error : new AppError(StatusCode.ServerError, 'api.conversation.replyFailed', { cause: error });
            this.logger.warn({ err: error, messenger: messenger.id }, 'A message from a messenger could not be sent.');
            end = { error: failure };
        } finally {
            if (typing) clearInterval(typing);
            turn.writing = false;
            if (turn.timer) clearTimeout(turn.timer);
            this.progress(turn, true);
            if (turn.question && !turn.question.outcome) this.settle(turn.question, 'stopped');
            if (chat.turn === turn) chat.turn = null;
        }
        const written = end.message?.text ?? '';
        const lines: string[] = [];
        if (dictation !== null) lines.push(`🎙 “${text}”`);
        if (written) lines.push(signal.aborted ? `${written}\n\n${MESSENGER_WORDS.stopped}` : written);
        else if (signal.aborted) lines.push(MESSENGER_WORDS.stopped);
        if (end.error && !signal.aborted) lines.push(sorry(end.error));
        if (!written && !end.error && !signal.aborted) lines.push(MESSENGER_WORDS.noAnswer);
        await this.say(chat, lines.join('\n\n'));
        if (written && !end.error && !signal.aborted && this.wantsVoice(messenger, dictation !== null)) await this.voiceReply(chat, written);
    }

    /** Whether the reply also goes as a voice note: the messenger can, and its setting says so (to a voice note, by default). */
    private wantsVoice(messenger: Messenger, voiceIn: boolean): boolean {
        if (!this.ctx.voice || !messenger.abilities.voice || !messenger.sendVoice) return false;
        const mode = messenger.voiceReplies?.() ?? 'voice';
        return mode === 'always' || (mode === 'voice' && voiceIn);
    }

    /** The reply said in Jarvis's voice, its first two minutes or so, encoded as Ogg Opus and sent after the text. */
    private async voiceReply(chat: Chat, markdown: string): Promise<void> {
        const cutter = new SentenceCutter();
        const sentences = [...cutter.push(markdown), ...cutter.flush()];
        let length = 0;
        const said = sentences.filter((sentence) => (length += sentence.length) <= VOICE_REPLY_CHARS);
        if (!said.length && sentences.length) said.push(sentences[0]!.slice(0, VOICE_REPLY_CHARS));
        if (!said.length) return;
        const messenger = chat.messenger;
        const recording = setInterval(() => void messenger.typing(chat.chat, true), this.ctx.typingMs ?? TYPING_MS);
        void messenger.typing(chat.chat, true);
        try {
            const signal = AbortSignal.timeout(300_000);
            const pieces: Buffer[] = [];
            for (const sentence of said) pieces.push(toMono(await this.ctx.voice!.speak(sentence, signal), VOICE_NOTE_RATE).pcm);
            const note = await (this.ctx.codec?.encode ?? encodeOggOpus)({ rate: VOICE_NOTE_RATE, channels: 1, pcm: Buffer.concat(pieces) });
            await messenger.sendVoice!(chat.chat, note.data, note.seconds);
        } catch (error) {
            this.logger.warn({ err: error, messenger: messenger.id }, 'The reply couldn’t be sent as a voice note; the text was.');
        } finally {
            clearInterval(recording);
        }
    }

    /** A tool call started, waits or ended: a question asked in the chat, or settled. */
    private toolCall(chat: Chat, turn: Turn, call: ToolCallView): void {
        // A form can't be filled in here: it is told as text, once, and answered on a screen (or later, as a message there).
        if (call.status === 'waiting' && call.form) {
            turn.forms ??= new Set();
            if (turn.forms.has(call.id)) return;
            turn.forms.add(call.id);
            void chat.messenger.send(chat.chat, `${MESSENGER_WORDS.formWaiting} ${formSummary(call.form.title, call.form.surface.createSurface)}`).catch((error: unknown) => {
                this.logger.warn({ err: error, messenger: chat.messenger.id }, 'A form couldn’t be told on a messenger; it waits on the screens.');
            });
            return;
        }
        if (call.status === 'waiting' && call.approval && turn.conversation !== null && !turn.question) {
            const question: Question = { id: (++this.questionNo).toString(36), conversation: turn.conversation, callId: call.id, chat, refs: null, outcome: null };
            turn.question = question;
            this.questions.set(question.id, question);
            void this.ask(question, call.approval.summary, call.approval.alwaysLabel);
            return;
        }
        const question = turn.question;
        if (!question || question.callId !== call.id || call.status === 'waiting') return;
        turn.question = null;
        const decision = call.approval?.decision;
        const outcome: MessengerOutcome = turn.controller.signal.aborted || decision === 'stopped' ? 'stopped' : decision === 'expired' ? 'expired' : decision === 'denied' ? 'denied' : 'allowed';
        this.settle(question, outcome);
    }

    /** Asks the question in the chat: with buttons, or in words where the messenger has none. */
    private async ask(question: Question, summary: string, always: string | undefined): Promise<void> {
        const { messenger, chat } = question.chat;
        try {
            question.refs = messenger.abilities.buttons
                ? await messenger.ask(chat, { id: question.id, summary, ...(always ? { always } : {}) })
                : await messenger.send(chat, `${summary.replace(/\s+/g, ' ').replace(/[\s.!?…:;,]+$/u, '')}? ${MESSENGER_WORDS.askSuffix}`);
        } catch (error) {
            this.logger.warn({ err: error, messenger: messenger.id }, 'A question couldn’t be asked on a messenger; it can be answered on a screen.');
            question.refs = [];
        }
        // Settled while it was being sent: changed now.
        if (question.outcome) await messenger.settled(chat, question.refs, question.outcome);
    }

    /** A question ended: its message changed to say how, once it is sent. */
    private settle(question: Question, outcome: MessengerOutcome): void {
        if (question.outcome) return;
        question.outcome = outcome;
        this.questions.delete(question.id);
        if (question.refs) void question.chat.messenger.settled(question.chat.chat, question.refs, outcome);
    }

    /** The reply so far, to the screens: at most every `PROGRESS_MS`, or now. */
    private progress(turn: Turn, now = false): void {
        const publish = this.ctx.publish;
        if (!publish || turn.conversation === null) return;
        const flush = () => {
            turn.timer = null;
            if (turn.conversation !== null) publish({ conversation: turn.conversation, text: turn.text, thinking: turn.thinking, tools: [...turn.tools], done: !turn.writing });
        };
        if (now) {
            if (turn.timer) clearTimeout(turn.timer);
            flush();
            return;
        }
        if (turn.timer) return;
        turn.timer = setTimeout(flush, PROGRESS_MS);
        turn.timer.unref();
    }

    /** Sends words to a chat; a failure is logged (the messenger says why in its status). */
    private async say(chat: Chat, markdown: string): Promise<void> {
        try {
            await chat.messenger.send(chat.chat, markdown);
        } catch (error) {
            this.logger.warn({ err: error, messenger: chat.messenger.id }, 'Couldn’t send to a messenger.');
        }
    }

    private chatOf(messenger: Messenger, id: string): Chat {
        const key = `${messenger.id}:${id}`;
        let chat = this.chats.get(key);
        if (!chat || chat.messenger !== messenger) {
            chat = { messenger, chat: id, line: Promise.resolve(), pending: 0, turn: null };
            this.chats.set(key, chat);
        }
        return chat;
    }

    private remember(ref: string): void {
        this.seen.add(ref);
        if (this.seen.size > SEEN_MAX) this.seen.delete(this.seen.values().next().value!);
    }
}

/** A command the core handles (`/new`, `/stop`, `/start`), the bot's name after it allowed (`/stop@jarvis_bot`); null otherwise. */
function commandOf(text: string): string | null {
    const match = /^\/(new|stop|start)(?:@\w+)?(?:\s.*)?$/is.exec(text);
    return match ? match[1]!.toLowerCase() : null;
}

/** Why a voice note couldn't be heard, in a few words the owner can act on. */
function heardFailure(error: AppError): string {
    if (error.key === 'api.dictation.noModel') return 'no speech-to-text model is chosen (AI → Voices)';
    const name = error.params?.name;
    if (error.key === 'api.engine.notRunning' && typeof name === 'string') return `${name} isn’t running`;
    if (error.key === 'api.engine.starting' && typeof name === 'string') return `${name} is still starting`;
    if (error.key === 'api.dictation.failed' && typeof error.params?.reason === 'string') return `the speech-to-text model failed (${error.params.reason})`;
    return 'the speech-to-text model failed';
}
