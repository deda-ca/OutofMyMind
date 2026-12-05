import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import childProcess from 'node:child_process';

import dotenv from 'dotenv';
import z from 'zod';
import { parse as parseJsonc, printParseErrorCode, type ParseError } from 'jsonc-parser';

import { LOG_LEVELS, type LoggerOptions, type LogLevel, parseSize } from './utility/logger.ts';
import { parseDuration } from './utility/duration.ts';
import { DEFAULT_PHRASES, phraseProblem } from './utility/wake.ts';
import { LISTEN_MODES } from './types/listen.ts';
import { EngineEntrySchema, ModelRefSchema, VoiceSettingsSchema, checkAiRules } from './types/engine.ts';
import { TodoSettingsSchema } from './types/todo.ts';
import { ToolsSchema } from './types/tool.ts';
import { PluginsSchema, pluginsBackupExclude, type PluginsSettings } from './plugins/index.ts';
import { DATA_PATHS } from './utility/data-layout.ts';
import { MEMORY_DEFAULT_BUDGET, MEMORY_FACTS } from '@jarvis/shared';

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

/** A number from min to max: a JSON number, or a numeric string (from a ${NAME} reference). */
function num(min: number, max: number) {
    return z
        .union([z.number(), z.string().trim()])
        .transform((value) => Number(value))
        .pipe(z.number().min(min).max(max))
        .meta({ kind: 'number', min, max });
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

/** An email address, trimmed and lower-cased. */
const Email = z.string().trim().toLowerCase().pipe(z.email()).meta({ kind: 'email' });

/** A duration, e.g. '10min' or '30d' (see parseDuration), above zero, converted to milliseconds. */
function duration(defaultValue: string) {
    return (
        z
            .string()
            .trim()
            .refine((value) => isPositiveDuration(value), 'Expected a duration above zero, e.g. "10min", "30d" or "1h"')
            .transform((value) => parseDuration(value))
            .default(parseDuration(defaultValue))
            // The default as written in the file, not in milliseconds.
            .meta({ kind: 'duration', default: defaultValue })
    );
}

/** A size, e.g. '500k', '10m' or '1g' (see parseSize), above zero. */
function size(defaultValue: string) {
    return z
        .string()
        .refine((value) => isPositiveSize(value), 'Expected a size above zero, e.g. "500k", "10m" or "1g"')
        .default(defaultValue)
        .meta({ kind: 'size' });
}

//////////////// Sections ////////////////

const UserSchema = z
    .object({
        email: Email.optional().meta({
            description:
                "The user's email, and what they sign in with. The user is created on the first start; the generated password is written to <dataDir>/system/secrets/.admin-password: sign in, change it, delete the file. The email and names here are applied at every start.",
            example: 'you@example.com'
        }),
        firstName: z.string().trim().min(1).max(64).default('Admin').meta({ kind: 'text', description: "The user's first name." }),
        lastName: z.string().trim().max(64).default('').meta({ kind: 'text', description: "The user's last name." })
    })
    .strict();

const PasswordSchema = z
    .object({
        minLength: int(1).default(8).meta({ description: 'Minimum length of a new password.' }),
        maxTries: int(1).default(5).meta({ description: 'Wrong passwords from one address before sign-in is locked for that address (other addresses still sign in).' }),
        maxTriesAll: int(1)
            .default(50)
            .meta({ description: 'Wrong passwords from all addresses together before sign-in is locked for every address: a backstop for guessing spread over many addresses. Well above maxTries.' }),
        lockTimeout: duration('15min').meta({ description: 'How long sign-in stays locked, and how long a wrong password counts.' })
    })
    .strict();

const TokenSchema = z
    .object({
        accessTokenExpiresIn: duration('10min').meta({ description: 'How long an access token (API access) is valid. Shorter than refreshTokenExpiresIn.' }),
        refreshTokenExpiresIn: duration('30d').meta({ description: 'How long a sign-in (the session cookie) lasts. It is not extended.' }),
        refreshTokenCookieName: z
            .string()
            .regex(/^[A-Za-z0-9_-]+$/, 'Letters, digits, _ and - only')
            .default('JARVIS_SID')
            .meta({ kind: 'text', description: 'The session cookie name.' }),
        issuer: Text.optional().meta({ description: 'The token issuer claim. Default: https://<domain>.', example: 'https://jarvis.example.com' })
    })
    .strict()
    // In the schema, so the config editor reports it on the setting.
    .refine((token) => token.accessTokenExpiresIn < token.refreshTokenExpiresIn, { message: 'Must be shorter than refreshTokenExpiresIn', path: ['accessTokenExpiresIn'] });

const AuthSchema = z
    .object({
        user: UserSchema.prefault({}).meta({ description: 'The one user, who is also the admin.' }),
        password: PasswordSchema.prefault({}).meta({ description: 'Passwords and sign-in locking.' }),
        token: TokenSchema.prefault({}).meta({ description: 'Access tokens and the session cookie.' })
    })
    .strict();

/** One rate limit: requests per window per IP address; `limit: 0` turns it off. */
function rateLimitEntry(limit: number, window: string, description: string) {
    return z
        .object({
            limit: int(0)
                .default(limit)
                .meta({ description: `${description} 0: no limit.` }),
            window: duration(window).meta({ description: 'The window.' })
        })
        .strict()
        .prefault({});
}

const RateLimitSchema = z
    .object({
        auth: rateLimitEntry(30, '15min', 'Requests to the sign-in routes per IP address in each window, then 429.'),
        pair: rateLimitEntry(10, '15min', 'Requests to pair a device (a phone exchanging its code, docs/devices.md) per IP address in each window, then 429.')
    })
    .strict();

/** The rate limits with every default applied. */
export const DEFAULT_RATE_LIMITS = Object.freeze(RateLimitSchema.parse({}));

/** The name of a rate limit. */
export type RateLimitName = keyof typeof DEFAULT_RATE_LIMITS;

const ClientSchema = z
    .object({
        dir: Text.optional().meta({
            description: "The built web client (apps/client/dist), served on every path outside /api (relative: from the config file's folder). Defaults to client/ beside the server code.",
            example: '../apps/client/dist'
        })
    })
    .strict();

/** Where the log goes. */
const LOG_OUTPUTS = ['console', 'file'] as const;

/** The places the log goes: a JSON array, or a comma-separated string (from a ${NAME} reference). Empty: nowhere. */
const LogOutput = z
    .union([z.array(z.string()), z.string()])
    .transform((value) => (Array.isArray(value) ? value : value.split(',')).map((item) => item.trim()).filter((item) => item !== ''))
    .pipe(z.array(z.enum(LOG_OUTPUTS)))
    .default([...LOG_OUTPUTS])
    .meta({
        kind: 'strings',
        description:
            'Where the log goes: "console" (stdout and stderr), "file" (the files at `file`), or both. An empty list writes nowhere, but the log viewer (Admin → Logs) still has the latest records in memory.'
    });

const LogSchema = z
    .object({
        level: z
            .enum(Object.keys(LOG_LEVELS) as [LogLevel, ...LogLevel[]])
            .default('info')
            .meta({ description: 'The lowest level logged. The log viewer can still ask for lower levels live.' }),
        output: LogOutput,
        file: Text.optional().meta({
            description:
                "Base path of the log files, rotated by fileSize and frequency (relative: from the config file's folder). Used when output includes file. Default: <dataDir>/system/logs/logs.log.",
            example: './system/logs/logs.log'
        }),
        fileSize: size('10m').meta({ description: "Size that triggers a log file rotation, e.g. '500k', '10m', '1g'." }),
        frequency: z.enum(['daily', 'hourly']).default('daily').meta({ description: 'Time-based log file rotation period.' }),
        fileLimit: int(1).default(14).meta({ description: 'Number of log files kept.' }),
        bufferSize: int(0).default(5000).meta({ description: 'Number of the latest log records kept in memory for the log viewer (Admin → Logs); 0 turns it off.' })
    })
    .strict();

const BackupSchema = z
    .object({
        enabled: Bool.default(true).meta({ description: 'Run the scheduled backups. Off: none are scheduled; "Back up now" and the command line still work.' }),
        interval: duration('1d').meta({ description: 'How often a backup runs. A day ("1d") runs at `time` each day; any other interval runs that long after the last success.' }),
        time: z
            .string()
            .trim()
            .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected a time as HH:MM, e.g. "03:30"')
            .default('03:30')
            .meta({ kind: 'time', description: "The time of the daily backup, HH:MM in the server's time zone." }),
        dir: Text.optional().meta({ description: "Where the zips go (relative: from the config file's folder). Default: <dataDir>/system/backups.", example: './system/backups' }),
        configDir: Text.optional().meta({
            description:
                "Where the config editor keeps a copy of the config file before each save (relative: from the config file's folder). Default: the config folder inside dir, <dataDir>/system/backups/config.",
            example: './system/backups/config'
        }),
        keep: z
            .object({
                daily: int(1).default(14).meta({ description: 'Days of copies kept, counting back from the newest.' }),
                weekly: int(1).default(8).meta({ description: 'Copies taken on a Sunday kept, the newest first.' }),
                monthly: int(1).default(12).meta({ description: 'Calendar months kept, the newest copy of each.' })
            })
            .strict()
            .prefault({})
            .meta({ description: 'How many copies are kept. A copy stays if any tier keeps it.' }),
        exclude: z
            .array(Text)
            .default(['system/logs', 'system/backups', 'system/server.lock', 'system/secrets/.admin-password', 'system/data/db.ledger.lock', 'system/data/db.ledger.compact'])
            .meta({ kind: 'json', description: 'Paths in the data folder left out of the zip (a folder leaves out what is in it). The backup folder is always left out.' })
    })
    .strict();

/** The Vault (docs/vault.md): how long it stays unlocked unused, with a passphrase. */
export const VaultSettingsSchema = z
    .object({
        lockAfter: z
            .string()
            .trim()
            .refine((value) => isPositiveDuration(value), 'Expected a duration above zero, e.g. "8h" or "1d"')
            .transform((value) => parseDuration(value))
            .optional()
            .meta({
                kind: 'duration',
                description:
                    'With a passphrase set on System → Vault: lock the Vault by itself after this long without use ("8h", "1d"). Leave it out: it stays unlocked until Jarvis restarts or Lock now.',
                example: '8h'
            })
    })
    .strict();

/** Sign in with Google (docs/accounts.md, docs/vault.md): the OAuth client an account in the Vault signs in with, when Google refuses app passwords. */
export const AccountsSchema = z
    .object({
        google: z
            .object({
                clientId: Text.meta({
                    description: 'The OAuth client’s ID (Google Cloud → Credentials → OAuth client ID → Desktop app): write it as ${JARVIS_GOOGLE_CLIENT_ID} and put it in .env.',
                    example: '${JARVIS_GOOGLE_CLIENT_ID}'
                }),
                clientSecret: Text.meta({
                    description: 'The OAuth client’s secret: write it as ${JARVIS_GOOGLE_CLIENT_SECRET} and put it in .env.',
                    example: '${JARVIS_GOOGLE_CLIENT_SECRET}'
                })
            })
            .strict()
            .optional()
            .meta({
                kind: 'json',
                description:
                    'Google: your own OAuth client, for Sign in with Google when adding an account on System → Vault (only needed when Google refuses app passwords, as for some Google Workspace accounts; docs/accounts.md shows how to make one): { "clientId": "${JARVIS_GOOGLE_CLIENT_ID}", "clientSecret": "${JARVIS_GOOGLE_CLIENT_SECRET}" }, both in .env. Leave it out for none.',
                example: { clientId: '${JARVIS_GOOGLE_CLIENT_ID}', clientSecret: '${JARVIS_GOOGLE_CLIENT_SECRET}' }
            })
    })
    .strict();

export type AccountsSettings = z.infer<typeof AccountsSchema>;

/** Notifications (docs/notifications.md): the channels they go out on, and the default repeat until acknowledged. */
const NotificationSettingsSchema = z
    .object({
        channels: z
            .object({
                screen: z
                    .object({ enabled: Bool.default(true).meta({ description: 'Pop notifications up on open Jarvis screens; timers and alarms beep there until stopped.' }) })
                    .strict()
                    .prefault({})
                    .meta({ description: 'The Jarvis screens: on unless turned off.' }),
                android: z
                    .object({
                        enabled: Bool.default(true).meta({
                            description: 'Send notifications to the paired Android phones that are connected; timers and alarms ring there until stopped, and are set ahead on the phone.'
                        })
                    })
                    .strict()
                    .prefault({})
                    .meta({ description: 'Paired Android phones (AI → Devices): on unless turned off.' })
            })
            .strict()
            .prefault({})
            .meta({ description: 'Jarvis’s own channels notifications go out on, together: the screens and the Android phones (on by default). A plugin adds its own: Telegram is plugins.telegram.' }),
        repeat: z
            .object({
                every: duration('5min').meta({ description: 'How often a notification waiting for ✓ Got it is sent again, when it doesn’t say (1min to 1d).' }),
                times: int(2, 100).default(12).meta({ description: 'How many times in all it is sent, the first included, when it doesn’t say.' })
            })
            .strict()
            .prefault({})
            .refine((repeat) => repeat.every >= 60_000 && repeat.every <= 86_400_000, { message: 'every must be from 1min to 1d', path: ['every'] })
            .meta({ description: 'The defaults for a notification that repeats until acknowledged.' })
    })
    .strict();

/** Timers, alarms, reminders and tasks (docs/schedules.md): how timers and alarms ring, and Snooze. */
const ScheduleSettingsSchema = z
    .object({
        ring: z
            .object({
                every: duration('1min').meta({ description: 'How often a ringing timer or alarm is sent again until ⏹ Stop (1min to 1d).' }),
                times: int(2, 100).default(15).meta({ description: 'How many times in all it is sent, the first included.' })
            })
            .strict()
            .prefault({})
            .refine((ring) => ring.every >= 60_000 && ring.every <= 86_400_000, { message: 'every must be from 1min to 1d', path: ['every'] })
            .meta({ description: 'How timers and alarms ring.' }),
        snooze: duration('5min').meta({ description: 'How long Snooze puts a timer, alarm or reminder off, when it doesn’t say (1min to 1d).' })
    })
    .strict()
    .refine((settings) => settings.snooze >= 60_000 && settings.snooze <= 86_400_000, { message: 'snooze must be from 1min to 1d', path: ['snooze'] });

/** Scripts and commands (docs/scripts.md): their limits, how long a conversation waits, and what is kept. Defaults for everything. */
const ScriptSettingsSchema = z
    .object({
        timeout: duration('60s').meta({ description: 'How long a run may take when it doesn’t say (a script’s @timeout, a command’s timeout).' }),
        timeoutMax: duration('1h').meta({ description: 'The longest a run may take, whatever it says.' }),
        memory: int(32, 4096).default(512).meta({ description: 'A run’s memory in megabytes when it doesn’t say (a script’s @memory).' }),
        concurrent: int(1, 16).default(4).meta({ description: 'How many runs at once; more wait their turn (up to 20).' }),
        wait: duration('30s').meta({ description: 'How long a conversation waits for a run before it goes on in the background and notifies when it ends (at most 2min).' }),
        keepRuns: z
            .object({
                script: int(1, 1000).default(20).meta({ description: 'The runs kept of each script.' }),
                oneoff: int(1, 1000).default(50).meta({ description: 'The one-offs kept.' }),
                command: int(1, 1000).default(100).meta({ description: 'The commands kept.' })
            })
            .strict()
            .prefault({})
            .meta({ description: 'The runs kept; older ones are deleted with their output and undo.' }),
        undoKeep: int(0, 1000).default(20).meta({ description: 'Undo is kept for at least this many of the latest runs that wrote…' }),
        undoDays: int(0, 365).default(7).meta({ description: '…and for at least this many days, whichever keeps more.' })
    })
    .strict()
    .refine((settings) => settings.timeout <= settings.timeoutMax, { message: 'timeout must be at most timeoutMax', path: ['timeout'] })
    .refine((settings) => settings.wait >= 1000 && settings.wait <= 120_000, { message: 'wait must be from 1s to 2min', path: ['wait'] });

/** The MIME types whose content the workspace's history keeps by default: text. A pattern may end in `/*`. */
export const WORKSPACE_HISTORY_TYPES: readonly string[] = ['text/*', 'application/json', 'application/yaml', 'application/toml', 'application/xml'];

/** A MIME type, or a pattern of them ending in `/*`: `text/*`, `application/json`. */
const MimePattern = z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9!#$&^_.+-]*\/([a-z0-9][a-z0-9!#$&^_.+-]*|\*)$/, 'Expected a MIME type, or one ending in /*: "text/*", "application/json"');

/**
 * The workspace (docs/workspace.md): its files' history, kept in the ledger (docs/ledger-db.md, The workspace's history).
 * What is versioned, and for how long.
 */
const WorkspaceSettingsSchema = z
    .object({
        history: z
            .object({
                types: z
                    .array(MimePattern)
                    .max(100)
                    .default([...WORKSPACE_HISTORY_TYPES])
                    .meta({
                        kind: 'strings',
                        description:
                            'The MIME types whose content each version keeps (a pattern may end in /*). Any other file has its versions without content: when it changed, was renamed or deleted, but it can’t be brought back. From the next save on.'
                    }),
                maxBytes: size('1m').meta({ description: 'A file larger than this keeps no content in its versions, whatever its type (e.g. "500k", "1m").' }),
                days: int(1, 3650).default(90).meta({ description: 'How long old versions are kept, in days; each file’s newest is always kept. Let go of at the next compaction.' })
            })
            .strict()
            .prefault({})
            .meta({ description: 'The files’ history: each save you mean (Ctrl+S), each change by Jarvis or outside Jarvis, a version that can be undone and restored.' }),
        trash: z
            .object({
                days: int(1, 3650)
                    .default(30)
                    .meta({ description: 'How long a deleted file its history doesn’t keep (an image, a video) stays in the trash, in days, before it is deleted for good. Checked once a day.' }),
                emptyText: z.boolean().default(false).meta({
                    description:
                        'Whether Empty trash also forgets the deleted text files, purging their history for good (it can’t be undone). Off: Empty trash deletes the moved files only, and a deleted text file stays restorable until its history lets it go (workspace.history.days).'
                })
            })
            .strict()
            .prefault({})
            .meta({ description: 'The trash (docs/workspace.md, Trash): deleted files that aren’t versioned are moved there, to be restored.' })
    })
    .strict();

/** The host names that only this machine can reach. */
export const LOOPBACK_HOSTS: readonly string[] = ['127.0.0.1', 'localhost', '::1'];

/**
 * The gateway (docs/engines.md, The gateway): one entry point to the engines, by path (`/<engine>/v1/…`), on its own
 * plain HTTP port. Applies at the next start.
 */
export const GatewaySchema = z
    .object({
        enabled: Bool.default(true).meta({ description: 'Run the gateway: one entry point to the engines, by path (http://<host>:<port>/<engine>/v1). Applies at the next start.' }),
        host: Text.default('127.0.0.1').meta({
            description: 'Where it listens. 127.0.0.1: this machine only. 0.0.0.0: the local network too, which needs a key in keys. Applies at the next start.',
            example: '127.0.0.1'
        }),
        port: int(1, 65535).default(6082).meta({ description: 'Its port: plain HTTP, apart from the app (6080) and the client in development (6081). Applies at the next start.' }),
        keys: z
            .array(z.string().min(16, 'Expected a key of at least 16 characters'))
            .max(20)
            .default([])
            .meta({
                kind: 'json',
                description:
                    'The keys a client may send (Authorization: Bearer <key>, or x-api-key), each from .env: ["${JARVIS_GATEWAY_KEY}"]. Required when host is not 127.0.0.1. Empty and local: no key needed.',
                example: ['${JARVIS_GATEWAY_KEY}']
            })
    })
    .strict()
    .superRefine((gateway, context) => {
        if (gateway.enabled && !LOOPBACK_HOSTS.includes(gateway.host) && gateway.keys.length === 0) {
            context.addIssue({ code: 'custom', path: ['keys'], message: `The gateway listens on ${gateway.host}, open to the network: give it a key` });
        }
    });

export type GatewaySettings = z.infer<typeof GatewaySchema>;

/** The thinking budgets: a llama.cpp model without effort levels thinks up to these at Low, Medium and High (docs/effort-and-sampling.md). */
export const ThinkingBudgetsSchema = z
    .object({
        low: int(0, 1_000_000).default(1024).meta({ description: 'Tokens of thinking at Low effort.' }),
        medium: int(0, 1_000_000).default(4096).meta({ description: 'Tokens of thinking at Medium effort.' }),
        high: int(0, 1_000_000).default(16384).meta({ description: 'Tokens of thinking at High effort. Max has no budget.' }),
        message: z
            .string()
            .max(500)
            .default('Okay, I have thought enough. Time to answer.')
            .meta({ kind: 'text', description: 'Put at the end of a thought cut off by its budget, so the answer starts cleanly. Empty: none.' })
    })
    .strict();

export type ThinkingBudgets = z.infer<typeof ThinkingBudgetsSchema>;

/**
 * The AI engines and models (docs/engines.md). Saving this section in the config editor applies it at once: the engines
 * are read again without a restart (the rest of the file applies at the next start).
 */
export const AiSchema = z
    .object({
        stopOnExit: Bool.optional().meta({
            description:
                'Stop the engines when Jarvis stops (a shutdown or Restart server). A crash never stops them, and the next start takes them back. Default: off in development (so a code reload leaves models loaded), on otherwise. Applies at the next start.',
            example: true
        }),
        defaultModel: ModelRefSchema.optional().meta({ kind: 'text', description: 'The model a new conversation uses: engine/model.', example: 'llama/Qwen3.6-35B-A3B' }),
        voice: VoiceSettingsSchema.prefault({}).meta({ description: 'Which audio models Jarvis listens and speaks with.' }),
        engines: z.array(EngineEntrySchema).max(50).default([]).meta({ description: 'The engines Jarvis starts and talks to: llama.cpp, Basalt, audio.cpp, or anything that serves the OpenAI API.' }),
        gateway: GatewaySchema.prefault({}).meta({ description: 'One entry point to the engines for other programs, by path: http://<host>:6082/<engine>/v1. Applies at the next start.' }),
        thinkingBudgets: ThinkingBudgetsSchema.prefault({}).meta({
            description:
                'How much a llama.cpp model that only thinks or not (Qwen3) may think at each effort, in tokens (docs/effort-and-sampling.md). A model with its own effort levels, and other engines, use theirs. Applied on save.'
        })
    })
    .strict()
    .superRefine(checkAiRules);

/** Memory (docs/memory.md): how the facts Jarvis was told to remember reach the model, and how much of the prompt they may take. */
export const MemorySettingsSchema = z
    .object({
        facts: z.enum(MEMORY_FACTS).default('inject').meta({
            description:
                'How facts, projects, decisions and context reach the model (rules are always in the prompt). inject: all of them, as far as the budget allows (the rest are looked up with memory__recall). recall: none, only looked up. Applied on save.'
        }),
        budget: int(200, 100_000).default(MEMORY_DEFAULT_BUDGET).meta({
            description: 'The most characters of memories in the system prompt (about a quarter as many tokens). Rules that do not fit are shown in red on the Memory screen. Applied on save.'
        })
    })
    .strict();

export type MemorySettings = z.infer<typeof MemorySettingsSchema>;

/** What hands-free keeps of what it hears (docs/hands-free.md, Recordings). */
export const LISTEN_KEEP = ['all', 'addressed'] as const;

/** The most phrases in one list, and the longest phrase. */
const PHRASES_MAX = 500;
const PHRASE_MAX = 200;

/** A list of phrases (docs/hands-free.md, The phrases): each one checked, as its `(a|b)` and `[a]` choices must be well made. */
function phraseList(fallback: readonly string[], description: string, min = 0) {
    return z
        .array(z.string().trim().min(1).max(PHRASE_MAX))
        .min(min)
        .max(PHRASES_MAX)
        .superRefine((list, ctx) => {
            for (const [index, phrase] of list.entries()) {
                const problem = phraseProblem(phrase);
                if (problem) ctx.addIssue({ code: 'custom', message: problem, path: [index] });
            }
        })
        .default([...fallback])
        .meta({ description });
}

/** What hands-free acts on (docs/hands-free.md, The phrases): the defaults are English; a list set here replaces its default. */
export const ListenPhrasesSchema = z
    .object({
        names: phraseList(DEFAULT_PHRASES.names, 'The wake words: Jarvis’s name, and how the speech-to-text model sometimes spells it. At least one. Applied on save.', 1),
        fillers: phraseList(DEFAULT_PHRASES.fillers, 'Words that don’t count around a phrase ("please", "okay"), so "okay, stop please" is "stop". Applied on save.'),
        dismiss: phraseList(DEFAULT_PHRASES.dismiss, 'End a conversation, alone or with the name ("that’s all", "stop listening"). Applied on save.'),
        dismissWithName: phraseList(DEFAULT_PHRASES.dismissWithName, 'End a conversation only with the name or after a dismiss phrase ("thanks, Jarvis"). Applied on save.'),
        stop: phraseList(DEFAULT_PHRASES.stop, 'Stop what Jarvis is saying, or writing; it can go on. Applied on save.'),
        continue: phraseList(DEFAULT_PHRASES.continue, 'Go on from where Jarvis stopped. Applied on save.'),
        repeat: phraseList(DEFAULT_PHRASES.repeat, 'Say the last reply again. Applied on save.'),
        newConversation: phraseList(DEFAULT_PHRASES.newConversation, 'Start a new conversation. Applied on save.'),
        nameOnly: phraseList(DEFAULT_PHRASES.nameOnly, 'Answer only to the name: no follow-ups. Applied on save.'),
        followUps: phraseList(DEFAULT_PHRASES.followUps, 'Listen for follow-ups again. Applied on save.'),
        offRecord: phraseList(DEFAULT_PHRASES.offRecord, 'Stop writing the transcript (docs/scribe.md): off the record until said otherwise, or the next day. Applied on save.'),
        onRecord: phraseList(DEFAULT_PHRASES.onRecord, 'Write the transcript again: back on the record. Applied on save.'),
        meetingEnd: phraseList(DEFAULT_PHRASES.meetingEnd, 'End the meeting going on (docs/scribe.md): during a meeting, the one thing said to Jarvis it acts on. Applied on save.'),
        openEndings: phraseList(DEFAULT_PHRASES.openEndings, 'Last words that leave a sentence open ("and", "um"): the turn waits pauseMid for more. Applied on save.'),
        yes: phraseList(DEFAULT_PHRASES.yes, 'Yes, to a tool that asks first, said on a device (docs/android.md): "Send it? Say yes or no." Applied on save.'),
        no: phraseList(DEFAULT_PHRASES.no, 'No, to the same. Applied on save.')
    })
    .strict();

/** Hands-free (docs/hands-free.md): what it keeps, when you have finished talking, and how long it listens for follow-ups. */
export const ListenSettingsSchema = z
    .object({
        keep: z.enum(LISTEN_KEEP).default('all').meta({
            description:
                'What is kept as a recording, with its words. all: every phrase anyone says (training data and a record). addressed: only what was said to Jarvis. Silence is never kept. Applied on save.'
        }),
        speechThreshold: num(0.1, 0.95)
            .default(0.5)
            .meta({ description: 'How sure the voice detection must be (0.1 to 0.95) that a moment is speech. Lower hears quieter speech, and more noise. Applied on save.' }),
        pause: duration('700ms').meta({ description: 'The pause that ends a phrase (200ms to 3s). After a finished sentence, it is also the end of your turn. Applied on save.' }),
        pauseMid: duration('1500ms').meta({
            description: 'The pause that ends your turn when the words so far stop mid-sentence ("and", "um", a comma), so a pause to think doesn’t send (at least pause, up to 6s). Applied on save.'
        }),
        // Lower, and someone else's voice gives commands: the owner's own (docs/setup-by-talking.md, What Jarvis never sets).
        speakerThreshold: num(0.2, 0.9).default(0.43).meta({
            ownerOnly: true,
            description:
                'How close a phrase must be to your voice clips (0.2 to 0.9) to be yours, and to Jarvis’s voice to be its own. Higher lets fewer others through and may miss you. v1 measured 0.43. Applied on save.'
        }),
        followUp: duration('30s').meta({
            description: 'How long Jarvis listens for a follow-up without its name, from when it stops talking (5s to 10min). Applied on save.'
        }),
        mode: z.enum(LISTEN_MODES).default('wake').meta({
            description:
                'How a conversation starts and ends. wake: by saying "Jarvis…", until "that’s all" or the follow-up time. button: press the button (the bubble’s ear, or key) to wake Jarvis and again to put it to sleep, the microphone closed while asleep. hold: hold the button while you speak. A device’s choice on the bubble overrides it. Applied on save.'
        }),
        key: z.string().trim().min(1).max(30).regex(/^\S+$/, 'Expected a key name with no spaces, e.g. "F9"').default('F9').meta({
            kind: 'text',
            description:
                'The key that is the button while a Jarvis page has the focus (a KeyboardEvent key or code: "F9", "Pause", "ScrollLock"), or "MouseMiddle" for the middle mouse button (the wheel). Never taken while you type in a text box. Applied on save.'
        }),
        autoSleep: z
            .object({
                enabled: Bool.default(false).meta({
                    description: 'Put Jarvis to sleep after a stretch awake with no speech (button and hold modes), in case it is left awake by mistake. It says "Going to sleep." first.'
                }),
                after: duration('10m').meta({ description: 'How long awake with no speech before Jarvis goes to sleep (1min to 1d).' })
            })
            .strict()
            .prefault({})
            .refine((autoSleep) => autoSleep.after >= 60_000 && autoSleep.after <= 86_400_000, { message: 'after must be from 1min to 1d', path: ['after'] })
            .meta({ description: 'The safety timer: off by default. Applied on save.' }),
        phrases: ListenPhrasesSchema.prefault({}).meta({
            description:
                'The words hands-free acts on: the wake words, dismissals, stop, go on, say that again, the modes. Matched whole, without punctuation, the name or fillers; "(a|b)" is a choice, "[a]" optional. A list set here replaces its default (English). Applied on save.'
        })
    })
    .strict()
    .refine((settings) => settings.pause >= 200 && settings.pause <= 3000, { message: 'pause must be from 200ms to 3s', path: ['pause'] })
    .refine((settings) => settings.pauseMid >= settings.pause && settings.pauseMid <= 6000, { message: 'pauseMid must be from pause to 6s', path: ['pauseMid'] })
    .refine((settings) => settings.followUp >= 5000 && settings.followUp <= 600_000, { message: 'followUp must be from 5s to 10min', path: ['followUp'] });

export type ListenSettings = z.infer<typeof ListenSettingsSchema>;

/** The `ai` section as validated, with every default applied. */
export type AiSettings = z.infer<typeof AiSchema>;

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
                description:
                    "Express's trust proxy: how many proxies sit in front of the server, or true/false. Sets request.ip to the visitor's address, which the sign-in limit and lock and /health go by. Off: the direct peer. Behind one proxy that adds X-Forwarded-For (HAProxy: option forwardfor): 1."
            }),
        dataDir: Text.default('.').meta({
            description:
                'The data folder: the workspace (your files) and everything Jarvis keeps to run (system/). Back it up. Relative paths are from the config file\'s folder, and "." (the default) is that folder.'
        }),
        domain: Domain.default(DEFAULT_DOMAIN).meta({ description: 'Host name of the site. No scheme or path.' }),
        restart: z.enum(['auto', 'relaunch', 'exit']).default('auto').meta({
            description:
                'How "Restart server" (Admin → Maintenance) brings the server back (docs/restart.md). auto: exit under pm2 or LiteSpeed (which start it again), reload under node --watch, else relaunch. relaunch: a detached helper starts it again. exit: only exit; use it under systemd (with Restart=always), which auto cannot tell from a desktop session.'
        }),
        auth: AuthSchema.prefault({}).meta({ description: 'Sign-in: the user, passwords and tokens.' }),
        rateLimit: RateLimitSchema.prefault({}).meta({ description: 'Rate limits on the public routes.' }),
        client: ClientSchema.prefault({}).meta({ description: 'The web client.' }),
        log: LogSchema.prefault({}).meta({ description: 'Logging.' }),
        backup: BackupSchema.prefault({}).meta({ description: 'Backups of the data folder (docs/backup.md).' }),
        safeMode: Bool.default(false).meta({
            description: 'Start with every plugin and MCP server off (tools.mcp and the MCP folder). For when one stops Jarvis from starting; turn it off again once it is fixed (docs/settings.md).'
        })
    })
    .strict();

