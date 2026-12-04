// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, type App } from 'vue';
import type { ToolCallView } from '@jarvis/api';
import { capturePage, currentScreen, useScreen, type DescribeScreen, type PageAction } from '../src/screen.ts';
import { followActions } from '../src/screen-action.ts';

// Actions on a page (docs/bubble.md, Step 5): the bubble follows a reply's calls and runs each `screen__act` call on the
// page the message was sent from, posting what it did, or why it didn't, for the call waiting on the server.

describe('a page’s actions', () => {
    let apps: App[] = [];

    afterEach(() => {
        for (const app of apps) app.unmount();
        apps = [];
    });

    /** Mounts a page that describes itself with `actions`. */
    function showPage(actions: PageAction[]): DescribeScreen {
        let describe: DescribeScreen | null = null;
        const Page = defineComponent({
            setup() {
                describe = () => ({ app: 'todo', title: 'To-do › Home', actions });
                useScreen(describe);
                return () => null;
            }
        });
        const app = createApp(Page);
        app.mount(document.createElement('div'));
        apps.push(app);
        return describe!;
    }

    const call = (args: Record<string, unknown>, extra: Partial<ToolCallView> = {}): ToolCallView => ({
        id: 'call_1',
        round: 1,
        at: 0,
        provider: 'screen',
        tool: 'act',
        args: JSON.stringify(args),
        result: '',
        isError: false,
        durationMs: 0,
        status: 'running',
        providerName: 'Screen',
        providerIcon: '🧭',
        ...extra
    });

    const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

    it('are sent without their run, within the limits', () => {
        showPage([{ id: 'fold', about: 'Folds one heading.', args: { heading: { type: 'number', about: 'its id' } }, run: () => 'Folded.' }]);
        expect(currentScreen()).toEqual({ app: 'todo', title: 'To-do › Home', actions: [{ id: 'fold', about: 'Folds one heading.', args: { heading: { type: 'number', about: 'its id' } } }] });
    });

    it('runs a screen__act call once, as it starts, and posts what it did', async () => {
        const run = vi.fn((args: Record<string, unknown>) => `Folded heading ${String(args.heading)}.`);
        showPage([{ id: 'fold', about: 'Folds one heading.', args: { heading: { type: 'number', about: 'its id' } }, run }]);
        const post = vi.fn(async () => undefined);
        const follow = followActions(capturePage(), post);
        follow(call({ action: 'fold', args: { heading: 3 } }), 9);
        follow(call({ action: 'fold', args: { heading: 3 } }), 9);
        follow(call({ action: 'fold', args: { heading: 3 } }, { status: 'done' }), 9);
        follow(call({ place: 'todo' }, { id: 'call_2', tool: 'open' }), 9);
        await settled();
        expect(run).toHaveBeenCalledTimes(1);
        expect(post).toHaveBeenCalledExactlyOnceWith(9, 'call_1', { result: 'Folded heading 3.' });
    });

    it('posts an action’s error as an error, and arguments that don’t fit without running it', async () => {
        const run = vi.fn((): string => {
            throw new Error('There is no heading 12.');
        });
        showPage([{ id: 'fold', about: 'Folds one heading.', args: { heading: { type: 'number', about: 'its id' } }, run }]);
        const post = vi.fn(async () => undefined);
        const follow = followActions(capturePage(), post);
        follow(call({ action: 'fold', args: { heading: 12 } }), 9);
        follow(call({ action: 'fold', args: { heading: 'Work' } }, { id: 'call_2' }), 9);
        follow(call({ action: 'sort' }, { id: 'call_3' }), 9);
        await settled();
        expect(run).toHaveBeenCalledTimes(1);
        expect(post).toHaveBeenCalledWith(9, 'call_1', { error: 'There is no heading 12.' });
        expect(post).toHaveBeenCalledWith(9, 'call_2', { error: "fold's heading must be a number (its id). Nothing was done." });
        expect(post).toHaveBeenCalledWith(9, 'call_3', { error: 'The page has no action "sort" now. Its actions: fold.' });
    });

    it('doesn’t run on another page than the one the message was sent from', async () => {
        const first = vi.fn(() => 'Folded.');
        showPage([{ id: 'fold-all', about: 'Folds all.', run: first }]);
        const post = vi.fn(async () => undefined);
        const follow = followActions(capturePage(), post);
        // Another page is open now (screen__open moved the tab).
        showPage([{ id: 'fold-all', about: 'Folds all.', run: vi.fn(() => 'Folded.') }]);
        follow(call({ action: 'fold-all' }), 9);
        await settled();
        expect(first).not.toHaveBeenCalled();
        expect(post).toHaveBeenCalledWith(9, 'call_1', { error: 'That page isn’t open any more: nothing was done.' });
    });
});
