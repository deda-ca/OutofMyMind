import z from 'zod';
import { ActionSchema, type A2uiAction, type SurfaceMessage } from '@jarvis/a2ui';
import { parseDuration } from '../utility/duration.ts';
import { IsoDate } from './common.ts';
import type { ProviderAction, ProviderSource, ProviderStatus, ToolNotice } from '@jarvis/plugin';
import { SCREEN_PROVIDER_ID } from '@jarvis/shared';

import { PLUGIN_IDS } from '../plugins/registry.ts';

// Tools and tool calling (docs/tools.md): what Jarvis can do while it replies. Built-in tools are classes in
// `src/tools/`; plugins bring theirs (docs/plugins.md); MCP servers come from the MCP folder or the config file (`tools.mcp`). What you changed about
// each tool (on or off, an MCP tool's effect) and the effects' switches are kept in the database.

/** A provider's id: a slug. It starts its tools' names (`workspace__write`), so no `_` and no `/`. */
export const ProviderIdSchema = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,29})$/, 'Expected a slug: lower-case letters, digits and -, up to 30, e.g. "stocks"');

/** `POST /assistant/tool/provider/:id/action/:action`. */
export const ProviderActionParamsSchema = z.object({ id: ProviderIdSchema, action: z.string().regex(/^[a-z][a-z-]{0,29}$/) });

/** `/assistant/tool/provider/:id/secret/:name`: a plugin's own secret (docs/vault.md, A plugin's secrets). */
export const ProviderSecretParamsSchema = z.object({ id: ProviderIdSchema, name: z.string().regex(/^[a-z][a-z0-9-]{0,29}$/) });

/** `PUT /assistant/tool/provider/:id/secret/:name`: the secret, typed once. */
export const ProviderSecretSetSchema = z.object({ value: z.string().trim().min(1).max(1000) }).strict();

/** The built-in providers' ids (`src/tools/`): an MCP server can't take one. */
export const BUILTIN_PROVIDER_IDS: readonly string[] = [
    'workspace',
    'calculator',
    'clock',
    'notify',
    'schedule',
    'todo',
    'skills',
    'memory',
    'people',
    'transcript',
    SCREEN_PROVIDER_ID,
    'scripts',
    'change',
    'form',
    'settings',
    'vault',
    'records'
];
/** The Memory tools' provider (docs/memory.md): every agent has them, whatever tools it lists. */
export const MEMORY_PROVIDER_ID = 'memory';
/** The People tools (docs/hands-free.md): every agent has them too, as it has the Memory tools. */
export const PEOPLE_PROVIDER_ID = 'people';
/** The Transcript tools (docs/scribe.md): every agent's too, read-only. */
export const TRANSCRIPT_PROVIDER_ID = 'transcript';
/** The Screen tool (docs/bubble.md, Step 3): every agent's, offered only when the message was sent from a screen (the bubble). */
export { SCREEN_PROVIDER_ID };
/** The History tools (docs/undo.md): every agent's, as the Memory tools are, so "undo that" works whatever the agent. */
export const CHANGE_PROVIDER_ID = 'change';
/** The Records tools (docs/records.md): every agent's, as the Memory and History tools are. */
export const RECORDS_PROVIDER_ID = 'records';
/** The Form tool (docs/a2ui.md, Forms in a conversation): every agent's, as the History tools are. */
export const FORM_PROVIDER_ID = 'form';
/** The Settings tools (docs/setup-by-talking.md): only for agents that list them, and never given to a new agent by themselves. */
export const SETTINGS_PROVIDER_ID = 'settings';
/** The Vault tools (docs/setup-by-talking.md): as the Settings tools. */
export const VAULT_PROVIDER_ID = 'vault';
/** The provider of `skill__load` (docs/skills.md): not a real provider, and no MCP server can take it. */
export const SKILL_PROVIDER_ID = 'skill';
/** Ids an MCP server can't take: the built-in providers', the plugins' (docs/plugins.md), and `skill`. */
export const RESERVED_PROVIDER_IDS: readonly string[] = [...BUILTIN_PROVIDER_IDS, ...PLUGIN_IDS, SKILL_PROVIDER_ID];