/**
 * The settings set in the app (docs/settings.md): kept in the database, a record per section, per engine and per plugin,
 * each checked by its schema here. A section missing is its defaults. Any string may refer to an environment variable as
 * `${NAME}`, as in the config file.
 */
export const SettingsSchema = z
    .object({
        ai: AiSchema.prefault({}).meta({ description: 'AI engines and models (docs/engines.md).' }),
        notification: NotificationSettingsSchema.prefault({}).meta({
            description: 'Notifications to you: the screens and the phones, and how they repeat until acknowledged (docs/notifications.md; Telegram is plugins.telegram). Applied on save.'
        }),
        schedule: ScheduleSettingsSchema.prefault({}).meta({
            description: 'Timers, alarms, reminders and tasks: how timers and alarms ring, and Snooze (docs/schedules.md). Applied on save.'
        }),
        script: ScriptSettingsSchema.prefault({}).meta({
            description: 'Scripts and commands: their limits, how long a conversation waits for a run, and the runs and undo kept (docs/scripts.md). Applied on save.'
        }),
        memory: MemorySettingsSchema.prefault({}).meta({ description: 'What Jarvis is told to remember: how much goes in the prompt and how (docs/memory.md). Applied on save.' }),
        listen: ListenSettingsSchema.prefault({}).meta({
            description: 'Hands-free: talking with Jarvis without a tap. What is kept, when your turn ends, and how long it listens for follow-ups (docs/hands-free.md). Applied on save.',
            setup: 'Hands-free needs a listening model (ai.voice.stt, an engine on AI → Engines) and the owner’s voice trained on AI → People: open them with screen__open; Jarvis can’t train the voice. Then choose the mode (wake: say "Jarvis…"; button or hold: the key or the bubble’s ear) and the key. "Make the pause longer" is pause (and pauseMid, which must stay at least pause); "listen for follow-ups longer" is followUp.'
        }),
        tools: ToolsSchema.prefault({}).meta({
            description: 'What Jarvis can do while it replies: MCP servers kept elsewhere than the MCP folder, <dataDir>/system/mcp (docs/tools.md). Applied on save.'
        }),
        plugins: PluginsSchema.prefault({}).meta({
            description: 'The plugins: features you turn on or off, each with its own settings (docs/plugins.md). Applied on save.'
        }),
        vault: VaultSettingsSchema.prefault({}).meta({
            description: 'The Vault: your mail and calendar accounts and their passwords, kept encrypted and added on System → Vault (docs/vault.md). Applied on save.'
        }),
        accounts: AccountsSchema.prefault({}).meta({
            description: 'Sign in with Google for the Vault’s accounts: the OAuth client (docs/accounts.md). Applied on save.'
        }),
        workspace: WorkspaceSettingsSchema.prefault({}).meta({
            description: 'The workspace’s files: what their history keeps, and for how long (docs/ledger-db.md, The workspace’s history). Applied on save.'
        }),
        todo: TodoSettingsSchema.prefault({}).meta({
            description: 'The to-do lists: the stages of the Now board (docs/todos.md, Stages and the Now board). Applied on save.',
            setup: 'A stage is { id, name, icon, limit? }; set todo.stages whole, in the board’s order, keeping each stage’s id as it is (a to-do holds it). A new stage gets an id from its name in lower case ("review"). "Add a Review stage after Doing" puts it second. Removing a stage that holds to-dos leaves them off the board: say so first.'
        })
    })
    .strict();

