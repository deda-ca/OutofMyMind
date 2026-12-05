import { describe, expect, it } from 'vitest';

import { changeCard, checkBirthday, components, contactOf, fold, newCard, parseVCard, samePhone, serializeVCard, VCardError } from '../src/vcard.ts';

// vCard (docs/contacts.md, vCard): read from 2.1, 3.0 and 4.0 cards as phones and Google write them, and written back
// without loss: a change rewrites only what it touches, the rest (a photo, Apple's and Google's group labels, X- fields)
// stays as it was.

const GOOGLE = [
    'BEGIN:VCARD',
    'VERSION:3.0',
    'UID:c1234',
    'FN:María López',
    'N:López;María;;;',
    'NICKNAME:Mimi',
    'ORG:Smile Dental;Front desk',
    'TITLE:Hygienist',
    'EMAIL;TYPE=INTERNET;TYPE=WORK:maria@smile.example',
    'item1.EMAIL;TYPE=INTERNET:mimi@example.com',
    'item1.X-ABLabel:_$!<Other>!$_',
    'TEL;TYPE=CELL:+1 613-555-0123',
    'item2.TEL:(613) 555-0199',
    'item2.X-ABLabel:Clinic',
    'ADR;TYPE=HOME:;;12 Elm St\\nApt 4;Ottawa;ON;K1A 0B1;Canada',
    'BDAY:1985-04-12',
    'NOTE:Allergic to latex\\, prefers mornings.',
    'PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/',
    ' 2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIy',
    'X-GOOGLE-SOMETHING;X-FOO="a:b":kept as it is',
    'END:VCARD',
    ''
].join('\r\n');

describe('reading a card', () => {
    it('reads what the tools use from a Google card: labels from TYPE and from the group’s X-ABLabel', () => {
        const contact = contactOf(parseVCard(GOOGLE));
        expect(contact).toEqual({
            uid: 'c1234',
            name: 'María López',
            nickname: 'Mimi',
            org: 'Smile Dental, Front desk',
            title: 'Hygienist',
            emails: [
                { value: 'maria@smile.example', label: 'work' },
                { value: 'mimi@example.com', label: 'other' }
            ],
            phones: [
                { value: '+1 613-555-0123', label: 'cell' },
                { value: '(613) 555-0199', label: 'clinic' }
            ],
            addresses: [{ value: '12 Elm St, Apt 4, Ottawa, ON K1A 0B1, Canada', label: 'home' }],
            birthday: '1985-04-12',
            notes: 'Allergic to latex, prefers mornings.',
            urls: []
        });
    });

    it('reads a 2.1 card: bare types, quoted-printable over two lines, no FN', () => {
        const text = [
            'BEGIN:VCARD',
            'VERSION:2.1',
            'N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Tremblay;H=C3=A9l=C3=A8ne;;;',
            'TEL;CELL;VOICE:6135550142',
            'NOTE;ENCODING=QUOTED-PRINTABLE:line one=0D=0A=',
            'line two',
            'END:VCARD'
        ].join('\r\n');
        const contact = contactOf(parseVCard(text));
        expect(contact.name).toBe('Hélène Tremblay');
        expect(contact.phones).toEqual([{ value: '6135550142', label: 'cell' }]);
        expect(contact.notes).toBe('line one\nline two');
    });

    it('reads a 4.0 card’s tel: and mailto: values, a year-less birthday, and names a card without a name by its address', () => {
        const contact = contactOf(parseVCard('BEGIN:VCARD\nVERSION:4.0\nEMAIL;TYPE=home:mailto:x@example.com\nTEL;VALUE=uri;TYPE="cell,voice":tel:+1-613-555-0100\nBDAY:--04-12\nEND:VCARD\n'));
        expect(contact).toMatchObject({ name: 'x@example.com', emails: [{ value: 'x@example.com', label: 'home' }], phones: [{ value: '+1-613-555-0100', label: 'cell' }], birthday: '--04-12' });
    });

    it('refuses what isn’t a card', () => {
        expect(() => parseVCard('hello')).toThrow(VCardError);
        expect(() => parseVCard('BEGIN:VCARD\r\nFN:x\r\n')).toThrow(/no END:VCARD/);
    });

    it('splits structured values on the semicolons that aren’t escaped', () => {
        expect(components('a\\;b;c\\,d;;e\\nf')).toEqual(['a;b', 'c,d', '', 'e\nf']);
    });
});

