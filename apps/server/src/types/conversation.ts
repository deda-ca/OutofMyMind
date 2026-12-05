import z from 'zod';
import { IdSchema, IsoDate, type Id } from './common.ts';
import { EffortSchema, ModelRefSchema, TemperatureSchema, type Effort } from './engine.ts';
import { ReplyAgentSchema } from './agent.ts';
import { AttachmentSchema, MESSAGE_ATTACHMENTS_MAX } from './attachment.ts';
import { ActionSchema } from '@jarvis/a2ui';
import { FORM_TITLE_MAX, TOOL_CALLS_MAX, ToolCallIdParamSchema, ToolCallRecordSchema } from './tool.ts';
import { ScreenContextSchema } from './screen.ts';

// A conversation with Jarvis (docs/conversations.md). Each is kept in its own file, `<data>/conversations/<id>.json`,
// through these schemas: dates are `Date`s in memory and ISO strings in the file.

/** The longest message the user can send, in characters. */
export const MESSAGE_MAX = 32_000;
/** The longest reply, in characters: a model writing more is stopped there. */
export const REPLY_MAX = 200_000;
/** The longest title, in characters. */
export const TITLE_MAX = 120;
/** The longest preview in the list (the first message, cut), in characters. */
export const PREVIEW_MAX = 120;
/** The most recordings one message lists: the microphone started again and again for it (docs/dictation.md). */
export const MESSAGE_DICTATIONS_MAX = 50;
/** The most lines of what others said kept on a message (docs/hands-free.md), and the longest line. */
export const MESSAGE_HEARD_MAX = 30;
export const HEARD_TEXT_MAX = 500;

/**
 * A form answered after its call expired (docs/a2ui.md, Not answered in time, and answered later): the call it was
 * under, its title, and the answer, as the screen sent it. The model reads it as a `<form>` block before the text.
 */
export const MessageFormSchema = z.object({ callId: ToolCallIdParamSchema, title: z.string().max(FORM_TITLE_MAX), action: ActionSchema });
export type MessageForm = z.infer<typeof MessageFormSchema>;

/** Who said a message, when it was spoken hands-free by someone other than the owner, let in by them (docs/hands-free.md, Grants). */
export const MessageSpeakerSchema = z.object({ name: z.string().max(60), owner: z.literal(false) });
export type MessageSpeaker = z.infer<typeof MessageSpeakerSchema>;

/**
 * How a message's voice matched, as hands-free tells it: who (the owner, a person known, someone else, or not known),
 * the person's name, and the match (0 to 1): to the owner's clips for the owner and others, to the person's for a person.
 * `short`: under a second of speech, so a guess. Shown on the message, for tuning (docs/hands-free.md).
 */
export const MessageVoiceSchema = z.object({
    who: z.enum(['owner', 'person', 'other', 'unknown']),
    name: z.string().max(60).nullable(),
    score: z.number().min(-1).max(1),
    short: z.boolean()
});
export type MessageVoice = z.infer<typeof MessageVoiceSchema>;

/**
 * The device a message was said on (docs/android.md): a paired phone's voice turn, handled on the server. Its id and its
 * name as it was then ("Pixel 6"); in place of the screen a browser's message carries.
 */
export const MessageDeviceSchema = z.object({ id: IdSchema, name: z.string().max(60) });
export type MessageDevice = z.infer<typeof MessageDeviceSchema>;

/**
 * The messenger a message was written on (docs/messengers.md): Telegram, its name and icon as they were then, and the message's id
 * there (`<chat>:<message_id>`, so one handed twice is answered once). `forwarded`: someone else's words, forwarded by
 * the owner, given to the model as untrusted text. Only the server sets it, as `device`.
 */
export const MessageMessengerSchema = z.object({
    id: z.string().max(40),
    name: z.string().max(60),
    icon: z.string().max(16).optional(),
    ref: z.string().max(200),
    forwarded: z.object({ name: z.string().max(120) }).optional()
});
export type MessageMessenger = z.infer<typeof MessageMessengerSchema>;