/** The settings as written: what is stored, an import, the JSON view. */
export type SettingsInput = z.input<typeof SettingsSchema>;
/** The settings as checked, every default applied, durations in milliseconds. */
export type SettingsData = z.output<typeof SettingsSchema>;

/** The settings as the models use them, from checked ones: the defaults that depend on `env` filled in, and read-only. */
export function settingsValues(e: SettingsData, env: 'development' | 'production' | 'test') {
    return Object.freeze({
        ai: Object.freeze({
            stopOnExit: e.ai.stopOnExit ?? env !== 'development',
            defaultModel: e.ai.defaultModel,
            voice: Object.freeze({ ...e.ai.voice }),
            thinkingBudgets: Object.freeze({ ...e.ai.thinkingBudgets }),
            engines: e.ai.engines,
            /** Applies at the next start. */
            gateway: Object.freeze({ ...e.ai.gateway, keys: Object.freeze([...e.ai.gateway.keys]) })
        }),
        /** Scripts and commands (docs/scripts.md): durations in milliseconds. */
        script: Object.freeze({ ...e.script, keepRuns: Object.freeze({ ...e.script.keepRuns }) }),
        /** Timers, alarms, reminders and tasks (docs/schedules.md): durations in milliseconds. */
        schedule: Object.freeze({ ring: Object.freeze({ ...e.schedule.ring }), snooze: e.schedule.snooze }),
        /** Notifications (docs/notifications.md): the channels, and the default repeat (`every` in milliseconds). */
        notification: Object.freeze({
            screen: Object.freeze({ ...e.notification.channels.screen }),
            android: Object.freeze({ ...e.notification.channels.android }),
            repeat: Object.freeze({ ...e.notification.repeat })
        }),
        /** The MCP servers in the settings (docs/tools.md). */
        tools: Object.freeze({ mcp: e.tools.mcp }),
        /** The plugins' sections (docs/plugins.md). */
        plugins: e.plugins as PluginsSettings,
        /** Sign in with Google (docs/accounts.md): the OAuth client, or null. */
        accounts: Object.freeze({ google: e.accounts.google ? Object.freeze({ ...e.accounts.google }) : null }),
        /** The Vault (docs/vault.md): `lockAfter` in milliseconds, or null. */
        vault: Object.freeze({ lockAfter: e.vault.lockAfter ?? null }),
        /** Memory (docs/memory.md). */
        memory: Object.freeze({ ...e.memory }),
        /** Hands-free (docs/hands-free.md): durations in milliseconds. */
        listen: Object.freeze({ ...e.listen }),
        /** The workspace's history (docs/ledger-db.md, The workspace's history): `maxBytes` in bytes. */
        workspace: Object.freeze({
            history: Object.freeze({ types: Object.freeze([...e.workspace.history.types]), maxBytes: parseSize(e.workspace.history.maxBytes), days: e.workspace.history.days }),
            trash: Object.freeze({ days: e.workspace.trash.days, emptyText: e.workspace.trash.emptyText })
        }),
        /** The to-do lists (docs/todos.md): the stages, in the board's order. */
        todo: Object.freeze({ stages: Object.freeze(e.todo.stages.map((stage) => Object.freeze({ ...stage }))) })
    });
}

