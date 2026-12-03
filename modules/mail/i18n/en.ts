// The Mail module's text (docs/modules.md, Its text): the client puts it under `module.mail`. English only, as the rest.

export default {
    noAccounts: 'No account set up yet: add them in the configuration (modules.mail.accounts).',
    watching: '{account} ({address}): connected, watching the inbox.',
    connecting: '{account} ({address}): connecting…',
    connected: '{account} ({address}): connected (not watched).',
    notChecked: '{account} ({address}): not checked yet (not watched).',
    failed: '{account} ({address}): {error}',
    reconnect: '{account} ({address}): the connected account needs connecting again, on System → Accounts.',
    triageFailed: 'New mail can’t be looked at: {error}',
    check: 'Check now',
    checkHint: 'Sign in to every account now, and look for new mail in those watched.'
} as const;
