import { afterEach, describe, expect, it } from 'vitest';

import { startTestServer, type TestServer } from './helpers.ts';
import { changesBy } from '../src/db/index.ts';
import { ChangeProvider } from '../src/tools/index.ts';
import type { ChangeDetail, ChangeListView, ChangeSummary, TodoList, TodoListDetail } from '../src/types/index.ts';

// Undo through the API and the History tools (docs/undo.md): the `Jarvis-Change` header after a change on a screen, System
// → History's routes, and "undo that" by voice. The rules are tested in tests/models/change.test.ts.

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

/** Runs a History tool as Jarvis would, in conversation 5. */
const tool = (provider: ChangeProvider, name: string, args: Record<string, unknown>) =>
    changesBy({ by: 'jarvis', conversationId: 5 }, () =>
        provider
            .tools()
            .find((item) => item.name === name)!
            .run(args, { signal: new AbortController().signal, conversationId: 5 })
    );

describe('System → History', () => {
    it('answers a change on a screen with its id in Jarvis-Change; a read, or a change with no history, without', async () => {
        const { t, headers } = await signedIn();
        const made = await fetch(`${t.url}/assistant/todo/list`, { method: 'POST', headers, body: JSON.stringify({ name: 'Groceries' }) });
        expect(made.status).toBe(200);
        const id = Number(made.headers.get('Jarvis-Change'));
        expect(id).toBeGreaterThan(0);
        const read = await fetch(`${t.url}/assistant/todo/list`, { headers });
        expect(read.headers.get('Jarvis-Change')).toBeNull();
        const last = await fetch(`${t.url}/assistant/conversation/last`, { method: 'PUT', headers, body: JSON.stringify({ conversation: null }) });
        expect(last.headers.get('Jarvis-Change')).toBeNull();

        const page = (await (await fetch(`${t.url}/system/change?by=owner,jarvis&limit=10`, { headers })).json()) as ChangeListView;
        expect(page.changes[0]).toMatchObject({ id, by: 'owner', app: 'todo', undoable: true, line: { verb: 'added', noun: 'todoList', title: 'Groceries' } });
        const detail = (await (await fetch(`${t.url}/system/change/${id}`, { headers })).json()) as ChangeDetail;
        expect(detail.items).toMatchObject([{ collection: 'assistant.todoList', verb: 'added', before: null, after: { name: 'Groceries' } }]);
        expect((await fetch(`${t.url}/system/change/123`, { headers })).status).toBe(404);
    });

    it('undoes and redoes; refuses over a later change with that change; undoing both works', async () => {
        const { t, headers } = await signedIn();
        const list = (await (await fetch(`${t.url}/assistant/todo/list`, { method: 'POST', headers, body: JSON.stringify({ name: 'Groceries' }) })).json()) as TodoList;
        const made = await fetch(`${t.url}/assistant/todo/item`, { method: 'POST', headers, body: JSON.stringify({ listId: list._id, title: 'Buy milk' }) });
        const todo = (await made.json()) as { _id: number };
        const ticked = await fetch(`${t.url}/assistant/todo/item/${todo._id}`, { method: 'PUT', headers, body: JSON.stringify({ done: true }) });
        const tick = Number(ticked.headers.get('Jarvis-Change'));
        const renamed = await fetch(`${t.url}/assistant/todo/item/${todo._id}`, { method: 'PUT', headers, body: JSON.stringify({ title: 'Buy oat milk' }) });
        const rename = Number(renamed.headers.get('Jarvis-Change'));

        const refused = await fetch(`${t.url}/system/change/${tick}/undo`, { method: 'POST', headers });
        expect(refused.status).toBe(409);
        const body = (await refused.json()) as { key: string; data: { later: ChangeSummary } };
        expect(body).toMatchObject({ key: 'api.change.changedSince', data: { later: { id: rename, undoable: true, line: { title: 'Buy oat milk' } } } });

        const undoRename = await fetch(`${t.url}/system/change/${rename}/undo`, { method: 'POST', headers });
        expect(undoRename.status).toBe(200);
        // The undo is a change too: its id in the header, for the toast's Redo.
        const undoId = Number(undoRename.headers.get('Jarvis-Change'));
        expect(((await undoRename.json()) as ChangeSummary).id).toBe(undoId);
        const undoTick = (await (await fetch(`${t.url}/system/change/${tick}/undo`, { method: 'POST', headers })).json()) as ChangeSummary;
        let detail = (await (await fetch(`${t.url}/assistant/todo/list/${list._id}`, { headers })).json()) as TodoListDetail;
        expect(detail.todos[0]).toMatchObject({ title: 'Buy milk', done: false });
        // The first undo can't be redone over the second; the second can.
        expect((await fetch(`${t.url}/system/change/${undoId}/undo`, { method: 'POST', headers })).status).toBe(409);

        // Redo: the undo undone.
        const redo = (await (await fetch(`${t.url}/system/change/${undoTick.id}/undo`, { method: 'POST', headers })).json()) as ChangeSummary;
        expect(redo.line).toMatchObject({ undo: 'redid', verb: 'ticked', title: 'Buy milk' });
        detail = (await (await fetch(`${t.url}/assistant/todo/list/${list._id}`, { headers })).json()) as TodoListDetail;
        expect(detail.todos[0]).toMatchObject({ title: 'Buy milk', done: true });

        // A record's history: each change with the version of it that it wrote.
        const history = (await (await fetch(`${t.url}/system/change?collection=assistant.todo&id=${todo._id}`, { headers })).json()) as ChangeListView;
        expect(history.changes.map((change) => change.version)).toEqual([6, 5, 4, 3, 2, 1]);

        const reverted = await fetch(`${t.url}/system/change/revert`, { method: 'POST', headers, body: JSON.stringify({ collection: 'assistant.todo', id: todo._id, version: 1 }) });
        expect(reverted.status).toBe(200);
        detail = (await (await fetch(`${t.url}/assistant/todo/list/${list._id}`, { headers })).json()) as TodoListDetail;
        expect(detail.todos[0]).toMatchObject({ title: 'Buy milk', done: false });
    });
});

