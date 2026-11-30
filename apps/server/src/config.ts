import fs from 'node:fs';
import path from 'node:path';
import childProcess from 'node:child_process';

import dotenv from 'dotenv';
import z from 'zod';
import { parse as parseJsonc, printParseErrorCode, type ParseError } from 'jsonc-parser';

import { LOG_LEVELS, type LoggerOptions, type LogLevel, parseSize } from './utility/logger.ts';

/** The host name used when `domain` isn't set. */
const DEFAULT_DOMAIN = 'localhost';

/**
 * The config file read when JARVIS_CONFIG_FILE isn't set. A relative path is resolved from the working directory. The
 * config file lives in the data folder, and every relative path in it is resolved from the file's own folder.
 */
export const DEFAULT_CONFIG_FILE = './config.jsonc';

//////////////// Leaf rules ////////////////

// Every setting carries its description as zod metadata (`.meta()`), so a form or an example file can be drawn from it.

/** A boolean: a JSON boolean, or a string such as "true" or "no" (from a ${NAME} reference). */
const Bool = z.union([z.boolean(), z.stringbool()]).meta({ kind: 'bool' });

/** A whole number from min to max: a JSON number, or a numeric string (from a ${NAME} reference). */
function int(min: number, max = Number.MAX_SAFE_INTEGER) {
    return z
        .union([z.number(), z.string().trim()])
        .transform((value) => Number(value))
        .pipe(z.number().int().min(min).max(max))
        .meta({ kind: 'int', min, ...(max === Number.MAX_SAFE_INTEGER ? {} : { max }) });
}

/** A non-empty string, trimmed. */
const Text = z.string().trim().min(1).meta({ kind: 'text' });

/** A host name: no scheme, path, space, or placeholder. */
const Domain = z
    .string()
    .trim()
    .min(1)
    .refine((value) => isDomain(value), 'Expected a domain name, e.g. "localhost"')
    .meta({ kind: 'text' });

/** A size, e.g. '500k', '10m' or '1g' (see parseSize), above zero. */
function size(defaultValue: string) {
    return z
        .string()
        .refine((value) => isPositiveSize(value), 'Expected a size above zero, e.g. "500k", "10m" or "1g"')
        .default(defaultValue)
        .meta({ kind: 'size' });
}

//////////////// Sections ////////////////

const ClientSchema = z
    .object({
        dir: Text.optional().meta({
            description: "The built web client (apps/client/dist), served on every path outside /api (relative: from the config file's folder). Defaults to client/ beside the server code.",
            example: '../apps/client/dist'
        })
    })
    .strict();

const LogSchema = z
    .object({
        level: z
            .enum(Object.keys(LOG_LEVELS) as [LogLevel, ...LogLevel[]])
            .default('debug')
            .meta({ description: 'The lowest level logged. Use info or higher in production.' }),
        console: Bool.default(true).meta({ description: 'Write logs to the console (stdout/stderr).' }),
        file: Text.optional().meta({
            description: "Base path of the log files, rotated by fileSize and frequency (relative: from the config file's folder). Unset: no file, logs go to the console only.",
            example: './logs/logs.log'
        }),
        fileSize: size('10m').meta({ description: "Size that triggers a log file rotation, e.g. '500k', '10m', '1g'." }),
        frequency: z.enum(['daily', 'hourly']).default('daily').meta({ description: 'Time-based log file rotation period.' }),
        fileLimit: int(1).default(14).meta({ description: 'Number of log files kept.' }),
        bufferSize: int(0).default(5000).meta({ description: 'Number of the latest log records kept in memory; 0 turns it off.' })
    })
    .strict();

/**
 * The config file: JSON (JSONC, with comments and trailing commas). Its shape is the configuration (see `Config`),
 * with the derived values left out. Any string may refer to an environment variable as `${NAME}`.
 */