/** The longest summary of what a call will do, in characters. */
export const APPROVAL_SUMMARY_MAX = 300;
/** How long a call waits for the owner's answer: then it is not done. */
export const APPROVAL_WAIT_MS = 5 * 60_000;
/** How long `form__ask` and a call that asks with a form wait (docs/a2ui.md): then the form stays, answerable as a message. */
export const FORM_WAIT_MS = 10 * 60_000;
/** The longest form title, in characters. */
export const FORM_TITLE_MAX = 120;
/** The most bytes of a form's surface, as JSON (the `form` profile's data and components fit well under it). */
export const FORM_SURFACE_BYTES_MAX = 300_000;
/** The longest secret typed in a form's `SecretField`, in characters. */
export const FORM_SECRET_MAX = 4000;
/** How many secrets typed in forms the filter keeps replacing, the latest (docs/a2ui.md, Secrets). */
export const FORM_SECRETS_KEPT = 50;

/** How a tool is named for the model: `<provider>__<tool>`. */
export const TOOL_NAME_SEPARATOR = '__';

/** A tool's full name, as agents and skills list it: `workspace__write`. Within OpenAI's `^[a-zA-Z0-9_-]{1,64}$`. */
export const ToolNameSchema = z
    .string()
    .max(64)
    .regex(/^[a-z0-9][a-z0-9-]{0,29}__[A-Za-z0-9_-]+$/, 'Expected a tool name: <provider>__<tool>, e.g. "workspace__write"');

/** What a tool does to data (docs/tools.md, Effects). Whether it leaves the machine is `external`, apart. */
export const ToolEffectSchema = z.enum(['read', 'write', 'destructive']);

export type ToolEffect = z.infer<typeof ToolEffectSchema>;

/** The effects, in order. */
export const TOOL_EFFECTS: readonly ToolEffect[] = ToolEffectSchema.options;

/** How many rounds a reply may take: requests to the model, the last one without tools. */
export const TOOL_ROUNDS_MAX = 8;
/** The longest tool result the model is given, in characters: past it, cut with a note. */
export const TOOL_RESULT_MAX = 8000;
/** The longest arguments kept for a call, in characters. */
export const TOOL_ARGS_MAX = 64_000;
/** The most calls one reply keeps. */
export const TOOL_CALLS_MAX = 100;
/** The most tools an agent or a skill lists. */
export const TOOL_LIST_MAX = 200;

/** A duration as text (`'60s'`), in milliseconds. */
const Duration = z
    .string()
    .trim()
    .refine((value) => {
        try {
            return parseDuration(value) > 0;
        } catch {
            return false;
        }
    }, 'Expected a duration above zero, e.g. "30s" or "2min"')
    .transform((value) => parseDuration(value));

/** How an MCP server is run and shown: a `tools.mcp` entry without its id, or an MCP folder's `mcp.json`. */
const mcpFields = {
    name: z.string().trim().min(1).max(60).meta({ kind: 'text', description: 'The name shown for it.', example: 'Stocks' }),
    icon: z.string().trim().max(16).default('').meta({ kind: 'text', description: 'An emoji shown with its name.', example: '🌦️' }),
    description: z.string().trim().max(300).default('').meta({ kind: 'text', description: 'What it does, for the Tools screen. Default: the name the server gives itself.' }),
    command: z
        .string()
        .trim()
        .min(1)
        .max(1000)
        .meta({ kind: 'text', description: 'The program that runs the MCP server (a path, or a name on PATH). It speaks MCP on its stdin and stdout.', example: 'node' }),
    args: z
        .array(z.string().max(4000))
        .max(100)
        .default([])
        .meta({ kind: 'json', description: 'Its arguments as a JSON list, passed exactly as written (no shell). ${NAME} is replaced from .env.', example: ['/opt/mcp/stocks/server.ts'] }),
    cwd: z.string().trim().min(1).max(1000).optional().meta({ kind: 'text', description: "The folder it runs in. Default: the command's folder when it is a path.", example: '/opt/mcp/stocks' }),
    env: z
        .record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'Expected an environment variable name'), z.string().max(10_000))
        .default({})
        .meta({
            kind: 'json',
            description: 'Its environment, as a JSON object: added to a small base (PATH, HOME, LANG), not all of Jarvis’s, so it only gets the secrets given here.',
            example: { STOCKS_API_KEY: '${STOCKS_API_KEY}' }
        }),
    timeout: Duration.default(parseDuration('60s')).meta({ kind: 'duration', default: '60s', description: 'How long one call may take before it fails.' })
};

