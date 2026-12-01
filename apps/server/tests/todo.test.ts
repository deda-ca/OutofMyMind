import { afterEach, describe, expect, it } from 'vitest';

import { startTestServer, type TestServer } from './helpers.ts';
import { TodoProvider } from '../src/tools/index.ts';
import type { TodoListDetail, TodoListsView, TodoMasterView } from '../src/types/index.ts';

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
