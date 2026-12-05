import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ScreenAction } from '@jarvis/shared';
import { ScreenProvider, type ScreenBackend } from '../../src/tools/index.ts';

// The Screen tool (docs/bubble.md, Step 3: opening places): screen__open checks a place exists and says what it opened;
// its description lists the to-do lists and the screens as they are now.

const signal = new AbortController().signal;

describe('Screen', () => {
    let dir: string;
    let plugins: string[];
    let screen: ScreenProvider;
    const backend: ScreenBackend = {
        lists: async () => [
            { _id: 1, name: 'Home', icon: '🏠' },
            { _id: 2, name: 'Work', icon: '' }
        ],
        conversation: async (id) => (id === 7 ? { title: 'Trip plans' } : id === 8 ? { title: '' } : null),
        plugins: () => plugins,
        act: async (conversationId, callId) => {
            acted.push(`${conversationId}:${callId}`);
            return answer;
        }
    };
    /** The calls `act` waited for, and what the tab answers. */
    let acted: string[];
    let answer: { result: string } | { error: string };

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-screen-'));
        fs.mkdirSync(path.join(dir, 'lists'));
        fs.writeFileSync(path.join(dir, 'lists/shopping-list.md'), '- milk\n');
        fs.writeFileSync(path.join(dir, 'notes.txt'), 'hi\n');
        plugins = [];
        acted = [];
        answer = { result: 'Folded Groceries.' };
        screen = new ScreenProvider(dir, () => backend);
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    const open = async (args: Record<string, unknown>) => {
        const outcome = await screen.tools()[0]!.run(args, { signal });
        return { text: outcome.text, isError: outcome.isError ?? false };
    };

    it('is two tools, open and act, that only read', () => {
        expect(screen.tools().map((tool) => [tool.name, tool.effect, tool.external])).toEqual([
            ['open', 'read', false],
            ['act', 'read', false]
        ]);
    });

    it('describes the to-do lists with their ids and the screens, those of plugins turned off left out', async () => {
        const description = await screen.tools()[0]!.describe!();
        expect(description).toContain('To-do lists: Home (1), Work (2).');
        expect(description).toContain('assistant-schedule (timers, alarms, reminders and tasks)');
        expect(description).toContain('system-log');
        expect(description).not.toContain('assistant-browser');
        plugins = ['browser'];
        expect(await screen.tools()[0]!.describe!()).toContain('assistant-browser');
    });

    it('opens a to-do list by its id, and the master to-do', async () => {
        expect(await open({ place: 'todo', list: 2 })).toEqual({ text: 'Opened: the to-do list Work.', isError: false });
        expect(await open({ place: 'todo' })).toEqual({ text: 'Opened: the master to-do.', isError: false });
        expect(await open({ place: 'todo', list: 9 })).toEqual({ text: 'There is no to-do list 9. The lists: Home (1), Work (2).', isError: true });
    });

    it('opens a file by its path, adding .md as the Workspace tools do, and names files like one that isn’t there', async () => {
        expect(await open({ place: 'file', path: 'lists/shopping-list' })).toEqual({ text: 'Opened: lists/shopping-list.md.', isError: false });
        expect(await open({ place: 'file', path: './notes.txt' })).toEqual({ text: 'Opened: notes.txt.', isError: false });
        expect(await open({ place: 'file', path: 'shopping.md' })).toEqual({ text: 'There is no file "shopping.md". Files with a name like it: lists/shopping-list.md.', isError: true });
        expect((await open({ place: 'file', path: 'nothing-like-it' })).text).toBe('There is no file "nothing-like-it.md". Find it with workspace__search or workspace__list.');
        expect((await open({ place: 'file', path: 'lists//shopping-list.md' })).text).toBe('Use the file’s path as the Workspace tools give it: "lists/shopping-list.md".');
        expect((await open({ place: 'file', path: '../secret.md' })).isError).toBe(true);
        expect((await open({ place: 'file', path: 'lists.md' })).isError).toBe(true);
        expect((await open({ place: 'file' })).isError).toBe(true);
    });

    it('opens a conversation by its id', async () => {
        expect(await open({ place: 'conversation', id: 7 })).toEqual({ text: 'Opened: the conversation “Trip plans”.', isError: false });
        expect(await open({ place: 'conversation', id: 8 })).toEqual({ text: 'Opened: conversation 8.', isError: false });
        expect(await open({ place: 'conversation', id: 3 })).toEqual({ text: 'There is no conversation 3.', isError: true });
        expect((await open({ place: 'conversation' })).isError).toBe(true);
    });

    it('opens a menu screen by its route name, not one whose plugin is off, and lists the places for one it doesn’t know', async () => {
        expect(await open({ place: 'assistant-schedule' })).toEqual({ text: 'Opened: the assistant-schedule screen.', isError: false });
        expect(await open({ place: 'assistant-browser' })).toEqual({ text: 'assistant-browser can’t be opened: its plugin is turned off.', isError: true });
        const unknown = await open({ place: 'schedules' });
        expect(unknown.isError).toBe(true);
        expect(unknown.text).toContain('There is no place "schedules". A place is "todo", "file", "conversation", or a screen: assistant-conversation,');
        expect(unknown.text).not.toContain('assistant-browser');
    });

    describe('act (Step 5: actions on a page)', () => {
        const actions: ScreenAction[] = [
            { id: 'fold-all', about: 'Folds every heading.' },
            { id: 'fold', about: 'Folds one heading.', args: { heading: { type: 'number', about: 'the heading’s id' } } }
        ];
        const act = async (args: Record<string, unknown>, context: { conversationId?: number; callId?: string } = { conversationId: 4, callId: 'call_1' }) => {
            const outcome = await screen.actTool(actions).run(args, { signal, ...context });
            return { text: outcome.text, isError: outcome.isError ?? false };
        };

        it('lists the page’s actions in its description, and offers only their ids', () => {
            const tool = screen.actTool(actions);
            expect(tool).toMatchObject({ name: 'act', effect: 'read' });
            expect(tool.description).toContain('never data');
            expect(tool.description).toContain('- fold-all: Folds every heading.');
            expect(tool.description).toContain('- fold { heading: number, the heading’s id }: Folds one heading.');
            expect((tool.parameters.properties as Record<string, { enum?: string[] }>).action!.enum).toEqual(['fold-all', 'fold']);
        });

        it('waits for the tab that sent the message, and gives its result', async () => {
            expect(await act({ action: 'fold', args: { heading: 3 } })).toEqual({ text: 'Folded Groceries.', isError: false });
            expect(acted).toEqual(['4:call_1']);
            answer = { error: 'There is no heading 3.' };
            expect(await act({ action: 'fold', args: { heading: 3 } })).toEqual({ text: 'There is no heading 3.', isError: true });
        });

        it('refuses an action the page doesn’t have, with its list, and arguments that don’t fit, without waiting', async () => {
            expect(await act({ action: 'sort' })).toEqual({ text: 'The page has no action "sort". Its actions: fold-all, fold.', isError: true });
            expect(await act({ action: 'fold', args: { heading: 'Groceries' } })).toEqual({ text: "fold's heading must be a number (the heading’s id). Nothing was done.", isError: true });
            expect(await act({ action: 'fold-all' }, {})).toMatchObject({ isError: true });
            expect(acted).toEqual([]);
        });

        it('has no actions as the Tools screen lists it', async () => {
            expect(await screen.tools()[1]!.run({ action: 'fold-all' }, { signal })).toMatchObject({ isError: true });
        });
    });
});