/** One MCP server in `tools.mcp`: run over stdio, its tools a provider's. */
export const McpEntrySchema = z
    .object({
        id: ProviderIdSchema.meta({
            kind: 'text',
            description: 'A slug that names it: its tools are offered as <id>__<tool>. Not a built-in provider’s (files, calculator, clock) nor "skill".',
            example: 'stocks'
        }),
        ...mcpFields
    })
    .strict();

export type McpEntry = z.infer<typeof McpEntrySchema>;

/**
 * An MCP server's folder's `mcp.json` (docs/tools.md, The MCP folder): as a `tools.mcp` entry, without the id (the
 * folder's name), and all of it optional: the name defaults to the folder's, the command to running its server file.
 */
export const McpFileSchema = z.object({ ...mcpFields, name: mcpFields.name.optional(), command: mcpFields.command.optional() }).strict();

export type McpFile = z.infer<typeof McpFileSchema>;

/** The `tools` section of the config file: MCP servers kept elsewhere than the MCP folder. Applied when the file is saved (and on Reload). */
export const ToolsSchema = z
    .object({
        mcp: z.array(McpEntrySchema).max(50).default([]).meta({ description: 'MCP servers (stdio) whose tools Jarvis may use, besides the MCP folder. v1’s plugins (MCP servers) work as they are.' })
    })
    .strict()
    .superRefine((tools, context) => {
        const seen = new Set<string>();
        tools.mcp.forEach((entry, index) => {
            if (RESERVED_PROVIDER_IDS.includes(entry.id)) context.addIssue({ code: 'custom', path: ['mcp', index, 'id'], message: `"${entry.id}" is a built-in provider` });
            else if (seen.has(entry.id)) context.addIssue({ code: 'custom', path: ['mcp', index, 'id'], message: `Another MCP server is "${entry.id}" already` });
            seen.add(entry.id);
        });
    });

export type ToolsSettings = z.infer<typeof ToolsSchema>;

/** Where a provider comes from, whether it is ready, and what it reports: from @jarvis/plugin (docs/plugins.md). */
export type { ProviderAction, ProviderSource, ProviderStatus, ToolNotice } from '@jarvis/plugin';

/**
 * What was changed about a tool, as the database keeps it. A tool with no record has its defaults: on when built in, off when
 * an MCP server; its effect as it declares it.
 */
export const ToolStateSchema = z.object({
    name: ToolNameSchema,
    enabled: z.boolean().optional(),
    /** An MCP tool's effect, changed from its hint. */
    effect: ToolEffectSchema.optional(),
    external: z.boolean().optional(),
    /** Whether its calls ask the owner first (docs/tools.md, Asking before acting): every call, or none. Absent: as the tool says. */
    ask: z.enum(['always', 'never']).optional()
});

export type ToolState = z.infer<typeof ToolStateSchema>;

/** A tool's asking, as the owner set it: every call, none, or (absent) as the tool says. */
export const TOOL_ASK = ['always', 'never'] as const;
export type ToolAsk = (typeof TOOL_ASK)[number];

/** The effects' switches (docs/tools.md, Effects): off, no tool with that effect is offered. */
export const ToolEffectsSchema = z.object({ read: z.boolean(), write: z.boolean(), destructive: z.boolean(), external: z.boolean() });

export type ToolEffects = z.infer<typeof ToolEffectsSchema>;

export const DEFAULT_TOOL_EFFECTS: ToolEffects = { read: true, write: true, destructive: true, external: true };

/** What a tool does: its effect, and whether it leaves the machine. */
export interface ToolNature {
    effect: ToolEffect;
    external: boolean;
}

/** One tool, as the Tools screen shows it. */
export interface ToolView extends ToolNature {
    /** Its full name: `workspace__write`. */
    name: string;
    /** Its name within its provider: `write`. */
    tool: string;
    description: string;
    /** What the tool itself says, before a change of yours. */
    declared: ToolNature;
    enabled: boolean;
    /** Whether its calls ask first, as you set it; null: as the tool says (docs/tools.md, Asking before acting). */
    ask: ToolAsk | null;
    /** Whether the tool asks, for some calls at least, when you haven't said. */
    asksByDefault: boolean;
    /** Every call asks, and Never can't be chosen (an email sent: docs/tools.md, Asking before acting). */
    alwaysAsks: boolean;
    /** Never can't be chosen: every call asks, or whether it asks is the tool's own rule (scripts and commands: docs/scripts.md). */
    neverRefused: boolean;
}