export const ConfigFileSchema = z
    .object({
        env: z.enum(['development', 'production', 'test']).default('development').meta({ description: 'The environment the server runs as.' }),
        port: int(1, 65535).default(6080).meta({ description: 'The port the server listens on.' }),
        tls: Bool.default(true).meta({ description: 'Serve HTTPS directly (true), or plain HTTP behind a proxy that terminates TLS (false).' }),
        trustProxy: z
            .union([z.boolean(), int(0, 100)])
            .default(false)
            .meta({
                kind: 'json',
                description: "Express's trust proxy: how many proxies sit in front of the server, or true/false. Sets request.ip to the visitor's address. Off: the direct peer."
            }),
        dataDir: Text.default('.').meta({
            description: 'Folder for secrets, TLS files and logs. Back it up. Relative paths are from the config file\'s folder, and "." (the default) is that folder.'
        }),
        domain: Domain.default(DEFAULT_DOMAIN).meta({ description: 'Host name of the site. No scheme or path.' }),
        client: ClientSchema.prefault({}).meta({ description: 'The web client.' }),
        log: LogSchema.prefault({}).meta({ description: 'Logging.' })
    })
    .strict();

/** Where things live in the data folder. */
const DATA_PATHS = {
    /** Path prefix of the TLS files: <prefix>-key.pem and <prefix>-cert.pem. */
    tls: 'tls/server'
} as const;

/** Whether `value` is a plain object (not an array, not null). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
    return value != null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Reads the config file: JSONC (JSON with comments and trailing commas). A string may refer to an environment variable
 * as `${NAME}`, replaced with its value; write `$$` for a literal `$`. An unset variable is an error, and every one is
 * listed. Environment variables are read only through references: the file is the only source of settings.
 *
 * Throws when the file is missing, isn't valid JSONC, or refers to a variable that isn't set.
 */
export function readConfigFile(file: string, env: NodeJS.ProcessEnv = process.env): Record<string, unknown> {
    const resolved = path.resolve(file);
    if (!fs.existsSync(resolved)) throw new Error(`Config file not found: ${resolved}. Copy config.example.jsonc to it, or set JARVIS_CONFIG_FILE.`);

    const text = fs.readFileSync(resolved, 'utf8');
    const errors: ParseError[] = [];
    const parsed: unknown = parseJsonc(text, errors, { allowTrailingComma: true });
    if (errors.length > 0) {
        const details = errors.map((error) => `line ${text.slice(0, error.offset).split('\n').length}: ${printParseErrorCode(error.error)}`);
        throw new Error(`Invalid config file ${resolved}: ${details.join('; ')}`);
    }
    if (!isPlainObject(parsed)) throw new Error(`Config file ${resolved} must hold a JSON object.`);

    const missing: string[] = [];
    const resolveString = (text: string, where: string): string => {
        return text.replace(/\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match: string, name: string | undefined) => {
            if (name === undefined) return '$';
            const value = env[name];
            if (value !== undefined) return value;
            missing.push(`${where}: ${name}`);
            return match;
        });
    };
    const resolveValue = (value: unknown, where: string): unknown => {
        if (typeof value === 'string') return resolveString(value, where);
        if (Array.isArray(value)) return value.map((item, index) => resolveValue(item, `${where}[${index}]`));
        if (isPlainObject(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveValue(item, where === '' ? key : `${where}.${key}`)]));
        return value;
    };

    const settings = resolveValue(parsed, '') as Record<string, unknown>;
    if (missing.length > 0) {
        throw new Error(`Config file ${resolved} refers to variables that are not set (in the environment or .env):\n  ${missing.join('\n  ')}`);
    }
    return settings;
}

/**
 * Reads a config file and builds the configuration. Relative paths in it (`dataDir`, `log.file`) are resolved from
 * the file's folder, and `dataDir` defaults to that folder.
 */
export function loadConfigFile(file: string, env: NodeJS.ProcessEnv = process.env): Config {
    return buildConfig(readConfigFile(file, env), { baseDir: path.dirname(path.resolve(file)) });
}