/** The settings as the models use them. */
export type Settings = ReturnType<typeof settingsValues>;

/** The settings with every default: what applies until the database is read, and in tests. */
export function defaultSettings(env: 'development' | 'production' | 'test' = 'test'): Settings {
    return settingsValues(SettingsSchema.parse({}), env);
}

//////////////// Settings description ////////////////

// Read by the config editor (docs/config-editor.md), which draws its form from it, and by `writeConfigExample`, which
// writes config.example.jsonc. Ported from JustWash v4.

/** What a setting holds, for the config editor's controls and the example file. */
export type SettingKind = 'bool' | 'int' | 'number' | 'text' | 'email' | 'duration' | 'size' | 'time' | 'enum' | 'strings' | 'json' | 'section' | 'list';

/** One setting of the config file, from the schema's metadata (see `describeSettings`). */
export interface Setting {
    key: string;
    /** The path from the top, e.g. ['auth', 'token', 'issuer']. A list's item fields are relative to the item. */
    path: string[];
    kind: SettingKind;
    description?: string;
    /** The default, as written in the file. Absent: none. */
    default?: unknown;
    /** An example value, for a setting with no default. */
    example?: unknown;
    /** For `enum`: the accepted values. */
    options?: string[];
    min?: number;
    max?: number;
    /** Required (in a list item). */
    required?: boolean;
    /** For `section`: its settings. For `list`: the fields of one item. */
    fields?: Setting[];
    /** Only the owner sets it, on a screen: Jarvis's settings tools never write it (docs/setup-by-talking.md). */
    ownerOnly?: boolean;
    /** How the part is set up, for the model (`meta({ setup })`, docs/setup-by-talking.md, Setup notes). */
    setup?: string;
}

