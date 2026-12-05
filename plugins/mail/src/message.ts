import { randomUUID } from 'node:crypto';

import { convert } from 'html-to-text';
import { simpleParser, type AddressObject, type ParsedMail } from 'mailparser';
import MailComposer from 'nodemailer/lib/mail-composer';
import type Mail from 'nodemailer/lib/mailer';

// An email as the model reads it (mailparser; HTML turned to text, links listed, attachments named), and an email Jarvis
// writes (nodemailer's composer): plain text, threaded when it is a reply.

/** The most links listed for an email. */
const LINKS_MAX = 30;
/** The most characters of an email's first line in a list. */
const FIRST_LINE_MAX = 160;

/** An email parsed: mailparser's, never turning HTML to text itself (it is done here, without the links inline). */
export function parse(source: Buffer | string): Promise<ParsedMail> {
    return simpleParser(source, { skipHtmlToText: true, skipTextToHtml: true, skipImageLinks: true, skipTextLinks: true });
}

/** "Maria Silva <maria@example.com>, bob@example.com". */
export function addresses(value: AddressObject | AddressObject[] | undefined): string {
    const list = Array.isArray(value) ? value : value ? [value] : [];
    return list
        .flatMap((item) => item.value)
        .map((entry) => (entry.name && entry.address ? `${entry.name} <${entry.address}>` : (entry.address ?? entry.name ?? '')))
        .filter(Boolean)
        .join(', ');
}

/** The bare addresses: `maria@example.com`. */
export function bareAddresses(value: AddressObject | AddressObject[] | undefined): string[] {
    const list = Array.isArray(value) ? value : value ? [value] : [];
    return list.flatMap((item) => item.value).flatMap((entry) => (entry.address ? [entry.address] : []));
}

/** The email's text: its plain text part, else its HTML as text; blank runs closed up. */
export function bodyText(parsed: ParsedMail): string {
    let text = parsed.text ?? '';
    if (!text.trim() && parsed.html) {
        text = convert(parsed.html, {
            wordwrap: false,
            selectors: [
                { selector: 'a', options: { ignoreHref: true } },
                { selector: 'img', format: 'skip' },
                { selector: 'h1', options: { uppercase: false } },
                { selector: 'h2', options: { uppercase: false } },
                { selector: 'h3', options: { uppercase: false } },
                { selector: 'table', format: 'dataTable' }
            ]
        });
    }
    return text
        .replace(/\r\n/g, '\n')
        .replace(/[ \t ]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/** The first line worth showing: not blank, not quoted, cut short. */
export function firstLine(text: string): string {
    const line =
        text
            .split('\n')
            .map((item) => item.trim())
            .find((item) => item && !item.startsWith('>')) ?? '';
    return line.length > FIRST_LINE_MAX ? `${line.slice(0, FIRST_LINE_MAX - 1)}…` : line;
}

/** The web addresses in the email (its HTML's links, else those in its text), each once. */
export function linksOf(parsed: ParsedMail): string[] {
    const found: string[] = [];
    if (parsed.html) for (const match of parsed.html.matchAll(/href\s*=\s*["']\s*(https?:[^"'\s]+)\s*["']/gi)) found.push(decodeEntities(match[1]!));
    else for (const match of (parsed.text ?? '').matchAll(/https?:\/\/[^\s<>()"']+/g)) found.push(match[0].replace(/[.,;:!?]+$/, ''));
    return [...new Set(found)].slice(0, LINKS_MAX);
}

/** The attachments, named: what a person would see as one (not the images inside the text). */
export function attachmentsOf(parsed: ParsedMail): { name: string; type: string; size: number }[] {
    return parsed.attachments
        .filter((item) => item.contentDisposition === 'attachment' || !item.related)
        .map((item) => ({ name: item.filename ?? '(no name)', type: item.contentType, size: item.size }));
}

/** Whether the email has attachments, from its parts (in a partial source: its type says mixed). */
export function hasAttachments(parsed: ParsedMail): boolean {
    const type = parsed.headers.get('content-type') as { value?: string } | string | undefined;
    const value = typeof type === 'string' ? type : type?.value;
    return attachmentsOf(parsed).length > 0 || value?.toLowerCase() === 'multipart/mixed';
}

/** "Re: Thursday", with Re: added once. */
export function replySubject(subject: string | undefined): string {
    const text = (subject ?? '').trim();
    return /^re\s*:/i.test(text) ? text : `Re: ${text}`.trim();
}

/** The References of a reply: the original's, then the original itself. */
export function replyReferences(parsed: ParsedMail): string[] {
    const references = Array.isArray(parsed.references) ? parsed.references : parsed.references ? parsed.references.split(/\s+/) : [];
    return [...references, ...(parsed.messageId ? [parsed.messageId] : [])].filter(Boolean);
}

/** The email Jarvis writes, ready to send or save. */
export interface Outgoing {
    from: { name?: string; address: string };
    to: string[];
    cc: string[];
    bcc: string[];
    subject: string;
    text: string;
    /** The draft's own HTML, when a draft written in a mail app is sent. */
    html?: string;
    inReplyTo?: string;
    references?: string[];
}

/** nodemailer's options for it, with the id and date set so the copy kept is the email sent. */
export function mailOptions(outgoing: Outgoing, messageId: string, date: Date): Mail.Options {
    return {
        from: outgoing.from.name ? { name: outgoing.from.name, address: outgoing.from.address } : outgoing.from.address,
        to: outgoing.to,
        ...(outgoing.cc.length > 0 ? { cc: outgoing.cc } : {}),
        ...(outgoing.bcc.length > 0 ? { bcc: outgoing.bcc } : {}),
        subject: outgoing.subject,
        text: outgoing.text,
        ...(outgoing.html ? { html: outgoing.html } : {}),
        ...(outgoing.inReplyTo ? { inReplyTo: outgoing.inReplyTo } : {}),
        ...(outgoing.references?.length ? { references: outgoing.references } : {}),
        messageId,
        date
    };
}

/** The email as bytes: what a draft or the copy in Sent is. Bcc is kept, as mail apps keep it in their own copy. */
export async function compose(options: Mail.Options): Promise<Buffer> {
    const node = new MailComposer(options).compile();
    (node as unknown as { keepBcc: boolean }).keepBcc = true;
    return node.build();
}

/** A new Message-ID on the sender's domain. */
export function newMessageId(address: string): string {
    const domain = address.split('@')[1] ?? 'jarvis.local';
    return `<${randomUUID()}@${domain}>`;
}

function decodeEntities(text: string): string {
    return text
        .replace(/&amp;/g, '&')
        .replace(/&#38;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");
}
