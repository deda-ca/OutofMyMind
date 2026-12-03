import type { Contact, Labeled } from './types.ts';

// vCard (RFC 2426 for 3.0, RFC 6350 for 4.0, and what phones still write as 2.1), read and written without loss
// (docs/contacts.md, vCard). A card is kept as its list of properties, each with the line it was read from: Jarvis
// reads the few fields its tools use (name, organisation, emails, numbers, addresses, birthday, notes), and a change
// rewrites only the properties it touches. Everything else (photos, groups' labels, other apps' X- fields) is written
// back as it was, so a card Jarvis changed is the card it read plus that change. New cards are vCard 3.0, which every
// CardDAV server takes (Google's included).

/** A parameter: `TYPE=WORK,VOICE` is `{ name: 'TYPE', value: 'WORK,VOICE' }`; a 2.1 bare `WORK` is a TYPE. */
export interface VParam {
    name: string;
    value: string;
}

/** One property (a content line). */
export interface VProperty {
    /** Its group (`item1` in `item1.EMAIL`), or ''. */
    group: string;
    /** Upper-case: `EMAIL`. */
    name: string;
    params: VParam[];
    /** The value as written on the line (escaped; quoted-printable undone, the rest as it was). */
    value: string;
    /** The line as read (unfolded), written back as it was while the property isn't changed. */
    raw?: string;
}

/** A card: its properties, without BEGIN and END. */
export interface VCard {
    properties: VProperty[];
}

/** A card that can't be read. */
export class VCardError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'VCardError';
    }
}

/** The labels a new email or number may have (the tools' choices). */
export const EMAIL_LABELS = ['home', 'work', 'other'] as const;
export const PHONE_LABELS = ['cell', 'home', 'work', 'main', 'fax', 'pager', 'other'] as const;

/** TYPE values that aren't labels: what a value is, not whose. */
const NOT_LABELS = new Set(['internet', 'pref', 'voice', 'x400', 'msg', 'postal', 'parcel', 'dom', 'intl', 'text']);

/** The first card in a text: its lines unfolded, quoted-printable (2.1) decoded. Throws a `VCardError`. */
export function parseVCard(text: string): VCard {
    const lines = text
        .replace(/\r\n?/g, '\n')
        .replace(/\n[ \t]/g, '')
        .split('\n');
    const properties: VProperty[] = [];
    let inside = false;
    for (let index = 0; index < lines.length; index++) {
        let line = lines[index]!;
        if (!line.trim()) continue;
        // Quoted-printable (2.1) continues a line ending with '=' on the next, without a leading space.
        if (/ENCODING=QUOTED-PRINTABLE/i.test(line.slice(0, colonOf(line)))) while (line.endsWith('=') && index + 1 < lines.length) line = line.slice(0, -1) + lines[++index]!;
        const property = parseLine(line);
        if (!property) continue;
        if (property.name === 'BEGIN' && property.value.toUpperCase() === 'VCARD') {
            if (inside) throw new VCardError('A card inside a card.');
            inside = true;
            continue;
        }
        if (!inside) continue;
        if (property.name === 'END' && property.value.toUpperCase() === 'VCARD') return { properties };
        properties.push(property);
    }
    throw new VCardError(inside ? 'The card has no END:VCARD.' : 'No BEGIN:VCARD in it.');
}

/** A card as text: CRLF lines, folded at 75 octets, BEGIN and END around it. */
export function serializeVCard(card: VCard): string {
    const lines = ['BEGIN:VCARD', ...card.properties.map(lineOf), 'END:VCARD'];
    return `${lines.map(fold).join('\r\n')}\r\n`;
}

/** The index of the ':' that ends a line's name and parameters (not one inside a quoted parameter value). */
function colonOf(line: string): number {
    let quoted = false;
    for (let index = 0; index < line.length; index++) {
        const char = line[index];
        if (char === '"') quoted = !quoted;
        else if (char === ':' && !quoted) return index;
    }
    return -1;
}

