import z from 'zod';

import { IdSchema, IsoDate } from './common.ts';

// Scripts and commands (docs/scripts.md): saved TypeScript or JavaScript files in the workspace's `scripts/`, and
// shell lines run once, both in one sandbox that sees `workspace/sandbox/` and nothing else of yours. What is kept in
// the database: the runs' records, the rules you gave with Always, the allowed folders, and per script when you last allowed
// it. The scripts themselves are files.

/** A script's name: a slug, its file `scripts/<name>.ts` or `.js`. */
export const SCRIPT_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const ScriptNameSchema = z.string().trim().regex(SCRIPT_NAME, 'api.script.badName');
/** The largest script, and a one-off's code, in bytes. */
export const SCRIPT_MAX_BYTES = 100 * 1024;
/** A command's line, at most. */
export const COMMAND_MAX = 4000;
/** A run's arguments: at most this many, each this long. */
export const SCRIPT_ARGS_MAX = 20;
export const SCRIPT_ARG_MAX = 1000;
/** What a run's record keeps of its output and errors, in characters (the whole output is its log file). */
export const SCRIPT_OUTPUT_KEEP = 8000;
export const SCRIPT_ERRORS_KEEP = 4000;
/** A script's memory, at most (MB). */
export const SCRIPT_MEMORY_MAX = 4096;
/** Waiting their turn, at most. */
export const SCRIPT_QUEUE_MAX = 20;
/** The versions kept of a script. */
export const SCRIPT_VERSIONS_KEEP = 20;
/** The most allowed folders' files snapshotted for undo. */
export const SCRIPT_SNAPSHOT_MAX = 20_000;

/** What a script needs, as its header says (docs/scripts.md, The header). */
export const ScriptNeedsSchema = z.object({
    programs: z.array(z.string().max(64)).max(20),
    network: z.boolean(),
    timeoutMs: z.int().positive(),
    memoryMb: z.int().positive()
});
export type ScriptNeeds = z.infer<typeof ScriptNeedsSchema>;

/** Who started a run, or gave a rule. */
export const ScriptBySchema = z.object({ kind: z.enum(['conversation', 'screen', 'schedule']), id: IdSchema.optional() });
export type ScriptBy = z.infer<typeof ScriptBySchema>;

/** What a run changed in the allowed folders, by path in the workspace. */
export const ScriptChangesSchema = z.object({
    created: z.array(z.string()),
    changed: z.array(z.string()),
    deleted: z.array(z.string()),
    inPlace: z.array(z.string())
});
export type ScriptChanges = z.infer<typeof ScriptChangesSchema>;

export const ScriptRunStatusSchema = z.enum(['queued', 'running', 'done', 'failed', 'timeout', 'output', 'stopped', 'refused']);
export type ScriptRunStatus = z.infer<typeof ScriptRunStatusSchema>;

/** A run's record (docs/scripts.md, The run's record). The whole output is a file beside it, `<dataDir>/system/scripts/runs/<id>.log`. */
export const ScriptRunSchema = z.object({
    _id: IdSchema,
    kind: z.enum(['script', 'oneoff', 'command']),
    /** The script's name; '' for a one-off or a command. */
    script: z.string().max(64),
    /** A one-off's code, or a command's line; null for a script. */
    code: z.string().max(SCRIPT_MAX_BYTES).nullable(),
    /** sha256 of what ran: which version of a script this was. */
    codeHash: z.string().max(64),
    args: z.array(z.string().max(SCRIPT_ARG_MAX)).max(SCRIPT_ARGS_MAX),
    by: ScriptBySchema,
    needs: z.object({ programs: z.array(z.string().max(64)), network: z.boolean(), destructive: z.boolean(), classified: z.boolean() }),
    /** How it was allowed: needing nothing, by the rules, your Allow once or Always, or Run on the screen. */
    approval: z.object({ how: z.enum(['none', 'rules', 'once', 'always', 'screen']), rules: z.array(IdSchema) }),
    /** The reply had read from outside when it ran. */
    readOutside: z.boolean(),
    status: ScriptRunStatusSchema,
    exitCode: z.int().nullable(),
    queuedAt: IsoDate,
    startedAt: IsoDate.nullable(),
    endedAt: IsoDate.nullable(),
    durationMs: z.int().nonnegative().nullable(),
    /** The start of stdout (filtered). */
    output: z.string().max(SCRIPT_OUTPUT_KEEP + 200),
    /** The end of stderr, without Node's internal frames (filtered). */
    errors: z.string().max(SCRIPT_ERRORS_KEEP + 200),
    changes: ScriptChangesSchema,
    /** Whether its before-images are kept for Undo; when it was undone; how its snapshot went (files linked, how long it took). */
    undo: z.object({ kept: z.boolean(), undoneAt: IsoDate.nullable(), note: z.string().max(500), files: z.int().nonnegative(), ms: z.int().nonnegative().nullable() }),
    /** Why it was refused or stopped, in words. */
    note: z.string().max(1000),
    notificationId: IdSchema.nullable()
});
export type ScriptRun = z.infer<typeof ScriptRunSchema>;

