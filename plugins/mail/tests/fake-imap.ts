import net from 'node:net';

// A small IMAP server for the tests, in-process on 127.0.0.1: enough of IMAP4rev1 for imapflow and the Mail plugin
// (sign-in with LOGIN or XOAUTH2, LIST with SPECIAL-USE, SELECT and EXAMINE, UID SEARCH, UID FETCH with BODY.PEEK and
// partials, UID STORE, APPEND with UIDPLUS, UID EXPUNGE, IDLE), with Gmail's X-GM-EXT-1 when asked. Not a real server:
// no sequence-number commands but FETCH answers, one session's changes seen by the others only as new mail.

export interface FakeMessage {
    uid: number;
    flags: Set<string>;
    date: Date;
    source: string;
}

export interface FakeFolder {
    path: string;
    specialUse?: string;
    uidValidity: number;
    uidNext: number;
    messages: FakeMessage[];
}

export interface FakeImapOptions {
    user: string;
    /** The password LOGIN takes. */
    password?: string;
    /** The tokens XOAUTH2 takes. */
    tokens?: string[];
    /** Gmail: X-GM-EXT-1, and X-GM-RAW searches the whole message. */
    gmail?: boolean;
    /** The folders besides INBOX: path and special use. */
    folders?: { path: string; specialUse?: string }[];
}

type Token = string | { literal: string } | Token[];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export class FakeImap {
    readonly folders = new Map<string, FakeFolder>();
    /** Every command received, without its tag (`UID FETCH 1:* (UID FLAGS)`); credentials included, it is a test. */
    readonly commands: string[] = [];
    /** Sign-ins refused. */
    refused = 0;
    private readonly options: FakeImapOptions;
    private readonly server: net.Server;
    private readonly sessions = new Set<Session>();
    port = 0;

    constructor(options: FakeImapOptions) {
        this.options = options;
        this.folders.set('INBOX', { path: 'INBOX', uidValidity: 1, uidNext: 1, messages: [] });
        for (const folder of options.folders ?? []) this.folders.set(folder.path, { ...folder, uidValidity: 1, uidNext: 1, messages: [] });
        this.server = net.createServer((socket) => {
            const session = new Session(this, socket);
            this.sessions.add(session);
            socket.on('close', () => this.sessions.delete(session));
        });
    }

    async start(): Promise<number> {
        await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
        this.port = (this.server.address() as net.AddressInfo).port;
        return this.port;
    }

    async stop(): Promise<void> {
        for (const session of this.sessions) session.socket.destroy();
        await new Promise<void>((resolve) => this.server.close(() => resolve()));
    }

    /** Drops every connection (a server restart, a network drop). */
    disconnectAll(): void {
        for (const session of this.sessions) session.socket.destroy();
    }

    get capabilities(): string {
        return ['IMAP4rev1', 'AUTH=PLAIN', 'AUTH=XOAUTH2', 'SASL-IR', 'SPECIAL-USE', 'UIDPLUS', 'IDLE', ...(this.options.gmail ? ['X-GM-EXT-1'] : [])].join(' ');
    }

    get gmail(): boolean {
        return this.options.gmail ?? false;
    }

    /** Adds an email to a folder, as if it arrived; sessions idling on it are told. Returns its UID. */
    deliver(path: string, source: string, options: { flags?: string[]; date?: Date } = {}): number {
        const folder = this.folders.get(path)!;
        const uid = folder.uidNext++;
        folder.messages.push({ uid, flags: new Set(options.flags ?? []), date: options.date ?? new Date(), source: Buffer.from(source.replace(/\r?\n/g, '\r\n'), 'utf8').toString('latin1') });
        for (const session of this.sessions) session.arrived(folder);
        return uid;
    }

    /** The folder rebuilt: a new UIDVALIDITY, and its emails numbered again. */
    rebuild(path: string): void {
        const folder = this.folders.get(path)!;
        folder.uidValidity++;
        folder.uidNext = 1;
        for (const message of folder.messages) message.uid = folder.uidNext++;
    }

    checkLogin(user: string, password: string): boolean {
        const ok = user === this.options.user && this.options.password !== undefined && password === this.options.password;
        if (!ok) this.refused++;
        return ok;
    }

    checkToken(user: string, token: string): boolean {
        const ok = user === this.options.user && (this.options.tokens ?? []).includes(token);
        if (!ok) this.refused++;
        return ok;
    }
}