/** A phrase someone else said near Jarvis since the owner's last message: who (null: a voice not known), what, when, and the voice's match. */
export const HeardLineSchema = z.object({ name: z.string().max(60).nullable(), text: z.string().max(HEARD_TEXT_MAX), at: IsoDate, score: z.number().min(-1).max(1).optional() });
export type HeardLine = z.infer<typeof HeardLineSchema>;

/** Who wrote a message: the user, or Jarvis. The names the model API uses. */
export const ConversationRoleSchema = z.enum(['user', 'assistant']);

export type ConversationRole = z.infer<typeof ConversationRoleSchema>;

/**
 * How a reply went (docs/conversations.md, Reply stats). Jarvis times it itself; the token counts and the speed come from
 * the engine when it reports them (`usage`, and llama.cpp's `timings`), and the context size from the model's settings.
 */
export const ReplyStatsSchema = z.object({
    /** From sending the request to the last word, in ms. */
    durationMs: z.number().nonnegative(),
    /** From sending the request to the first word, in ms: the wait (loading the model, reading the prompt). */
    firstTokenMs: z.number().nonnegative().optional(),
    /** Tokens read: the whole conversation sent, as the model counts it. */
    inputTokens: z.int().nonnegative().optional(),
    /** Tokens written: this reply. */
    outputTokens: z.int().nonnegative().optional(),
    /** Writing speed, in tokens per second: the engine's own measure when it gives one, else output tokens over the time spent writing. */
    tokensPerSecond: z.number().nonnegative().optional(),
    /** The model's context window, in tokens; with `inputTokens + outputTokens`, how full it is. */
    contextSize: z.int().positive().optional(),
    /** How long the model spent thinking, in ms: from each first word of its thinking to what came after it, added up. */
    thinkingMs: z.number().nonnegative().optional()
});

export type ReplyStats = z.infer<typeof ReplyStatsSchema>;

/** What a part of the context is (docs/conversations.md, Context breakdown). */
export const CONTEXT_PART_KEYS = ['instructions', 'agent', 'memory', 'toolNotes', 'skills', 'toolDefinitions', 'messages', 'files', 'screen', 'replies', 'toolCalls'] as const;

export type ContextPartKey = (typeof CONTEXT_PART_KEYS)[number];

/** How much of the context one part takes, in bytes of text. */
export interface ContextPart {
    key: ContextPartKey;
    bytes: number;
}

/** What the next reply would read, by part (`GET /assistant/conversation/:id/context`); parts that are empty are left out. */
export interface ContextBreakdown {
    parts: ContextPart[];
    /** All the parts added up. */
    bytes: number;
}

