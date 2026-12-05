import z from 'zod';

// 📇 Contacts (docs/contacts.md): its settings, `plugins.contacts` in the config file, its choices for each of the Vault's
// accounts, and what the rest of the plugin passes around: the accounts, their address books, and the contacts read.

/** `plugins.contacts` in the config file. Read on each use: a saved file applies to the next question. */
export const ContactsSettingsSchema = z
    .object({
        default: z.string().trim().max(300).default('').meta({
            kind: 'text',
            description: 'Where new contacts go unless another address book is named: <account>/<address book>. Empty: the first address book that can be written.',
            example: 'gmail/My Contacts'
        })
    })
    .strict();

export type ContactsSettings = z.infer<typeof ContactsSettingsSchema>;

/** What Contacts keeps for each of the Vault's accounts (`choices` in its store, by the account's id): its address books to use. */
export const ContactsChoicesSchema = z.record(z.string(), z.object({ books: z.array(z.string().max(300)).max(50) }));

export type ContactsChoices = z.infer<typeof ContactsChoicesSchema>;

/** One of the Vault's accounts, as Contacts uses it. */
export interface ContactsAccount {
    /** The Vault's account id: address books are named `<id>/<address book>`. */
    id: string;
    /** Its CardDAV address. */
    url: string;
    /** The sign-in name. */
    user: string;
    /** How it signs in: the Vault's password for its own server, or a Google token. */
    signIn: 'password' | 'google';
    /** The address books chosen (by name, id or address); empty: all. */
    books: string[];
}

/** An address book as the server lists it. */
export interface FoundBook {
    url: string;
    displayName: string;
    /** The last part of its address (Google's: `default`). */
    id: string;
    readOnly: boolean;
    /** Its change tag (or sync token), when the server gave one. */
    ctag?: string;
}

/** An address book in use, named for the model. */
export interface BookInfo extends FoundBook {
    /** The account's id. */
    account: string;
    /** `<account>/<address book name>`: what the model and the settings call it. */
    name: string;
}

/** A vCard on the server: its address, its ETag, its text. */
export interface CardObject {
    url: string;
    etag?: string;
    vcard: string;
}

/** A value with its label: `cell`, `work`, `home`, or what the card calls it. */
export interface Labeled {
    value: string;
    label: string;
}

/** What Jarvis reads of a vCard (docs/contacts.md, The tools). The rest of the card is kept as it is. */
export interface Contact {
    uid: string;
    /** FN, else made from N, the organisation, an address or a number. */
    name: string;
    nickname: string;
    org: string;
    title: string;
    emails: Labeled[];
    phones: Labeled[];
    /** Postal addresses, as one line each. */
    addresses: Labeled[];
    /** YYYY-MM-DD, --MM-DD without a year, or as the card has it. */
    birthday: string;
    notes: string;
    urls: string[];
}

/** A contact read from an address book, with its id for the model. */
export interface ContactEntry {
    contact: Contact;
    book: BookInfo;
    /** `<account>/<address book>/<card>`: the card's last address part, without `.vcf`. */
    id: string;
    object: CardObject;
}
