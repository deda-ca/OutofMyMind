import z from 'zod';

import type { MailServer } from '@jarvis/module';

// 📧 Mail (docs/mail.md): its settings, `modules.mail` in the config file, the accounts as the module uses them (the
// Vault's), and the ids it gives emails.

/** `modules.mail` in the config file. The accounts are the Vault's (System → Vault), not the file's. */
export const MailSettingsSchema = z
    .object({
        triage: z.string().trim().max(2000).default('').meta({
            kind: 'text',
            description: 'Your own rules for which new mail needs you, added to the triage prompt.',
            example: 'Anything from my accountant is urgent. Newsletters never are.'
        })
    })
    .strict();

export type MailSettings = z.infer<typeof MailSettingsSchema>;

/** An account as the module uses it: one of the Vault's that may be used for mail, with Mail's own choice for it. */
export interface MailAccount {
    id: string;
    address: string;
    name?: string;
    /** The login: `user`, else the address. */
    user?: string;
    imap: MailServer;
    smtp: MailServer;
    /** How it signs in on the Vault: a password (given only for its own servers), or Sign in with Google (a token). */
    signIn: 'password' | 'google';
    watch: boolean;
}

/** What Mail keeps for each of the Vault's accounts (`choices` in its store, by the account's id): whether its inbox is watched. */
export const MailChoicesSchema = z.record(z.string(), z.object({ watch: z.boolean() }));

export type MailChoices = z.infer<typeof MailChoicesSchema>;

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
