// The rule for following the conversation opened last when it changes elsewhere (another screen, the phone): docs/conversations.md,
// The last conversation opened. Kept apart from `conversations.ts` so it can be tested on its own.

type Id = number;

/** What the screen is doing when the change arrives. */
export interface FollowState {
    /** The conversation shown (in Conversations, or the bubble's); null: a new one. */
    showing: Id | null;
    /** A reply is being written. */
    sending: boolean;
    /** Something is in the message box (text or files): you are typing. */
    typing: boolean;
}

/**
 * Whether Conversations moves to the new last conversation: only when it was showing the previous last one (you weren't
 * reading another on purpose), you aren't typing, and no reply is being written, so a conversation is never pulled away
 * mid-message.
 */
export function pageFollows(state: FollowState, previous: Id | null, next: Id | null): boolean {
    return previous !== next && state.showing !== next && state.showing === previous && !state.typing && !state.sending;
}

/** Whether the bubble (Conversations not open) moves to it: always, unless a reply is being written in the one it shows. */
export function bubbleFollows(state: Pick<FollowState, 'showing' | 'sending'>, previous: Id | null, next: Id | null): boolean {
    return previous !== next && state.showing !== next && !state.sending;
}
