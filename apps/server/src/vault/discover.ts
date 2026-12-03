import dns from 'node:dns/promises';

import type { MailServer, VaultDiscovery, VaultProvider, VaultServers, VaultUse } from '../types/index.ts';

// Finding an account's servers from its address (docs/vault.md, Finding the servers), stopping at the first that
// answers: Jarvis's own list of the big providers; the domain's own settings (Thunderbird's autoconfig format, at
// autoconfig.<domain> and its .well-known address); Thunderbird's public list (ISPDB), only when the owner allowed it, and
// sending only the domain; then DNS (the SRV records of RFC 6186 and 6764, and MX to tell Google or Microsoft hosting a
// domain's mail). Nothing found: the servers are typed.

/** How long one lookup may take. */
const TIMEOUT_MS = 10_000;
/** The most of an answer read: a settings file is a few kilobytes. */
const MAX_BYTES = 256 * 1024;

/** A provider of Jarvis's own list. */
interface Known {
    provider: VaultProvider;
    domains: string[];
    imap: MailServer;
    smtp: MailServer;
    /** The CalDAV address for an address, or none (Outlook has no CalDAV). */
    caldav: ((email: string) => string) | null;
    /** The CardDAV address for an address, or none (Outlook has no CardDAV). */
    carddav: ((email: string) => string) | null;
    signIns: VaultDiscovery['signIns'];
    appPasswordUrl: string | null;
}

/**
 * Gmail's calendar: Google's older CalDAV address, which takes an app password (tried on 2026-12-03); its newer one
 * (apidata.googleusercontent.com) takes only Sign in with Google. A principal: Calendar follows it to the calendar home.
 */
export const googleCaldav = (email: string) => `https://www.google.com/calendar/dav/${encodeURIComponent(email)}/user/`;

/** Google's newer CalDAV address, for an account signed in with Google (a Bearer token). */
export const googleOauthCaldav = (email: string) => `https://apidata.googleusercontent.com/caldav/v2/${encodeURIComponent(email)}/user`;

/**
 * Google's contacts: the default address book of Google's CardDAV API (docs/contacts.md). Google documents it for OAuth
 * (Sign in with Google, scope `carddav`); whether it takes an app password is to be tried. Contacts finds the other
 * address books from it (the principal, then its home), and uses it alone when that can't be done.
 */
export const googleCarddav = (email: string) => `https://www.googleapis.com/carddav/v1/principals/${encodeURIComponent(email)}/lists/default/`;

export const GMAIL: Pick<Known, 'imap' | 'smtp'> = {
    imap: { host: 'imap.gmail.com', port: 993, security: 'tls' },
    smtp: { host: 'smtp.gmail.com', port: 465, security: 'tls' }
};

export const KNOWN: readonly Known[] = [
    {
        provider: 'gmail',
        domains: ['gmail.com', 'googlemail.com'],
        ...GMAIL,
        caldav: googleCaldav,
        carddav: googleCarddav,
        signIns: ['appPassword', 'google'],
        appPasswordUrl: 'https://myaccount.google.com/apppasswords'
    },
    {
        provider: 'icloud',
        domains: ['icloud.com', 'me.com', 'mac.com'],
        imap: { host: 'imap.mail.me.com', port: 993, security: 'tls' },
        smtp: { host: 'smtp.mail.me.com', port: 587, security: 'starttls' },
        caldav: () => 'https://caldav.icloud.com/',
        carddav: () => 'https://contacts.icloud.com/',
        signIns: ['appPassword'],
        appPasswordUrl: 'https://account.apple.com/account/manage'
    },
    {
        provider: 'fastmail',
        domains: ['fastmail.com', 'fastmail.fm'],
        imap: { host: 'imap.fastmail.com', port: 993, security: 'tls' },
        smtp: { host: 'smtp.fastmail.com', port: 465, security: 'tls' },
        caldav: () => 'https://caldav.fastmail.com/dav/',
        carddav: () => 'https://carddav.fastmail.com/dav/',
        signIns: ['appPassword'],
        appPasswordUrl: 'https://app.fastmail.com/settings/security/apps'
    },
    {
        // Microsoft turned password sign-in off for mail: Sign in with Microsoft is for later (docs/vault.md, Later).
        provider: 'outlook',
        domains: ['outlook.com', 'hotmail.com', 'live.com', 'msn.com'],
        imap: { host: 'outlook.office365.com', port: 993, security: 'tls' },
        smtp: { host: 'smtp.office365.com', port: 587, security: 'starttls' },
        caldav: null,
        carddav: null,
        signIns: ['password'],
        appPasswordUrl: null
    }
];

