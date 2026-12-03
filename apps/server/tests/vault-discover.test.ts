import { describe, expect, it } from 'vitest';

import type { VaultAccount } from '@jarvis/module';
import { configAccounts, importPlans, supersedingAccount } from '../src/vault/config-accounts.ts';
import { discover, parseAutoconfig, withKnownCarddav, type DiscoverDeps } from '../src/vault/index.ts';

// Finding an account's servers (docs/vault.md, Adding an account) against fake DNS and a fake web: no network. And the
// accounts written in the config file: what Import brings in, and which entries the Vault takes over.

const AUTOCONFIG = `<?xml version="1.0"?>
<clientConfig version="1.1">
  <emailProvider id="example.org">
    <incomingServer type="pop3"><hostname>pop.example.org</hostname><port>995</port><socketType>SSL</socketType></incomingServer>
    <incomingServer type="imap"><hostname>plain.example.org</hostname><port>143</port><socketType>plain</socketType></incomingServer>
    <incomingServer type="imap"><hostname>IMAP.example.org</hostname><port>993</port><socketType>SSL</socketType><username>%EMAILLOCALPART%</username></incomingServer>
    <outgoingServer type="smtp"><hostname>smtp.example.org</hostname><port>587</port><socketType>STARTTLS</socketType><username>%EMAILADDRESS%</username></outgoingServer>
  </emailProvider>
</clientConfig>`;

/** A fake web and DNS: what each address answers, and every address asked. */
function fakes(web: Record<string, { status: number; body?: string }>, dns: { mx?: string[]; srv?: Record<string, { name: string; port: number }>; txt?: Record<string, string> } = {}) {
    const asked: string[] = [];
    const deps: DiscoverDeps = {
        fetch: async (input) => {
            const url = String(input);
            asked.push(url);
            const answer = web[url];
            if (!answer) throw new Error('unreachable');
            return new Response(answer.body ?? null, { status: answer.status });
        },
        resolveMx: async (name) => {
            asked.push(`mx:${name}`);
            return (dns.mx ?? []).map((exchange, priority) => ({ exchange, priority }));
        },
        resolveSrv: async (name) => {
            asked.push(`srv:${name}`);
            const record = dns.srv?.[name];
            if (!record) throw new Error('ENOTFOUND');
            return [{ ...record, priority: 0, weight: 0 }];
        },
        resolveTxt: async (name) => {
            asked.push(`txt:${name}`);
            const text = dns.txt?.[name];
            return text ? [[text]] : [];
        }
    };
    return { deps, asked };
}