/** The zod internals the walk reads. */
interface ZodNode {
    _zod: { def: { type: string; innerType?: ZodNode; shape?: Record<string, ZodNode>; element?: ZodNode; entries?: Record<string, string>; format?: string; defaultValue?: unknown } };
}

/** One setting, from its schema: the wrappers (default, prefault, optional) unwrapped, their metadata merged, the kind read. */
function describeSetting(schema: ZodNode, key: string, path: string[]): Setting {
    // Each wrapper may carry metadata; the outer one wins.
    const meta: Record<string, unknown> = {};
    let node = schema;
    let fallback: unknown;
    let required = true;
    for (;;) {
        for (const [name, value] of Object.entries(z.globalRegistry.get(node as never) ?? {})) if (!(name in meta)) meta[name] = value;
        const def = node._zod.def;
        if (def.type === 'default' || def.type === 'prefault') {
            fallback ??= def.defaultValue;
            required = false;
        } else if (def.type !== 'optional') break;
        if (def.type === 'optional') required = false;
        node = def.innerType!;
    }

    const def = node._zod.def;
    const setting: Setting = { key, path, kind: 'json' };
    if (def.type === 'object') {
        setting.kind = 'section';
        setting.fields = Object.entries(def.shape!).map(([name, child]) => describeSetting(child, name, [...path, name]));
    } else if (def.type === 'array' && def.element!._zod.def.type === 'object') {
        setting.kind = 'list';
        setting.fields = Object.entries(def.element!._zod.def.shape!).map(([name, child]) => describeSetting(child, name, [name]));
    } else if (def.type === 'array') setting.kind = 'strings';
    else if (def.type === 'enum') {
        setting.kind = 'enum';
        setting.options = Object.values(def.entries!);
    } else if (def.type === 'boolean') setting.kind = 'bool';
    else if (def.type === 'number') setting.kind = 'int';
    else if (def.type === 'string') setting.kind = def.format === 'email' ? 'email' : 'text';
    if (typeof meta.kind === 'string') setting.kind = meta.kind as SettingKind;

    if (typeof meta.description === 'string') setting.description = meta.description;
    if (meta.ownerOnly === true) setting.ownerOnly = true;
    if (typeof meta.setup === 'string') setting.setup = meta.setup;
    const value = 'default' in meta ? meta.default : fallback;
    if (value !== undefined && setting.kind !== 'section') setting.default = value;
    if (meta.example !== undefined) setting.example = meta.example;
    for (const name of ['min', 'max'] as const) if (typeof meta[name] === 'number') setting[name] = meta[name];
    if (required && setting.kind !== 'section') setting.required = true;
    return setting;
}