/** A rule you gave with Always (docs/scripts.md, The rules): out of the workspace, where no script can reach it. */
export const ScriptRuleSchema = z.object({
    _id: IdSchema,
    /** A program by name, for commands and scripts' @programs; or a saved script, for its network. */
    kind: z.enum(['program', 'script']),
    name: z.string().max(64),
    /** A program: may run with the network when a command asks for it. A script: may use the network. */
    network: z.boolean(),
    at: IsoDate,
    /** Where you said Always. */
    by: z.object({ kind: z.enum(['conversation', 'screen']), id: IdSchema.optional() }),
    lastUsedAt: IsoDate.nullable(),
    uses: z.int().nonnegative()
});
export type ScriptRule = z.infer<typeof ScriptRuleSchema>;

/** An allowed folder: in this version `sandbox`, in the workspace, read-write; only you add to the list (Later). */
export const ScriptFolderSchema = z.object({
    _id: IdSchema,
    /** Its path in the workspace. */
    path: z.string().max(200),
    access: z.enum(['read', 'write']),
    at: IsoDate
});
export type ScriptFolder = z.infer<typeof ScriptFolderSchema>;

/** What is kept about a script besides its file: when you last allowed it, and the code it had then ("changed since you allowed it"). */
export const ScriptRecordSchema = z.object({
    name: z.string().max(64),
    allowedHash: z.string().max(64).nullable(),
    allowedAt: IsoDate.nullable()
});
export type ScriptRecord = z.infer<typeof ScriptRecordSchema>;

/** `POST /assistant/script/:name/run`: your run from the screen. */
export const ScriptRunBodySchema = z.object({
    args: z.array(z.string().max(SCRIPT_ARG_MAX)).max(SCRIPT_ARGS_MAX).default([]),
    /** Save what it needs as rules (Always), so the next run, and a schedule's, needn't ask. */
    always: z.boolean().default(true)
});
export type ScriptRunBody = z.infer<typeof ScriptRunBodySchema>;

/** `POST /assistant/script/:name/restore`. */
export const ScriptRestoreSchema = z.object({ version: z.string().regex(/^\d{1,16}$/, 'api.script.versionNotFound') });

/** `GET /assistant/script/run`. */
export const ScriptRunQuerySchema = z.object({
    script: z.string().max(64).optional(),
    kind: z.enum(['script', 'oneoff', 'command']).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100)
});
export type ScriptRunQuery = z.infer<typeof ScriptRunQuerySchema>;

/** A run as the screen and the tools see it. */
export type ScriptRunView = ScriptRun;

/** A rule as the screen sees it. */
export type ScriptRuleView = ScriptRule;

/** An allowed folder as the screen sees it. */
export interface ScriptFolderView extends ScriptFolder {
    /** The space held by the undo snapshots: files a run deleted or replaced, still linked. */
    undoBytes: number;
}

/** A script schedule, as a script lists it. */
export interface ScriptScheduleView {
    id: number;
    title: string;
    next: Date | null;
    repeat: string;
    notifyOn: string;
    enabled: boolean;
}

/** A script as the screen and the tools see it (docs/scripts.md, Routes). */
export interface ScriptView {
    name: string;
    /** `scripts/extract-audio.ts`. */
    path: string;
    language: 'ts' | 'js';
    description: string;
    args: { name: string; description: string; optional: boolean }[];
    /** As the header says now. */
    needs: ScriptNeeds;
    /** What has no rule yet. */
    missing: { programs: string[]; network: boolean };
    changedSinceAllowed: boolean;
    problems: string[];
    running: ScriptRunView | null;
    last: ScriptRunView | null;
    schedules: ScriptScheduleView[];
    bytes: number;
    updatedAt: Date;
}

/** `GET /assistant/script`. */
export interface ScriptListView {
    scripts: ScriptView[];
    folders: ScriptFolderView[];
    sandbox: { ok: boolean; error: string | null };
}

/** `GET /assistant/script/:name`. */
export interface ScriptDetailView {
    script: ScriptView;
    code: string;
    versions: { id: string; at: Date; bytes: number }[];
}

/** `POST /assistant/script/run/:id/undo`. */
export interface ScriptUndoView {
    restored: string[];
    deleted: string[];
    skipped: string[];
}