/** One message: text, as written. The client formats it as Markdown when it shows it. */
export const ConversationMessageSchema = z.object({
    _id: IdSchema,
    role: ConversationRoleSchema,
    text: z.string().max(REPLY_MAX),
    createdAt: IsoDate,
    /** A reply: the model that wrote it (`<engine>/<model>`). */
    model: z.string().max(240).optional(),
    /** A reply: how hard the model was asked to think (docs/effort-and-sampling.md); absent: nothing was sent. */
    effort: EffortSchema.optional(),
    /** A reply: the temperature it was written with; absent: the model's own. */
    temperature: TemperatureSchema.optional(),
    /** A reply: the agent it was written as, as it was then. */
    agent: ReplyAgentSchema.optional(),
    /** A reply cut short: stopped by the user, or the model failed part-way. */
    stopped: z.boolean().optional(),
    /** A reply: its timing and token counts. */
    stats: ReplyStatsSchema.optional(),
    /** A reply: what the model thought before it answered (`reasoning_content`), its rounds' thinking joined by a blank line. Never spoken or sent back. */
    thinking: z.string().max(REPLY_MAX).optional(),
    /** A reply: the tools it called, in order (docs/tools.md, What is saved). */
    tools: z.array(ToolCallRecordSchema).max(TOOL_CALLS_MAX).optional(),
    /** The user's: the files sent with it (docs/attachments.md), as they were then. */
    attachments: z.array(AttachmentSchema).max(MESSAGE_ATTACHMENTS_MAX).optional(),
    /** The user's, when it was spoken: the recordings of its dictations (docs/dictation.md), by id. */
    dictations: z.array(IdSchema).max(MESSAGE_DICTATIONS_MAX).optional(),
    /** The user's, sent from the bubble: what was on the screen and selected (docs/bubble.md). */
    screen: ScreenContextSchema.optional(),
    /** The user's, said hands-free by someone the owner let in (docs/hands-free.md): who. Absent: the owner. */
    speaker: MessageSpeakerSchema.optional(),
    /** The user's, said hands-free: how its voice matched (the owner's too). */
    voice: MessageVoiceSchema.optional(),
    /** The user's, said hands-free: what others said nearby since the last message (docs/hands-free.md). */
    heard: z.array(HeardLineSchema).max(MESSAGE_HEARD_MAX).optional(),
    /** The user's, said on a paired device (a phone), whose voice turn the server handled: which. */
    device: MessageDeviceSchema.optional(),
    /** The user's, written on a messenger (Telegram), whose reply the server sent back there: which, and the message's id there. */
    messenger: MessageMessengerSchema.optional(),
    /** The user's: a form answered after its call expired (docs/a2ui.md). */
    form: MessageFormSchema.optional()
});

export type ConversationMessage = z.infer<typeof ConversationMessageSchema>;

/** A conversation, with all its messages: what its file holds. */
export const ConversationSchema = z.object({
    _id: IdSchema,
    /** Empty until named: the list shows the first message instead. */
    title: z.string().trim().max(TITLE_MAX),
    pinned: z.boolean(),
    /** The model that replies (`<engine>/<model>`); absent: the agent's model, else `ai.defaultModel`, at the time. */
    model: z.string().max(240).optional(),
    /** The agent that replies; absent (or deleted): the default agent. */
    agent: IdSchema.optional(),
    /** How hard the model thinks (docs/effort-and-sampling.md); absent: the agent's, else the model's default. */
    effort: EffortSchema.optional(),
    /** The temperature; absent: the agent's, else the model's. */
    temperature: TemperatureSchema.optional(),
    createdAt: IsoDate,
    /** When its last message was added, or it was renamed. Pinning doesn't change it. */
    updatedAt: IsoDate,
    messages: z.array(ConversationMessageSchema)
});

export type Conversation = z.infer<typeof ConversationSchema>;

/** A conversation in the list: no messages. */
export interface ConversationSummary {
    _id: Id;
    title: string;
    pinned: boolean;
    createdAt: Date;
    updatedAt: Date;
    messageCount: number;
    /** The first message from the user, cut to `PREVIEW_MAX` characters; empty when there is none. */
    preview: string;
}

/** The fields a rename, a pin or a model change changes. */
export interface ConversationChange {
    title?: string;
    pinned?: boolean;
    /** null: no model of its own (the agent's, else the default). */
    model?: string | null;
    agent?: Id;
    /** null: none of its own (the agent's, else the model's). */
    effort?: Effort | null;
    temperature?: number | null;
    updatedAt?: Date;
}

/** What the list shows of a conversation's first message from the user: its text on one line, cut to `PREVIEW_MAX`; only files, their names. */
export function previewOf(message: ConversationMessage | undefined): string {
    const first = message?.text || (message?.attachments ?? []).map((attachment) => attachment.name).join(', ');
    const flat = first.replace(/\s+/g, ' ').trim();
    return flat.length > PREVIEW_MAX ? `${flat.slice(0, PREVIEW_MAX - 1)}…` : flat;
}

