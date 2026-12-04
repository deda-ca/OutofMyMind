/**
 * The deploy targets: scripts/deploy.jsonc (git-ignored; copy scripts/deploy.example.jsonc). See docs/deployment.md.
 *
 * The file is one object: each key is a target's name (what `scripts/deploy.sh <target>` takes), each value its settings.
 * A target's tier (uat or prod) sets the rules a deploy follows; its name is only a name.
 */
import fs from 'node:fs';

import { parse as parseJsonc, printParseErrorCode, type ParseError } from 'jsonc-parser';
import { z } from 'zod';

export const TIERS = ['uat', 'prod'] as const;
export type Tier = (typeof TIERS)[number];

/** A value put inside single quotes in a remote shell command: a quote in it would end the string. */
const quotable = (what: string) =>
    z
        .string()
        .min(1)
        .refine((value) => !value.includes("'"), `${what} can't contain a single quote`);

export const TargetSchema = z.strictObject({
    /** uat or prod. Production deploys only a release tag on main, with every test. */
    tier: z.enum(TIERS),
    /** Shown by --list. */
    description: z.string().optional(),
    /** The SSH destination: user@host, or a Host from ~/.ssh/config. A key is required: the script never prompts. */
    ssh: z.string().min(1),
    sshPort: z.int().min(1).max(65535).default(22),
    /** The app root, relative to the SSH user's home folder (or absolute): it holds app/ (the code) and data/. */
    appRoot: quotable('appRoot'),
    /** The site's address, e.g. https://uat.example.com: shown, and where the server is used from. */
    url: z.url({ protocol: /^https?$/ }).transform((url) => url.replace(/\/+$/, '')),
    /**
     * The server's own address on the host, e.g. https://127.0.0.1:6080 (its port, https unless its tls is off). The deploy
     * asks <localUrl>/api/v1/health on the host over SSH (curl), from loopback: /health tells the commit only to the
     * machine itself or a signed-in caller (docs/auth.md).
     */
    localUrl: z
        .url({ protocol: /^https?$/ })
        .refine((value) => !value.includes("'"), "localUrl can't contain a single quote")
        .default('https://127.0.0.1:6080')
        .transform((url) => url.replace(/\/+$/, '')),
    /** Shell commands that put node and npm on the PATH before npm install. {app} and {env} work. */
    nodeSetup: z.string().min(1).default('true'),
    /** Shell commands that restart the server, run in the app root. {app} and {env} work. */
    restart: z.string().min(1),
    /** Seconds to wait for /health to report the new commit. */
    healthTimeout: z.int().positive().default(60),
    /** The data folder, for the log lines shown when the health check fails. {app} and {env} work. */
    dataDir: quotable('dataDir').default('{app}/data')
});

export type TargetSettings = z.output<typeof TargetSchema>;

/** A target with its name, and its placeholders filled in. */
export interface Target extends TargetSettings {
    name: string;
    /** <appRoot>/app: the deployed code. */
    appDir: string;
}

const TARGET_NAME = /^[a-z0-9][a-z0-9._-]*$/;

export const TargetsSchema = z
    .record(z.string().regex(TARGET_NAME, 'a target name is lowercase letters, digits, dots, dashes and underscores'), TargetSchema)
    .refine((targets) => Object.keys(targets).length > 0, 'no targets: add one');

/** Fills in {app} (the app root) and {env} (the tier). */
export function fill(text: string, settings: Pick<TargetSettings, 'appRoot' | 'tier'>): string {
    return text.replaceAll('{app}', settings.appRoot).replaceAll('{env}', settings.tier);
}

/** Reads and checks the targets. Throws an Error with every problem listed. */
export function parseTargets(text: string, file: string): Record<string, Target> {
    const errors: ParseError[] = [];
    const parsed: unknown = parseJsonc(text, errors, { allowTrailingComma: true });
    if (errors.length) {
        const list = errors.map((error) => `${printParseErrorCode(error.error)} at offset ${error.offset}`).join(', ');
        throw new Error(`${file} isn't valid JSONC: ${list}.`);
    }
    const result = TargetsSchema.safeParse(parsed);
    if (!result.success) {
        const list = result.error.issues.map((issue) => `  ${issue.path.join('.') || '(file)'}: ${issue.message}`).join('\n');
        throw new Error(`${file} has errors:\n${list}`);
    }
    return Object.fromEntries(
        Object.entries(result.data).map(([name, settings]) => [
            name,
            {
                ...settings,
                name,
                nodeSetup: fill(settings.nodeSetup, settings),
                restart: fill(settings.restart, settings),
                dataDir: fill(settings.dataDir, settings),
                appDir: `${settings.appRoot}/app`
            }
        ])
    );
}

export function loadTargets(file: string): Record<string, Target> {
    if (!fs.existsSync(file)) throw new Error(`Missing ${file}: copy scripts/deploy.example.jsonc and fill it in.`);
    return parseTargets(fs.readFileSync(file, 'utf8'), file);
}