/** The provider of Jarvis's list a preset or a domain names, if any. */
export function knownProvider(provider: VaultProvider): Known | null {
    return KNOWN.find((known) => known.provider === provider) ?? null;
}

/**
 * An account's servers with its CardDAV address filled in from Jarvis's list when Contacts is ticked without one and the
 * provider is on it: an account added before Contacts gets it by ticking Contacts, nothing typed (docs/contacts.md).
 */
export function withKnownCarddav<T extends { email: string; provider: VaultProvider; uses: readonly VaultUse[]; servers: VaultServers }>(input: T): T {
    if (!input.uses.includes('contacts') || input.servers.carddav) return input;
    const carddav = knownProvider(input.provider)?.carddav?.(input.email.trim().toLowerCase()) ?? null;
    return carddav ? { ...input, servers: { ...input.servers, carddav } } : input;
}

/** What discovery reaches out with (tests give fakes: no network). */
export interface DiscoverDeps {
    fetch: typeof fetch;
    resolveSrv(name: string): Promise<{ name: string; port: number; priority: number; weight: number }[]>;
    resolveMx(name: string): Promise<{ exchange: string; priority: number }[]>;
    resolveTxt(name: string): Promise<string[][]>;
}

export const DISCOVER_DEPS: DiscoverDeps = {
    fetch: (input, init) => fetch(input, init),
    resolveSrv: (name) => dns.resolveSrv(name),
    resolveMx: (name) => dns.resolveMx(name),
    resolveTxt: (name) => dns.resolveTxt(name)
};

/** The domain of an address, lower-cased. */
export function domainOf(email: string): string {
    return email.slice(email.lastIndexOf('@') + 1).toLowerCase();
}

/** Finds the servers for an address. `ispdb`: Thunderbird's list may be asked (only the domain is sent). Never throws. */
export async function discover(email: string, options: { ispdb: boolean }, deps: DiscoverDeps = DISCOVER_DEPS): Promise<VaultDiscovery> {
    const address = email.trim().toLowerCase();
    const domain = domainOf(address);
    const known = KNOWN.find((item) => item.domains.includes(domain));
    if (known) return fromKnown(address, known, 'list', null);

    // Who handles the domain's mail: Google or Microsoft (Workspace, Microsoft 365) are theirs.
    const hostedBy = await mxHost(domain, deps);
    const config =
        (await autoconfig(`https://autoconfig.${domain}/mail/config-v1.1.xml`, address, deps)) ?? (await autoconfig(`https://${domain}/.well-known/autoconfig/mail/config-v1.1.xml`, address, deps));
    if (config) return withCalendar(address, domain, config, 'autoconfig', hostedBy, deps);
    if (hostedBy) return fromKnown(address, hostedBy === 'google' ? KNOWN[0]! : KNOWN[3]!, 'dns', hostedBy);
    if (options.ispdb) {
        const listed = await autoconfig(`https://autoconfig.thunderbird.net/v1.1/${encodeURIComponent(domain)}`, address, deps);
        if (listed) return withCalendar(address, domain, listed, 'ispdb', null, deps);
    }
    const srv = await srvMail(domain, deps);
    const caldav = await davOf('caldav', domain, deps);
    const carddav = await davOf('carddav', domain, deps);
    // Mail not found without Thunderbird's list: the screen asks whether it may be asked.
    if (srv.imap || srv.smtp || caldav || carddav)
        return result(address, 'dns', 'other', null, { imap: srv.imap, smtp: srv.smtp, caldav, carddav }, null, ['password'], null, !options.ispdb && !(srv.imap && srv.smtp));
    return result(address, 'none', 'other', null, { imap: null, smtp: null, caldav: null, carddav: null }, null, ['password'], null, !options.ispdb);
}