class Session {
    readonly socket: net.Socket;
    private readonly fake: FakeImap;
    private buffer = Buffer.alloc(0);
    /** A command being read: its text so far, and the bytes of a literal still to come. */
    private pending: { text: string; literal: number } | null = null;
    private selected: FakeFolder | null = null;
    private readOnly = false;
    /** How many emails the selected folder had, as this session was told. */
    private known = 0;
    private idling: string | null = null;
    private authed = false;
    /** A command waiting for the client's next line (AUTHENTICATE without an initial response). */
    private continuation: ((line: string) => void) | null = null;

    constructor(fake: FakeImap, socket: net.Socket) {
        this.fake = fake;
        this.socket = socket;
        socket.on('data', (data: Buffer) => this.read(data));
        socket.on('error', () => undefined);
        this.send(`* OK [CAPABILITY ${fake.capabilities}] Fake IMAP ready`);
    }

    arrived(folder: FakeFolder): void {
        // Untagged, at once: a server may say so at any time, and imapflow listens whether it idles or not.
        if (this.selected === folder) this.tellExists();
    }

    private send(line: string | Buffer): void {
        if (this.socket.destroyed) return;
        this.socket.write(typeof line === 'string' ? `${line}\r\n` : line);
    }

    private tellExists(): void {
        if (!this.selected || this.selected.messages.length === this.known) return;
        this.known = this.selected.messages.length;
        this.send(`* ${this.known} EXISTS`);
    }

    private read(data: Buffer): void {
        this.buffer = Buffer.concat([this.buffer, data]);
        for (;;) {
            if (this.pending && this.pending.literal > 0) {
                if (this.buffer.length < this.pending.literal) return;
                this.pending.text += this.buffer.subarray(0, this.pending.literal).toString('latin1');
                this.buffer = this.buffer.subarray(this.pending.literal);
                this.pending.literal = 0;
            }
            const end = this.buffer.indexOf('\r\n');
            if (end < 0) return;
            const line = this.buffer.subarray(0, end).toString('latin1');
            this.buffer = this.buffer.subarray(end + 2);
            const literal = /\{(\d+)(\+?)\}$/.exec(line);
            const text = (this.pending?.text ?? '') + line;
            if (literal) {
                this.pending = { text: `${text}\r\n`, literal: Number(literal[1]) };
                if (!literal[2]) this.send('+ Ready for literal data');
                continue;
            }
            this.pending = null;
            this.command(text);
        }
    }

    private command(line: string): void {
        if (this.continuation) {
            const next = this.continuation;
            this.continuation = null;
            return next(line);
        }
        if (this.idling) {
            if (line.trim().toUpperCase() === 'DONE') {
                this.send(`${this.idling} OK IDLE terminated`);
                this.idling = null;
            }
            return;
        }
        const tokens = tokenize(line);
        const tag = tokens.shift() as string;
        let name = String(tokens.shift() ?? '').toUpperCase();
        let uid = false;
        if (name === 'UID') {
            uid = true;
            name = String(tokens.shift() ?? '').toUpperCase();
        }
        this.fake.commands.push(
            line
                .slice(tag.length + 1)
                .replace(/\r\n/g, ' ')
                .slice(0, 300)
        );
        try {
            this.run(tag, name, tokens, uid);
        } catch (error) {
            this.send(`${tag} BAD ${(error as Error).message}`);
        }
    }

