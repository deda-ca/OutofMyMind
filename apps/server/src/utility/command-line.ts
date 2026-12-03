import path from 'node:path';

// A command line, classified before it runs (docs/scripts.md, How a command is classified): the programs it starts,
// whether it destroys anything, whether it runs code it doesn't show, and whether it could be read at all. A small bash
// tokenizer and a walk over its words: nothing about it is trusted beyond "these are the words". The sandbox is the
// boundary; this only decides when to ask. A line it can't read asks every time.

/** What a command line does, as far as can be told. */
export interface CommandClass {
    /** Every program it starts, by name (`/usr/bin/ffmpeg` is `ffmpeg`), in order: each needs a rule. */
    programs: string[];
    /** Whether it could be read: false asks every time. */
    classified: boolean;
    /** It deletes or overwrites (`rm`, `mv`, `sed -i`, `>` onto a file that exists): asks every time. */
    destructive: boolean;
    /** It runs code the line doesn't show (`bash x.sh`, `python3 -c …`, `eval`): asks every time. */
    hidden: boolean;
    /** Why it is refused outright (root, system packages, a program that isn't installed where the sandbox runs); null: not refused. */
    refused: string | null;
    /** What it destroys, in words, with the paths it can see: "Deletes sandbox/old/*.tmp". */
    destroys: string[];
    /** Why it asks every time besides destroying: "runs code it doesn't show: bash x.sh", "can't be read: …". */
    notes: string[];
}

/** What the classifier may look at: whether a path (as written, from the files folder) exists, and whether a program is installed. */
export interface ClassifyOptions {
    exists?: (file: string) => boolean;
    installed?: (program: string) => boolean;
}

/** Programs that run as root: never. */
const ROOT = new Set(['sudo', 'su', 'doas', 'pkexec', 'run0', 'sudoedit']);
/** Programs that change the machine's packages and services: never. */
const SYSTEM = new Set(['apt', 'apt-get', 'aptitude', 'dpkg', 'snap', 'flatpak', 'systemctl', 'update-alternatives', 'add-apt-repository', 'mount', 'umount']);
/** Shell builtins and keywords that start no program. */
const BUILTINS = new Set([
    'cd',
    'echo',
    'printf',
    'test',
    '[',
    'export',
    'read',
    'true',
    'false',
    ':',
    'pwd',
    'set',
    'unset',
    'shift',
    'local',
    'declare',
    'typeset',
    'readonly',
    'let',
    'wait',
    'type',
    'exit',
    'return',
    'break',
    'continue',
    'trap',
    'umask',
    'getopts',
    'hash',
    'shopt',
    'mapfile',
    'readarray',
    'pushd',
    'popd',
    'dirs',
    'jobs',
    'help',
    'times',
    'ulimit',
    'compgen',
    'complete',
    'caller',
    'disown',
    'suspend',
    'kill'
]);
/** Builtins that run code the line doesn't show. */
const HIDDEN_BUILTINS = new Set(['eval', 'exec', 'source', '.', 'alias', 'enable', 'fc', 'bind']);
/** Interpreters: given code they don't show (a file, `-c`, stdin), they ask every time. */
const INTERPRETER = /^(bash|sh|dash|zsh|ksh|mksh|csh|tcsh|fish|python[\d.]*|pypy[\d.]*|node|nodejs|deno|bun|perl[\d.]*|ruby[\d.]*|php[\d.]*|lua[\d.]*|tclsh|wish|Rscript|julia|osascript)$/;
/** An interpreter's arguments that only ask about it. */
const INTERPRETER_HARMLESS = new Set(['--version', '-V', '-v', '--help', '-h']);

/** Words at a command's start that aren't its program. */
const LEADING_KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'do', 'while', 'until', '!', '{', 'fi', 'done', '}', 'in']);
/** Keywords that open and close a compound command: each must be closed. */
const OPENERS: Record<string, string> = { if: 'fi', do: 'done', '{': '}' };
const CLOSERS = new Set(Object.values(OPENERS));