function fromKnown(email: string, known: Known, source: VaultDiscovery['source'], hostedBy: VaultDiscovery['hostedBy']): VaultDiscovery {
    const servers = { imap: { ...known.imap }, smtp: { ...known.smtp }, caldav: known.caldav?.(email) ?? null, carddav: known.carddav?.(email) ?? null };
    return result(email, source, known.provider, hostedBy, servers, null, [...known.signIns], known.appPasswordUrl, false);
}

function result(
    email: string,
    source: VaultDiscovery['source'],
    provider: VaultProvider,
    hostedBy: VaultDiscovery['hostedBy'],
    servers: VaultServers,
    user: string | null,
    signIns: VaultDiscovery['signIns'],
    appPasswordUrl: string | null,
    askIspdb: boolean
): VaultDiscovery {
    const uses: VaultUse[] = [];
    if (servers.imap && servers.smtp) uses.push('mail');
    if (servers.caldav) uses.push('calendar');
    if (servers.carddav) uses.push('contacts');
    return { email, source, provider, hostedBy, servers, uses, user, signIns, appPasswordUrl, askIspdb };
}

/** Mail found from a settings file; the calendar and the contacts from DNS, as such files say nothing of them. */
async function withCalendar(
    email: string,
    domain: string,
    config: { imap: MailServer | null; smtp: MailServer | null; user: string | null },
    source: VaultDiscovery['source'],
    hostedBy: VaultDiscovery['hostedBy'],
    deps: DiscoverDeps
): Promise<VaultDiscovery> {
    const caldav = await davOf('caldav', domain, deps);
    const carddav = await davOf('carddav', domain, deps);
    return result(email, source, 'other', hostedBy, { imap: config.imap, smtp: config.smtp, caldav, carddav }, config.user, ['password'], null, false);
}

/** Google or Microsoft, when the domain's mail goes to them. */
async function mxHost(domain: string, deps: DiscoverDeps): Promise<VaultDiscovery['hostedBy']> {
    const records = await quiet(deps.resolveMx(domain), []);
    const hosts = records.map((record) => record.exchange.toLowerCase().replace(/\.$/, ''));
    if (hosts.some((host) => host === 'smtp.google.com' || host.endsWith('.google.com') || host.endsWith('.googlemail.com'))) return 'google';
    if (hosts.some((host) => host.endsWith('.protection.outlook.com') || host.endsWith('.outlook.com'))) return 'microsoft';
    return null;
}

/** A settings file in Thunderbird's format (config-v1.1.xml): its first IMAP and SMTP servers, and the user name they want. */
async function autoconfig(url: string, email: string, deps: DiscoverDeps): Promise<{ imap: MailServer | null; smtp: MailServer | null; user: string | null } | null> {
    const text = await quiet(fetchText(url, deps), null);
    return text ? parseAutoconfig(text, email) : null;
}

