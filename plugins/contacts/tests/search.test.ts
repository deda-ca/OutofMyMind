import { describe, expect, it } from 'vitest';

import { folded, isPhoneQuery, matchScore, search } from '../src/search.ts';
import type { Contact } from '../src/types.ts';

// Finding a contact (docs/contacts.md, contacts__find): by name in any order and without accents, by organisation, by an
// email address, by a number however written; the closest first.

function contact(name: string, extra: Partial<Contact> = {}): Contact {
    return { uid: name, name, nickname: '', org: '', title: '', emails: [], phones: [], addresses: [], birthday: '', notes: '', urls: [], ...extra };
}

const PEOPLE = [
    { contact: contact('María López', { nickname: 'Mimi', emails: [{ value: 'maria@smile.example', label: 'work' }], phones: [{ value: '+1 (613) 555-0123', label: 'cell' }] }) },
    { contact: contact('Mario Rossi', { org: 'Smile Dental' }) },
    { contact: contact('Ana Maria Silva') },
    { contact: contact('Bob', { phones: [{ value: '613-555-0199', label: '' }], notes: 'maria’s brother' }) }
];

describe('finding a contact', () => {
    it('finds by name, the whole name first, without accents or case', () => {
        expect(search(PEOPLE, 'maria lopez').map((item) => item.contact.name)).toEqual(['María López']);
        expect(search(PEOPLE, 'Maria').map((item) => item.contact.name)).toEqual(['María López', 'Ana Maria Silva']);
        expect(search(PEOPLE, 'lopez maria').map((item) => item.contact.name)).toEqual(['María López']);
        expect(search(PEOPLE, 'mimi').map((item) => item.contact.name)).toEqual(['María López']);
        expect(folded('Hélène')).toBe('helene');
    });

    it('finds by organisation, not by notes', () => {
        expect(search(PEOPLE, 'smile dental').map((item) => item.contact.name)).toEqual(['Mario Rossi']);
        expect(search(PEOPLE, 'brother')).toEqual([]);
    });

    it('finds by email address, exact before part', () => {
        expect(matchScore(PEOPLE[0]!.contact, 'MARIA@smile.example')).toBe(100);
        expect(matchScore(PEOPLE[0]!.contact, '@smile.example')).toBe(50);
        expect(search(PEOPLE, 'nobody@example.com')).toEqual([]);
    });

    it('finds by number however written, or by a few of its digits', () => {
        expect(isPhoneQuery('16135550123')).toBe(true);
        expect(isPhoneQuery('Maria')).toBe(false);
        expect(search(PEOPLE, '16135550123').map((item) => item.contact.name)).toEqual(['María López']);
        expect(search(PEOPLE, '613 555 0199').map((item) => item.contact.name)).toEqual(['Bob']);
        expect(
            search(PEOPLE, '555')
                .map((item) => item.contact.name)
                .sort()
        ).toEqual(['Bob', 'María López']);
    });
});