function parseLine(line: string): VProperty | null {
    const colon = colonOf(line);
    if (colon <= 0) return null;
    const head = splitOutsideQuotes(line.slice(0, colon), ';');
    const full = head[0]!.trim();
    const dot = full.lastIndexOf('.');
    const params = head.slice(1).flatMap((part): VParam[] => {
        const equals = part.indexOf('=');
        if (equals < 0) return part.trim() ? [{ name: 'TYPE', value: part.trim() }] : [];
        return [{ name: part.slice(0, equals).trim().toUpperCase(), value: unquote(part.slice(equals + 1).trim()) }];
    });
    let value = line.slice(colon + 1);
    // Decoded, its newlines written as vCard's \n; its semicolons stay the parts' separators (N, ADR).
    if (params.some((param) => param.name === 'ENCODING' && /^quoted-printable$/i.test(param.value)))
        value = decodeQuotedPrintable(value, params.find((param) => param.name === 'CHARSET')?.value).replace(/\r?\n/g, '\\n');
    return { group: dot > 0 ? full.slice(0, dot) : '', name: (dot > 0 ? full.slice(dot + 1) : full).toUpperCase(), params, value, raw: line };
}

function splitOutsideQuotes(text: string, separator: string): string[] {
    const parts: string[] = [];
    let quoted = false;
    let start = 0;
    for (let index = 0; index < text.length; index++) {
        if (text[index] === '"') quoted = !quoted;
        else if (text[index] === separator && !quoted) {
            parts.push(text.slice(start, index));
            start = index + 1;
        }
    }
    parts.push(text.slice(start));
    return parts;
}

function unquote(value: string): string {
    return value.length >= 2 && value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
}

function decodeQuotedPrintable(value: string, charset = 'utf-8'): string {
    const bytes: number[] = [];
    for (let index = 0; index < value.length; index++) {
        const hex = value[index] === '=' ? value.slice(index + 1, index + 3) : '';
        if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
            bytes.push(parseInt(hex, 16));
            index += 2;
        } else bytes.push(...Buffer.from(value[index]!, 'utf8'));
    }
    try {
        return new TextDecoder(charset.toLowerCase()).decode(Uint8Array.from(bytes));
    } catch {
        return new TextDecoder('utf-8').decode(Uint8Array.from(bytes));
    }
}

/** A text value as written in a vCard: backslash, newline, comma and semicolon escaped. */
export function escapeText(text: string): string {
    return text.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
}

/** A text value read: its escapes undone. */
export function unescapeText(value: string): string {
    return value.replace(/\\([\\,;nN])/g, (_match, char: string) => (char === 'n' || char === 'N' ? '\n' : char));
}

/** A structured value's parts (N, ADR, ORG): split on the semicolons that aren't escaped, each unescaped. */
export function components(value: string): string[] {
    const parts: string[] = [];
    let current = '';
    for (let index = 0; index < value.length; index++) {
        const char = value[index]!;
        if (char === '\\' && index + 1 < value.length) {
            current += char + value[++index];
        } else if (char === ';') {
            parts.push(unescapeText(current));
            current = '';
        } else current += char;
    }
    parts.push(unescapeText(current));
    return parts;
}

function lineOf(property: VProperty): string {
    if (property.raw !== undefined) return property.raw;
    const params = property.params.map((param) => `;${param.name}=${/[:;,"]/.test(param.value) && param.name !== 'TYPE' ? `"${param.value.replace(/"/g, "'")}"` : param.value}`).join('');
    return `${property.group ? `${property.group}.` : ''}${property.name}${params}:${property.value}`;
}

/** A line folded at 75 octets (RFC 6350 §3.2), never inside a character. */
export function fold(line: string): string {
    if (Buffer.byteLength(line, 'utf8') <= 75) return line;
    const out: string[] = [];
    let current = '';
    let bytes = 0;
    for (const char of line) {
        const size = Buffer.byteLength(char, 'utf8');
        const limit = out.length === 0 ? 75 : 74;
        if (bytes + size > limit) {
            out.push(current);
            current = '';
            bytes = 0;
        }
        current += char;
        bytes += size;
    }
    out.push(current);
    return out.join('\r\n ');
}