/** The summary of a conversation, for the list. */
export function summarizeConversation(conversation: Conversation): ConversationSummary {
    return {
        _id: conversation._id,
        title: conversation.title,
        pinned: conversation.pinned,
        createdAt: new Date(conversation.createdAt),
        updatedAt: new Date(conversation.updatedAt),
        messageCount: conversation.messages.length,
        preview: previewOf(conversation.messages.find((item) => item.role === 'user'))
    };
}

// Request bodies.

/**
 * Sending to a conversation: the message, the files that go with it (uploaded first, by id), the dictations it was
 * spoken in, the screen it was sent from, and whether to speak the reply. The text may be empty when there are files (the model checks: `api.conversation.emptyMessage`).
 */
export const ConversationMessageCreateSchema = z.object({
    text: z.string().trim().max(MESSAGE_MAX),
    attachments: z.array(IdSchema).max(MESSAGE_ATTACHMENTS_MAX).optional(),
    /** The dictations it was spoken in, by id: it is marked as spoken, and their recordings linked. */
    dictations: z.array(IdSchema).max(MESSAGE_DICTATIONS_MAX).optional(),
    /** What the user has on the screen as they send it (the bubble, docs/bubble.md); saved on the message. */
    screen: ScreenContextSchema.optional(),
    /** Hands-free (docs/hands-free.md): who said it, when not the owner, and what others said nearby; saved on the message. */
    speaker: MessageSpeakerSchema.optional(),
    voice: MessageVoiceSchema.optional(),
    heard: z.array(HeardLineSchema).max(MESSAGE_HEARD_MAX).optional(),
    /** A form answered after its call expired (docs/a2ui.md): the call and the answer, checked against the form as it was. */
    form: z.object({ callId: ToolCallIdParamSchema, action: ActionSchema }).optional(),
    speak: z.boolean().optional()
});

export type ConversationMessageCreate = z.infer<typeof ConversationMessageCreateSchema>;

/**
 * A message as the server itself sends it: a device's voice turn (docs/android.md) adds the device it was said on, a
 * messenger (docs/messengers.md) the messenger it was written on. Not part of the routes' bodies: only the server says
 * a message came from a device or a messenger.
 */
export type ConversationMessageInput = ConversationMessageCreate & { device?: MessageDevice; messenger?: MessageMessenger };

/**
 * Asking again for a reply: whether to speak it, and, when it replaces a stopped reply, whether to go on from it (its
 * thinking, tool calls and text given to the model as notes) rather than start over. The body may be empty.
 */
export const ConversationRetrySchema = z.object({ speak: z.boolean().optional(), goOn: z.boolean().optional() });

export type ConversationRetry = z.infer<typeof ConversationRetrySchema>;

/** Creating a conversation: its first message, and the agent, model, effort and temperature to reply with (absent: the defaults). */
export const ConversationCreateSchema = ConversationMessageCreateSchema.extend({
    model: ModelRefSchema.optional(),
    agent: IdSchema.optional(),
    effort: EffortSchema.optional(),
    temperature: TemperatureSchema.optional()
});

export type ConversationCreate = z.infer<typeof ConversationCreateSchema>;

/**
 * A rename, a pin, another model, effort or temperature (`null` clears either), or another agent, which clears the
 * conversation's model, effort and temperature: the agent's apply.
 */
export const ConversationUpdateSchema = z
    .object({
        title: z.string().trim().max(TITLE_MAX),
        pinned: z.boolean(),
        model: ModelRefSchema,
        agent: IdSchema,
        effort: EffortSchema.nullable(),
        temperature: TemperatureSchema.nullable()
    })
    .partial();

export type ConversationUpdate = z.infer<typeof ConversationUpdateSchema>;

/**
 * PUT /assistant/conversation/last: the conversation opened last, on any screen or device (docs/conversations.md, The
 * last conversation opened); null: New, a fresh one to come.
 */
export const LastConversationSchema = z.object({ conversation: IdSchema.nullable() }).strict();
export type LastConversation = z.infer<typeof LastConversationSchema>;
