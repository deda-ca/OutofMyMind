import z from 'zod';
import { IdSchema, IsoDate, type Id } from './common.ts';

// A conversation with Jarvis (docs/conversations.md). Each is kept in its own file, `<data>/conversations/<id>.json`,
// through these schemas: dates are `Date`s in memory and ISO strings in the file.

/** The longest message, in characters. */
export const MESSAGE_MAX = 32_000;
/** The longest title, in characters. */
export const TITLE_MAX = 120;
/** The longest preview in the list (the first message, cut), in characters. */
export const PREVIEW_MAX = 120;

/** Who wrote a message: the user, or Jarvis. The names the model API uses. */
export const ConversationRoleSchema = z.enum(['user', 'assistant']);

export type ConversationRole = z.infer<typeof ConversationRoleSchema>;

/** One message: text, as written. The client formats it as Markdown when it shows it. */
export const ConversationMessageSchema = z.object({
    _id: IdSchema,
    role: ConversationRoleSchema,
    text: z.string().max(MESSAGE_MAX),
    createdAt: IsoDate
});

export type ConversationMessage = z.infer<typeof ConversationMessageSchema>;

/** A conversation, with all its messages: what its file holds. */
export const ConversationSchema = z.object({
    _id: IdSchema,
    /** Empty until named: the list shows the first message instead. */
    title: z.string().trim().max(TITLE_MAX),
    pinned: z.boolean(),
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

/** The fields a rename or a pin changes. */
export interface ConversationChange {
    title?: string;
    pinned?: boolean;
    updatedAt?: Date;
}

/** The summary of a conversation, for the list. */
export function summarizeConversation(conversation: Conversation): ConversationSummary {
    const first = conversation.messages.find((message) => message.role === 'user')?.text ?? '';
    const flat = first.replace(/\s+/g, ' ').trim();
    return {
        _id: conversation._id,
        title: conversation.title,
        pinned: conversation.pinned,
        createdAt: new Date(conversation.createdAt),
        updatedAt: new Date(conversation.updatedAt),
        messageCount: conversation.messages.length,
        preview: flat.length > PREVIEW_MAX ? `${flat.slice(0, PREVIEW_MAX - 1)}…` : flat
    };
}

// Request bodies.

/** Creating a conversation and sending to one take the same body: the message. */
export const ConversationMessageCreateSchema = z.object({ text: z.string().trim().min(1).max(MESSAGE_MAX) });

export type ConversationMessageCreate = z.infer<typeof ConversationMessageCreateSchema>;

/** A rename or a pin. */
export const ConversationUpdateSchema = z.object({ title: z.string().trim().max(TITLE_MAX), pinned: z.boolean() }).partial();

export type ConversationUpdate = z.infer<typeof ConversationUpdateSchema>;