/** Every setting of the config file (or of `schema`: the settings in the app), as a tree of sections, from the schema's metadata. */
export function describeSettings(schema: z.ZodType = ConfigFileSchema): Setting[] {
    return describeSetting(schema as unknown as ZodNode, '', []).fields!;
}

/** Whether a string refers to an environment variable, `${NAME}` (`$$` is a literal `$`). */
export function hasReference(value: string): boolean {
    return /\$\{[A-Za-z_][A-Za-z0-9_]*\}/.test(value.replace(/\$\$/g, ''));
}

/** What the backups leave out of the scripts' folder: the runs' output and the undo snapshots (docs/scripts.md, Undo and history). */
const SCRIPT_BACKUP_EXCLUDE = [`${DATA_PATHS.scripts}/runs`, `${DATA_PATHS.scripts}/undo`];

/** The minimum length of the key encryption secret. */
const MIN_SECRET_LENGTH = 32;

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

    const { value: settings, missing } = resolveReferences(parsed, env);
    if (missing.length > 0) {
        throw new Error(`Config file ${resolved} refers to variables that are not set (in the environment or .env):\n  ${missing.join('\n  ')}`);
    }
    return settings as Record<string, unknown>;
}

/**
 * Replaces each `${NAME}` in the strings of `value` with the environment variable's value (`$$` is a literal `$`). The
 * ones not set are left as written, and listed by where they are (`ai.gateway.keys[0]: NAME`).
 */
