// Messengers (docs/messengers.md): a messaging app the owner talks to Jarvis through (Telegram; WhatsApp later). A plugin
// that has one returns it from `create` (`messengers`, beside `channels`): it only moves messages. The core answers them:
// who may talk, which conversation, the queue, the commands, the reply, asking before acting, the voice notes.

/** A message that came in, as the plugin hands it to Jarvis. */
export interface MessengerMessage {
    /** Its id on the messenger, unique there (`<chat>:<message_id>`): a message handed twice is answered once. */
    ref: string;
    /** Where it was written (Telegram's chat id): where the reply goes. */
    chat: string;
    /** Who wrote it. `owner` only for the account the owner paired on the plugin's card; the plugin decides, nobody else. */
    from: { id: string; name: string; owner: boolean };
    /** When it was written, as the messenger says. */
    at: Date;
    /** Its text; empty for a voice note. */
    text: string;
    /** Forwarded from someone else (Telegram's `forward_origin`): their words, not the owner's. */
    forwarded?: { name: string };
    /** A voice note: its bytes as sent (Ogg Opus on Telegram and WhatsApp), `text` empty. */
    voice?: { data: Uint8Array; type: string; seconds: number };
    // Later (a seam, not built): files?: …
}

/** An answer to a question, from its buttons: Allow, Always (where offered) or Deny. */
export type MessengerAnswer = 'allow' | 'always' | 'deny';

/** What the plugin calls. */
export interface MessengerHandlers {
    /**
     * A message came in. Resolves once it is saved in its conversation (not after the reply), or taken into the chat's
     * line when another is being answered (so a button pressed meanwhile isn't held behind it): the plugin confirms it then.
     */
    received(message: MessengerMessage): Promise<void>;
    /** A button under a question was pressed. Resolves to whether it was still waiting. */
    answered(question: string, answer: MessengerAnswer): Promise<boolean>;
}

/** A tool call waiting for the owner, as the plugin shows it. */
export interface MessengerQuestion {
    /** Short (Telegram's button data is 64 bytes at most): the core's own id for it, given back in `answered`. */
    id: string;
    /** What the tool will do, as the screens show it ("Send the mail to Bob"). */
    summary: string;
    /** The third button's label ("Always allow ffmpeg"), when the call offers Always. */
    always?: string;
}

/** How a question ended: answered here or on a screen, not answered in time, or the reply was stopped. */
export type MessengerOutcome = 'allowed' | 'denied' | 'expired' | 'stopped';

/** When a reply is also sent as a voice note: only to a voice note (`voice`), always, or never (`off`). */
export const VOICE_REPLIES = ['voice', 'always', 'off'] as const;
export type VoiceReplies = (typeof VOICE_REPLIES)[number];

export interface MessengerAbilities {
    /** Buttons under a message. Without: a question is answered by writing yes or no. */
    buttons: boolean;
    /** "typing…" can be shown. */
    typing: boolean;
    /** Voice notes in and out. Without: a voice note is answered "I can only read text here." */
    voice: boolean;
}

export interface Messenger {
    /** On a message's `messenger`: `telegram`. */
    readonly id: string;
    readonly name: string;
    /** An emoji. */
    readonly icon: string;
    readonly abilities: MessengerAbilities;
    /** Starts handing over messages. Doesn't wait for the network. */
    start(handlers: MessengerHandlers): void;
    stop(): Promise<void>;
    /** Sends a reply: Jarvis's Markdown, rendered in the messenger's format and split to fit by the plugin. Throws an `Error` in words. */
    send(chat: string, markdown: string): Promise<string[]>;
    /** Sends a voice note (Ogg Opus), after the reply's text. Throws an `Error` in words. */
    sendVoice?(chat: string, audio: Uint8Array, seconds: number): Promise<string>;
    /** When a reply is also sent as a voice note (its plugin's setting); absent: only to a voice note. */
    voiceReplies?(): VoiceReplies;
    /** Shows "typing…" (or, with `voice`, "recording a voice message…") for a few seconds. Never throws. */
    typing(chat: string, voice?: boolean): Promise<void>;
    /** Asks a question, with Allow, Deny (and Always) buttons where it has them. Resolves to what it sent. */
    ask(chat: string, question: MessengerQuestion): Promise<string[]>;
    /** The question was settled (here, on a screen, timed out, stopped): what it sent is changed to say so. Never throws. */
    settled(chat: string, refs: string[], outcome: MessengerOutcome): Promise<void>;
}
