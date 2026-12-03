import { afterEach, describe, expect, it } from 'vitest';

import { startTestServer, type TestServer } from './helpers.ts';
import type { AccountListView, SignInStarted } from '../src/types/index.ts';

// System → Accounts through the API (docs/accounts.md, Routes): set up or not, starting a sign-in, a pasted address
// that isn't its, cancelling, and disconnecting one that isn't there. The exchanges with Google are in models/account.test.ts.

let t: TestServer;
let jwt: string;

afterEach(async () => {
    t?.server.model.account.stop();
    await t?.close();
});

async function setup(settings: Record<string, unknown> = {}): Promise<void> {
    t = await startTestServer(settings);
    const signIn = await fetch(`${t.url}/auth/sign-in`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: t.email, password: t.password }) });
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!;
    jwt = ((await (await fetch(`${t.url}/auth/refresh`, { headers: { Cookie: cookie } })).json()) as { jwt: string }).jwt;
}

const api = (route: string, method = 'GET', body?: unknown) =>
    fetch(`${t.url}${route}`, { method, headers: { 'Content-Type': 'application/json', authorization: `Bearer ${jwt}` }, body: body === undefined ? undefined : JSON.stringify(body) });

const key = async (response: Response) => ((await response.json()) as { key: string }).key;

describe('/system/account', () => {
    it('without accounts.google: none set up, Connect refused', async () => {
        await setup();
        expect(await (await api('/system/account')).json()).toEqual({ accounts: [], providers: { google: false }, scopes: [], signIn: null });
        const refused = await api('/system/account/connect', 'POST', { provider: 'google' });
        expect(refused.status).toBe(409);
        expect(await key(refused)).toBe('api.account.notSetUp');
        expect((await fetch(`${t.url}/system/account`)).status).toBe(401);
    });

    it('starts a sign-in (the screen opens it), refuses another’s address, cancels it; disconnecting a stranger is a 404', async () => {
        await setup({ accounts: { google: { clientId: 'client-id', clientSecret: 'client-secret' } } });
        const started = (await (await api('/system/account/connect', 'POST', { provider: 'google' })).json()) as SignInStarted;
        expect(started.opened).toBe(false);
        expect(started.url).toMatch(/^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
        const view = (await (await api('/system/account')).json()) as AccountListView;
        expect(view.providers).toEqual({ google: true });
        expect(view.signIn).toMatchObject({ id: started.signIn, provider: 'google', url: started.url, account: null });

        const redirect = new URL(started.url).searchParams.get('redirect_uri')!;
        const wrong = await api(`/system/account/connect/${started.signIn}`, 'POST', { address: `${redirect}?state=nope&code=x` });
        expect(wrong.status).toBe(400);
        expect(await key(wrong)).toBe('api.account.stateMismatch');
        expect((await api(`/system/account/connect/${started.signIn}`, 'DELETE')).status).toBe(200);
        const gone = await api(`/system/account/connect/${started.signIn}`, 'DELETE');
        expect(gone.status).toBe(404);
        expect(await key(gone)).toBe('api.account.signInExpired');

        const stranger = await api('/system/account/nobody-example-com', 'DELETE');
        expect(stranger.status).toBe(404);
        expect(await key(stranger)).toBe('api.account.notFound');
        expect((await api('/system/account/connect', 'POST', { provider: 'microsoft' })).status).toBe(400);
    });
});