export function resolveReferences(value: unknown, env: NodeJS.ProcessEnv = process.env): { value: unknown; missing: string[] } {
    const missing: string[] = [];
    const resolveString = (text: string, where: string): string => {
        return text.replace(/\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match: string, name: string | undefined) => {
            if (name === undefined) return '$';
            const found = env[name];
            if (found !== undefined) return found;
            missing.push(`${where}: ${name}`);
            return match;
        });
    };
    const resolveValue = (item: unknown, where: string): unknown => {
        if (typeof item === 'string') return resolveString(item, where);
        if (Array.isArray(item)) return item.map((inner, index) => resolveValue(inner, `${where}[${index}]`));
        if (isPlainObject(item)) return Object.fromEntries(Object.entries(item).map(([key, inner]) => [key, resolveValue(inner, where === '' ? key : `${where}.${key}`)]));
        return item;
    };
    return { value: resolveValue(value, ''), missing };
}

/**
 * Reads a config file and builds the configuration. Relative paths in it (`dataDir`, `log.file`) are resolved from
 * the file's folder, and `dataDir` defaults to that folder.
 */
export function loadConfigFile(file: string, env: NodeJS.ProcessEnv = process.env): Config {
    return buildConfig(readConfigFile(file, env), { baseDir: path.dirname(path.resolve(file)), file });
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
    return checkAgainst(ConfigFileSchema, settings) as SettingsCheck;
}

