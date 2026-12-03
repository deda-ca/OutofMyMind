import { ToolFailure, type ModuleLogger, type ModuleVault, type ToolNotice } from '@jarvis/module';

import { CalDav, type CalendarBackend, type FoundCalendar } from './caldav.ts';
import { occurrences, uidOf } from './events.ts';
import { PRESETS, type CalendarAccount, type CalendarEvent, type CalendarInfo, type CalendarObject, type CalendarSettings } from './types.ts';

// The accounts (the Vault's for calendars, and those still in `modules.calendar.accounts`) and their calendars
// (docs/calendar.md): each account's server, the calendars found on it (all, or those chosen), named
// `<account>/<calendar>`, and events read from several together.
// Nothing is kept on disk: each question asks the servers for the time it covers.

/** How long the calendars found on an account are used before they are looked up again. */
const FOUND_FOR_MS = 60 * 60_000;
/** After a failure, the soonest the calendars are looked up again. */
const RETRY_AFTER_MS = 60_000;
/** Addresses of events read lately, by `<calendar>\n<uid>`, so a change finds its event at once. */
const KNOWN_MAX = 2000;
const DAY = 86_400_000;

/** One account, as it is now, and what was found on it. */
interface AccountState {
    /** The account, as JSON: a different one is a different account. */
    key: string;
    entry: CalendarAccount;
    backend: CalendarBackend;
    calendars: CalendarInfo[] | null;
    /** Every calendar found on it, chosen or not (the Vault's account page offers them). */
    all: FoundCalendar[] | null;
    /** Entries of `calendars` not found on it. */
    missing: string[];
    error: string | null;
    checkedAt: number;
    finding: Promise<void> | null;
}

/** The accounts, as `CalendarAccounts` gives them. */
export interface AccountSource {
    list(): CalendarAccount[];
    /** The Vault's account an id names: its own, or that of a config entry it took over. */
    aliasOf(id: string): string;
    /** The config file's entries ignored now. */
    ignored(): { id: string; by: string }[];
}

export interface CalendarsOptions {
    settings: () => CalendarSettings;
    accounts: AccountSource;
    /** The Vault: its secrets, and whether it is locked (its accounts wait then). */
    vault: ModuleVault;
    logger: ModuleLogger;
    /** An account's server (tests: a fake one). */
    backend?: (account: CalendarAccount, url: string) => CalendarBackend;
    /** The calendars found changed: the Tools screen shows them again. */
    changed?: () => void;
    now?: () => Date;
}

/** Events read from several calendars, and those that couldn't be read. */
export interface Read {
    events: CalendarEvent[];
    failures: string[];
}

/** An event's id taken apart. */
export interface EventId {
    calendar: CalendarInfo;
    uid: string;
    /** One occurrence of a repeating event: when it was due. */
    recurrenceId: Date | null;
}

export class Calendars {
    private readonly options: CalendarsOptions;
    private readonly states = new Map<string, AccountState>();
    private readonly known = new Map<string, string>();
    private readonly now: () => Date;

    constructor(options: CalendarsOptions) {
        this.options = options;
        this.now = options.now ?? (() => new Date());
    }

    /** The accounts as they are now: a changed one starts afresh, a removed one goes. */
    private reconcile(): AccountState[] {
        const entries = this.options.accounts.list();
        const ids = new Set(entries.map((entry) => entry.id));
        for (const id of this.states.keys()) if (!ids.has(id)) this.states.delete(id);
        return entries.map((entry) => {
            const key = JSON.stringify(entry);
            const state = this.states.get(entry.id);
            if (state && state.key === key) return state;
            const url = entry.url ?? PRESETS[entry.preset!];
            const backend = this.options.backend?.(entry, url) ?? new CalDav({ id: entry.id, url, user: entry.user, auth: entry.auth, vault: this.options.vault, logger: this.options.logger });
            const fresh: AccountState = { key, entry, backend, calendars: null, all: null, missing: [], error: null, checkedAt: 0, finding: null };
            this.states.set(entry.id, fresh);
            return fresh;
        });
    }

    /** Looks up every account's calendars again (on start, and when the settings change). Failures are kept, not thrown. */
    public async refresh(signal: AbortSignal = AbortSignal.timeout(120_000)): Promise<void> {
        await Promise.all(this.reconcile().map((state) => this.find(state, signal, true)));
    }

    /** The accounts' ids. */
    public accountIds(): string[] {
        return this.options.accounts.list().map((entry) => entry.id);
    }

