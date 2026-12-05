import { afterEach, describe, expect, it } from 'vitest';

import { startTestServer, type TestServer } from './helpers.ts';
import { TodoProvider } from '../src/tools/index.ts';
import type { ChangeSummary, TodoBoardView, TodoListDetail, TodoListsView, TodoMasterView, TodoStagesView } from '../src/types/index.ts';

// To-do lists through the API and the To-do tools (docs/todos.md). The rules are tested in tests/models/todo.test.ts.

let t: TestServer | null = null;

afterEach(async () => {
    await t?.close();
    t = null;
});

async function signedIn(): Promise<{ t: TestServer; headers: Record<string, string> }> {
    t = await startTestServer();
    const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
    const jwt = ((await (await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } })).json()) as { jwt: string }).jwt;
    return { t, headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' } };
}

const tool = (provider: TodoProvider, name: string, args: Record<string, unknown>) =>
    provider
        .tools()
        .find((item) => item.name === name)!
        .run(args, { signal: new AbortController().signal, conversationId: 5 });

describe('To-do tools', () => {
    it('adds to a list under a new heading, reads it back, ticks it off by name, and the master follows', async () => {
        const { t } = await signedIn();
        const provider = new TodoProvider(() => t.server.model.todo);
        expect((await tool(provider, 'read', {})).text).toMatch(/^There are no to-do lists yet/);
        expect((await tool(provider, 'add', { list: 'Home', title: 'x' })).text).toMatch(/^There is no list "Home"\. The lists: none yet/);
        expect((await tool(provider, 'organize', { action: 'createList', list: 'Home', icon: '🏠' })).text).toBe('Made the list "Home".');
        const added = await tool(provider, 'add', { list: 'home', heading: 'Repairs', title: 'Call Orkin', priority: 'high', due: 'this week', steps: ['Find the contract'] });
        expect(added.isError).toBeFalsy();
        expect(added.text).toMatch(
            /^Added to Home › Repairs \(a new heading\): "Call Orkin" \[id \d+\] · due (this week|the week ending) \(by Sunday \d+ \w+\) · high priority · steps 0\/1: 1\. \[ \] Find the contract\.$/
        );
        const [made] = (await t.server.model.todo.list((await t.server.model.todo.lists()).lists[0]!._id)).todos;
        expect(made!.createdBy).toEqual({ kind: 'conversation', id: 5 });
        expect((await tool(provider, 'read', { list: 'Home' })).text).toMatch(/^🏠 Home, by due day:\n\n## Repairs\n- "Call Orkin"/);
        expect((await tool(provider, 'read', { list: 'master' })).text).toMatch(/^(This week|Overdue|Today):\n- "Call Orkin" \[id \d+\] · in Home › Repairs/);
        expect((await tool(provider, 'change', { todo: 'orkin', tickSteps: ['1'], addNote: '877-819-5061' })).text).toMatch(/steps 1\/1: 1\. \[x\] Find the contract · notes: 877-819-5061\.$/);
        expect((await tool(provider, 'done', { todos: ['orkin'] })).text).toBe('Done: "Call Orkin" in Home');
        expect((await tool(provider, 'read', { list: 'master' })).text).toBe('The master to-do is empty: nothing open in the lists it shows.');
        expect((await tool(provider, 'done', { todos: ['orkin'], undo: true })).text).toBe('Opened again: "Call Orkin" in Home');
    });

    it('passes on what it can’t do, asks which when several match, and wants a yes to delete a list', async () => {
        const { t } = await signedIn();
        const provider = new TodoProvider(() => t.server.model.todo);
        await tool(provider, 'organize', { action: 'createList', list: 'Home' });
        await tool(provider, 'organize', { action: 'createList', list: 'Work' });
        expect(await tool(provider, 'add', { list: 'Home', title: 'x', due: 'soonish' })).toMatchObject({
            isError: true,
            text: expect.stringMatching(/^Not done: "soonish" isn't a due date I understand/)
        });
        await tool(provider, 'add', { list: 'Home', title: 'Buy milk' });
        await tool(provider, 'add', { list: 'Work', title: 'Buy paper' });
        expect(await tool(provider, 'done', { todos: ['buy'] })).toMatchObject({
            isError: true,
            text: expect.stringMatching(/^Several to-dos match "buy": "Buy milk" \[id \d+\] in Home; "Buy paper" \[id \d+\] in Work/)
        });
        expect((await tool(provider, 'organize', { action: 'deleteList', list: 'Work' })).text).toBe(
            '"Work" has 1 open to-dos. Deleting it deletes them all: ask the user, then call again with confirm true.'
        );
        expect((await tool(provider, 'organize', { action: 'deleteList', list: 'Work', confirm: true })).text).toBe('Deleted the list "Work" and its to-dos.');
    });

    it('sets which lists feed the master', async () => {
        const { t } = await signedIn();
        const provider = new TodoProvider(() => t.server.model.todo);
        for (const list of ['Home', 'Work', 'JustWash']) await tool(provider, 'organize', { action: 'createList', list });
        expect((await tool(provider, 'master', { only: ['work', 'home'] })).text).toBe('The master now shows Home, Work; left out: JustWash.');
        expect((await tool(provider, 'master', { include: ['justwash'], exclude: ['home'] })).text).toBe('The master now shows Work, JustWash; left out: Home.');
    });

    it('says what each does to data', () => {
        const provider = new TodoProvider(() => {
            throw new Error('unused');
        });
        expect(Object.fromEntries(provider.tools().map((item) => [item.name, item.effect]))).toEqual({
            read: 'read',
            add: 'write',
            change: 'write',
            done: 'write',
            delete: 'destructive',
            organize: 'write',
            master: 'write'
        });
    });
});

describe('To-do routes', () => {
    it('makes a list, adds and ticks a to-do, shows the master, imports a v1 file, and deletes', async () => {
        const { t, headers } = await signedIn();
        const call = async <T>(method: string, url: string, body?: unknown): Promise<{ status: number; json: T }> => {
            const response = await fetch(`${t.url}/assistant/todo${url}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
            return { status: response.status, json: (await response.json()) as T };
        };
        const { json: made } = await call<{ _id: number }>('POST', '/list', { name: 'Home' });
        expect((await call<{ key: string }>('POST', '/list', { name: 'home' })).json.key).toBe('api.todo.listTaken');
        expect((await call('PUT', `/list/${made._id}`, { headings: [{ name: 'Repairs' }], sort: 'priority' })).status).toBe(200);
        const { json: detail } = await call<TodoListDetail>('GET', `/list/${made._id}`);
        const headingId = detail.list.headings[0]!._id;
        const { json: todo } = await call<{ _id: number }>('POST', '/item', { listId: made._id, headingId, title: 'Tap', due: { day: '2020-01-01', within: 'day' } });
        expect((await call<TodoListsView>('GET', '/list')).json.lists).toMatchObject([{ name: 'Home', sort: 'priority', open: 1, overdue: 1 }]);
        expect((await call<TodoMasterView>('GET', '/master')).json.parts.find((part) => part.part === 'overdue')!.todos).toMatchObject([
            { title: 'Tap', listName: 'Home', headingName: 'Repairs', createdBy: { kind: 'screen' } }
        ]);
        expect((await call('PUT', `/item/${todo._id}`, { done: true })).status).toBe(200);
        expect((await call<TodoListDetail>('GET', `/list/${made._id}`)).json.todos[0]).toMatchObject({ done: true, doneAt: expect.any(String) });
        expect((await call<{ deleted: number }>('DELETE', `/list/${made._id}/done`)).json.deleted).toBe(1);
        expect((await call<{ key: string }>('PUT', '/item/999', { done: true })).json.key).toBe('api.todo.notFound');
        const { json: imported } = await call<TodoListDetail>('POST', '/list/import', { markdown: '# To-do\n## Health\n- [ ] Book doctor · added 2026-11-09 16:00 · [P1]' });
        expect(imported.list).toMatchObject({ name: 'To-do', headings: [{ name: 'Health' }], open: 1 });
        expect(imported.todos[0]).toMatchObject({ title: 'Book doctor', priority: 'high', createdBy: { kind: 'import' } });
        expect((await call('DELETE', `/list/${made._id}`)).status).toBe(200);
        expect((await call<TodoListsView>('GET', '/list')).json.lists.map((list) => list.name)).toEqual(['To-do']);
    });
});

describe('Stages and the Now board, by voice', () => {
    it('starts a to-do, puts one next and first, says what it waits on, reads the board a column at a time, and back to the list', async () => {
        const { t } = await signedIn();
        const provider = new TodoProvider(() => t.server.model.todo);
        await tool(provider, 'organize', { action: 'createList', list: 'Work' });
        await tool(provider, 'add', { list: 'Work', heading: 'Admin', title: 'GST registration' });
        await tool(provider, 'add', { list: 'Work', title: 'Call the accountant' });
        await tool(provider, 'add', { list: 'Work', title: 'Fix the gate' });
        expect((await tool(provider, 'read', { list: 'now' })).text).toBe('The Now board is empty: no open to-do is in a stage. The stages now: Doing, Next, Waiting.');
        expect((await tool(provider, 'change', { todo: 'gst', stage: 'doing' })).text).toMatch(/^Changed: "GST registration" \[id \d+\] · in Work › Admin · stage Doing \(since today\)\.$/);
        await tool(provider, 'change', { todo: 'gate', stage: 'Next', estimate: 'about 3 hours' });
        expect((await tool(provider, 'change', { todo: 'accountant', stage: 'next', position: 1, estimate: '30 min' })).text).toContain('stage Next (since today) · about 30 min');
        await tool(provider, 'change', { todo: 'gate', stage: 'waiting', stageNote: 'on the welder' });
        await tool(provider, 'change', { todo: 'gate', stage: 'next' });
        const board = (await tool(provider, 'read', { list: 'now' })).text;
        expect(board).toMatch(
            /^Doing \(1\):\n1\. "GST registration" \[id \d+\] · Work › Admin · since today\n\nNext \(2, ~3½ h\):\n1\. "Call the accountant" \[id \d+\] · Work · since today · ~30 min\n2\. "Fix the gate" \[id \d+\] · Work · since today · ~3 h\n\nWaiting \(0\): nothing\.$/
        );
        expect((await tool(provider, 'read', { list: 'now', stage: 'next' })).text).toMatch(/^Next \(2, ~3½ h\):\n1\. "Call the accountant"/);
        expect((await tool(provider, 'change', { todo: 'gst', stage: 'Waiting', stageNote: 'on the CRA' })).text).toContain('stage Waiting (since today): on the CRA');
        expect((await tool(provider, 'change', { todo: 'gst', stage: null })).text).toMatch(/^Changed: "GST registration" \[id \d+\] · in Work › Admin\.$/);
        expect(await tool(provider, 'change', { todo: 'gst', stage: 'review' })).toMatchObject({
            isError: true,
            text: 'There is no stage "review". The stages: Doing, Next, Waiting. The owner adds stages on the Now board’s ⚙ (or with the settings: todo.stages).'
        });
        expect(await tool(provider, 'change', { todo: 'gst', position: 1 })).toMatchObject({ isError: true, text: expect.stringMatching(/is in no stage, so it has no place in a column/) });
        expect(await tool(provider, 'change', { todo: 'gate', estimate: 'a while' })).toMatchObject({
            isError: true,
            text: expect.stringMatching(/^Not done: "a while" isn't an estimate I understand/)
        });
    });

    it('lists the stages now in its descriptions, and follows the stages set by talking (settings, todo.stages)', async () => {
        const { t } = await signedIn();
        const provider = new TodoProvider(() => t.server.model.todo);
        const describe = (name: string) => provider.tools().find((item) => item.name === name)!.describe!();
        expect(await describe('change')).toContain('The stages now: Doing, Next, Waiting.');
        await t.server.model.settings.apply([
            {
                path: 'todo.stages',
                value: [
                    { id: 'doing', name: 'Doing' },
                    { id: 'review', name: 'Review' },
                    { id: 'next', name: 'Next' },
                    { id: 'waiting', name: 'Waiting', limit: 2 }
                ]
            }
        ]);
        expect(await describe('read')).toContain('The stages now: Doing, Review, Next, Waiting.');
        expect(t.server.model.todo.stages()[3]).toEqual({ id: 'waiting', name: 'Waiting', icon: '', limit: 2 });
        await expect(
            t.server.model.settings.apply([
                {
                    path: 'todo.stages',
                    value: [
                        { id: 'a', name: 'A' },
                        { id: 'a', name: 'B' }
                    ]
                }
            ])
        ).rejects.toMatchObject({ key: 'api.settings.invalid' });
    });
});

describe('Stages and dragging, on the screen', () => {
    it('moves on the board and in the lists, edits the stages in one change, and History says what moved where', async () => {
        const { t, headers } = await signedIn();
        const call = async <T>(method: string, url: string, body?: unknown): Promise<{ status: number; json: T; change: number }> => {
            const response = await fetch(`${t.url}${url}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
            return { status: response.status, json: (await response.json()) as T, change: Number(response.headers.get('Jarvis-Change')) };
        };
        const line = async (change: number) => (await call<ChangeSummary & { items: unknown[] }>('GET', `/system/change/${change}`)).json.line;
        const { json: home } = await call<{ _id: number }>('POST', '/assistant/todo/list', { name: 'Home' });
        const { json: work } = await call<{ _id: number }>('POST', '/assistant/todo/list', { name: 'Work' });
        const { json: gst } = await call<{ _id: number }>('POST', '/assistant/todo/item', { listId: work._id, title: 'GST registration' });
        const { json: gate } = await call<{ _id: number }>('POST', '/assistant/todo/item', { listId: home._id, title: 'Fix the gate' });

        const staged = await call('POST', `/assistant/todo/item/${gst._id}/stage`, { stage: 'doing' });
        expect(staged.status).toBe(200);
        expect(await line(staged.change)).toMatchObject({ verb: 'moved', noun: 'todo', title: 'GST registration', to: 'Doing' });
        const sentence = t.server.model.change.sentence((await t.server.model.change.list({ limit: 1 })).changes[0]!);
        expect(sentence).toMatch(/^The user moved the to-do "GST registration" to Doing,/);
        await call('POST', `/assistant/todo/item/${gate._id}/stage`, { stage: 'doing', index: 0 });
        const { json: board } = await call<TodoBoardView>('GET', '/assistant/todo/now');
        expect(board.columns[0]!.todos.map((todo) => [todo.title, todo.listName])).toEqual([
            ['Fix the gate', 'Home'],
            ['GST registration', 'Work']
        ]);
        const reordered = await call('POST', `/assistant/todo/item/${gst._id}/stage`, { stage: 'doing', index: 0 });
        expect(await line(reordered.change)).toMatchObject({ verb: 'reordered', title: 'GST registration' });
        const back = await call('POST', `/assistant/todo/item/${gst._id}/stage`, { stage: null });
        expect(await line(back.change)).toMatchObject({ verb: 'moved', to: 'Work' });

        const moved = await call('POST', `/assistant/todo/item/${gst._id}/move`, { listId: home._id, index: 0 });
        expect(await line(moved.change)).toMatchObject({ verb: 'moved', to: 'Home' });
        const listMoved = await call('POST', `/assistant/todo/list/${work._id}/move`, { index: 0 });
        expect(await line(listMoved.change)).toMatchObject({ verb: 'reordered', noun: 'todoList', title: 'Work' });
        expect((await call<TodoListsView>('GET', '/assistant/todo/list')).json.lists.map((list) => list.name)).toEqual(['Work', 'Home']);

        await call('PUT', `/assistant/todo/item/${gate._id}`, { stageNote: 'on the welder', estimate: 90 });
        expect((await call<TodoStagesView>('GET', '/assistant/todo/stages')).json.stages.map((stage) => [stage.name, stage.count])).toEqual([
            ['Doing', 1],
            ['Next', 0],
            ['Waiting', 0]
        ]);
        const refused = await call<{ key: string; params: { name: string; count: number } }>('PUT', '/assistant/todo/stages', { stages: [{ id: 'next', name: 'Next' }] });
        expect(refused).toMatchObject({ status: 409, json: { key: 'api.todo.stageInUse', params: { name: 'Doing', count: 1 } } });
        const set = await call<{ stages: { id: string }[] }>('PUT', '/assistant/todo/stages', { stages: [{ id: 'next', name: 'Next' }, { name: 'Review' }], confirm: true });
        expect(set.json.stages.map((stage) => stage.id)).toEqual(['next', 'review']);
        expect(t.server.model.settings.current.todo.stages.map((stage) => stage.name)).toEqual(['Next', 'Review']);
        expect((await call<TodoListDetail>('GET', `/assistant/todo/list/${home._id}`)).json.todos.find((todo) => todo._id === gate._id)).toMatchObject({ stage: null, estimate: 90 });
        // One change: the stages and the to-do they held; undone as one.
        const detail = (await call<{ items: { collection: string }[] }>('GET', `/system/change/${set.change}`)).json;
        expect(detail.items.map((item) => item.collection).sort()).toEqual(['assistant.todo', 'settings.section']);
        expect((await call('POST', `/system/change/${set.change}/undo`)).status).toBe(200);
        expect(t.server.model.todo.stages().map((stage) => stage.name)).toEqual(['Doing', 'Next', 'Waiting']);
        expect((await call<TodoBoardView>('GET', '/assistant/todo/now')).json.columns[0]!.todos.map((todo) => todo.title)).toEqual(['Fix the gate']);
    });
});
