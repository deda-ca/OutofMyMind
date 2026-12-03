// The Contacts module's text (docs/modules.md, Its text): the client puts it under `module.contacts`. English only, as the rest.

export default {
    noAccounts: 'No account yet: add one on System → Vault with Contacts ticked (Google, iCloud, Fastmail, or any CardDAV server).',
    accountReady: '{account}: {books}',
    accountFinding: '{account}: looking up its address books…',
    accountFailed: '{account}: {error}',
    locked: '{account}: waiting for the Vault to be unlocked (System → Vault).',
    bookMissing: '{account}: no address book “{book}” (its address books to use, on System → Vault).',
    unreadable: '{book}: {count} cards couldn’t be read, and are left out.',
    defaultMissing: 'The default address book “{book}” isn’t among those found (modules.contacts.default).',
    check: 'Check now',
    checkHint: 'Look up every account’s address books again and read them, to see they can be reached (or the server’s answer when they can’t).',
    tryBooks: 'Contacts: {count} address books found: {books}.',
    tryFailed: 'Contacts: {error}',
    tryNoServer: 'Contacts needs a CardDAV address.',
    choiceBooks: 'Address books to use',
    choiceBooksAll: 'None ticked: all of them.'
} as const;
