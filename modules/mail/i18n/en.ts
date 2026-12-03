// The Mail module's text (docs/modules.md, Its text): the client puts it under `module.mail`. English only, as the rest.

export default {
    noAccounts: 'No account yet: add one on System → Vault (Add account).',
    watching: '{account} ({address}): connected, watching the inbox.',
    connecting: '{account} ({address}): connecting…',
    connected: '{account} ({address}): connected (not watched).',
    notChecked: '{account} ({address}): not checked yet (not watched).',
    failed: '{account} ({address}): {error}',
    reconnect: '{account} ({address}): Google no longer accepts Jarvis’s access: sign in with Google again on System → Vault.',
    locked: '{account} ({address}): waiting for the Vault to be unlocked (System → Vault).',
    configIgnored: 'modules.mail.accounts → {account} ({address}) is in the Vault now (as {by}) and ignored here: delete it from the config file, and its password line from .env.',
    triageFailed: 'New mail can’t be looked at: {error}',
    check: 'Check now',
    checkHint: 'Sign in to every account now, and look for new mail in those watched.',
    tryInbox: 'Mail: signed in to {host}, the inbox has {count} emails.',
    trySmtp: 'Mail: signed in to {host} to send (nothing was sent).',
    tryFailed: 'Mail ({server}): {error}',
    tryNoServers: 'Mail needs both an IMAP and an SMTP server.',
    choiceWatch: 'Tell me about new mail that needs me (watch the inbox)'
} as const;