//////////////// Reading ////////////////

/** The card's version: `3.0` unless it says. */
export function versionOf(card: VCard): string {
    return card.properties.find((property) => property.name === 'VERSION')?.value.trim() ?? '3.0';
}

/** A property's text value. */
function textOf(property: VProperty | undefined): string {
    return property ? unescapeText(property.value).trim() : '';
}

function first(card: VCard, name: string): VProperty | undefined {
    return card.properties.find((property) => property.name === name);
}

/** A property's label: its group's X-ABLabel (Apple's and Google's own labels), else its TYPE values that are labels. */
export function labelOf(card: VCard, property: VProperty): string {
    if (property.group) {
        const custom = card.properties.find((other) => other.group.toLowerCase() === property.group.toLowerCase() && other.name === 'X-ABLABEL');
        const text = textOf(custom).replace(/^_\$!<(.*)>!\$_$/, '$1');
        if (text) return text.toLowerCase();
    }
    const types = property.params
        .filter((param) => param.name === 'TYPE')
        .flatMap((param) => param.value.split(','))
        .map((type) => type.trim().toLowerCase())
        .filter((type) => type && !NOT_LABELS.has(type) && !type.startsWith('x-'));
    return [...new Set(types.map((type) => (type === 'mobile' || type === 'iphone' ? 'cell' : type)))].join(' ');
}

/** An address as one line: its parts that aren't empty, street first. */
function addressLine(value: string): string {
    const [box = '', extended = '', street = '', city = '', region = '', code = '', country = ''] = components(value);
    return [box, extended, street, city, [region, code].filter(Boolean).join(' '), country]
        .map((part) => part.replace(/\s*\n\s*/g, ', ').trim())
        .filter(Boolean)
        .join(', ');
}

/** What Jarvis reads of a card. */
export function contactOf(card: VCard): Contact {
    const labeled = (name: string, read: (property: VProperty) => string): Labeled[] =>
        card.properties
            .filter((property) => property.name === name)
            .flatMap((property) => {
                const value = read(property);
                return value ? [{ value, label: labelOf(card, property) }] : [];
            });
    const emails = labeled('EMAIL', (property) => textOf(property).replace(/^mailto:/i, ''));
    const phones = labeled('TEL', (property) => textOf(property).replace(/^tel:/i, ''));
    const addresses = labeled('ADR', (property) => addressLine(property.value));
    const nameParts = first(card, 'N') ? components(first(card, 'N')!.value) : [];
    const [family = '', given = '', additional = '', prefix = '', suffix = ''] = nameParts;
    const fromN = [prefix, given, additional, family, suffix]
        .map((part) => part.trim())
        .filter(Boolean)
        .join(' ');
    const org = first(card, 'ORG')
        ? components(first(card, 'ORG')!.value)
              .map((part) => part.trim())
              .filter(Boolean)
              .join(', ')
        : '';
    const name = textOf(first(card, 'FN')) || fromN || org || emails[0]?.value || phones[0]?.value || '';
    return {
        uid: textOf(first(card, 'UID')),
        name,
        nickname: textOf(first(card, 'NICKNAME')),
        org,
        title: textOf(first(card, 'TITLE')),
        emails,
        phones,
        addresses,
        birthday: textOf(first(card, 'BDAY')).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3'),
        notes: card.properties
            .filter((property) => property.name === 'NOTE')
            .map(textOf)
            .filter(Boolean)
            .join('\n'),
        urls: card.properties
            .filter((property) => property.name === 'URL')
            .map(textOf)
            .filter(Boolean)
    };
}

//////////////// Writing ////////////////

/** What a tool changes on a card. A text given empty removes it. */
export interface ContactChanges {
    name?: string;
    nickname?: string;
    org?: string;
    title?: string;
    notes?: string;
    birthday?: string;
    /** One postal address, as a line: it replaces the first (empty: removes them all). */
    address?: string;
    addEmails?: Labeled[];
    removeEmails?: string[];
    addPhones?: Labeled[];
    removePhones?: string[];
}