describe('History tools', () => {
    it('"undo that" undoes Jarvis’s latest change in the conversation, says so, and "redo" puts it back', async () => {
        const { t, headers } = await signedIn();
        const provider = new ChangeProvider(() => t.server.model.change);
        expect((await tool(provider, 'undo', {})).text).toBe('Not undone: there is nothing to undo.');
        const list = (await (await fetch(`${t.url}/assistant/todo/list`, { method: 'POST', headers, body: JSON.stringify({ name: 'Groceries' }) })).json()) as TodoList;
        await changesBy({ by: 'jarvis', conversationId: 5 }, () => t.server.model.todo.updateList(list._id, { name: 'Shop' }));
        await fetch(`${t.url}/assistant/todo/list`, { method: 'POST', headers, body: JSON.stringify({ name: 'Work' }) });

        const undone = await tool(provider, 'undo', {});
        expect(undone.text).toMatch(/^Done\. Jarvis undid: changed the to-do list "Shop" \(name\), .* \(change \d+\)\. Say redo to put it back\.$/);
        expect((await t.server.model.todo.lists()).lists.map((item) => item.name).sort()).toEqual(['Groceries', 'Work']);
        expect((await tool(provider, 'redo', {})).text).toMatch(/^Done\. Jarvis redid: changed the to-do list "Shop"/);
        expect((await tool(provider, 'list', { kind: 'todoList', id: list._id })).text.split('\n')).toHaveLength(4);
        expect((await tool(provider, 'list', { kind: 'nothing' })).text).toMatch(/^Not done: "nothing" is not a kind of record/);
        const reverted = await tool(provider, 'revert', { kind: 'todoList', id: list._id, version: 1 });
        expect(reverted.text).toMatch(/^Done\. Jarvis changed the to-do list "Groceries" \(name\)/);
    });

    it('a refusal names the later change and offers to undo both', async () => {
        const { t } = await signedIn();
        const provider = new ChangeProvider(() => t.server.model.change);
        const list = await changesBy({ by: 'jarvis', conversationId: 5 }, () => t.server.model.todo.createList({ name: 'Home' }));
        await changesBy({ by: 'owner' }, () => t.server.model.todo.updateList(list._id, { name: 'House' }));
        const first = (await t.server.model.change.list({ limit: 10, by: ['jarvis'] })).changes[0]!;
        const refused = await tool(provider, 'undo', { change: first.id });
        expect(refused).toMatchObject({
            isError: true,
            text: expect.stringMatching(/^Not undone: it was changed since: The user changed the to-do list "House" \(name\).*To undo both, undo change \d+ first, then this one\.$/)
        });
    });
});
