import net from 'node:net';

// A small SMTP server for the tests, in-process on 127.0.0.1 and without TLS: EHLO, AUTH (PLAIN, LOGIN, XOAUTH2), MAIL,
// RCPT, DATA. What it took is kept in `sent`.

export interface FakeSent {
    from: string;
    to: string[];
    data: string;
}

export interface FakeSmtpOptions {
    user: string;
    password?: string;
    tokens?: string[];
    /** Recipients it refuses (550), as a server refusing an address. */
    refuse?: string[];
}

export class FakeSmtp {
    readonly sent: FakeSent[] = [];
    refused = 0;
    port = 0;
    private readonly options: FakeSmtpOptions;
    private readonly server: net.Server;
    private readonly sockets = new Set<net.Socket>();

    constructor(options: FakeSmtpOptions) {
        this.options = options;
        this.server = net.createServer((socket) => this.session(socket));
    }

    async start(): Promise<number> {
        await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
        this.port = (this.server.address() as net.AddressInfo).port;
        return this.port;
    }

    async stop(): Promise<void> {
        for (const socket of this.sockets) socket.destroy();
        await new Promise<void>((resolve) => this.server.close(() => resolve()));
    }

    private session(socket: net.Socket): void {
        this.sockets.add(socket);
        socket.on('close', () => this.sockets.delete(socket));
        socket.on('error', () => undefined);
        const send = (line: string) => socket.write(`${line}\r\n`);
        let buffer = '';
        let authed = false;
        let mail: FakeSent | null = null;
        let data: string[] | null = null;
        let login: { step: 'user' | 'pass'; user?: string } | null = null;
        const check = (user: string, secret: string, token: boolean) => {
            const ok = user === this.options.user && (token ? (this.options.tokens ?? []).includes(secret) : secret === this.options.password);
            if (!ok) this.refused++;
            return ok;
        };
        const line = (text: string) => {
            if (data) {
                if (text === '.') {
                    mail!.data = data.map((item) => (item.startsWith('..') ? item.slice(1) : item)).join('\r\n');
                    this.sent.push(mail!);
                    mail = null;
                    data = null;
                    return send('250 2.0.0 OK queued');
                }
                data.push(text);
                return;
            }
            if (login) {
                const value = Buffer.from(text, 'base64').toString('utf8');
                if (login.step === 'user') {
                    login = { step: 'pass', user: value };
                    return send('334 UGFzc3dvcmQ6');
                }
                const ok = check(login.user ?? '', value, false);
                login = null;
                authed = ok;
                return send(ok ? '235 2.7.0 Accepted' : '535 5.7.8 Username and Password not accepted');
            }
            const [command = '', ...rest] = text.split(' ');
            switch (command.toUpperCase()) {
                case 'EHLO':
                case 'HELO':
                    return send('250-fake.smtp\r\n250-AUTH PLAIN LOGIN XOAUTH2\r\n250-8BITMIME\r\n250 SMTPUTF8');
                case 'AUTH': {
                    const mechanism = (rest[0] ?? '').toUpperCase();
                    if (mechanism === 'LOGIN') {
                        login = { step: 'user' };
                        return send('334 VXNlcm5hbWU6');
                    }
                    const initial = Buffer.from(rest[1] ?? '', 'base64').toString('utf8');
                    let ok = false;
                    if (mechanism === 'PLAIN') {
                        const [, user, password] = initial.split('\x00');
                        ok = check(user ?? '', password ?? '', false);
                    } else if (mechanism === 'XOAUTH2') {
                        ok = check(/user=([^\x01]*)/.exec(initial)?.[1] ?? '', /auth=Bearer ([^\x01]*)/.exec(initial)?.[1] ?? '', true);
                    }
                    authed = ok;
                    return send(ok ? '235 2.7.0 Accepted' : '535 5.7.8 Username and Password not accepted');
                }
                case 'MAIL':
                    if (!authed) return send('530 5.7.0 Authentication Required');
                    mail = { from: /<(.*)>/.exec(text)?.[1] ?? '', to: [], data: '' };
                    return send('250 2.1.0 OK');
                case 'RCPT': {
                    const to = /<(.*)>/.exec(text)?.[1] ?? '';
                    if ((this.options.refuse ?? []).includes(to)) return send(`550 5.1.1 The email account that you tried to reach does not exist: ${to}`);
                    mail?.to.push(to);
                    return send('250 2.1.5 OK');
                }
                case 'DATA':
                    data = [];
                    return send('354 Go ahead');
                case 'RSET':
                    mail = null;
                    return send('250 2.0.0 OK');
                case 'NOOP':
                    return send('250 2.0.0 OK');
                case 'QUIT':
                    send('221 2.0.0 Bye');
                    socket.end();
                    return;
            }
            send('502 5.5.1 Unrecognized command');
        };
        socket.on('data', (chunk) => {
            buffer += chunk.toString('utf8');
            let end: number;
            while ((end = buffer.indexOf('\r\n')) >= 0) {
                const text = buffer.slice(0, end);
                buffer = buffer.slice(end + 2);
                line(text);
            }
        });
        send('220 fake.smtp ESMTP ready');
    }
}
