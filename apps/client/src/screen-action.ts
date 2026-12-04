import type { Id, ScreenActionOutcome, ToolCallView } from '@jarvis/api';
import { SCREEN_ACT_TOOL, SCREEN_ACTION_RESULT_MAX, SCREEN_PROVIDER_ID, screenActionProblem } from '@jarvis/shared';
import { pageShowing, type DescribeScreen } from './screen.ts';

// Actions on a page (docs/bubble.md, Step 5): a `screen__act` call waits on the server for the tab that sent the message.
// The bubble gives this each of the reply's calls; a `screen__act` one is run on the page the message was sent from, if it
// is still the one showing, and what it did (or why it didn't) is posted back, which the model reads as the call's result.

/** Posts the tab's answer to a call: `api.conversation.actionResult`. */
export type PostAction = (conversationId: Id, callId: string, outcome: ScreenActionOutcome) => Promise<unknown>;

/**
 * Follows one reply's calls for the page captured as its message was sent (`capturePage`): runs each `screen__act` call
 * once, as it starts, and posts its outcome. A post that fails (the call stopped waiting) is let go: the model was told.
 */
export function followActions(page: DescribeScreen | null, post: PostAction): (call: ToolCallView, conversationId: Id) => void {
    const ran = new Set<string>();
    return (call, conversationId) => {
        if (call.provider !== SCREEN_PROVIDER_ID || call.tool !== SCREEN_ACT_TOOL || call.status !== 'running' || ran.has(call.id)) return;
        ran.add(call.id);
        void runAction(call.args, page)
            .then((outcome) => post(conversationId, call.id, outcome))
            .catch(() => undefined);
    };
}

/** Runs a `screen__act` call's action (its arguments as JSON text) on `page`: what it did, or why it didn't. */
export async function runAction(args: string, page: DescribeScreen | null): Promise<ScreenActionOutcome> {
    if (!page || !pageShowing(page)) return { error: 'That page isn’t open any more: nothing was done.' };
    let parsed: { action?: unknown; args?: unknown };
    try {
        parsed = JSON.parse(args || '{}') as { action?: unknown; args?: unknown };
    } catch {
        return { error: 'The arguments were not valid JSON: nothing was done.' };
    }
    const id = typeof parsed.action === 'string' ? parsed.action.trim() : '';
    const screen = page();
    const actions = screen && 'actions' in screen ? (screen.actions ?? []) : [];
    const action = actions.find((item) => item.id === id);
    if (!action) return { error: `The page has no action "${id}" now. Its actions: ${actions.map((item) => item.id).join(', ') || 'none'}.` };
    const given = typeof parsed.args === 'object' && parsed.args !== null ? (parsed.args as Record<string, unknown>) : {};
    const problem = screenActionProblem(action, given);
    if (problem) return { error: `${problem} Nothing was done.` };
    try {
        return { result: cut((await action.run(given)).trim() || 'Done.') };
    } catch (error) {
        return { error: cut((error instanceof Error ? error.message : String(error)).trim() || 'It failed: nothing was done.') };
    }
}

/** A text within what the server takes. */
function cut(text: string): string {
    return text.length > SCREEN_ACTION_RESULT_MAX ? `${text.slice(0, SCREEN_ACTION_RESULT_MAX - 1)}…` : text;
}