describe('discover', () => {
    it('knows Gmail from its list, with the app password and the CalDAV address that takes one, asking nothing', async () => {
        const { deps, asked } = fakes({});
        const found = await discover('Ada@Gmail.com', { ispdb: false }, deps);
        expect(found).toMatchObject({
            email: 'ada@gmail.com',
            source: 'list',
            provider: 'gmail',
            uses: ['mail', 'calendar', 'contacts'],
            signIns: ['appPassword', 'google'],
            appPasswordUrl: 'https://myaccount.google.com/apppasswords',
            askIspdb: false
        });
        expect(found.servers.caldav).toBe('https://www.google.com/calendar/dav/ada%40gmail.com/user/');
        // Google's CardDAV: the default address book (docs/contacts.md, Google).
        expect(found.servers.carddav).toBe('https://www.googleapis.com/carddav/v1/principals/ada%40gmail.com/lists/default/');
        expect(asked).toEqual([]);
    });

    it('gives the CardDAV address of iCloud and Fastmail, and none for Outlook', async () => {
        const { deps } = fakes({});
        expect((await discover('ada@icloud.com', { ispdb: false }, deps)).servers.carddav).toBe('https://contacts.icloud.com/');
        expect((await discover('ada@fastmail.com', { ispdb: false }, deps)).servers.carddav).toBe('https://carddav.fastmail.com/dav/');
        const outlook = await discover('ada@outlook.com', { ispdb: false }, deps);
        expect(outlook.servers.carddav).toBeNull();
        expect(outlook.uses).not.toContain('contacts');
    });

    it('fills in a known provider’s CardDAV address when Contacts is ticked without one, and only then', () => {
        const servers = { imap: null, smtp: null, caldav: null, carddav: null };
        expect(withKnownCarddav({ email: 'Ada@gmail.com', provider: 'gmail' as const, uses: ['contacts' as const], servers }).servers.carddav).toBe(
            'https://www.googleapis.com/carddav/v1/principals/ada%40gmail.com/lists/default/'
        );
        expect(withKnownCarddav({ email: 'ada@gmail.com', provider: 'gmail' as const, uses: ['mail' as const], servers }).servers.carddav).toBeNull();
        expect(withKnownCarddav({ email: 'ada@x.org', provider: 'other' as const, uses: ['contacts' as const], servers }).servers.carddav).toBeNull();
        const typed = { ...servers, carddav: 'https://dav.example.org/' };
        expect(withKnownCarddav({ email: 'ada@gmail.com', provider: 'gmail' as const, uses: ['contacts' as const], servers: typed }).servers.carddav).toBe('https://dav.example.org/');
    });

    it('finds the contacts from the CardDAV SRV record and its path, or the domain’s /.well-known/carddav', async () => {
        const { deps } = fakes(
            { 'https://autoconfig.example.org/mail/config-v1.1.xml': { status: 200, body: AUTOCONFIG } },
            { srv: { '_carddavs._tcp.example.org': { name: 'dav.example.org.', port: 443 } }, txt: { '_carddavs._tcp.example.org': 'path=/carddav/' } }
        );
        expect(await discover('ada@example.org', { ispdb: false }, deps)).toMatchObject({ uses: ['mail', 'contacts'], servers: { caldav: null, carddav: 'https://dav.example.org/carddav/' } });
        const { deps: wellKnown } = fakes({ 'https://example.org/.well-known/carddav': { status: 301 } });
        expect(await discover('ada@example.org', { ispdb: false }, wellKnown)).toMatchObject({ source: 'dns', uses: ['contacts'], servers: { carddav: 'https://example.org/.well-known/carddav' } });
    });

    it('reads the domain’s autoconfig, passing over servers without TLS, and finds the calendar from DNS', async () => {
        const { deps, asked } = fakes(
            { 'https://autoconfig.example.org/mail/config-v1.1.xml': { status: 200, body: AUTOCONFIG } },
            { srv: { '_caldavs._tcp.example.org': { name: 'dav.example.org.', port: 8443 } }, txt: { '_caldavs._tcp.example.org': 'path=/caldav/' } }
        );
        const found = await discover('ada@example.org', { ispdb: false }, deps);
        expect(found).toMatchObject({
            source: 'autoconfig',
            user: 'ada',
            uses: ['mail', 'calendar'],
            servers: {
                imap: { host: 'imap.example.org', port: 993, security: 'tls' },
                smtp: { host: 'smtp.example.org', port: 587, security: 'starttls' },
                caldav: 'https://dav.example.org:8443/caldav/'
            }
        });
        expect(asked).not.toContain('https://autoconfig.thunderbird.net/v1.1/example.org');
    });

    it('tries the domain’s .well-known address when autoconfig.<domain> doesn’t answer', async () => {
        const { deps } = fakes({ 'https://example.org/.well-known/autoconfig/mail/config-v1.1.xml': { status: 200, body: AUTOCONFIG }, 'https://example.org/.well-known/caldav': { status: 401 } });
        const found = await discover('ada@example.org', { ispdb: false }, deps);
        expect(found.source).toBe('autoconfig');
        expect(found.servers.caldav).toBe('https://example.org/.well-known/caldav');
    });

    it('asks Thunderbird’s list only when allowed, and sends it only the domain', async () => {
        const ispdb = 'https://autoconfig.thunderbird.net/v1.1/example.org';
        const { deps, asked } = fakes({ [ispdb]: { status: 200, body: AUTOCONFIG } });
        const first = await discover('ada@example.org', { ispdb: false }, deps);
        expect(first).toMatchObject({ source: 'none', askIspdb: true, uses: [] });
        expect(asked).not.toContain(ispdb);
        const second = await discover('ada@example.org', { ispdb: true }, deps);
        expect(second).toMatchObject({ source: 'ispdb', askIspdb: false, uses: ['mail'] });
        expect(asked.filter((url) => url.startsWith('https://autoconfig.thunderbird.net'))).toEqual([ispdb]);
        expect(asked.join(' ')).not.toContain('ada');
    });

    it('finds mail from SRV records, still offering the list when mail is incomplete', async () => {
        const { deps } = fakes({}, { srv: { '_imaps._tcp.example.org': { name: 'mail.example.org', port: 993 }, '_submission._tcp.example.org': { name: 'mail.example.org', port: 587 } } });
        const found = await discover('ada@example.org', { ispdb: false }, deps);
        expect(found).toMatchObject({
            source: 'dns',
            askIspdb: false,
            servers: { imap: { host: 'mail.example.org', port: 993, security: 'tls' }, smtp: { host: 'mail.example.org', port: 587, security: 'starttls' }, caldav: null }
        });
        const { deps: calendarOnly } = fakes({}, { srv: { '_caldavs._tcp.example.org': { name: 'dav.example.org', port: 443 } } });
        expect(await discover('ada@example.org', { ispdb: false }, calendarOnly)).toMatchObject({
            uses: ['calendar'],
            askIspdb: true,
            servers: { caldav: 'https://dav.example.org/.well-known/caldav' }
        });
    });

    it('says when the domain’s mail is Google’s or Microsoft’s', async () => {
        const google = await discover('ada@example.org', { ispdb: false }, fakes({}, { mx: ['aspmx.l.google.com.'] }).deps);
        expect(google).toMatchObject({ hostedBy: 'google', provider: 'gmail', servers: { imap: { host: 'imap.gmail.com' } } });
        const microsoft = await discover('ada@example.org', { ispdb: false }, fakes({}, { mx: ['example-org.mail.protection.outlook.com'] }).deps);
        expect(microsoft).toMatchObject({ hostedBy: 'microsoft', provider: 'outlook' });
    });

    it('reads only a real settings file', () => {
        expect(parseAutoconfig('<html>not it</html>', 'ada@example.org')).toBeNull();
        expect(parseAutoconfig(AUTOCONFIG, 'ada@example.org')?.user).toBe('ada');
    });
});