    private run(tag: string, name: string, args: Token[], uid: boolean): void {
        const ok = (text = 'Completed') => this.send(`${tag} OK ${text}`);
        switch (name) {
            case 'CAPABILITY':
                this.send(`* CAPABILITY ${this.fake.capabilities}`);
                return ok();
            case 'NOOP':
                this.tellExists();
                return ok();
            case 'LOGOUT':
                this.send('* BYE Logging out');
                ok();
                this.socket.end();
                return;
            case 'LOGIN': {
                const [user, password] = args.map(text);
                if (!this.fake.checkLogin(user!, password!)) return this.send(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials (Failure)`);
                this.authed = true;
                return ok(`[CAPABILITY ${this.fake.capabilities}] Logged in`);
            }
            case 'AUTHENTICATE': {
                const mechanism = text(args[0]!).toUpperCase();
                if (args[1] === undefined) {
                    this.continuation = (line) => this.run(tag, name, [args[0]!, line.trim()], uid);
                    this.send('+ ');
                    return;
                }
                const initial = Buffer.from(text(args[1]), 'base64').toString('utf8');
                let good = false;
                if (mechanism === 'XOAUTH2') {
                    const user = /user=([^\x01]*)/.exec(initial)?.[1] ?? '';
                    const token = /auth=Bearer ([^\x01]*)/.exec(initial)?.[1] ?? '';
                    good = this.fake.checkToken(user, token);
                } else if (mechanism === 'PLAIN') {
                    const [, user, password] = initial.split('\x00');
                    good = this.fake.checkLogin(user ?? '', password ?? '');
                }
                if (!good) return this.send(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials (Failure)`);
                this.authed = true;
                return ok(`[CAPABILITY ${this.fake.capabilities}] Authenticated`);
            }
        }
        if (!this.authed) return this.send(`${tag} NO Not signed in`);
        switch (name) {
            case 'LIST':
            case 'LSUB': {
                // `LIST "" ""` asks for the delimiter.
                if (text(args[1] ?? '') === '') {
                    this.send(`* ${name} (\\Noselect) "/" ""`);
                    return ok();
                }
                for (const folder of this.fake.folders.values()) {
                    const flags = ['\\HasNoChildren', ...(folder.specialUse ? [folder.specialUse] : [])];
                    this.send(`* ${name} (${flags.join(' ')}) "/" ${quote(folder.path)}`);
                }
                return ok();
            }
            case 'SELECT':
            case 'EXAMINE': {
                const folder = this.fake.folders.get(text(args[0]!));
                if (!folder) return this.send(`${tag} NO No such folder`);
                this.selected = folder;
                this.readOnly = name === 'EXAMINE';
                this.known = folder.messages.length;
                this.send('* FLAGS (\\Answered \\Flagged \\Draft \\Deleted \\Seen)');
                this.send('* OK [PERMANENTFLAGS (\\Answered \\Flagged \\Draft \\Deleted \\Seen \\*)] Flags permitted');
                this.send(`* ${folder.messages.length} EXISTS`);
                this.send('* 0 RECENT');
                this.send(`* OK [UIDVALIDITY ${folder.uidValidity}] UIDs valid`);
                this.send(`* OK [UIDNEXT ${folder.uidNext}] Predicted next UID`);
                return ok(this.readOnly ? '[READ-ONLY] Examined' : '[READ-WRITE] Selected');
            }
            case 'STATUS': {
                const folder = this.fake.folders.get(text(args[0]!));
                if (!folder) return this.send(`${tag} NO No such folder`);
                const unseen = folder.messages.filter((message) => !message.flags.has('\\Seen')).length;
                this.send(`* STATUS ${quote(folder.path)} (MESSAGES ${folder.messages.length} UIDNEXT ${folder.uidNext} UIDVALIDITY ${folder.uidValidity} UNSEEN ${unseen})`);
                return ok();
            }
            case 'CLOSE':
            case 'UNSELECT':
                this.selected = null;
                return ok();
            case 'IDLE':
                this.idling = tag;
                this.send('+ idling');
                this.tellExists();
                return;
            case 'APPEND': {
                const folder = this.fake.folders.get(text(args[0]!));
                if (!folder) return this.send(`${tag} NO [TRYCREATE] No such folder`);
                const flags = args.find((arg): arg is Token[] => Array.isArray(arg)) ?? [];
                const literal = args[args.length - 1] as { literal: string };
                const message: FakeMessage = { uid: folder.uidNext++, flags: new Set(flags.map(text)), date: new Date(), source: literal.literal };
                folder.messages.push(message);
                return ok(`[APPENDUID ${folder.uidValidity} ${message.uid}] Appended`);
            }
        }
        const folder = this.selected;
        if (!folder) return this.send(`${tag} BAD No folder selected`);
        switch (name) {
            case 'SEARCH': {
                const found = folder.messages.filter((message, index) => matches(message, index + 1, folder, criteria(args), this.fake.gmail));
                this.send(`* SEARCH${found.map((message) => ` ${uid ? message.uid : folder.messages.indexOf(message) + 1}`).join('')}`);
                return ok();
            }
            case 'FETCH': {
                const set = text(args[0]!);
                const items = Array.isArray(args[1]) ? args[1].map(text) : [text(args[1]!)];
                folder.messages.forEach((message, index) => {
                    if (!inSet(uid ? message.uid : index + 1, set, uid ? folder.uidNext - 1 : folder.messages.length)) return;
                    this.send(this.fetchLine(message, index + 1, items, uid));
                });
                return ok();
            }
            case 'STORE': {
                if (this.readOnly) return this.send(`${tag} NO Folder is read-only`);
                const set = text(args[0]!);
                const action = text(args[1]!).toUpperCase();
                const flags = (Array.isArray(args[2]) ? args[2] : args.slice(2)).map(text);
                folder.messages.forEach((message, index) => {
                    if (!inSet(uid ? message.uid : index + 1, set, uid ? folder.uidNext - 1 : folder.messages.length)) return;
                    if (action.startsWith('+')) flags.forEach((flag) => message.flags.add(flag));
                    else if (action.startsWith('-')) flags.forEach((flag) => message.flags.delete(flag));
                    else message.flags = new Set(flags);
                    if (!action.includes('.SILENT')) this.send(`* ${index + 1} FETCH (UID ${message.uid} FLAGS (${[...message.flags].join(' ')}))`);
                });
                return ok();
            }
            case 'EXPUNGE': {
                if (this.readOnly) return this.send(`${tag} NO Folder is read-only`);
                const set = uid ? text(args[0]!) : '1:*';
                for (let index = folder.messages.length - 1; index >= 0; index--) {
                    const message = folder.messages[index]!;
                    if (message.flags.has('\\Deleted') && inSet(message.uid, set, folder.uidNext - 1)) {
                        folder.messages.splice(index, 1);
                        this.send(`* ${index + 1} EXPUNGE`);
                    }
                }
                this.known = folder.messages.length;
                return ok();
            }
        }
        this.send(`${tag} BAD Unknown command ${name}`);
    }

