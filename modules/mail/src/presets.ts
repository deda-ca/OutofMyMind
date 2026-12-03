// The servers of the providers most people use (docs/mail.md, Accounts): a preset fills in only these. Nothing else about
// a provider is special: Gmail is told apart by what its server says it can do (X-GM-EXT-1), not by its preset.

/** How a connection is made safe: TLS from the start, STARTTLS after connecting, or none (a server on this machine only). */
export const SECURITIES = ['tls', 'starttls', 'none'] as const;

export type Security = (typeof SECURITIES)[number];

export interface ServerAddress {
    host: string;
    port: number;
    security: Security;
}

export const PRESET_IDS = ['gmail', 'icloud', 'fastmail', 'outlook'] as const;

export type PresetId = (typeof PRESET_IDS)[number];

export const PRESETS: Record<PresetId, { imap: ServerAddress; smtp: ServerAddress }> = {
    gmail: { imap: { host: 'imap.gmail.com', port: 993, security: 'tls' }, smtp: { host: 'smtp.gmail.com', port: 465, security: 'tls' } },
    icloud: { imap: { host: 'imap.mail.me.com', port: 993, security: 'tls' }, smtp: { host: 'smtp.mail.me.com', port: 587, security: 'starttls' } },
    fastmail: { imap: { host: 'imap.fastmail.com', port: 993, security: 'tls' }, smtp: { host: 'smtp.fastmail.com', port: 465, security: 'tls' } },
    // Microsoft turned password sign-in off: an Outlook account works once connected accounts have Microsoft (docs/accounts.md, Later).
    outlook: { imap: { host: 'outlook.office365.com', port: 993, security: 'tls' }, smtp: { host: 'smtp.office365.com', port: 587, security: 'starttls' } }
};

/** The security a port usually has when it isn't said: 993 and 465 are TLS from the start, the others STARTTLS. */
export function securityOf(port: number): Security {
    return port === 993 || port === 465 ? 'tls' : 'starttls';
}