const vaultAccount = (id: string, email: string, uses: VaultAccount['uses']): VaultAccount => ({
    id,
    name: id,
    email,
    fromName: null,
    user: null,
    provider: 'gmail',
    servers: { imap: null, smtp: null, caldav: null, carddav: null },
    uses,
    signIn: 'password',
    needsReconnect: false
});

describe('the config file’s accounts', () => {
    const sections = {
        mail: { accounts: [{ id: 'gmail', preset: 'gmail', address: 'Ada@gmail.com', name: 'Ada', auth: { password: 'mail-app-password' } }] },
        calendar: {
            accounts: [
                { id: 'google', url: 'https://www.google.com/calendar/dav/ada%40gmail.com/user/', user: 'ada@gmail.com', auth: { password: 'mail-app-password' } },
                { id: 'work', preset: 'fastmail', user: 'ada@fastmail.com', auth: { password: '' } },
                { id: 'old', user: 'ada@example.org', auth: { account: 'ada-example-org' } }
            ]
        }
    };

    it('brings in one account per address, Mail’s and Calendar’s together, keeping Mail’s id', () => {
        const plans = importPlans(configAccounts(sections), []);
        expect(plans.map((plan) => plan.candidate)).toEqual([
            { email: 'ada@gmail.com', name: 'gmail', uses: ['calendar', 'mail'], from: ['mail.gmail', 'calendar.google'], signIn: 'password' },
            { email: 'ada@fastmail.com', name: 'work', uses: ['calendar'], from: ['calendar.work'], signIn: 'password' }
        ]);
        expect(plans[0]!.fields).toMatchObject({
            name: 'gmail',
            fromName: 'Ada',
            provider: 'gmail',
            user: null,
            servers: { imap: { host: 'imap.gmail.com', port: 993 }, smtp: { host: 'smtp.gmail.com' }, caldav: 'https://www.google.com/calendar/dav/ada%40gmail.com/user/' },
            signIn: { type: 'password', password: 'mail-app-password' }
        });
        // A password missing (its .env line not set): not brought in, said why.
        expect(plans[1]).toMatchObject({ fields: null, error: 'api.vault.passwordMissing' });
    });

    it('leaves out what the Vault already has, and says which entries it took over', () => {
        const entries = configAccounts(sections);
        const vault = [vaultAccount('gmail', 'ada@gmail.com', ['mail', 'calendar']), vaultAccount('ada-example-org', 'ada@example.org', ['calendar'])];
        expect(importPlans(entries, vault).map((plan) => plan.candidate.email)).toEqual(['ada@fastmail.com']);
        expect(entries.map((entry) => supersedingAccount(entry, vault)?.id ?? null)).toEqual(['gmail', 'gmail', null, 'ada-example-org']);
        // Only for the use the Vault account has.
        expect(supersedingAccount(entries[0]!, [vaultAccount('gmail', 'ada@gmail.com', ['calendar'])])).toBeNull();
    });
});