    private fetchLine(message: FakeMessage, seq: number, items: string[], uid: boolean): Buffer {
        const parts: (string | Buffer)[] = [];
        const wanted = new Set(items.map((item) => item.toUpperCase()));
        if (uid) wanted.add('UID');
        for (const item of wanted) {
            if (item === 'UID') parts.push(`UID ${message.uid}`);
            else if (item === 'FLAGS') parts.push(`FLAGS (${[...message.flags].join(' ')})`);
            else if (item === 'INTERNALDATE') parts.push(`INTERNALDATE "${imapDateTime(message.date)}"`);
            else if (item === 'RFC822.SIZE') parts.push(`RFC822.SIZE ${Buffer.byteLength(message.source, 'latin1')}`);
            else if (item === 'X-GM-MSGID' && this.fake.gmail) parts.push(`X-GM-MSGID ${1000 + message.uid}`);
            else if (item === 'X-GM-THRID' && this.fake.gmail) parts.push(`X-GM-THRID ${1000 + message.uid}`);
            else if (item === 'X-GM-LABELS' && this.fake.gmail) parts.push('X-GM-LABELS ()');
            else if (item.startsWith('BODY')) {
                const body = /^BODY(?:\.PEEK)?\[(.*?)\](?:<(\d+)(?:\.(\d+))?>)?$/.exec(item);
                if (!body) continue;
                const [, section, start, length] = body;
                let content = Buffer.from(message.source, 'latin1');
                if (section!.toUpperCase().startsWith('HEADER')) content = content.subarray(0, content.indexOf('\r\n\r\n') + 4);
                else if (section!.toUpperCase() === 'TEXT') content = content.subarray(content.indexOf('\r\n\r\n') + 4);
                const from = Number(start ?? 0);
                if (start !== undefined) content = content.subarray(from, length !== undefined ? from + Number(length) : undefined);
                parts.push(Buffer.concat([Buffer.from(`BODY[${section}]${start !== undefined ? `<${from}>` : ''} {${content.length}}\r\n`, 'latin1'), content]));
                if (!item.includes('.PEEK') && !this.readOnly) message.flags.add('\\Seen');
            }
        }
        const chunks: Buffer[] = [Buffer.from(`* ${seq} FETCH (`, 'latin1')];
        parts.forEach((part, index) => {
            if (index > 0) chunks.push(Buffer.from(' '));
            chunks.push(typeof part === 'string' ? Buffer.from(part, 'latin1') : part);
        });
        chunks.push(Buffer.from(')\r\n'));
        return Buffer.concat(chunks);
    }
}

