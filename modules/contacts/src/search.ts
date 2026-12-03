import type { Contact } from './types.ts';
import { digitsOf, samePhone } from './vcard.ts';

// Finding a contact (docs/contacts.md, contacts__find): by name, nickname, organisation or title (every word, in any
// order, accents and case aside), by email address, or by number however it is written ("613-555-0123",
// "+1 (613) 555 0123" and a caller's "16135550123" are one number). The closest first: the whole name, then a name
// starting with it, then names with words starting with the words, then the words anywhere.

/** Lower case, without accents: "Hélène" → "helene". */
export function folded(text: string): string {
    return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Whether what was asked is a number: digits and what numbers are written with, at least 3 digits. */
export function isPhoneQuery(text: string): boolean {
    return /^[\d\s+().\-/]+$/.test(text.trim()) && digitsOf(text).length >= 3;
}

/** Whether a number has what was asked: the same number, or (a few digits asked) those digits in it. */
export function phoneMatches(query: string, phone: string): boolean {
    const wanted = digitsOf(query);
    if (wanted.length >= 7) return samePhone(query, phone);
    return wanted.length >= 3 && digitsOf(phone).includes(wanted);
}

/** How well a contact matches what was asked: 0 not at all, 100 the whole name or the exact address or number. */
export function matchScore(contact: Contact, query: string): number {
    const asked = query.trim();
    if (!asked) return 0;
    if (asked.includes('@')) {
        const wanted = folded(asked);
        const emails = contact.emails.map((email) => folded(email.value));
        if (emails.includes(wanted)) return 100;
        return emails.some((email) => email.includes(wanted)) ? 50 : 0;
    }
    if (isPhoneQuery(asked)) {
        if (contact.phones.some((phone) => digitsOf(phone.value) === digitsOf(asked))) return 100;
        return contact.phones.some((phone) => phoneMatches(asked, phone.value)) ? 90 : 0;
    }
    const wanted = folded(asked).replace(/\s+/g, ' ');
    const name = folded(contact.name);
    if (name === wanted || folded(contact.nickname) === wanted) return 100;
    if (name.startsWith(wanted)) return 80;
    const words = wanted.split(' ').filter(Boolean);
    const nameWords = `${name} ${folded(contact.nickname)}`.split(/[\s,.'’-]+/).filter(Boolean);
    if (words.every((word) => nameWords.some((part) => part.startsWith(word)))) return 60;
    const everything = [name, contact.nickname, contact.org, contact.title, ...contact.emails.map((email) => email.value)].map(folded).join('\n');
    return words.every((word) => everything.includes(word)) ? 30 : 0;
}

/** The items whose contact matches, the closest first (then by name). */
export function search<T extends { contact: Contact }>(items: readonly T[], query: string): T[] {
    return items
        .map((item) => ({ item, score: matchScore(item.contact, query) }))
        .filter((scored) => scored.score > 0)
        .sort((a, b) => b.score - a.score || a.item.contact.name.localeCompare(b.item.contact.name))
        .map((scored) => scored.item);
}