/** One provider, as the Tools screen sees it. */
export interface ToolProviderView {
    id: string;
    name: string;
    icon: string;
    description: string;
    source: ProviderSource;
    /** An MCP server's: its folder (`mcp/stocks`), or `settings` (`tools.mcp`). */
    from: string | null;
    /** `off`: a plugin turned off (it has no tools then). */
    status: ProviderStatus | 'off';
    /** Why it failed (an MCP server that exited or didn't start, a plugin that didn't start), in its own words. */
    error: string | null;
    /**
     * Whether the provider is on as a whole: off, none of its tools is offered, whatever their own switches say. A
     * plugin's is the plugin itself on or off (`plugins.<id>.enabled`, `PUT /plugin/:id`).
     */
    enabled: boolean;
    /** What a provider says about itself on its card: what isn't working (a search API refusing), and how it is going. */
    notices: ToolNotice[];
    /** What the owner can do to it now, as buttons (the browser's Open and Close). */
    actions: ProviderAction[];
    /** A plugin's own secrets, typed on its card and kept in the Vault (Telegram's bot token): whether each is set, never the secret. */
    secrets: ProviderSecretView[];
    /** A plugin's settings set on its card (Weather's home), as they are now. */
    settings: ProviderSettingView[];
    tools: ToolView[];
}

/** One of a plugin's settings on its card: a text box, or a choice when it has `options`. */
export interface ProviderSettingView {
    key: string;
    /** An i18n key. */
    label: string;
    /** An i18n key, or null. */
    hint: string | null;
    /** What it is now, as text: its default when not set. */
    value: string;
    /** An example, for an empty text box. */
    placeholder: string | null;
    /** For a choice: the values it takes. */
    options: string[] | null;
}

/** One of a plugin's secrets on its card. */
export interface ProviderSecretView {
    name: string;
    /** An i18n key. */
    label: string;
    /** An i18n key, or null. */
    hint: string | null;
    set: boolean;
}

/** A problem with the MCP servers: by path in the config file (`tools.mcp[0].id`), or an MCP server's folder (`mcp/stocks`). */
export interface ToolIssue {
    path: string;
    message: string;
    level: 'error' | 'warning';
}

/** `GET /assistant/tool`. */
export interface ToolListView {
    providers: ToolProviderView[];
    effects: ToolEffects;
    issues: ToolIssue[];
}

/** `PUT /assistant/tool/:name`: `null` puts an MCP tool's effect or external back to what it declares. */
export const ToolUpdateSchema = z.object({
    enabled: z.boolean().optional(),
    effect: ToolEffectSchema.nullable().optional(),
    external: z.boolean().nullable().optional(),
    /** `null`: as the tool says. */
    ask: z.enum(TOOL_ASK).nullable().optional()
});

export type ToolUpdate = z.infer<typeof ToolUpdateSchema>;

/** `PUT /assistant/tool/provider/:id`. */
export const ToolProviderUpdateSchema = z.object({ enabled: z.boolean() });

/** `PUT /plugin/:id`: a plugin on or off (`plugins.<id>.enabled` in the config file), from its card on the Tools screen. */
export const PluginUpdateSchema = z.object({ enabled: z.boolean() }).strict();
/** PUT /plugin/:id/setting/:key: one of the settings on a plugin's card, as text (its schema checks it). */
export const PluginSettingParamsSchema = z.object({ id: ProviderIdSchema, key: z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,39}$/) });
export const PluginSettingSetSchema = z.object({ value: z.string().trim().max(1000) }).strict();

/** `PUT /assistant/tool/effects`. */
export const ToolEffectsUpdateSchema = ToolEffectsSchema.partial();

/**
 * One tool call of a reply, as it is saved on the reply (docs/tools.md, What is saved): what was called, with what, and
 * what the model was given back. `round` and `at` place it, so the history sent to the model can be built again.
 */