/** The .env file: `envPath`, else DOTENV_PATH or DOTENV_CONFIG_PATH, else `.env`; a relative one from the working directory. */
export function envFilePath(envPath?: string, env: NodeJS.ProcessEnv = process.env): string {
    return path.resolve(envPath?.trim() || env.DOTENV_PATH?.trim() || env.DOTENV_CONFIG_PATH?.trim() || '.env');
}

/**
 * Loads the .env file (see `envFilePath`) into `env`; a variable already set in `env` keeps its value, and a missing
 * file loads nothing. A relative JARVIS_CONFIG_FILE is then made absolute from the .env file's folder, so the two can
 * sit side by side in the data folder (`JARVIS_CONFIG_FILE=./config.jsonc`) whatever the working directory.
 */
export function loadEnvFile(envPath?: string, env: NodeJS.ProcessEnv = process.env): void {
    const file = envFilePath(envPath, env);
    dotenv.config({ path: file, processEnv: env as dotenv.DotenvPopulateInput, quiet: true });
    const configFile = env.JARVIS_CONFIG_FILE?.trim();
    if (configFile && !path.isAbsolute(configFile)) env.JARVIS_CONFIG_FILE = path.resolve(path.dirname(file), configFile);
}

/** Reads the config file named by JARVIS_CONFIG_FILE (or DEFAULT_CONFIG_FILE) and builds the configuration. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
    return loadConfigFile(env.JARVIS_CONFIG_FILE?.trim() || DEFAULT_CONFIG_FILE, env);
}

/** The written form of a setting's path, e.g. `log.file`. */
export function formatPath(path: readonly PropertyKey[]): string {
    return path.reduce<string>((text, part) => (typeof part === 'number' ? `${text}[${part}]` : text === '' ? String(part) : `${text}.${String(part)}`), '');
}

/** What `checkSettings` finds: the settings parsed (when valid), the unknown keys dropped, and the invalid values. */
export interface SettingsCheck {
    data?: z.infer<typeof ConfigFileSchema>;
    /** The unknown keys, by path: a removed or misspelled setting, which the server ignores. */
    unknown: PropertyKey[][];
    /** The invalid values. Empty when `data` is set. */
    issues: z.core.$ZodIssue[];
}

/**
 * Checks the settings against the schema, with no side effects: every key the configuration doesn't know is dropped
 * and listed, and every invalid value is listed.
 */
export function checkSettings(settings: Record<string, unknown>): SettingsCheck {
    const unknown: PropertyKey[][] = [];
    const strict = ConfigFileSchema.safeParse(settings);
    if (strict.success) return { data: strict.data, unknown, issues: [] };

    // Drop the unknown keys and try again, so one misspelled setting doesn't hide the invalid ones.
    const cleaned = structuredClone(settings);
    for (const issue of strict.error.issues) {
        if (issue.code !== 'unrecognized_keys') continue;
        let target: unknown = cleaned;
        for (const part of issue.path) target = isPlainObject(target) ? target[part as string] : undefined;
        if (!isPlainObject(target)) continue;
        for (const key of issue.keys) {
            delete target[key];
            unknown.push([...issue.path, key]);
        }
    }
    const retry = ConfigFileSchema.safeParse(cleaned);
    return retry.success ? { data: retry.data, unknown, issues: [] } : { unknown, issues: retry.error.issues };
}

function parseSettings(settings: Record<string, unknown>): z.infer<typeof ConfigFileSchema> {
    const { data, unknown, issues } = checkSettings(settings);
    for (const where of unknown) console.warn(`Config: ignored "${formatPath(where)}", which is not a setting. It was removed, or misspelled.`);
    if (!data) throw new Error(`Invalid configuration:\n${z.prettifyError({ issues } as never)}`);
    return data;
}

