import type { MailServer, ScreenContext, VaultAccountInput, VaultAccountView, VaultCheck, VaultDiscovery, VaultHistoryView, VaultUse, VaultView } from '@jarvis/api';
import { has, t } from '../../../i18n/index.ts';
import { formatWhen } from './maintenance.ts';

// System → Vault (docs/vault.md): what the page says and the account form, kept out of the .vue files so they are tested.

/** A use's name on the screen. */
export function useName(use: VaultUse): string {
    return use === 'mail' ? t('system.vault.usesMail') : use === 'calendar' ? t('system.vault.usesCalendar') : t('system.vault.usesContacts');
}

/** What an account is used for, as a line. */
export function usesLine(uses: readonly VaultUse[]): string {
    return uses.length ? t('system.vault.usedFor', { uses: uses.map(useName).join(', ') }) : t('system.vault.usedForNothing');
}

/** A module's text by its i18n key (a choice's label), or the text itself when the catalog hasn't it. */
export function keyText(key: string): string {
    return has(key) ? t(key) : key;
}

/** One check of a try, as a line: the module's own text when it has it in the catalog. */
export function checkLine(check: VaultCheck): string {
    const text = has(check.key) ? t(check.key, check.params) : check.key;
    return check.module ? `${check.module.icon} ${check.module.name}: ${text}` : text;
}

/** An earlier version, as a line. */
export function historyLine(entry: VaultHistoryView): string {
    const why = { changed: t('system.vault.whyChanged'), deleted: t('system.vault.whyDeleted'), restored: t('system.vault.whyRestored'), signedIn: t('system.vault.whySignedIn') }[entry.why];
    return t('system.vault.historyEntry', { when: formatWhen(entry.at), why });
}

/** When an account was last used. */
export function usedLine(account: VaultAccountView): string {
    return account.usedAt ? t('system.vault.usedAt', { when: formatWhen(account.usedAt) }) : t('system.vault.neverUsed');
}

/** What the bubble is told the page shows: the lock and the accounts by address, never a secret (the page has none). */
export function vaultScreen(view: VaultView): ScreenContext {
    const lines = view.state.locked ? [t('system.vault.lockedTitle')] : view.accounts.map((account) => `${account.name} <${account.email}>: ${usesLine(account.uses)}`);
    return { app: 'vault', title: t('menu.item.vault'), view: (lines.length ? lines.join('\n') : t('system.vault.empty')).slice(0, 2000) };
}

/** The account form, as typed: ports as text so an empty box stays empty. */
export interface AccountForm {
    name: string;
    email: string;
    fromName: string;
    user: string;
    provider: VaultAccountInput['provider'];
    mail: boolean;
    calendar: boolean;
    contacts: boolean;
    imap: ServerForm;
    smtp: ServerForm;
    caldav: string;
    carddav: string;
    password: string;
}

export interface ServerForm {
    host: string;
    port: string;
    security: MailServer['security'];
}

function serverForm(server: MailServer | null, security: MailServer['security']): ServerForm {
    return server ? { host: server.host, port: String(server.port), security: server.security } : { host: '', port: '', security };
}

/** An empty form. */
export function emptyForm(): AccountForm {
    return {
        name: '',
        email: '',
        fromName: '',
        user: '',
        provider: 'other',
        mail: false,
        calendar: false,
        contacts: false,
        imap: serverForm(null, 'tls'),
        smtp: serverForm(null, 'tls'),
        caldav: '',
        carddav: '',
        password: ''
    };
}

/** The form after Find its servers: what was found, with the name made from the address. */
export function formFromDiscovery(form: AccountForm, found: VaultDiscovery): AccountForm {
    return {
        ...form,
        name: form.name || found.email.split('@')[0] || found.email,
        email: found.email,
        user: found.user && found.user !== found.email ? found.user : form.user,
        provider: found.provider,
        mail: found.uses.includes('mail'),
        calendar: found.uses.includes('calendar'),
        contacts: found.uses.includes('contacts'),
        imap: serverForm(found.servers.imap, 'tls'),
        smtp: serverForm(found.servers.smtp, 'tls'),
        caldav: found.servers.caldav ?? '',
        carddav: found.servers.carddav ?? ''
    };
}

/** The form for a saved account: its password left empty (kept unless one is typed). */
export function formFromAccount(account: VaultAccountView): AccountForm {
    return {
        name: account.name,
        email: account.email,
        fromName: account.fromName ?? '',
        user: account.user ?? '',
        provider: account.provider,
        mail: account.uses.includes('mail'),
        calendar: account.uses.includes('calendar'),
        contacts: account.uses.includes('contacts'),
        imap: serverForm(account.servers.imap, 'tls'),
        smtp: serverForm(account.servers.smtp, 'tls'),
        caldav: account.servers.caldav ?? '',
        carddav: account.servers.carddav ?? '',
        password: ''
    };
}

function server(form: ServerForm): MailServer | null {
    const port = Number(form.port);
    return form.host.trim() && Number.isInteger(port) && port > 0 ? { host: form.host.trim(), port, security: form.security } : null;
}

/** What the server is sent: a server without host or port left out; the password only when one is typed. */
export function inputOf(form: AccountForm): VaultAccountInput {
    const uses: VaultUse[] = [...(form.mail ? (['mail'] as const) : []), ...(form.calendar ? (['calendar'] as const) : []), ...(form.contacts ? (['contacts'] as const) : [])];
    return {
        name: form.name.trim(),
        email: form.email.trim(),
        fromName: form.fromName.trim() || null,
        user: form.user.trim() || null,
        provider: form.provider,
        servers: {
            imap: form.mail ? server(form.imap) : null,
            smtp: form.mail ? server(form.smtp) : null,
            caldav: form.calendar ? form.caldav.trim() || null : null,
            carddav: form.contacts ? form.carddav.trim() || null : null
        },
        uses,
        ...(form.password ? { password: form.password } : {})
    };
}

/** The domain of an address, as the ISPDB consent names it. */
export function domainOf(email: string): string {
    return email.split('@')[1]?.trim().toLowerCase() ?? '';
}