/** A command's words: atoms (with brackets, so `BODY.PEEK[]<0.100>` is one), quoted strings, literals and lists. */
function tokenize(line: string): Token[] {
    let at = 0;
    const list = (): Token[] => {
        const out: Token[] = [];
        while (at < line.length) {
            const char = line[at]!;
            if (char === ' ') at++;
            else if (char === '(') {
                at++;
                out.push(list());
            } else if (char === ')') {
                at++;
                return out;
            } else if (char === '"') {
                let value = '';
                at++;
                while (at < line.length && line[at] !== '"') {
                    if (line[at] === '\\') at++;
                    value += line[at++];
                }
                at++;
                out.push(value);
            } else if (char === '{') {
                const close = line.indexOf('}', at);
                const length = Number(line.slice(at + 1, close).replace('+', ''));
                const start = close + 3;
                out.push({ literal: line.slice(start, start + length) });
                at = start + length;
            } else {
                let value = '';
                let depth = 0;
                while (at < line.length) {
                    const next = line[at]!;
                    if (next === '[') depth++;
                    if (next === ']') depth--;
                    if (depth === 0 && (next === ' ' || next === ')' || next === '(')) break;
                    value += next;
                    at++;
                }
                out.push(value);
            }
        }
        return out;
    };
    return list();
}

function text(token: Token): string {
    if (typeof token === 'string') return token;
    if (Array.isArray(token)) return token.map(text).join(' ');
    return token.literal;
}