    /** A name (`google/Family`) or an event id with its account part as the Vault's account says it (a config entry it took over: its id). */
    private unalias(name: string): string {
        const at = name.indexOf('/');
        if (at <= 0) return name;
        const account = name.slice(0, at);
        const alias = this.options.accounts.aliasOf(account.toLowerCase());
        return alias === account.toLowerCase() ? name : `${alias}${name.slice(at)}`;
    }

    /** Every calendar found on an account, chosen or not, by name (looked up when not yet); null when it couldn't be. */
    public async available(id: string, signal: AbortSignal): Promise<string[] | null> {
        const state = this.reconcile().find((item) => item.entry.id === id);
        if (!state) return null;
        await this.find(state, signal, false);
        return state.all?.map((calendar) => calendar.displayName) ?? null;
    }

    /** The calendars found so far (the instructions, the notices), without asking any server. */
    public found(): CalendarInfo[] {
        const states = this.reconcile();
        // An account new in the settings is looked up now, in the background.
        for (const state of states) if (!state.calendars && !state.error && !state.finding) this.find(state, AbortSignal.timeout(120_000), false).catch(() => undefined);
        return states.flatMap((state) => state.calendars ?? []);
    }

    /** Every calendar in use, looked up when not yet found (or found long ago). Accounts that fail are in `failures`. */
    public async all(signal: AbortSignal): Promise<{ calendars: CalendarInfo[]; failures: string[] }> {
        const states = this.reconcile();
        await Promise.all(states.map((state) => this.find(state, signal, false)));
        return {
            calendars: states.flatMap((state) => state.calendars ?? []),
            failures: states.filter((state) => !state.calendars && state.error).map((state) => state.error!)
        };
    }

    /** A calendar by its name (`google/Family`), or by its name alone when only one account has it. */
    public async resolve(name: string, signal: AbortSignal): Promise<CalendarInfo> {
        const { calendars, failures } = await this.all(signal);
        const wanted = this.unalias(name.trim()).toLowerCase();
        const exact = calendars.find((calendar) => calendar.name.toLowerCase() === wanted);
        if (exact) return exact;
        const byPart = calendars.filter(
            (calendar) => calendar.displayName.toLowerCase() === wanted || calendar.id.toLowerCase() === wanted || `${calendar.account}/${calendar.id}`.toLowerCase() === wanted
        );
        if (byPart.length === 1) return byPart[0]!;
        if (byPart.length > 1) throw new ToolFailure(`"${name}" is in more than one account: say which (${byPart.map((calendar) => calendar.name).join(', ')}).`);
        const account = wanted.split('/')[0]!;
        if (wanted.includes('/') && !this.accountIds().includes(account))
            throw new ToolFailure(`No calendar account "${account}": the accounts are ${this.accountIds().join(', ') || 'none (they are added on System → Vault)'}.`);
        throw new ToolFailure(`No calendar "${name}". The calendars are ${calendars.map((calendar) => calendar.name).join(', ') || 'none found'}${failures.length ? `; ${failures.join(' ')}` : ''}.`);
    }

    /** Where new events go: `default`, else the first calendar that can be written. */
    public async defaultCalendar(signal: AbortSignal): Promise<CalendarInfo> {
        const name = this.options.settings().default;
        if (name) return this.resolve(name, signal);
        const { calendars, failures } = await this.all(signal);
        const first = calendars.find((calendar) => !calendar.readOnly);
        if (first) return first;
        if (failures.length) throw new ToolFailure(failures.join(' '));
        throw new ToolFailure(this.accountIds().length ? 'No calendar that can be written was found on the accounts.' : 'No calendar account is set up: they are added on System → Vault.');
    }

    /** The server a calendar is on. */
    public backendOf(calendar: CalendarInfo): CalendarBackend {
        const state = this.states.get(calendar.account) ?? this.reconcile().find((item) => item.entry.id === calendar.account);
        if (!state) throw new ToolFailure(`No calendar account "${calendar.account}".`);
        return state.backend;
    }