/** What a change did not find to remove. */
export interface ChangeResult {
    card: VCard;
    notFound: string[];
}

/** The digits of a number, for comparing numbers however they are written. */
export function digitsOf(text: string): string {
    return text.replace(/\D/g, '');
}

/** Whether two numbers are the same: the same digits, or one ends with the other (a country code more or less). */
export function samePhone(a: string, b: string): boolean {
    const x = digitsOf(a);
    const y = digitsOf(b);
    if (!x || !y) return false;
    if (x === y) return true;
    const [short, long] = x.length < y.length ? [x, y] : [y, x];
    return short.length >= 7 && long.endsWith(short);
}

/** A name split for N: the last word is the family name, the rest given (a single word: given only). */
export function nameParts(name: string): { family: string; given: string } {
    const words = name.trim().split(/\s+/).filter(Boolean);
    if (words.length <= 1) return { family: '', given: words[0] ?? '' };
    return { family: words.at(-1)!, given: words.slice(0, -1).join(' ') };
}

/** A birthday as written: YYYY-MM-DD, or --MM-DD (vCard 4.0) / a 3.0 card's YYYY-MM-DD with no year known. Throws a `VCardError`. */
export function checkBirthday(text: string): string {
    const trimmed = text.trim();
    const full = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    const noYear = /^-{0,2}(\d{2})-(\d{2})$/.exec(trimmed);
    const month = Number(full?.[2] ?? noYear?.[1]);
    const day = Number(full?.[3] ?? noYear?.[2]);
    if ((!full && !noYear) || month < 1 || month > 12 || day < 1 || day > 31) throw new VCardError(`"${text}" isn't a birthday: give it as YYYY-MM-DD (or MM-DD without the year).`);
    return full ? trimmed : `--${noYear![1]}-${noYear![2]}`;
}