function quote(value: string): string {
    return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function inSet(value: number, set: string, max: number): boolean {
    return set.split(',').some((range) => {
        const [a, b] = range.split(':').map((part) => (part === '*' ? max : Number(part)));
        if (b === undefined) return value === a;
        // `n:*` with n past the last includes the last, as IMAP says.
        return value >= Math.min(a!, b) && value <= Math.max(a!, b);
    });
}

interface Criterion {
    key: string;
    args: Token[];
    inner?: Criterion[][];
}

/** The search keys, each with what it takes. */
const SEARCH_ARITY: Record<string, number> = {
    ALL: 0,
    SEEN: 0,
    UNSEEN: 0,
    DELETED: 0,
    UNDELETED: 0,
    DRAFT: 0,
    UNDRAFT: 0,
    FLAGGED: 0,
    UNFLAGGED: 0,
    ANSWERED: 0,
    UNANSWERED: 0,
    FROM: 1,
    TO: 1,
    CC: 1,
    BCC: 1,
    SUBJECT: 1,
    TEXT: 1,
    BODY: 1,
    SINCE: 1,
    BEFORE: 1,
    ON: 1,
    SENTSINCE: 1,
    SENTBEFORE: 1,
    UID: 1,
    'X-GM-RAW': 1,
    HEADER: 2,
    CHARSET: 1
};

function criteria(tokens: Token[]): Criterion[] {
    const out: Criterion[] = [];
    let at = 0;
    const one = (): Criterion => {
        const token = tokens[at++]!;
        if (Array.isArray(token)) return { key: 'AND', args: [], inner: [criteria(token)] };
        const key = text(token).toUpperCase();
        if (key === 'NOT') return { key, args: [], inner: [[one()]] };
        if (key === 'OR') return { key, args: [], inner: [[one()], [one()]] };
        if (/^[\d*:,]+$/.test(key)) return { key: 'SEQ', args: [key] };
        const arity = SEARCH_ARITY[key];
        if (arity === undefined) throw new Error(`Unknown search key ${key}`);
        const args = tokens.slice(at, at + arity);
        at += arity;
        return { key, args };
    };
    while (at < tokens.length) out.push(one());
    return out.filter((criterion) => criterion.key !== 'CHARSET');
}

function matches(message: FakeMessage, seq: number, folder: FakeFolder, list: Criterion[], gmail: boolean): boolean {
    const headers = message.source.slice(0, message.source.indexOf('\r\n\r\n')).replace(/\r\n[ \t]+/g, ' ');
    const header = (name: string) =>
        headers
            .split('\r\n')
            .filter((line) => line.toLowerCase().startsWith(`${name.toLowerCase()}:`))
            .join('\n')
            .toLowerCase();
    const has = (haystack: string, needle: Token) => haystack.toLowerCase().includes(text(needle).toLowerCase());
    const day = (value: Token) => parseImapDate(text(value));
    const internal = Date.UTC(message.date.getUTCFullYear(), message.date.getUTCMonth(), message.date.getUTCDate());
    return list.every((criterion) => {
        const [a, b] = criterion.args;
        switch (criterion.key) {
            case 'ALL':
                return true;
            case 'AND':
                return matches(message, seq, folder, criterion.inner![0]!, gmail);
            case 'NOT':
                return !matches(message, seq, folder, criterion.inner![0]!, gmail);
            case 'OR':
                return matches(message, seq, folder, criterion.inner![0]!, gmail) || matches(message, seq, folder, criterion.inner![1]!, gmail);
            case 'SEQ':
                return inSet(seq, a as string, folder.messages.length);
            case 'UID':
                return inSet(message.uid, text(a!), folder.uidNext - 1);
            case 'SEEN':
            case 'DELETED':
            case 'DRAFT':
            case 'FLAGGED':
            case 'ANSWERED':
                return message.flags.has(`\\${criterion.key[0]}${criterion.key.slice(1).toLowerCase()}`);
            case 'UNSEEN':
            case 'UNDELETED':
            case 'UNDRAFT':
            case 'UNFLAGGED':
            case 'UNANSWERED':
                return !message.flags.has(`\\${criterion.key[2]}${criterion.key.slice(3).toLowerCase()}`);
            case 'FROM':
            case 'TO':
            case 'CC':
            case 'BCC':
            case 'SUBJECT':
                return has(header(criterion.key), a!);
            case 'HEADER':
                return has(header(text(a!)), b!);
            case 'TEXT':
            case 'X-GM-RAW':
                return has(message.source, a!);
            case 'BODY':
                return has(message.source.slice(message.source.indexOf('\r\n\r\n')), a!);
            case 'SINCE':
            case 'SENTSINCE':
                return internal >= day(a!);
            case 'BEFORE':
            case 'SENTBEFORE':
                return internal < day(a!);
            case 'ON':
                return internal === day(a!);
        }
        return false;
    });
}

function parseImapDate(value: string): number {
    const [day, month, year] = value.split('-');
    return Date.UTC(Number(year), MONTHS.indexOf(month!), Number(day));
}

function imapDateTime(date: Date): string {
    const pad = (value: number) => String(value).padStart(2, '0');
    return `${pad(date.getUTCDate())}-${MONTHS[date.getUTCMonth()]}-${date.getUTCFullYear()} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} +0000`;
}