/**
 * Validates the config file's settings and builds the read-only configuration. Unknown settings are ignored with a
 * warning; invalid ones throw with every invalid setting listed by its path.
 *
 * @param options.baseDir The folder relative paths (`dataDir`, `log.file`) are resolved from, and the default
 * `dataDir`: the config file's folder (see `loadConfigFile`). Defaults to the working directory.
 */
export function buildConfig(settings: Record<string, unknown>, options: { baseDir?: string } = {}) {
    const e = parseSettings(settings);
    const baseDir = path.resolve(options.baseDir ?? process.cwd());
    /** A path from the config file, absolute. A relative one is from `baseDir`. */
    const fromBase = (value: string) => path.resolve(baseDir, value);

    const dataDir = fromBase(e.dataDir);

    return Object.freeze({
        env: e.env,
        port: e.port,
        tls: e.tls,
        trustProxy: e.trustProxy,
        tlsPath: path.join(dataDir, DATA_PATHS.tls),
        domain: e.domain,
        dataDir,
        // Unset: the server looks beside its code (see Server).
        client: Object.freeze({ dir: e.client.dir == null ? undefined : fromBase(e.client.dir) }),
        // Logger options, passed directly to createLogger(). No file output unless log.file is set.
        log: Object.freeze({
            level: e.log.level,
            console: e.log.console,
            file: e.log.file ? fromBase(e.log.file) : undefined,
            fileSize: e.log.fileSize,
            frequency: e.log.frequency,
            fileLimit: e.log.fileLimit,
            bufferSize: e.log.bufferSize
        } satisfies LoggerOptions)
    });
}

/** The validated, read-only configuration. */
export type Config = ReturnType<typeof buildConfig>;

/** Whether `value` is a host name: no scheme, path, space, or placeholder. */
function isDomain(value: string): boolean {
    return value.length > 0 && !/[\s/<>]/.test(value) && !value.includes('://');
}

/** Whether `size` is a valid logger file size (see parseSize) above zero. */
function isPositiveSize(size: string): boolean {
    try {
        return parseSize(size) > 0;
    } catch {
        return false;
    }
}

/**
 * Loads the TLS credentials from the given or default path, generating them if necessary.
 * @param tlsPathPrefix Path prefix of the key/cert files: <prefix>-key.pem and <prefix>-cert.pem.
 * @returns The TLS key and cert.
 */
export function getOrCreateTlsCredentials(tlsPathPrefix: string): { key: Buffer; cert: Buffer } {
    // The parent directory of the certificate files must exist.
    const tlsDir = path.dirname(tlsPathPrefix);
    if (!fs.existsSync(tlsDir)) fs.mkdirSync(tlsDir, { recursive: true });

    const hasKey = fs.existsSync(`${tlsPathPrefix}-key.pem`);
    const hasCert = fs.existsSync(`${tlsPathPrefix}-cert.pem`);
    if (!hasKey || !hasCert) {
        console.warn({ tlsPath: tlsPathPrefix }, 'TLS key/cert missing; generating self-signed certificate for development');

        const baseArgs = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${tlsPathPrefix}-key.pem`, '-out', `${tlsPathPrefix}-cert.pem`, '-days', '365', '-subj', '/CN=localhost'];

        // Prefer including SAN for modern browsers/clients; fall back if OpenSSL is older.
        const argsWithSan = [...baseArgs, '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'];
        try {
            childProcess.execFileSync('openssl', argsWithSan, { stdio: 'ignore' });
        } catch {
            try {
                childProcess.execFileSync('openssl', baseArgs, { stdio: 'ignore' });
            } catch (error: unknown) {
                const message = error instanceof Error ? error.message : String(error);
                throw new Error(`Failed to generate TLS certificate with openssl: ${message}`);
            }
        }
    }

    return {
        key: fs.readFileSync(`${tlsPathPrefix}-key.pem`),
        cert: fs.readFileSync(`${tlsPathPrefix}-cert.pem`)
    };
}