export const ToolCallRecordSchema = z.object({
    /** The model's call id. */
    id: z.string().max(200),
    /** 1, 2, …: the request to the model that made it. Calls of one round share it. */
    round: z.int().min(1).max(100),
    /** Where in the reply's text the round's calls were made, in characters. */
    at: z.int().nonnegative(),
    /** The provider's id; '' when the model named a tool that doesn't exist. */
    provider: z.string().max(60),
    tool: z.string().max(200),
    /** The arguments as the model wrote them (JSON text; `{}` when they weren't valid). */
    args: z.string().max(TOOL_ARGS_MAX),
    /** What the model was given back. */
    result: z.string().max(TOOL_RESULT_MAX + 200),
    isError: z.boolean(),
    durationMs: z.number().nonnegative(),
    /** The provider's name and icon as they were then, to show the call after it is renamed or removed. */
    providerName: z.string().max(200),
    providerIcon: z.string().max(16),
    /** When it asked the owner first (docs/tools.md, Asking before acting): what it said it would do, and what became of it. */
    approval: z
        .object({
            summary: z.string().max(APPROVAL_SUMMARY_MAX),
            /** The Always it offered ("Always allow ffmpeg"), and whether that was the answer: the tool saved its own rule. */
            alwaysLabel: z.string().max(120).optional(),
            always: z.boolean().optional(),
            /** `allowed`, `denied`; `expired`: no answer in time; `unattended`: no one to ask (a scheduled task); `stopped`: the reply was. */
            decision: z.enum(['allowed', 'denied', 'expired', 'unattended', 'stopped']),
            at: IsoDate,
            /** Secrets were typed in its form (`ToolAskAnswer.form`): never the values, which only the tool's run got. */
            secret: z.boolean().optional()
        })
        .optional(),
    /**
     * A form shown under the call (docs/a2ui.md, On the message): `form__ask`'s, or a call that asked with one. The
     * `createSurface` the screens drew, the answer (no secret), and what became of it; `late`: answered after it expired, as
     * the next message.
     */
    form: z
        .object({
            title: z.string().max(FORM_TITLE_MAX),
            surface: z.record(z.string(), z.unknown()),
            answer: ActionSchema.optional(),
            outcome: z.enum(['answered', 'cancelled', 'expired', 'stopped']),
            late: z.boolean().optional()
        })
        .optional()
});

export type ToolCallRecord = z.infer<typeof ToolCallRecordSchema>;

/** A call's form as the code reads it: its surface and answer typed. */
export interface ToolCallForm {
    title: string;
    surface: SurfaceMessage;
    answer?: A2uiAction;
    outcome: ToolFormOutcome;
    late?: boolean;
}
export type ToolFormOutcome = NonNullable<ToolCallRecord['form']>['outcome'];

/** A record's form, typed (it was checked when it was made). */
export function callForm(call: Pick<ToolCallRecord, 'form'>): ToolCallForm | null {
    return (call.form as ToolCallForm | undefined) ?? null;
}

/**
 * A call as the reply's stream sends it: `waiting` when it asks the owner first (with `approval.summary`, no decision
 * yet), `running` when it starts (no result yet), then `done`.
 */
export interface ToolCallView extends Omit<ToolCallRecord, 'approval' | 'form'> {
    status: 'waiting' | 'running' | 'done';
    approval?: { summary: string; alwaysLabel?: string; always?: boolean; decision?: ToolApprovalDecision; at?: Date; secret?: boolean };
    /** Its form: no outcome while it waits. */
    form?: Omit<ToolCallForm, 'outcome'> & { outcome?: ToolFormOutcome };
}

export type ToolApprovalDecision = NonNullable<ToolCallRecord['approval']>['decision'];

/** `POST /assistant/conversation/:id/tool/:callId/approval`: the owner's answer to a call that asks. */
export const ToolApprovalSchema = z.object({
    allow: z.boolean(),
    always: z.boolean().optional(),
    /** A call that asked with a form: the answer (an Allow needs it), and what was typed in its `SecretField`s, by slot. Never logged. */
    action: ActionSchema.optional(),
    secrets: z.record(z.string().min(1).max(80), z.string().max(FORM_SECRET_MAX)).optional()
});

/** `POST /assistant/conversation/:id/tool/:callId/form`: the answer to `form__ask`'s form (docs/a2ui.md, End to end). */
export const ToolFormAnswerSchema = z.object({ action: ActionSchema });

/** A call's id in a route: the model's, as the stream sent it. */
export const ToolCallIdParamSchema = z.string().min(1).max(200);
export type ToolApproval = z.infer<typeof ToolApprovalSchema>;
