import { afterEach, describe, expect, it } from 'vitest';
import type { AgentFunctionResponseMessage, UpdateDataModelMessage } from '@jarvis/a2ui';

import { startTestServer, type TestServer } from './helpers.ts';
import type { ChangeSummary, Id, ViewCallAnswer, ViewDetail, ViewListView, ViewOpen } from '../src/types/index.ts';

// Saved views through the API (docs/a2ui.md, Saved views): listed, opened, a button called, renamed and deleted, each
// write answering with Jarvis-Change for the Undo toast, and a refused call answering with no change. The rules are
// tested in tests/models/view.test.ts.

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

/** A small log of books, and its view: the books, how many, and a button to add one. */
async function booksView(t: TestServer): Promise<Id> {
    await t.server.model.record.createCollection({ name: 'book', description: 'Books read.', fields: [{ name: 'title', kind: 'text', required: true }] });
    await t.server.model.record.add('book', [{ title: 'Dune' }]);
    return t.server.model.view.create({
        name: 'Books',
        icon: '📚',
        collections: ['user.book'],
        sources: { books: { collection: 'user.book', sort: ['_id', 'asc'] }, count: { collection: 'user.book', count: true } },
        dataModel: { draft: { title: '' } },
        components: [
            { id: 'root', component: 'Column', children: ['count', 'add', 'table'] },
            { id: 'count', component: 'Stat', label: 'Books', value: { '@path': '/count' } },
            {
                id: 'add',
                component: 'Button',
                child: 'add_label',
                action: { functionCall: { '@call': 'addRecord', args: { collection: 'user.book', record: { title: { '@path': '/draft/title' } } } } }
            },
            { id: 'add_label', component: 'Text', text: 'Add' },
            { id: 'table', component: 'Table', rows: { '@path': '/books' }, columns: [{ field: 'title', label: 'Title' }] }
        ]
    });
}

const callOf = (id: Id, name: string, args: Record<string, unknown>) => ({
    version: '1.0',
    callAgentFunction: { surfaceId: `view_${id}`, functionCallId: 'f1', callFunction: { '@call': name, catalogId: 'jarvis:catalog/1', args } }
});

describe('/assistant/view', () => {
    it('lists, gets and opens a view', async () => {
        const { t, headers } = await signedIn();
        const id = await booksView(t);
        const at = (path: string) => fetch(`${t.url}/assistant/view${path}`, { headers });
        expect(((await (await at('')).json()) as ViewListView).views).toMatchObject([{ _id: id, name: 'Books', icon: '📚', collections: ['user.book'], problems: [] }]);
        expect((await (await at(`/${id}`)).json()) as ViewDetail).toMatchObject({ _id: id, sources: { books: { collection: 'user.book' } }, problems: [] });
        const open = (await (await at(`/${id}/open`)).json()) as ViewOpen;
        expect(open.messages[0].createSurface).toMatchObject({ surfaceId: `view_${id}`, dataModel: { draft: { title: '' }, books: [{ title: 'Dune' }], count: 1 } });
        expect(open.totals).toEqual({ books: 1 });
        expect((await at('/42')).status).toBe(404);
        expect((await at('/42/open')).status).toBe(404);
        expect((await fetch(`${t.url}/assistant/view`)).status).toBe(401);
    });

    it('calls a button: the record added with the Jarvis-Change header, History naming the view', async () => {
        const { t, headers } = await signedIn();
        const id = await booksView(t);
        const post = (body: unknown) => fetch(`${t.url}/assistant/view/${id}/call`, { method: 'POST', headers, body: JSON.stringify(body) });
        const added = await post(callOf(id, 'addRecord', { collection: 'user.book', record: { title: 'Emma' } }));
        expect(added.status).toBe(200);
        const change = Number(added.headers.get('Jarvis-Change'));
        expect(change).toBeGreaterThan(0);
        const { messages } = (await added.json()) as ViewCallAnswer;
        expect((messages[0] as AgentFunctionResponseMessage).agentFunctionResponse).toMatchObject({ functionCallId: 'f1', value: { change } });
        expect(messages.slice(1).map((message) => (message as UpdateDataModelMessage).updateDataModel)).toEqual([
            { surfaceId: `view_${id}`, path: '/books', value: [expect.objectContaining({ title: 'Dune' }), expect.objectContaining({ title: 'Emma' })] },
            { surfaceId: `view_${id}`, path: '/count', value: 2 }
        ]);
        const [line] = (await t.server.model.change.list({ limit: 1 })).changes as ChangeSummary[];
        expect(line).toMatchObject({ id: change, by: 'owner', via: { view: id, name: 'Books' }, line: { verb: 'added', title: 'Emma' } });

        // A refusal is an answer of the protocol's, with no change and no header.
        const refused = await post(callOf(id, 'deleteRecord', { collection: 'assistant.todo', id: 1 }));
        expect(refused.status).toBe(200);
        expect(refused.headers.get('Jarvis-Change')).toBeNull();
        expect(((await refused.json()) as ViewCallAnswer).messages).toEqual([
            { version: '1.0', agentFunctionResponse: { functionCallId: 'f1', error: { code: 'api.view.collectionNotAllowed', message: expect.any(String) } } }
        ]);
        // Not a callAgentFunction at all: the route's zod.
        expect((await post({ version: '1.0', action: { name: 'x' } })).status).toBe(400);
    });

    it('renames and deletes, each with its change, each undone', async () => {
        const { t, headers } = await signedIn();
        const id = await booksView(t);
        const renamed = await fetch(`${t.url}/assistant/view/${id}`, { method: 'PUT', headers, body: JSON.stringify({ name: 'Reading', icon: '📖' }) });
        expect(renamed.status).toBe(200);
        const change = Number(renamed.headers.get('Jarvis-Change'));
        expect((await t.server.model.change.get(change)).line).toMatchObject({ verb: 'changed', noun: 'view', title: 'Reading' });
        await t.server.model.change.undo(change);
        expect((await t.server.model.view.get(id)).name).toBe('Books');
        expect((await fetch(`${t.url}/assistant/view/${id}`, { method: 'PUT', headers, body: JSON.stringify({ components: [] }) })).status).toBe(400);

        await t.server.model.record.createCollection({ name: 'other', description: 'x', fields: [{ name: 'a', kind: 'text' }] });
        await t.server.model.view.create({ name: 'Other', collections: [], components: [{ id: 'root', component: 'Text', text: 'x' }] });
        const taken = await fetch(`${t.url}/assistant/view/${id}`, { method: 'PUT', headers, body: JSON.stringify({ name: 'other' }) });
        expect(taken.status).toBe(409);
        expect(await taken.json()).toMatchObject({ key: 'api.view.nameTaken' });

        const deleted = await fetch(`${t.url}/assistant/view/${id}`, { method: 'DELETE', headers });
        expect(deleted.status).toBe(200);
        expect((await fetch(`${t.url}/assistant/view/${id}`, { headers })).status).toBe(404);
        await t.server.model.change.undo(Number(deleted.headers.get('Jarvis-Change')));
        expect((await fetch(`${t.url}/assistant/view/${id}`, { headers })).status).toBe(200);
    });
});
