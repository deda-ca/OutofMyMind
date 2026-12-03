import z from 'zod';

import { supersededBy, type VaultAccount } from '@jarvis/module';

import type { MailServer, VaultImportCandidate, VaultProvider, VaultServers, VaultUse } from '../types/index.ts';
import { KNOWN, googleCaldav } from './discover.ts';
import type { AccountFields } from './index.ts';

// The accounts written in the config file by hand (docs/vault.md, The accounts in `config.jsonc` today): Mail's and
// Calendar's `accounts`, their passwords from .env. Import brings them into the Vault, one account per address (Mail's
// and Calendar's for the same address together); after it, the modules ignore the entries, and the screens say to delete
// them. Jarvis never rewrites the config file. Read leniently: the modules' own schemas check the file.

const Server = z.object({ host: z.string(), port: z.number(), security: z.enum(['tls', 'starttls', 'none']).optional() });
const Auth = z.union([z.object({ password: z.string() }), z.object({ account: z.string() })]);

const MailEntry = z.object({
    id: z.string(),
    preset: z.string().optional(),
    imap: Server.optional(),
    smtp: Server.optional(),
    address: z.string(),
    name: z.string().optional(),
    user: z.string().optional(),
    auth: Auth
});

const CalendarEntry = z.object({ id: z.string(), preset: z.string().optional(), url: z.string().optional(), user: z.string().optional(), auth: Auth });

/** The CalDAV address of Calendar's presets, for a password (Google's: its older address, the newer takes only a token). */
const CALENDAR_PRESETS: Record<string, (email: string) => string> = {
    google: googleCaldav,
    icloud: () => 'https://caldav.icloud.com/',
    fastmail: () => 'https://caldav.fastmail.com/dav/'
};

/** One account of the config file, as Import and the notices see it. */
export interface ConfigAccount {
    use: VaultUse;
    id: string;
    /** Its address, or null (a calendar's user that isn't one). */
    email: string | null;
    /** The addresses it is known by: Mail's From and sign-in name; Calendar's user. */
    addresses: string[];
    /** `{ "account": "<id>" }`: a connected account (now in the Vault). */
    account: string | null;
    password: string | null;
    entry: z.infer<typeof MailEntry> | z.infer<typeof CalendarEntry>;
}

/** The accounts in the modules' sections, as the config file says now. */
export function configAccounts(sections: { mail?: unknown; calendar?: unknown }): ConfigAccount[] {
    const list = (section: unknown) => (section && typeof section === 'object' && Array.isArray((section as { accounts?: unknown }).accounts) ? (section as { accounts: unknown[] }).accounts : []);
    const out: ConfigAccount[] = [];
    for (const raw of list(sections.mail)) {
        const parsed = MailEntry.safeParse(raw);
        if (!parsed.success) continue;
        const entry = parsed.data;
        out.push({
            use: 'mail',
            id: entry.id,
            email: entry.address.toLowerCase(),
            addresses: [entry.address, entry.user ?? ''].filter(Boolean),
            account: 'account' in entry.auth ? entry.auth.account : null,
            password: 'password' in entry.auth ? entry.auth.password : null,
            entry
        });
    }
    for (const raw of list(sections.calendar)) {
        const parsed = CalendarEntry.safeParse(raw);
        if (!parsed.success) continue;
        const entry = parsed.data;
        const email = entry.user?.includes('@') ? entry.user.toLowerCase() : null;
        out.push({
            use: 'calendar',
            id: entry.id,
            email,
            addresses: email ? [email] : [],
            account: 'account' in entry.auth ? entry.auth.account : null,
            password: 'password' in entry.auth ? entry.auth.password : null,
            entry
        });
    }
    return out;
}

/** The Vault account that takes an entry's place, among those for its use; null when it is still used. */
export function supersedingAccount(entry: ConfigAccount, accounts: readonly VaultAccount[]): VaultAccount | null {
    return supersededBy(
        { addresses: entry.addresses, account: entry.account },
        accounts.filter((account) => account.uses.includes(entry.use))
    );
}

/** An account Import would bring in, with what it is written from. */
export interface ImportPlan {
    candidate: VaultImportCandidate;
    /** The account's fields; null when it can't be brought in (`error`). */
    fields: AccountFields | null;
    /** The id it keeps (Mail's, else Calendar's), so the email ids and the calendars' names stay. */
    id: string;
    error: string | null;
}

/**
 * What Import would bring in: the entries signing in with a password whose address isn't in the Vault yet, one account
 * per address. An entry with a connected account was moved into the Vault already (as that account).
 */
export function importPlans(entries: readonly ConfigAccount[], accounts: readonly VaultAccount[]): ImportPlan[] {
    const groups = new Map<string, ConfigAccount[]>();
    for (const entry of entries) {
        if (entry.account || !entry.email || supersedingAccount(entry, accounts)) continue;
        if (accounts.some((account) => account.email === entry.email)) continue;
        const group = groups.get(entry.email) ?? [];
        // One entry per module for an address: a second is left to the config file.
        if (!group.some((item) => item.use === entry.use)) group.push(entry);
        groups.set(entry.email, group);
    }
    return [...groups].map(([email, group]) => plan(email, group));
}

function plan(email: string, group: ConfigAccount[]): ImportPlan {
    const mail = group.find((entry) => entry.use === 'mail');
    const calendar = group.find((entry) => entry.use === 'calendar');
    const mailEntry = mail?.entry as z.infer<typeof MailEntry> | undefined;
    const calendarEntry = calendar?.entry as z.infer<typeof CalendarEntry> | undefined;
    const id = (mail ?? calendar)!.id;
    const uses: VaultUse[] = group.map((entry) => entry.use).sort();
    const candidate: VaultImportCandidate = { email, name: id, uses, from: group.map((entry) => `${entry.use}.${entry.id}`), signIn: 'password' };

    const domain = email.slice(email.lastIndexOf('@') + 1);
    const known = KNOWN.find((item) => item.provider === mailEntry?.preset) ?? KNOWN.find((item) => item.domains.includes(domain));
    const provider: VaultProvider = known?.provider ?? (calendarEntry?.preset === 'google' ? 'gmail' : ((calendarEntry?.preset as VaultProvider | undefined) ?? 'other'));
    const server = (given: z.infer<typeof Server> | undefined, fallback: MailServer | undefined): MailServer | null => {
        if (given) return { host: given.host.toLowerCase(), port: given.port, security: given.security ?? (given.port === 993 || given.port === 465 ? 'tls' : 'starttls') };
        return fallback ? { ...fallback } : null;
    };
    const preset = KNOWN.find((item) => item.provider === mailEntry?.preset);
    const servers: VaultServers = {
        imap: mailEntry ? server(mailEntry.imap, preset?.imap) : null,
        smtp: mailEntry ? server(mailEntry.smtp, preset?.smtp) : null,
        caldav: calendarEntry ? (calendarEntry.url ?? (calendarEntry.preset ? (CALENDAR_PRESETS[calendarEntry.preset]?.(calendarEntry.user ?? email) ?? null) : null)) : null,
        carddav: null
    };
    const password = mail?.password ?? calendar?.password ?? null;
    const user = mailEntry?.user ?? (calendarEntry?.user && calendarEntry.user.toLowerCase() !== email ? calendarEntry.user : null);
    if (!password) return { candidate, fields: null, id, error: 'api.vault.passwordMissing' };
    return {
        candidate,
        id,
        error: null,
        fields: { name: id, email, fromName: mailEntry?.name ?? null, user: user ?? null, provider, servers, uses, signIn: { type: 'password', password } }
    };
}
