import z from 'zod';

import { PRESET_IDS, PRESETS, SECURITIES, securityOf, type PresetId, type ServerAddress } from './presets.ts';

// 📧 Mail (docs/mail.md): its settings, `modules.mail` in the config file, the accounts as the module uses them, and the
// ids it gives emails.

/** An account's id: what the tools and the model call it (`personal`). */
const ACCOUNT_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** A server on this machine: the only kind a connection without TLS may go to (a bridge such as Proton's). */
function isLoopback(host: string): boolean {
    return host === 'localhost' || host === '::1' || host === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(host);
}

const ServerSchema = z
    .object({
        host: z.string().trim().min(1).max(253),
        port: z.int().min(1).max(65535),
        security: z.enum(SECURITIES).optional()
    })
    .strict()
    .refine((server) => server.security !== 'none' || isLoopback(server.host), 'security "none" is only for a server on this machine (localhost)');

/** One account in `modules.mail.accounts`. */
export const MailAccountSchema = z
    .object({
        id: z.string().trim().regex(ACCOUNT_ID, 'lower-case letters, digits and dashes'),
        preset: z.enum(PRESET_IDS).optional(),
        imap: ServerSchema.optional(),
        smtp: ServerSchema.optional(),
        address: z.email(),
        name: z.string().trim().max(200).optional(),
        user: z.string().trim().min(1).max(320).optional(),
        auth: z.union([z.object({ password: z.string().min(1).max(1000) }).strict(), z.object({ account: z.string().trim().min(1).max(200) }).strict()]),
        watch: z.boolean().default(true)
    })
    .strict()
    .refine((account) => account.preset || (account.imap && account.smtp), 'give a preset, or both imap and smtp');

export type MailAccountEntry = z.infer<typeof MailAccountSchema>;

/** `modules.mail` in the config file. Applied on save: an account added is watched, one removed stops being. */
export const MailSettingsSchema = z
    .object({
        accounts: z
            .array(MailAccountSchema)
            .max(20)
            .default([])
            .refine((list) => new Set(list.map((account) => account.id)).size === list.length, 'An account id is used twice')
            .meta({
                kind: 'json',
                description:
                    'Accounts are added on System → Vault now: these entries are used until their address is in the Vault (Import from the config file there), then ignored, and can be deleted with their .env lines. Each: { id, preset?, imap?, smtp?, address, name?, user?, auth, watch? }. preset (gmail, icloud, fastmail, outlook) fills in the servers; otherwise imap and smtp are { host, port, security? } (security tls, starttls, or none for a server on this machine; by default tls on 993 and 465, else starttls). auth is { "password": "${NAME}" } from .env (a Gmail app password works), or { "account": "<id>" }, an account of the Vault. user is the login when it isn’t the address. watch (default true): tell you about new mail that needs you. The first account is the one written from when none is said.',
                example: [
                    { id: 'personal', preset: 'gmail', address: 'you@gmail.com', name: 'Your Name', auth: { password: '${JARVIS_MAIL_PERSONAL_PASSWORD}' } },
                    {
                        id: 'work',
                        imap: { host: 'mail.example.com', port: 993 },
                        smtp: { host: 'mail.example.com', port: 465 },
                        address: 'you@example.com',
                        auth: { password: '${JARVIS_MAIL_WORK_PASSWORD}' },
                        watch: false
                    }
                ]
            }),
        triage: z.string().trim().max(2000).default('').meta({
            kind: 'text',
            description: 'Your own rules for which new mail needs you, added to the triage prompt.',
            example: 'Anything from my accountant is urgent. Newsletters never are.'
        })
    })
    .strict();

export type MailSettings = z.infer<typeof MailSettingsSchema>;

/**
 * An account as the module uses it: one of the Vault's (`auth.vault`, how it signs in there), or one of the config file's,
 * its servers filled in from its preset.
 */
export interface MailAccount {
    id: string;
    address: string;
    name?: string;
    /** The login: `user`, else the address. */
    user?: string;
    preset?: PresetId;
    imap: ServerAddress;
    smtp: ServerAddress;
    auth: { password: string } | { account: string } | { vault: 'password' | 'google' };
    watch: boolean;
}

/** What Mail keeps for each of the Vault's accounts (`choices` in its store, by the account's id): whether its inbox is watched. */
export const MailChoicesSchema = z.record(z.string(), z.object({ watch: z.boolean() }));

export type MailChoices = z.infer<typeof MailChoicesSchema>;

/** The account with its servers: the preset's, with what is given over them. */
export function resolveAccount(entry: MailAccountEntry): MailAccount {
    const preset = entry.preset ? PRESETS[entry.preset] : undefined;
    const server = (given: MailAccountEntry['imap'], fallback: ServerAddress | undefined): ServerAddress => {
        if (!given) return fallback!;
        return { host: given.host, port: given.port, security: given.security ?? securityOf(given.port) };
    };
    return {
        id: entry.id,
        address: entry.address,
        ...(entry.name ? { name: entry.name } : {}),
        ...(entry.user ? { user: entry.user } : {}),
        ...(entry.preset ? { preset: entry.preset } : {}),
        imap: server(entry.imap, preset?.imap),
        smtp: server(entry.smtp, preset?.smtp),
        auth: entry.auth,
        watch: entry.watch
    };
}

/** "personal (you@gmail.com)": how an account is named to the model and the owner. */
export function accountLabel(account: Pick<MailAccount, 'id' | 'address'>): string {
    return `${account.id} (${account.address})`;
}

/**
 * An email's id: `<account>:<folder>:<uidvalidity>:<uid>`. The folder is its role (`inbox`, `sent`, `drafts`…) when it
 * has one, else its path, which may hold a colon: the account is before the first, the numbers after the last two. The
 * folder's UIDVALIDITY is in it, so an id from a folder that was rebuilt is refused rather than opening another email.
 */
export interface MailId {
    account: string;
    folder: string;
    uidValidity: string;
    uid: number;
}

export function formatId(id: MailId): string {
    return `${id.account}:${id.folder}:${id.uidValidity}:${id.uid}`;
}

/** The id's parts, or null when it isn't one. */
export function parseId(text: string): MailId | null {
    const match = /^([a-z0-9][a-z0-9-]*):(.+):(\d+):(\d+)$/.exec(text.trim());
    if (!match) return null;
    return { account: match[1]!, folder: match[2]!, uidValidity: match[3]!, uid: Number(match[4]) };
}

/** What `host.store` keeps per account (`seen.<account>`): the inbox's UIDVALIDITY and the last UID looked at. */
export const SeenSchema = z.object({ uidValidity: z.string(), lastUid: z.int().min(0) });

export type Seen = z.infer<typeof SeenSchema>;