/** `checkSettings` with another schema: the settings in the app (docs/settings.md). */
export function checkAgainst(schema: z.ZodType, settings: Record<string, unknown>): { data?: unknown; unknown: PropertyKey[][]; issues: z.core.$ZodIssue[] } {
    const unknown: PropertyKey[][] = [];
    const strict = schema.safeParse(settings);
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
    const retry = schema.safeParse(cleaned);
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
 * @param options.file The config file the settings were read from, for the config editor; none when built in code.
 */
export function buildConfig(settings: Record<string, unknown>, options: { baseDir?: string; file?: string } = {}) {
    const e = parseSettings(settings);
    const baseDir = path.resolve(options.baseDir ?? process.cwd());
    /** A path from the config file, absolute. A relative one is from `baseDir`. */
    const fromBase = (value: string) => path.resolve(baseDir, value);

    const dataDir = fromBase(e.dataDir);
    const backupDir = e.backup.dir ? fromBase(e.backup.dir) : path.join(dataDir, DATA_PATHS.backups);
    const keyEncryptionFile = path.join(dataDir, DATA_PATHS.keyEncryptionFile);
    const { secret, created } = ensureKeyEncryptionSecret(keyEncryptionFile);
    if (created) console.warn(`Generated a key encryption secret in ${keyEncryptionFile}. Back it up: without it, the signing keys in the database can't be read.`);

    return Object.freeze({
        /** The config file the settings came from (absolute); null when built in code (tests). */
        file: options.file ? path.resolve(options.file) : null,
        env: e.env,
        port: e.port,
        tls: e.tls,
        trustProxy: e.trustProxy,
        tlsPath: path.join(dataDir, DATA_PATHS.tls),
        domain: e.domain,
        dataDir,
        /** The database file. */
        dbFile: path.join(dataDir, DATA_PATHS.db),
        /** The voice library: a folder per voice (docs/voices.md). */
        voiceDir: path.join(dataDir, DATA_PATHS.voices),
        /** The files given in conversations: a folder per file (docs/attachments.md). */
        attachmentDir: path.join(dataDir, DATA_PATHS.attachments),
        /** The recordings of what was dictated: a WAV each (docs/dictation.md). */
        dictationDir: path.join(dataDir, DATA_PATHS.dictations),
        peopleDir: path.join(dataDir, DATA_PATHS.people),
        modelsDir: path.join(dataDir, DATA_PATHS.models),
        /** The workspace: the user's files, kept with the Workspace tools and shown on Assistant → Workspace (docs/workspace.md). */
        workspaceDir: path.join(dataDir, DATA_PATHS.workspace),
        /** The trash: deleted files the workspace's history doesn't keep, a folder each (docs/workspace.md, Trash). */
        trashDir: path.join(dataDir, DATA_PATHS.trash),
        /** The MCP folder (docs/tools.md, The MCP folder). */
        mcpDir: path.join(dataDir, DATA_PATHS.mcp),
        /** The plugins' folders: each plugin's own is `<pluginsDir>/<id>/` (docs/plugins.md). */
        pluginsDir: path.join(dataDir, DATA_PATHS.plugins),
        /** The Android app the phones download, and its version (docs/devices.md, The APK): `jarvis.apk` and `jarvis.json`. */
        androidDir: path.join(dataDir, DATA_PATHS.android),
        /** Keeps a second server off the data folder (`InstanceLock`). */
        lockFile: path.join(dataDir, DATA_PATHS.lock),
        /** What a relaunched server printed (docs/restart.md). */
        restartLog: path.join(dataDir, DATA_PATHS.restartLog),
        auth: Object.freeze({
            keyEncryptionFile,
            keyEncryptionSecret: secret,
            /** Signs the session ids in the cookie. Derived, so the secret itself is never reused. */
            sessionIdSigningSecret: deriveSecret(secret, 'session-id'),
            adminPasswordFile: path.join(dataDir, DATA_PATHS.adminPasswordFile),
            user: Object.freeze({ email: e.auth.user.email, firstName: e.auth.user.firstName, lastName: e.auth.user.lastName }),
            password: Object.freeze({ ...e.auth.password }),
            token: Object.freeze({ ...e.auth.token, issuer: e.auth.token.issuer ?? `https://${e.domain}` })
        }),
        // Windows are in milliseconds.
        rateLimit: Object.freeze(
            Object.fromEntries(Object.entries(e.rateLimit).map(([name, entry]) => [name, Object.freeze({ ...entry })])) as {
                readonly [K in keyof typeof e.rateLimit]: Readonly<(typeof e.rateLimit)[K]>;
            }
        ),
        // Unset: the server looks beside its code (see Server).
        client: Object.freeze({ dir: e.client.dir == null ? undefined : fromBase(e.client.dir) }),
        // Logger options, passed directly to createLogger(). The file is written only when `output` includes it.
        log: Object.freeze({
            level: e.log.level,
            console: e.log.output.includes('console'),
            file: e.log.output.includes('file') ? (e.log.file ? fromBase(e.log.file) : path.join(dataDir, DATA_PATHS.logs, 'logs.log')) : undefined,
            fileSize: e.log.fileSize,
            frequency: e.log.frequency,
            fileLimit: e.log.fileLimit,
            bufferSize: e.log.bufferSize
        } satisfies LoggerOptions),
        // Paths absolute; the interval in milliseconds. The excluded paths are from the data folder, with what the plugins
        // leave out (the browser's profile and Chromium: docs/browser.md, Backups).
        backup: Object.freeze({
            enabled: e.backup.enabled,
            interval: e.backup.interval,
            time: e.backup.time,
            dir: backupDir,
            configDir: e.backup.configDir ? fromBase(e.backup.configDir) : path.join(backupDir, 'config'),
            keep: Object.freeze({ ...e.backup.keep }),
            exclude: Object.freeze([...e.backup.exclude, ...pluginsBackupExclude(), ...SCRIPT_BACKUP_EXCLUDE].map((item) => path.resolve(dataDir, item)))
        }),
        restart: e.restart,
        /** Every plugin and MCP server off (docs/settings.md). */
        safeMode: e.safeMode,
        /** The scripts' folder (docs/scripts.md). */
        scriptDir: path.join(dataDir, DATA_PATHS.scripts),
        /** The engines' files: their logs, and what Jarvis writes for them (docs/engines.md). */
        ai: Object.freeze({
            logDir: path.join(dataDir, DATA_PATHS.engineLogs),
            presetDir: path.join(dataDir, DATA_PATHS.engineFiles)
        })
    });
}

/** The validated, read-only configuration. */
export type Config = ReturnType<typeof buildConfig>;

/**
 * Jarvis's address as a phone reaches it (docs/devices.md, The address): `domain`, with the port unless a proxy is in front
 * (`trustProxy` set: the proxy answers on 443) or the port is the scheme's own; `https` with TLS or a proxy, else `http`.
 * `host` is what the pairing link carries (`jarvis.example.com`, `192.168.1.5:6080`), `origin` the base of an address.
 */
export function publicAddress(config: Pick<Config, 'domain' | 'port' | 'tls' | 'trustProxy'>): { host: string; origin: string } {
    const proxied = config.trustProxy !== false && config.trustProxy !== 0;
    const secure = config.tls || proxied;
    const port = proxied || config.port === (secure ? 443 : 80) ? '' : `:${config.port}`;
    const host = `${config.domain}${port}`;
    return { host, origin: `${secure ? 'https' : 'http'}://${host}` };
}

/** Whether `value` is a host name: no scheme, path, space, or placeholder. */
function isDomain(value: string): boolean {
    return value.length > 0 && !/[\s/<>]/.test(value) && !value.includes('://');
}

/** Whether `value` is a valid duration (see parseDuration) above zero. */
function isPositiveDuration(value: string): boolean {
    try {
        return parseDuration(value) > 0;
    } catch {
        return false;
    }
}

/** Derives a separate secret (32 bytes, base64) for one purpose from the key encryption secret, so the secret itself is never reused. */
function deriveSecret(secret: string, purpose: string): string {
    return Buffer.from(crypto.hkdfSync('sha256', secret, '', purpose, 32)).toString('base64');
}

/**
 * Reads the key encryption secret from `file`, or generates one and creates the file (mode 600, folder 700) if it doesn't
 * exist. Throws if the file holds a secret shorter than 32 characters.
 */
export function ensureKeyEncryptionSecret(file: string): { secret: string; created: boolean } {
    if (fs.existsSync(file)) {
        const secret = fs.readFileSync(file, 'utf8').trim();
        if (secret.length < MIN_SECRET_LENGTH) throw new Error(`Invalid key encryption secret in ${file}: expected at least ${MIN_SECRET_LENGTH} characters.`);
        return { secret, created: false };
    }

    const secret = crypto.randomBytes(32).toString('base64');
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    // 'wx' fails instead of overwriting if another process created the file first.
    fs.writeFileSync(file, `${secret}\n`, { mode: 0o600, flag: 'wx' });
    return { secret, created: true };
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