/** Reads a config-v1.1.xml: null when it names no IMAP or SMTP server. */
export function parseAutoconfig(xml: string, email: string): { imap: MailServer | null; smtp: MailServer | null; user: string | null } | null {
    if (!/<clientConfig[\s>]/i.test(xml)) return null;
    const local = email.slice(0, email.lastIndexOf('@'));
    const fill = (value: string) =>
        value
            .replace(/%EMAILADDRESS%/g, email)
            .replace(/%EMAILLOCALPART%/g, local)
            .replace(/%EMAILDOMAIN%/g, domainOf(email));
    const tag = (block: string, name: string) => new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`, 'i').exec(block)?.[1] ?? null;
    let user: string | null = null;
    const server = (kind: 'incomingServer' | 'outgoingServer', type: 'imap' | 'smtp'): MailServer | null => {
        const blocks = [...xml.matchAll(new RegExp(`<${kind}\\s+type="${type}"\\s*>([\\s\\S]*?)</${kind}>`, 'gi'))].map((match) => match[1]!);
        for (const block of blocks) {
            const host = tag(block, 'hostname');
            const port = Number(tag(block, 'port'));
            const socket = (tag(block, 'socketType') ?? '').toUpperCase();
            if (!host || !Number.isInteger(port) || port < 1 || port > 65535 || host.includes('%')) continue;
            // A server without TLS is passed over: Jarvis sends a password only over TLS.
            const security = socket === 'SSL' ? 'tls' : socket === 'STARTTLS' ? 'starttls' : null;
            if (!security) continue;
            const name = tag(block, 'username');
            if (name && user === null) {
                const filled = fill(name);
                if (filled.toLowerCase() !== email) user = filled;
            }
            return { host: host.toLowerCase(), port, security };
        }
        return null;
    };
    const imap = server('incomingServer', 'imap');
    const smtp = server('outgoingServer', 'smtp');
    return imap || smtp ? { imap, smtp, user } : null;
}

/** The mail servers the domain's SRV records name (RFC 6186): IMAP with TLS first, submission with TLS first. */
async function srvMail(domain: string, deps: DiscoverDeps): Promise<{ imap: MailServer | null; smtp: MailServer | null }> {
    const first = async (name: string, security: MailServer['security']): Promise<MailServer | null> => {
        const records = (await quiet(deps.resolveSrv(name), [])).filter((record) => record.name && record.name !== '.' && record.port > 0);
        records.sort((a, b) => a.priority - b.priority || b.weight - a.weight);
        const record = records[0];
        return record ? { host: record.name.toLowerCase().replace(/\.$/, ''), port: record.port, security } : null;
    };
    const imap = (await first(`_imaps._tcp.${domain}`, 'tls')) ?? (await first(`_imap._tcp.${domain}`, 'starttls'));
    const smtp = (await first(`_submissions._tcp.${domain}`, 'tls')) ?? (await first(`_submission._tcp.${domain}`, 'starttls'));
    return { imap, smtp };
}

/**
 * The calendar's or the contacts' address: the CalDAV or CardDAV SRV record (with its TXT path, RFC 6764), else the
 * domain's /.well-known/caldav or /.well-known/carddav when it answers.
 */
export async function davOf(kind: 'caldav' | 'carddav', domain: string, deps: DiscoverDeps): Promise<string | null> {
    const name = `_${kind}s._tcp.${domain}`;
    const records = (await quiet(deps.resolveSrv(name), [])).filter((record) => record.name && record.name !== '.' && record.port > 0);
    records.sort((a, b) => a.priority - b.priority || b.weight - a.weight);
    const record = records[0];
    if (record) {
        const txt = (await quiet(deps.resolveTxt(name), [])).map((parts) => parts.join(''));
        const path = txt.map((line) => /^path=(.+)$/.exec(line)?.[1]).find(Boolean) ?? `/.well-known/${kind}`;
        const host = record.name.toLowerCase().replace(/\.$/, '');
        return `https://${host}${record.port === 443 ? '' : `:${record.port}`}${path.startsWith('/') ? path : `/${path}`}`;
    }
    const wellKnown = `https://${domain}/.well-known/${kind}`;
    const answer = await quiet(
        deps.fetch(wellKnown, { method: 'PROPFIND', headers: { Depth: '0' }, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) }).then((response) => response.status),
        0
    );
    // A redirect, a sign-in asked for, or a multistatus: a CalDAV (or CardDAV) server is there.
    return [207, 301, 302, 303, 307, 308, 401].includes(answer) ? wellKnown : null;
}

/** A small text over https, or null (not found, too long, not reachable). */
async function fetchText(url: string, deps: DiscoverDeps): Promise<string | null> {
    if (!url.startsWith('https://')) return null;
    const response = await deps.fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'follow', headers: { Accept: 'application/xml, text/xml' } });
    if (!response.ok) return null;
    const text = await response.text();
    return text.length > MAX_BYTES ? null : text;
}

/** What a lookup gave, or `fallback` when it failed. */
async function quiet<T>(promise: Promise<T>, fallback: T): Promise<T> {
    try {
        return await promise;
    } catch {
        return fallback;
    }
}