/** A changed copy of a card: the properties touched rewritten, the rest as they were. Throws a `VCardError`. */
export function changeCard(card: VCard, changes: ContactChanges): ChangeResult {
    const next: VCard = { properties: card.properties.map((property) => ({ ...property, params: [...property.params] })) };
    const v4 = versionOf(next).startsWith('4');
    const notFound: string[] = [];
    if (changes.name !== undefined) {
        const name = changes.name.trim();
        if (!name) throw new VCardError('A contact needs a name.');
        setProperty(next, 'FN', escapeText(name));
        const { family, given } = nameParts(name);
        setProperty(next, 'N', `${escapeText(family)};${escapeText(given)};;;`);
    }
    if (changes.nickname !== undefined) setProperty(next, 'NICKNAME', changes.nickname.trim() ? escapeText(changes.nickname.trim()) : null);
    if (changes.org !== undefined) setProperty(next, 'ORG', changes.org.trim() ? escapeText(changes.org.trim()) : null);
    if (changes.title !== undefined) setProperty(next, 'TITLE', changes.title.trim() ? escapeText(changes.title.trim()) : null);
    if (changes.notes !== undefined) setProperty(next, 'NOTE', changes.notes.trim() ? escapeText(changes.notes.trim()) : null);
    if (changes.birthday !== undefined) {
        // --MM-DD without a year: vCard 4.0's form, which Apple and Google read in a 3.0 card too.
        setProperty(next, 'BDAY', changes.birthday.trim() ? checkBirthday(changes.birthday) : null);
    }
    if (changes.address !== undefined) {
        const address = changes.address.trim().replace(/\s*\n\s*/g, ', ');
        if (!address) removeAll(next, (property) => property.name === 'ADR');
        else setProperty(next, 'ADR', `;;${escapeText(address)};;;;`, [{ name: 'TYPE', value: v4 ? 'home' : 'HOME' }]);
    }
    for (const email of changes.removeEmails ?? []) {
        const wanted = email
            .trim()
            .toLowerCase()
            .replace(/^mailto:/, '');
        if (
            !removeAll(
                next,
                (property) =>
                    property.name === 'EMAIL' &&
                    unescapeText(property.value)
                        .trim()
                        .toLowerCase()
                        .replace(/^mailto:/, '') === wanted
            )
        )
            notFound.push(email);
    }
    for (const phone of changes.removePhones ?? []) {
        if (!removeAll(next, (property) => property.name === 'TEL' && samePhone(unescapeText(property.value).replace(/^tel:/i, ''), phone))) notFound.push(phone);
    }
    for (const email of changes.addEmails ?? []) {
        const value = email.value.trim();
        if (!/^[^@\s]+@[^@\s]+$/.test(value)) throw new VCardError(`"${email.value}" isn't an email address.`);
        if (next.properties.some((property) => property.name === 'EMAIL' && unescapeText(property.value).trim().toLowerCase() === value.toLowerCase())) continue;
        const types = v4 ? [email.label].filter(Boolean) : ['INTERNET', ...(email.label ? [email.label.toUpperCase()] : [])];
        insert(next, { group: '', name: 'EMAIL', params: types.length ? [{ name: 'TYPE', value: types.join(',') }] : [], value });
    }
    for (const phone of changes.addPhones ?? []) {
        const value = phone.value.trim();
        if (digitsOf(value).length < 3 || /[^\d\s+().\-/x#*pw,;]/i.test(value)) throw new VCardError(`"${phone.value}" isn't a phone number.`);
        if (next.properties.some((property) => property.name === 'TEL' && samePhone(unescapeText(property.value), value))) continue;
        const types = phone.label ? [v4 ? phone.label : phone.label.toUpperCase()] : [];
        insert(next, { group: '', name: 'TEL', params: types.length ? [{ name: 'TYPE', value: types.join(',') }] : [], value: escapeText(value) });
    }
    return { card: next, notFound };
}

/** A new card (vCard 3.0) with its UID, name and the fields given. Throws a `VCardError`. */
export function newCard(uid: string, changes: ContactChanges & { name: string }): VCard {
    const base: VCard = {
        properties: [
            { group: '', name: 'VERSION', params: [], value: '3.0' },
            { group: '', name: 'PRODID', params: [], value: '-//Jarvis//Contacts//EN' },
            { group: '', name: 'UID', params: [], value: escapeText(uid) }
        ]
    };
    return changeCard(base, changes).card;
}

/**
 * Sets the first property of that name to a value (null removes them all), keeping its group and its parameters but
 * those about how the old value was written (ENCODING, CHARSET, VALUE). A new one goes before the END.
 */
function setProperty(card: VCard, name: string, value: string | null, params?: VParam[]): void {
    if (value === null) {
        removeAll(card, (property) => property.name === name);
        return;
    }
    const at = card.properties.findIndex((property) => property.name === name);
    if (at < 0) {
        insert(card, { group: '', name, params: params ?? [], value });
        return;
    }
    const old = card.properties[at]!;
    card.properties[at] = { group: old.group, name, params: params ?? old.params.filter((param) => !['ENCODING', 'CHARSET', 'VALUE'].includes(param.name)), value };
}

/** Removes the properties that match, and the labels of their groups left with nothing to label. Whether any was. */
function removeAll(card: VCard, matches: (property: VProperty) => boolean): boolean {
    const gone = card.properties.filter(matches);
    if (!gone.length) return false;
    card.properties = card.properties.filter((property) => !gone.includes(property));
    for (const group of new Set(gone.map((property) => property.group.toLowerCase()).filter(Boolean))) {
        const left = card.properties.filter((property) => property.group.toLowerCase() === group);
        if (left.every((property) => property.name.startsWith('X-AB'))) card.properties = card.properties.filter((property) => !left.includes(property));
    }
    return true;
}

/** Adds a property after the last of its name, or at the end. */
function insert(card: VCard, property: VProperty): void {
    let at = -1;
    card.properties.forEach((other, index) => {
        if (other.name === property.name) at = index;
    });
    if (at < 0) card.properties.push(property);
    else card.properties.splice(at + 1, 0, property);
}
