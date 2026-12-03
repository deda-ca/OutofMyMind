import { parseDuration } from './duration.ts';

// A script's header (docs/scripts.md, The header): the first block comment in the file, read as text. The script is
// never run to find out what it is. The text before any `@` is the description; `@arg`, `@programs`, `@network`,
// `@timeout` and `@memory` say what it takes and needs. Anything else is a problem: `save` refuses it, and a file with a
// problem refuses to run until fixed.

/** What a script needs to run: what you approve, and its limits. */
export interface ScriptNeeds {
    programs: string[];
    network: boolean;
    timeoutMs: number;
    memoryMb: number;
}

/** One of its arguments, in order. */
export interface ScriptArg {
    name: string;
    description: string;
    optional: boolean;
}

/** A header, parsed. */
export interface ScriptHeader {
    description: string;
    args: ScriptArg[];
    needs: ScriptNeeds;
    /** What is wrong with it, in words: empty when it can run. */
    problems: string[];
}

/** The limits a header is held to. */
export interface HeaderLimits {
    timeoutMs: number;
    timeoutMaxMs: number;
    memoryMb: number;
    memoryMaxMb: number;
}

/** Programs a script may never name: root, and the machine's packages and services (docs/scripts.md, What is never allowed). */
export const REFUSED_PROGRAMS = new Set([
    'sudo',
    'su',
    'doas',
    'pkexec',
    'run0',
    'sudoedit',
    'apt',
    'apt-get',
    'aptitude',
    'dpkg',
    'snap',
    'flatpak',
    'systemctl',
    'update-alternatives',
    'mount',
    'umount'
]);

/** The most arguments, and programs, a header may name. */
const ARGS_MAX = 20;
const PROGRAMS_MAX = 20;

/** The header's text: the first block comment, after a `#!` line and blank lines; null when there is none. */
function firstComment(text: string): string | null {
    const body = text.replace(/^﻿/, '').replace(/^#!.*\n/, '');
    const match = /^\s*\/\*\*?([\s\S]*?)\*\//.exec(body);
    if (!match) return null;
    return match[1]!
        .split('\n')
        .map((line) => line.replace(/^\s*\*\s?/, '').trimEnd())
        .join('\n');
}

/** Parses a script's header. Never throws: what is wrong is in `problems`. */
export function parseHeader(text: string, limits: HeaderLimits): ScriptHeader {
    const header: ScriptHeader = { description: '', args: [], needs: { programs: [], network: false, timeoutMs: limits.timeoutMs, memoryMb: limits.memoryMb }, problems: [] };
    const comment = firstComment(text);
    if (comment === null) {
        header.problems.push('It has no header: start it with a /** … */ comment saying what it does.');
        return header;
    }
    const description: string[] = [];
    let tagged = false;
    let lastArg: ScriptArg | null = null;
    for (const raw of comment.split('\n')) {
        const line = raw.trim();
        if (!line.startsWith('@')) {
            // A line after an @arg goes on its description; before any tag, on the script's.
            if (!tagged) description.push(line);
            else if (lastArg && line) lastArg.description = `${lastArg.description} ${line}`.trim();
            continue;
        }
        tagged = true;
        lastArg = null;
        const [tag, ...words] = line.split(/\s+/);
        const rest = line.slice(tag!.length).trim();
        switch (tag) {
            case '@arg': {
                const match = /^(\[)?([A-Za-z_][\w-]{0,39})(\])?(?:\s+(.*))?$/.exec(rest);
                if (!match || Boolean(match[1]) !== Boolean(match[3])) {
                    header.problems.push(`@arg ${rest}: give a name (letters, digits, - and _), [name] when it is optional, then its description.`);
                    break;
                }
                const optional = Boolean(match[1]);
                if (!optional && header.args.some((arg) => arg.optional)) header.problems.push(`@arg ${match[2]}: an argument that is required can’t come after an optional one.`);
                if (header.args.some((arg) => arg.name === match[2])) header.problems.push(`@arg ${match[2]} is there twice.`);
                lastArg = { name: match[2]!, description: (match[4] ?? '').trim(), optional };
                header.args.push(lastArg);
                break;
            }
            case '@programs':
                for (const name of words) {
                    if (name.includes('/')) header.problems.push(`@programs ${name}: name a program, not its path (${name.split('/').at(-1)}).`);
                    else if (REFUSED_PROGRAMS.has(name)) header.problems.push(`@programs ${name}: scripts never run as root or change the machine’s packages.`);
                    else if (!/^[\w.+-]{1,64}$/.test(name)) header.problems.push(`@programs ${name}: not a program’s name.`);
                    else if (!header.needs.programs.includes(name)) header.needs.programs.push(name);
                }
                if (words.length === 0) header.problems.push('@programs names no program.');
                break;
            case '@network':
                if (rest) header.problems.push(`@network takes nothing after it (${rest}).`);
                header.needs.network = true;
                break;
            case '@timeout': {
                const ms = duration(rest);
                if (ms === null) header.problems.push(`@timeout ${rest}: write a duration, e.g. 30s, 10m or 1h.`);
                else if (ms > limits.timeoutMaxMs) header.problems.push(`@timeout ${rest}: at most ${Math.round(limits.timeoutMaxMs / 60_000)} minutes.`);
                else header.needs.timeoutMs = ms;
                break;
            }
            case '@memory': {
                const mb = /^\d+$/.test(rest) ? Number(rest) : NaN;
                if (!Number.isInteger(mb) || mb < 32) header.problems.push(`@memory ${rest}: write megabytes, from 32.`);
                else if (mb > limits.memoryMaxMb) header.problems.push(`@memory ${rest}: at most ${limits.memoryMaxMb}.`);
                else header.needs.memoryMb = mb;
                break;
            }
            default:
                header.problems.push(`${tag} isn’t a header line: the lines are @arg, @programs, @network, @timeout and @memory.`);
        }
    }
    header.description = description
        .join('\n')
        .trim()
        .replace(/\n{3,}/g, '\n\n');
    if (!header.description) header.problems.push('It has no description: say what it does at the top of its header.');
    if (header.args.length > ARGS_MAX) header.problems.push(`It has more than ${ARGS_MAX} arguments.`);
    if (header.needs.programs.length > PROGRAMS_MAX) header.problems.push(`It names more than ${PROGRAMS_MAX} programs.`);
    return header;
}

/** A duration from the header ("30m", "90s", "1h"), or null. */
function duration(text: string): number | null {
    try {
        const ms = parseDuration(text);
        return ms >= 1000 ? ms : null;
    } catch {
        return null;
    }
}