/** A word of the line: its text with quotes removed, and what it holds. */
interface Word {
    text: string;
    /** Something of it was quoted. */
    quoted: boolean;
    /** It holds an expansion (`$x`, `${x}`, `$(…)`, `` `…` ``): its value isn't known. */
    expands: boolean;
    /** The command substitutions in it (`$(…)`, `` `…` ``, `<(…)`), as their source. */
    subs: string[];
    /** It holds something the walk can't read (`${x:-$(…)}`). */
    opaque: boolean;
}

type Token = { kind: 'word'; word: Word } | { kind: 'op'; op: string } | { kind: 'redirect'; op: string; heredoc?: { quoted: boolean; body: string } };

/** A line that can't be read. */
class ParseError extends Error {}

/**
 * The line's tokens: words, operators (`|`, `&&`, `;`, `(`, new lines…) and redirections. Here-documents are read
 * with their bodies. Throws `ParseError` for what isn't closed (a quote, a substitution, a here-document).
 */
function tokenize(src: string): Token[] {
    const tokens: Token[] = [];
    const pendingHeredocs: { token: Extract<Token, { kind: 'redirect' }>; delimiter: string; strip: boolean; quoted: boolean }[] = [];
    let i = 0;
    /** Inside `[[ … ]]`: `<`, `>`, `&&`, `||`, `(` and `)` are words. */
    let testMode = false;
    let expectDelimiter: { strip: boolean; token: Extract<Token, { kind: 'redirect' }> } | null = null;

    const readHeredocs = () => {
        for (const pending of pendingHeredocs.splice(0)) {
            const lines: string[] = [];
            let found = false;
            while (i < src.length) {
                const end = src.indexOf('\n', i);
                const line = end < 0 ? src.slice(i) : src.slice(i, end);
                i = end < 0 ? src.length : end + 1;
                if ((pending.strip ? line.replace(/^\t+/, '') : line) === pending.delimiter) {
                    found = true;
                    break;
                }
                lines.push(line);
            }
            if (!found) throw new ParseError(`a here-document isn’t closed with ${pending.delimiter}`);
            pending.token.heredoc = { quoted: pending.quoted, body: lines.join('\n') };
        }
    };

    while (i < src.length) {
        const c = src[i]!;
        if (c === ' ' || c === '\t') {
            i++;
            continue;
        }
        if (c === '\\' && src[i + 1] === '\n') {
            i += 2;
            continue;
        }
        if (c === '#') {
            while (i < src.length && src[i] !== '\n') i++;
            continue;
        }
        if (c === '\n') {
            tokens.push({ kind: 'op', op: '\n' });
            i++;
            readHeredocs();
            continue;
        }
        const rest = src.slice(i);
        if (!testMode) {
            // Arithmetic as a command: `(( i++ ))`.
            const before = tokens.at(-1);
            if (rest.startsWith('((') && (!before || before.kind === 'op' || (before.kind === 'word' && before.word.text === 'for'))) {
                const end = matchArithmetic(src, i + 2);
                tokens.push({ kind: 'word', word: { text: src.slice(i, end), quoted: false, expands: true, subs: [], opaque: false } });
                i = end;
                continue;
            }
            const redirect = /^(\d*)(<<<|<<-|<<|<>|<&|>>|>&|>\||>|<|&>>|&>)/.exec(rest);
            if (redirect && !/^[<>]\(/.test(rest.slice(redirect[1]!.length))) {
                const op = redirect[2]!;
                const token: Extract<Token, { kind: 'redirect' }> = { kind: 'redirect', op };
                tokens.push(token);
                i += redirect[0].length;
                if (op === '<<' || op === '<<-') expectDelimiter = { strip: op === '<<-', token };
                continue;
            }
            const op = /^(;;&|;;|;&|&&|\|\||\|&|[|&;()])/.exec(rest);
            if (op) {
                tokens.push({ kind: 'op', op: op[0] });
                i += op[0].length;
                continue;
            }
        }
        const [word, end] = readWord(src, i, testMode);
        i = end;
        if (expectDelimiter) {
            pendingHeredocs.push({ token: expectDelimiter.token, delimiter: word.text, strip: expectDelimiter.strip, quoted: word.quoted });
            expectDelimiter = null;
            continue;
        }
        const last = tokens.at(-1);
        const atCommand = !last || (last.kind === 'op' && last.op !== ')') || (last.kind === 'word' && !last.word.quoted && LEADING_KEYWORDS.has(last.word.text));
        if (!word.quoted && word.text === '[[' && atCommand) testMode = true;
        else if (!word.quoted && word.text === ']]') testMode = false;
        tokens.push({ kind: 'word', word });
    }
    if (expectDelimiter) throw new ParseError('a here-document has no delimiter');
    if (pendingHeredocs.length) readHeredocs();
    return tokens;
}

/** One word from `start`: quotes removed, substitutions found. Returns it and where it ends. */
function readWord(src: string, start: number, testMode: boolean): [Word, number] {
    const word: Word = { text: '', quoted: false, expands: false, subs: [], opaque: false };
    let i = start;
    const ends = testMode ? /[\s;]/ : /[\s|&;()<>]/;
    while (i < src.length) {
        const c = src[i]!;
        // A process substitution: `<(…)`, `>(…)`, as an argument.
        if ((c === '<' || c === '>') && src[i + 1] === '(' && !testMode) {
            const end = matchParen(src, i + 2);
            word.subs.push(src.slice(i + 2, end - 1));
            word.expands = true;
            word.text += '/dev/fd/63';
            i = end;
            continue;
        }
        if (ends.test(c)) break;
        if (c === '\\') {
            if (i + 1 >= src.length) throw new ParseError('the line ends with a backslash');
            word.text += src[i + 1];
            word.quoted = true;
            i += 2;
            continue;
        }
        if (c === "'") {
            const end = src.indexOf("'", i + 1);
            if (end < 0) throw new ParseError('a quote isn’t closed');
            word.text += src.slice(i + 1, end);
            word.quoted = true;
            i = end + 1;
            continue;
        }
        if (c === '"') {
            i = readDoubleQuoted(src, i + 1, word);
            word.quoted = true;
            continue;
        }
        if (c === '$') {
            if (src[i + 1] === "'") {
                // ANSI-C quoting: a literal for what matters here.
                const end = findClosingAnsi(src, i + 2);
                word.text += src.slice(i + 2, end);
                word.quoted = true;
                i = end + 1;
                continue;
            }
            if (src[i + 1] === '"') {
                i = readDoubleQuoted(src, i + 2, word);
                word.quoted = true;
                continue;
            }
            i = readDollar(src, i, word);
            continue;
        }
        if (c === '`') {
            const end = findBacktick(src, i + 1);
            word.subs.push(src.slice(i + 1, end).replace(/\\`/g, '`'));
            word.expands = true;
            i = end + 1;
            continue;
        }
        word.text += c;
        i++;
    }
    return [word, i];
}

/** A double-quoted part from `i` (after the quote): returns where it ends, after the closing quote. */
function readDoubleQuoted(src: string, start: number, word: Word): number {
    let i = start;
    while (i < src.length) {
        const c = src[i]!;
        if (c === '"') return i + 1;
        if (c === '\\' && i + 1 < src.length) {
            const next = src[i + 1]!;
            word.text += '$`"\\\n'.includes(next) ? next : `\\${next}`;
            i += 2;
            continue;
        }
        if (c === '$') {
            i = readDollar(src, i, word);
            continue;
        }
        if (c === '`') {
            const end = findBacktick(src, i + 1);
            word.subs.push(src.slice(i + 1, end).replace(/\\`/g, '`'));
            word.expands = true;
            i = end + 1;
            continue;
        }
        word.text += c;
        i++;
    }
    throw new ParseError('a quote isn’t closed');
}

/** A `$…` at `i`: a substitution, arithmetic, a parameter, or a lone `$`. Returns where it ends. */
function readDollar(src: string, i: number, word: Word): number {
    const next = src[i + 1];
    if (next === '(' && src[i + 2] === '(') {
        const end = matchArithmetic(src, i + 3);
        word.expands = true;
        word.text += src.slice(i, end);
        return end;
    }
    if (next === '(') {
        const end = matchParen(src, i + 2);
        word.subs.push(src.slice(i + 2, end - 1));
        word.expands = true;
        word.text += '$(…)';
        return end;
    }
    if (next === '{') {
        let depth = 1;
        let j = i + 2;
        while (j < src.length && depth > 0) {
            if (src[j] === '{') depth++;
            else if (src[j] === '}') depth--;
            j++;
        }
        if (depth > 0) throw new ParseError('a ${…} isn’t closed');
        const inner = src.slice(i + 2, j - 1);
        if (/\$\(|`/.test(inner)) word.opaque = true;
        word.expands = true;
        word.text += src.slice(i, j);
        return j;
    }
    const name = /^(\w+|[@*#?$!0-9-])/.exec(src.slice(i + 1));
    if (name) {
        word.expands = true;
        word.text += `$${name[0]}`;
        return i + 1 + name[0].length;
    }
    word.text += '$';
    return i + 1;
}

/** Where a `$(` … `)` ends (after the `)`), from just inside it, minding quotes and nesting. */
function matchParen(src: string, start: number): number {
    let depth = 1;
    let i = start;
    while (i < src.length) {
        const c = src[i]!;
        if (c === '\\') i += 2;
        else if (c === "'") {
            const end = src.indexOf("'", i + 1);
            if (end < 0) throw new ParseError('a quote isn’t closed');
            i = end + 1;
        } else if (c === '"') {
            i = readDoubleQuoted(src, i + 1, { text: '', quoted: true, expands: false, subs: [], opaque: false });
        } else if (c === '`') i = findBacktick(src, i + 1) + 1;
        else if (c === '(') {
            depth++;
            i++;
        } else if (c === ')') {
            depth--;
            i++;
            if (depth === 0) return i;
        } else i++;
    }
    throw new ParseError('a $( … ) isn’t closed');
}

/** Where an arithmetic `((` … `))` ends (after the `))`). */
function matchArithmetic(src: string, start: number): number {
    let depth = 2;
    for (let i = start; i < src.length; i++) {
        if (src[i] === '(') depth++;
        else if (src[i] === ')') {
            depth--;
            if (depth === 0) return i + 1;
        }
    }
    throw new ParseError('a (( … )) isn’t closed');
}

function findBacktick(src: string, start: number): number {
    for (let i = start; i < src.length; i++) {
        if (src[i] === '\\') i++;
        else if (src[i] === '`') return i;
    }
    throw new ParseError('a back-tick isn’t closed');
}

function findClosingAnsi(src: string, start: number): number {
    for (let i = start; i < src.length; i++) {
        if (src[i] === '\\') i++;
        else if (src[i] === "'") return i;
    }
    throw new ParseError('a quote isn’t closed');
}

/** A simple command: its words (assignments first), its redirections, and whether something is piped into it. */
interface Simple {
    words: Word[];
    redirects: Extract<Token, { kind: 'redirect' }>[];
    targets: Word[];
    pipedIn: boolean;
}

/** The classification being built: shared by a line and the substitutions in it. */
class Walk {
    readonly programs: string[] = [];
    readonly destroys: string[] = [];
    readonly notes: string[] = [];
    destructive = false;
    hidden = false;
    classified = true;
    refused: string | null = null;
    private readonly options: Required<ClassifyOptions>;
    private depth = 0;

    constructor(options: Required<ClassifyOptions>) {
        this.options = options;
    }

    unreadable(why: string): void {
        this.classified = false;
        if (!this.notes.includes(`can’t be read: ${why}`)) this.notes.push(`can’t be read: ${why}`);
    }

    /** A whole line (or a substitution's source). */
    line(src: string): void {
        if (++this.depth > 20) {
            this.unreadable('it is nested too deeply');
            return;
        }
        let tokens: Token[];
        try {
            tokens = tokenize(src);
        } catch (error) {
            if (!(error instanceof ParseError)) throw error;
            this.unreadable(error.message);
            this.depth--;
            return;
        }
        this.walk(tokens);
        this.depth--;
    }

    /** The tokens, split into simple commands; the compound commands' keywords are stepped over. */
    private walk(tokens: Token[]): void {
        let current: Simple = { words: [], redirects: [], targets: [], pipedIn: false };
        /** `case`s open: in a pattern (until `)`), or in a body. */
        const cases: ('subject' | 'in' | 'pattern' | 'body')[] = [];
        /** In `for x in …` (until `;`, a new line or `do`). */
        let forHeader = false;
        /** In `[[ … ]]`. */
        let test = false;
        let subshells = 0;
        /** The compound commands open (`if` … `fi`, `do` … `done`, `{` … `}`). */
        const open: string[] = [];
        const finish = (pipedNext: boolean) => {
            if (current.words.length || current.redirects.length) this.simple(current);
            current = { words: [], redirects: [], targets: [], pipedIn: pipedNext };
        };
        for (let index = 0; index < tokens.length; index++) {
            const token = tokens[index]!;
            const top = cases.at(-1);
            if (token.kind === 'op') {
                if (top === 'pattern') {
                    if (token.op === ')') cases[cases.length - 1] = 'body';
                    continue;
                }
                if (top === 'in' && (token.op === '\n' || token.op === ';')) continue;
                if (token.op === ';;' || token.op === ';&' || token.op === ';;&') {
                    finish(false);
                    if (top === 'body') cases[cases.length - 1] = 'pattern';
                    continue;
                }
                if (forHeader && (token.op === ';' || token.op === '\n')) {
                    forHeader = false;
                    continue;
                }
                if (token.op === '(') {
                    if (current.words.length > 0) {
                        // `name() { … }`: a function, defined and called in the line.
                        this.unreadable('it defines a function');
                        return;
                    }
                    subshells++;
                    finish(false);
                    continue;
                }
                if (token.op === ')') {
                    subshells--;
                    if (subshells < 0) {
                        this.unreadable('a ) has no (');
                        return;
                    }
                    finish(false);
                    continue;
                }
                finish(token.op === '|' || token.op === '|&');
                continue;
            }
            if (token.kind === 'redirect') {
                const target = tokens[index + 1];
                current.redirects.push(token);
                if (token.op !== '<<' && token.op !== '<<-') {
                    if (target?.kind !== 'word') {
                        this.unreadable(`${token.op} has nothing after it`);
                        return;
                    }
                    current.targets.push(target.word);
                    this.subs(target.word);
                    index++;
                } else current.targets.push({ text: '', quoted: false, expands: false, subs: [], opaque: false });
                continue;
            }
            const word = token.word;
            const atStart = current.words.length === 0;
            if (top === 'subject') {
                this.subs(word);
                cases[cases.length - 1] = 'in';
                continue;
            }
            if (top === 'in') {
                if (word.text === 'in' && !word.quoted) cases[cases.length - 1] = 'pattern';
                else {
                    this.unreadable('a case without in');
                    return;
                }
                continue;
            }
            if (top === 'pattern') {
                if (word.text === 'esac' && !word.quoted) cases.pop();
                continue;
            }
            if (test) {
                this.subs(word);
                if (word.text === ']]' && !word.quoted) test = false;
                continue;
            }
            if (forHeader) {
                if (word.text === 'do' && !word.quoted) {
                    forHeader = false;
                    open.push('done');
                } else this.subs(word);
                continue;
            }
            if (atStart && !word.quoted) {
                if (word.text === 'case') {
                    cases.push('subject');
                    continue;
                }
                if (word.text === 'esac' && top === 'body') {
                    cases.pop();
                    continue;
                }
                if (word.text === 'for' || word.text === 'select') {
                    forHeader = true;
                    continue;
                }
                if (word.text === 'function' || word.text === 'coproc') {
                    this.unreadable(`it uses ${word.text}`);
                    return;
                }
                if (word.text === '[[') {
                    test = true;
                    continue;
                }
                if (OPENERS[word.text]) open.push(OPENERS[word.text]!);
                else if (CLOSERS.has(word.text) && open.pop() !== word.text) {
                    this.unreadable(`${word.text} closes nothing`);
                    return;
                }
                if (LEADING_KEYWORDS.has(word.text)) continue;
            }
            current.words.push(word);
        }
        if (cases.length || subshells !== 0 || forHeader || test || open.length) {
            this.unreadable('a compound command isn’t closed');
            return;
        }
        finish(false);
    }

    /** A word's substitutions, classified as lines of their own. */
    private subs(word: Word): void {
        if (word.opaque) this.unreadable(`it can’t follow ${word.text}`);
        for (const sub of word.subs) this.line(sub);
    }

    /** One simple command: its redirections, then its program (through wrappers), then what that program does. */
    private simple(command: Simple): void {
        for (const [at, redirect] of command.redirects.entries()) {
            const target = command.targets[at]!;
            if (redirect.heredoc) {
                if (!redirect.heredoc.quoted && /\$\(|`/.test(redirect.heredoc.body)) this.unreadable('a here-document runs commands');
                continue;
            }
            if (!['>', '>|', '&>', '<>'].includes(redirect.op)) continue;
            if (/^\/dev\/(null|stdout|stderr|fd\/\d+)$/.test(target.text)) continue;
            if (target.expands) this.destroy(`Writes over ${target.text} (a name it works out as it runs)`);
            else if (this.options.exists(target.text)) this.destroy(`Overwrites ${target.text}`);
        }
        const words = command.words.slice();
        for (const word of words) this.subs(word);
        while (words.length && !words[0]!.quoted && /^[A-Za-z_]\w*\+?=/.test(words[0]!.text)) words.shift();
        if (!words.length || words[0]!.text.startsWith('((')) return;
        this.program(words, command);
    }

    /** `words[0]` is the program: seen through wrappers, checked against the rules. */
    private program(words: Word[], command: Simple): void {
        const first = words[0]!;
        if (first.expands) {
            this.unreadable(`its program is named by ${first.text}`);
            return;
        }
        const written = first.text;
        if (written.includes('/') && !/^\/(usr\/)?(local\/)?s?bin\/[^/]+$/.test(written)) {
            this.hidden = true;
            this.note(`runs a file whose code the line doesn’t show: ${written}`);
            return;
        }
        const name = path.posix.basename(written);
        if (ROOT.has(name)) {
            this.refused ??= `Scripts never run as root: ${name} is refused.`;
            return;
        }
        if (SYSTEM.has(name)) {
            this.refused ??= `Scripts never install packages or change the machine: ${name} is refused.`;
            return;
        }
        if (HIDDEN_BUILTINS.has(name)) {
            this.hidden = true;
            this.note(`runs code the line doesn’t show: ${name}`);
            return;
        }
        if (name === 'command' || name === 'builtin') {
            // `command -v ffmpeg` only looks it up.
            if (words.some((word) => word.text === '-v' || word.text === '-V')) return;
            const rest = words.slice(1);
            while (rest.length && rest[0]!.text.startsWith('-')) rest.shift();
            if (rest.length) this.program(rest, command);
            return;
        }
        if (BUILTINS.has(name)) return;
        const args = words.slice(1);
        const wrapped = unwrap(name, args);
        if (wrapped) {
            if (wrapped.length) this.program(wrapped, { ...command, pipedIn: command.pipedIn });
            return;
        }
        if (!this.options.installed(name)) {
            this.refused ??= `${name} isn’t installed where the sandbox can run it: install it with apt, or in /usr/local/bin.`;
            return;
        }
        if (!this.programs.includes(name)) this.programs.push(name);
        this.check(name, args, command);
    }

    /** What a program does with its arguments: an interpreter on hidden code, something destructive, a command it runs. */
    private check(name: string, args: Word[], command: Simple): void {
        const texts = args.map((arg) => arg.text);
        const operands = args.filter((arg) => arg.quoted || !arg.text.startsWith('-')).map((arg) => arg.text);
        const flags = shortFlags(texts);
        const long = (option: string) => texts.some((text) => text === option || text.startsWith(`${option}=`));
        if (INTERPRETER.test(name)) {
            const meaningful = texts.filter((text) => !INTERPRETER_HARMLESS.has(text));
            if (meaningful.length > 0 || command.pipedIn || command.redirects.some((redirect) => redirect.heredoc || redirect.op === '<' || redirect.op === '<<<') || texts.length === 0) {
                this.hidden = true;
                this.note(`runs code the line doesn’t show: ${[name, ...texts].join(' ').slice(0, 80)}`);
            }
        }
        switch (name) {
            case 'rm':
            case 'rmdir':
            case 'unlink':
                this.destroy(`Deletes ${list(operands)}`);
                break;
            case 'shred':
            case 'truncate':
            case 'dd':
            case 'wipe':
                this.destroy(`Destroys data with ${name}${operands.length ? ` (${list(operands)})` : ''}`);
                break;
            case 'mv':
            case 'cp': {
                if (flags.has('n') || long('--no-clobber') || long('--update') || texts.includes('--update=none')) break;
                const target = operands.at(-1);
                const fresh = operands.length === 2 && args.every((arg) => !arg.expands) && target !== undefined && !this.options.exists(target) && !/[*?[]/.test(target);
                if (!fresh) this.destroy(`${name === 'mv' ? 'Moves' : 'Copies'} onto ${target ?? 'a file'}, which may overwrite it`);
                break;
            }
            case 'ln':
                if (flags.has('f') || long('--force')) this.destroy(`Replaces ${operands.at(-1) ?? 'a file'} with a link`);
                break;
            case 'rsync':
                if (texts.some((text) => text.startsWith('--delete') || text === '--remove-source-files')) this.destroy(`Deletes in ${operands.at(-1) ?? 'its destination'} (rsync --delete)`);
                else if (!long('--ignore-existing')) this.destroy(`Copies onto ${operands.at(-1) ?? 'its destination'}, which may overwrite files`);
                break;
            case 'tar': {
                const bundle = texts[0] && !texts[0].startsWith('-') ? new Set(texts[0]) : new Set<string>();
                const extract = flags.has('x') || bundle.has('x') || long('--extract') || long('--get');
                const keep = flags.has('k') || bundle.has('k') || long('--keep-old-files') || long('--skip-old-files');
                if (extract && !keep) this.destroy('Unpacks over files that may exist (tar -x)');
                break;
            }
            case 'unzip':
                if (!flags.has('n') && !texts.includes('-l') && !texts.includes('-t')) this.destroy('Unpacks over files that may exist (unzip)');
                break;
            case 'sed':
                if (flags.has('i') || texts.some((text) => /^-[a-zA-Z]*i/.test(text) || text.startsWith('--in-place'))) this.destroy(`Changes ${list(operands.slice(1))} in place (sed -i)`);
                break;
            case 'perl':
                if (texts.some((text) => /^-[a-zA-Z]*i/.test(text))) this.destroy('Changes files in place (perl -i)');
                break;
            case 'tee':
                if (!flags.has('a') && !long('--append')) for (const file of operands) if (this.options.exists(file) || args.some((arg) => arg.expands)) this.destroy(`Overwrites ${file}`);
                break;
            case 'ffmpeg':
                if (texts.includes('-y')) this.destroy('May overwrite its output (ffmpeg -y)');
                break;
            case 'git':
                this.git(texts);
                break;
            case 'find':
                this.find(args);
                break;
            case 'xargs':
                this.xargs(args, command);
                break;
        }
    }

    private git(texts: string[]): void {
        // Past the global options (`-C dir`, `-c name=value`).
        let at = 0;
        while (at < texts.length && texts[at]!.startsWith('-')) at += texts[at] === '-C' || texts[at] === '-c' ? 2 : 1;
        const sub = texts[at];
        const rest = texts.slice(at + 1);
        if (sub === 'clean') this.destroy('Deletes the files git doesn’t track (git clean)');
        else if (sub === 'reset' && rest.includes('--hard')) this.destroy('Throws away changes (git reset --hard)');
        else if (sub === 'checkout' && rest.includes('--')) this.destroy('Throws away changes (git checkout --)');
        else if (sub === 'restore') this.destroy('Throws away changes (git restore)');
        else if (sub === 'push' && rest.some((text) => text === '-f' || text.startsWith('--force'))) this.destroy('Overwrites the remote’s history (git push --force)');
        else if (sub === 'branch' && rest.some((text) => text === '-D')) this.destroy('Deletes a branch (git branch -D)');
        else if (sub === 'stash' && (rest[0] === 'drop' || rest[0] === 'clear')) this.destroy('Deletes stashed changes');
    }

    private find(args: Word[]): void {
        const where = args.find((arg) => !arg.text.startsWith('-'))?.text ?? '.';
        for (let at = 0; at < args.length; at++) {
            const text = args[at]!.text;
            if (text === '-delete') this.destroy(`Deletes what find finds in ${where}`);
            if (['-exec', '-execdir', '-ok', '-okdir'].includes(text)) {
                const inner: Word[] = [];
                for (at++; at < args.length && !(args[at]!.text === ';' || args[at]!.text === '+'); at++) inner.push(args[at]!);
                if (inner.length) this.program(inner, { words: inner, redirects: [], targets: [], pipedIn: false });
            }
        }
    }

    private xargs(args: Word[], command: Simple): void {
        const withValue = new Set(['-I', '-n', '-P', '-d', '-L', '-s', '-E', '-a', '-i', '--max-args', '--max-procs', '--delimiter', '--arg-file', '--replace']);
        let at = 0;
        while (at < args.length && args[at]!.text.startsWith('-') && !args[at]!.quoted) at += withValue.has(args[at]!.text) ? 2 : 1;
        const inner = args.slice(at);
        if (inner.length) this.program(inner, { ...command, pipedIn: false, redirects: [] });
    }

    private destroy(what: string): void {
        this.destructive = true;
        if (!this.destroys.includes(what)) this.destroys.push(what);
    }

    private note(what: string): void {
        if (!this.notes.includes(what)) this.notes.push(what);
    }
}

/** A wrapper's command (`env X=1 prog`, `nice -n 5 prog`, `timeout 10 prog`): the words it runs; null when `name` isn't a wrapper. */
function unwrap(name: string, args: Word[]): Word[] | null {
    const rest = args.slice();
    const skipOptions = (withValue: Set<string>) => {
        while (rest.length && rest[0]!.text.startsWith('-') && rest[0]!.text !== '-') {
            const option = rest.shift()!.text;
            if (option === '--') break;
            if (withValue.has(option)) rest.shift();
        }
    };
    switch (name) {
        case 'env':
            skipOptions(new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string']));
            while (rest.length && /^[A-Za-z_]\w*=/.test(rest[0]!.text)) rest.shift();
            return rest;
        case 'nice':
            skipOptions(new Set(['-n', '--adjustment']));
            return rest;
        case 'ionice':
            skipOptions(new Set(['-c', '-n', '-p', '-t', '--class', '--classdata']));
            return rest;
        case 'timeout':
            skipOptions(new Set(['-s', '--signal', '-k', '--kill-after']));
            rest.shift();
            return rest;
        case 'time':
            skipOptions(new Set(['-f', '--format', '-o', '--output']));
            return rest;
        case 'nohup':
        case 'stdbuf':
            skipOptions(new Set(['-i', '-o', '-e']));
            return rest;
        default:
            return null;
    }
}

/** The single letters of short options: `-vn` is `v` and `n`. */
function shortFlags(texts: string[]): Set<string> {
    const flags = new Set<string>();
    for (const text of texts) if (/^-[a-zA-Z]+$/.test(text)) for (const letter of text.slice(1)) flags.add(letter);
    return flags;
}

/** Paths for a summary: "a, b and 3 more". */
function list(items: string[]): string {
    if (items.length === 0) return 'files';
    if (items.length <= 3) return items.join(', ');
    return `${items.slice(0, 3).join(', ')} and ${items.length - 3} more`;
}

/**
 * Classifies a command line (docs/scripts.md, How a command is classified): every program it starts (through pipes,
 * `&&`, `;`, subshells, substitutions, loops and wrappers), whether it destroys anything, whether it runs code it
 * doesn't show, whether it is refused outright, and whether it could be read.
 */
export function classifyCommand(line: string, options: ClassifyOptions = {}): CommandClass {
    const walk = new Walk({ exists: options.exists ?? (() => false), installed: options.installed ?? (() => true) });
    walk.line(line);
    return {
        programs: walk.programs,
        classified: walk.classified,
        destructive: walk.destructive,
        hidden: walk.hidden,
        refused: walk.refused,
        destroys: walk.destroys,
        notes: walk.notes
    };
}