    /** An id the tools gave (`google/Family/<uid>`, `…@<when>` for one occurrence) taken apart. */
    public async parseId(given: string, signal: AbortSignal): Promise<EventId> {
        const id = this.unalias(given.trim());
        const account = id.split('/')[0] ?? '';
        if (!this.accountIds().includes(account))
            throw new ToolFailure(`"${id}" isn't an event id from calendar__agenda or calendar__find (they start with the account: ${this.accountIds().join(', ')}).`);
        const { calendars } = await this.all(signal);
        const calendar = calendars.filter((item) => item.account === account && id.startsWith(`${item.name}/`)).sort((a, b) => b.name.length - a.name.length)[0];
        if (!calendar) throw new ToolFailure(`"${id}" names no calendar of ${account} in use now: look again with calendar__agenda or calendar__find.`);
        const rest = id.slice(calendar.name.length + 1);
        const at = rest.lastIndexOf('@');
        const when = at > 0 ? rest.slice(at + 1) : '';
        if (/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(when) && !Number.isNaN(new Date(when).getTime())) return { calendar, uid: rest.slice(0, at), recurrenceId: new Date(when) };
        if (!rest) throw new ToolFailure(`"${id}" has no event in it.`);
        return { calendar, uid: rest, recurrenceId: null };
    }

    /** The events with an occurrence in [from, to) on those calendars, by start; a calendar that fails is named. */
    public async read(calendars: CalendarInfo[], from: Date, to: Date, signal: AbortSignal): Promise<Read> {
        const results = await Promise.allSettled(calendars.map(async (calendar) => ({ calendar, objects: await this.backendOf(calendar).events(calendar.url, from, to, signal) })));
        const events: CalendarEvent[] = [];
        const failures: string[] = [];
        results.forEach((result, index) => {
            if (result.status === 'rejected') {
                if (signal.aborted) throw result.reason;
                failures.push(`${calendars[index]!.name} couldn't be read: ${(result.reason as Error).message}`);
                return;
            }
            for (const object of result.value.objects) events.push(...this.eventsOf(result.value.calendar, object, from, to));
        });
        return { events: events.sort((a, b) => a.start.getTime() - b.start.getTime() || a.calendar.localeCompare(b.calendar)), failures };
    }

    /** An object's occurrences in [from, to), with ids; its address is remembered. */
    public eventsOf(calendar: CalendarInfo, object: CalendarObject, from: Date, to: Date): CalendarEvent[] {
        let list;
        try {
            list = occurrences(object.ics, from, to);
        } catch (error) {
            this.options.logger.debug({ calendar: calendar.name, reason: (error as Error).message }, 'An event couldn’t be read.');
            return [];
        }
        return list.map((item) => {
            this.remember(calendar, item.uid, object.url);
            return { ...item, calendar: calendar.name, id: `${calendar.name}/${item.uid}${item.recurrenceId ? `@${item.recurrenceId}` : ''}` };
        });
    }

    /** The object holding an event, as it is on the server now; null when there is none. */
    public async locate(calendar: CalendarInfo, uid: string, around: Date | null, signal: AbortSignal): Promise<CalendarObject | null> {
        const backend = this.backendOf(calendar);
        const matches = (object: CalendarObject | null) => {
            if (!object) return false;
            try {
                return uidOf(object.ics) === uid;
            } catch {
                return false;
            }
        };
        const url = this.known.get(`${calendar.name}\n${uid}`);
        if (url) {
            const object = await backend.get(calendar.url, url, signal);
            if (matches(object)) return object;
        }
        const byUid = await backend.byUid(calendar.url, uid, signal).catch((error: unknown) => {
            if (signal.aborted) throw error;
            return null;
        });
        if (matches(byUid)) return this.remembered(calendar, uid, byUid!);
        // A server that can't search by UID: the events around when it was.
        const at = around ?? this.now();
        const objects = await backend.events(calendar.url, new Date(at.getTime() - (around ? DAY : 31 * DAY)), new Date(at.getTime() + (around ? DAY : 366 * DAY)), signal);
        const found = objects.find(matches);
        return found ? this.remembered(calendar, uid, found) : null;
    }

    private remembered(calendar: CalendarInfo, uid: string, object: CalendarObject): CalendarObject {
        this.remember(calendar, uid, object.url);
        return object;
    }

    private remember(calendar: CalendarInfo, uid: string, url: string): void {
        const key = `${calendar.name}\n${uid}`;
        this.known.delete(key);
        this.known.set(key, url);
        if (this.known.size > KNOWN_MAX) this.known.delete(this.known.keys().next().value!);
    }