describe('writing a card', () => {
    it('writes back an untouched card as it was (but folded)', () => {
        const again = serializeVCard(parseVCard(GOOGLE));
        expect(parseVCard(again)).toEqual(parseVCard(GOOGLE));
        expect(again).toContain('X-GOOGLE-SOMETHING;X-FOO="a:b":kept as it is');
        for (const line of again.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    });

    it('changes only what it is asked to: the photo, labels and other fields stay', () => {
        const { card, notFound } = changeCard(parseVCard(GOOGLE), {
            name: 'Maria Lopez-Smith',
            org: '',
            addEmails: [{ value: 'maria@new.example', label: 'home' }],
            removeEmails: ['MIMI@example.com', 'nobody@example.com'],
            addPhones: [{ value: '613 555 0123', label: 'work' }],
            removePhones: ['6135550199'],
            birthday: '04-12'
        });
        expect(notFound).toEqual(['nobody@example.com']);
        const text = serializeVCard(card);
        expect(text).toContain('FN:Maria Lopez-Smith');
        expect(text).toContain('N:Lopez-Smith;Maria;;;');
        expect(text).not.toContain('ORG:');
        // The group's label goes with the email it labelled; the other group's with its number.
        expect(text).not.toContain('item1.');
        expect(text).not.toContain('item2.');
        expect(text).toContain('EMAIL;TYPE=INTERNET,HOME:maria@new.example');
        // The same number, written another way: not added twice.
        expect(text.match(/^TEL/gm)).toHaveLength(1);
        expect(text).toContain('BDAY:--04-12');
        expect(text).toContain('PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQ');
        expect(text).toContain('X-GOOGLE-SOMETHING;X-FOO="a:b":kept as it is');
        expect(text).toContain('NOTE:Allergic to latex\\, prefers mornings.');
        // The new email goes after the last email.
        const lines = text.split('\r\n');
        expect(lines.findIndex((line) => line.includes('maria@new.example'))).toBe(lines.findIndex((line) => line.includes('maria@smile.example')) + 1);
    });

    it('makes a new 3.0 card, escaping text', () => {
        const card = newCard('u-1', { name: 'Dr. Jo; Ann', org: 'Acme, Inc.', addPhones: [{ value: '+1 613 555 0100', label: 'cell' }], notes: 'two\nlines', address: '1 Main St, Ottawa' });
        const text = serializeVCard(card);
        expect(text).toMatch(/^BEGIN:VCARD\r\nVERSION:3\.0\r\nPRODID:-\/\/Jarvis\/\/Contacts\/\/EN\r\nUID:u-1\r\nFN:Dr\. Jo\\; Ann\r\nN:Ann;Dr\. Jo\\;;;;\r\n/);
        expect(text).toContain('ORG:Acme\\, Inc.');
        expect(text).toContain('TEL;TYPE=CELL:+1 613 555 0100');
        expect(text).toContain('NOTE:two\\nlines');
        expect(text).toContain('ADR;TYPE=HOME:;;1 Main St\\, Ottawa;;;;');
        expect(contactOf(parseVCard(text))).toMatchObject({ name: 'Dr. Jo; Ann', org: 'Acme, Inc.', notes: 'two\nlines', addresses: [{ value: '1 Main St, Ottawa', label: 'home' }] });
    });

    it('refuses a bad address, number or birthday, and a contact without a name', () => {
        const card = parseVCard(GOOGLE);
        expect(() => changeCard(card, { addEmails: [{ value: 'not an address', label: '' }] })).toThrow(/isn't an email address/);
        expect(() => changeCard(card, { addPhones: [{ value: 'call me', label: '' }] })).toThrow(/isn't a phone number/);
        expect(() => changeCard(card, { birthday: '1985-13-01' })).toThrow(/isn't a birthday/);
        expect(() => changeCard(card, { name: ' ' })).toThrow(/needs a name/);
        expect(checkBirthday('--12-25')).toBe('--12-25');
    });

    it('folds long lines at 75 octets without splitting a character', () => {
        const line = `NOTE:${'é'.repeat(100)}`;
        const folded = fold(line);
        for (const part of folded.split('\r\n')) expect(Buffer.byteLength(part)).toBeLessThanOrEqual(75);
        expect(folded.replace(/\r\n /g, '')).toBe(line);
    });

    it('tells the same number however it is written', () => {
        expect(samePhone('+1 (613) 555-0123', '613.555.0123')).toBe(true);
        expect(samePhone('16135550123', '613-555-0123')).toBe(true);
        expect(samePhone('555-0123', '613-555-0123')).toBe(true);
        expect(samePhone('0123', '613-555-0123')).toBe(false);
        expect(samePhone('613-555-0124', '613-555-0123')).toBe(false);
    });
});