    /** What the Tools screen shows per account: its calendars, or why it fails. */
    public notices(): ToolNotice[] {
        const notice = (key: string, level: ToolNotice['level'], params: ToolNotice['params'] = {}): ToolNotice => ({ key: `module.calendar.${key}`, params, level, since: null });
        const states = this.reconcile();
        const ignored = this.options.accounts.ignored().map((entry) => notice('configIgnored', 'warning', { account: entry.id, by: entry.by }));
        if (!states.length) return [notice('noAccounts', 'info'), ...ignored];
        const out: ToolNotice[] = [];
        const locked = this.options.vault.locked();
        for (const state of states) {
            const account = state.entry.id;
            if (locked && 'vault' in state.entry.auth) out.push(notice('locked', 'warning', { account }));
            else if (state.error) out.push(notice('accountFailed', 'warning', { account, error: state.error }));
            else if (!state.calendars) out.push(notice('accountFinding', 'info', { account }));
            else
                out.push(
                    notice('accountReady', 'info', {
                        account,
                        calendars: state.calendars.map((calendar) => `${calendar.displayName}${calendar.readOnly ? ' (read-only)' : ''}${calendar.remind ? ' 🔔' : ''}`).join(', ') || '—'
                    })
                );
            for (const name of state.missing) out.push(notice('calendarMissing', 'warning', { account, calendar: name }));
        }
        const name = this.options.settings().default;
        const found = this.found();
        const wanted = this.unalias(name).toLowerCase();
        if (name && states.every((state) => state.calendars) && !found.some((calendar) => calendar.name.toLowerCase() === wanted)) out.push(notice('defaultMissing', 'warning', { calendar: name }));
        return [...out, ...ignored];
    }

    /** Looks up an account's calendars, unless they were found lately (or failed a moment ago). One lookup at a time. */
    private async find(state: AccountState, signal: AbortSignal, force: boolean): Promise<void> {
        const age = Date.now() - state.checkedAt;
        if (!force && (state.calendars ? age < FOUND_FOR_MS : state.error && age < RETRY_AFTER_MS)) return;
        state.finding ??= (async () => {
            try {
                const found = await state.backend.calendars(signal);
                const { calendars, missing } = choose(state.entry, found);
                if (this.states.get(state.entry.id) !== state) return;
                state.all = found;
                state.calendars = calendars;
                state.missing = missing;
                state.error = null;
                this.options.logger.debug({ account: state.entry.id, calendars: calendars.map((calendar) => calendar.name), missing }, 'Calendars found.');
            } catch (error) {
                if (signal.aborted && !(error instanceof ToolFailure)) throw error;
                state.error = error instanceof ToolFailure ? error.message : `${state.entry.id}: ${(error as Error).message}`;
                this.options.logger.warn({ account: state.entry.id, reason: state.error }, 'The calendars couldn’t be found.');
            } finally {
                state.checkedAt = Date.now();
                state.finding = null;
                this.options.changed?.();
            }
        })();
        await state.finding;
    }
}

/** The calendars of an account in use (all, or those chosen), named, with which remind; and those chosen but not found. */
export function choose(entry: CalendarAccount, found: FoundCalendar[]): { calendars: CalendarInfo[]; missing: string[] } {
    const matches = (calendar: FoundCalendar, wanted: string) => {
        const w = wanted.toLowerCase();
        return calendar.displayName.toLowerCase() === w || calendar.id.toLowerCase() === w || calendar.url === wanted;
    };
    let chosen = found;
    const missing: string[] = [];
    if (entry.calendars.length) {
        chosen = [];
        for (const wanted of entry.calendars) {
            const hit = found.find((calendar) => matches(calendar, wanted));
            if (hit) {
                if (!chosen.includes(hit)) chosen.push(hit);
                continue;
            }
            // Not listed by the server (a calendar shared into a Google account may not be): its address, or Google's id.
            const url = /^https?:\/\//.test(wanted) ? wanted : entry.preset === 'google' && wanted.includes('@') ? `${PRESETS.google}${encodeURIComponent(wanted)}/events/` : null;
            if (url) chosen.push({ url, displayName: wanted, id: wanted, readOnly: false });
            else missing.push(wanted);
        }
    }
    const everything = entry.remind.includes('*');
    const seen = new Set<string>();
    const calendars = chosen.map((calendar) => {
        let name = `${entry.id}/${calendar.displayName}`;
        // Two of the same name on one account: the second has its id.
        if (seen.has(name.toLowerCase())) name = `${name} (${calendar.id})`;
        seen.add(name.toLowerCase());
        return {
            account: entry.id,
            name,
            displayName: calendar.displayName,
            id: calendar.id,
            url: calendar.url,
            readOnly: calendar.readOnly,
            remind: everything || entry.remind.some((wanted) => matches(calendar, wanted)),
            ...(calendar.ctag ? { ctag: calendar.ctag } : {})
        };
    });
    return { calendars, missing };
}
