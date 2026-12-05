import type { A2uiAction, A2uiComponent, AgentMessage, SurfaceMessage } from '@jarvis/a2ui';
import type { MemoryAction, MemoryBy, MemoryFacts, MemoryKind, MemoryMode, ScreenAction, TodoDue, TodoMasterPart, TodoPriority, TodoSort, TodoStage } from '@jarvis/shared';

export const ApiMethod = {
    GET: 'GET',
    POST: 'POST',
    PUT: 'PUT',
    PATCH: 'PATCH',
    DELETE: 'DELETE'
} as const;

export type ApiMethod = (typeof ApiMethod)[keyof typeof ApiMethod];

export interface ApiConfig {
    /** The API origin and prefix, for example `https://localhost:6080/api/v1`. No trailing slash. */
    baseUrl: string;
}

/** A row id. The server sends it as a JSON number. */
export type Id = number;

export interface SuccessResponse {
    success: true;
}

/** The signed-in user, as `POST /auth/sign-in` and `GET /auth/profile` return it. */
export interface UserProfile {
    _id: Id;
    email: string;
    firstName: string;
    lastName: string;
}

/** Body of `PUT /auth/password`. */
export interface PasswordChange {
    currentPassword: string;
    newPassword: string;
}

/** An access token and when it expires (ms since 1970), read from the token itself. */
export interface AccessToken {
    jwt: string;
    exp: number;
}

/** The events the client emits. */
export type AuthEvents = {
    /** Signed in, or the profile was read. */
    'auth.authenticated': (profile: UserProfile) => void;
    /** Signed out, or the server no longer knows the session (it restarted, or the session expired). */
    'auth.loggedOut': () => void;
};

/** A call changed something (its answer's `Jarvis-Change` header, docs/undo.md): the changes it made, for the Undo toast. */
export type ChangeListener = (changes: number[]) => void;

/** `GET /health`. Everything but `status` is only told to a signed-in caller (or on the server's own machine). */
export interface Health {
    status: 'ok';
    /** The server package's version. */
    version?: string;
    /** The repository's release version. */
    repoVersion?: string | null;
    /** The deployed commit (`<commit>-dirty` with uncommitted changes), null from a checkout. */
    commit?: string | null;
    /** When the deploy was built (ISO), null from a checkout. */
    builtAt?: string | null;
    /** When this server process started (ISO). A restart is done once it changes. */
    startedAt?: string;
}

/** `GET /system/info`. Dates are ISO strings. */
export interface SystemInfo {
    name: string;
    version: string;
    env: 'development' | 'production' | 'test';
    /** When the server started. */
    startedAt: string;
    /** Whole seconds the server has been up. */
    uptimeSeconds: number;
}

/** What the last backup run did (docs/backup.md). */
export interface BackupLastRun {
    /** When the run ended (ISO). */
    at: string;
    ok: boolean;
    durationMs: number;
    /** The zip's file name, when it worked. */
    archive?: string;
    /** The file names deleted by the pruning. */
    deleted?: string[];
    bytes?: number;
    /** What went wrong, when it didn't. */
    error?: string;
}

/** How many copies each backup tier keeps. */
export interface BackupKeep {
    daily: number;
    weekly: number;
    monthly: number;
}

/** The backup state on the Maintenance page. */
export interface BackupView {
    enabled: boolean;
    running: boolean;
    /** The next scheduled run (ISO); null when backups are off. */
    nextRun: string | null;
    lastRun: BackupLastRun | null;
    dir: string;
    keep: BackupKeep;
    copies: {
        count: number;
        bytes: number;
        /** The oldest and newest copy's date, `YYYY-MM-DD`. */
        oldest: string | null;
        newest: string | null;
        /** How many dates each tier keeps. */
        tiers: BackupKeep;
    };
}

/** What "Back up now" returns: the zip's name, the names deleted, its bytes and the time taken. */
export interface BackupRun {
    archive: string;
    deleted: string[];
    bytes: number;
    durationMs: number;
}

/** A folder's size: the bytes counted, and whether the whole folder was counted in time. */
export interface Size {
    bytes: number;
    complete: boolean;
}

/** How "Restart server" brings the server back: `node --watch` reloads it, a process manager starts it after it exits, or a helper relaunches it. */
export type RestartMode = 'watch' | 'exit' | 'relaunch';

/** What runs the server, when the server recognises it. */
export type RestartRunner = 'node --watch' | 'pm2' | 'LiteSpeed' | 'Passenger' | null;

/** `POST /system/maintenance/restart`: how the server comes back, and the start time to wait to change on `/health`. */
export interface RestartStarted {
    mode: RestartMode;
    runner: RestartRunner;
    startedAt: string;
}

/** The Maintenance page: the backups, the server and the storage. */
export interface MaintenanceView {
    backup: BackupView;
    server: {
        version: string;
        repoVersion: string | null;
        commit: string | null;
        builtAt: string | null;
        startedAt: string;
        uptimeSeconds: number;
        node: string;
        npm: string | null;
        env: 'development' | 'production' | 'test';
        domain: string;
        address: string | null;
        port: number;
        logLevel: string;
        /** How "Restart server" brings it back, and what runs it (null: nothing recognised). */
        restart: { mode: RestartMode; runner: RestartRunner };
    };
    storage: {
        /** The disk the data folder is on, when the host reports it. */
        disk: { free: number; total: number } | null;
        /** The data folder, and the parts it holds (inside its total, not added to it). */
        dataDir: Size;
        database: Size;
        /** Null when there's no log file. */
        logs: Size | null;
        backups: Size;
    };
}

/** One of Jarvis's processes, or a group of them, by resident memory (Linux). */
export interface MemoryUsageProcess {
    /** An engine (its whole process group), or Jarvis's other children by command name (MCP servers, scripts, a browser). */
    kind: 'engine' | 'other';
    /** The engine's id; null for the others. */
    id: string | null;
    name: string;
    /** How many processes it is. */
    count: number;
    /** VmRSS, summed: pages shared between them are counted in each. */
    rssBytes: number;
    /** The part of it that is files mapped in (RssFile): a model loaded with mmap. */
    fileBytes: number;
}

/** One collection's share of the database in memory. */
export interface MemoryUsageCollection {
    name: string;
    load: 'start' | 'demand';
    records: number;
    /** Held decoded in memory (a collection loaded at start); 0 for one read when asked for. */
    held: number;
    /** Those held records' size in the file, exactly; decoded they take about 2–3 times that. */
    heldBodyBytes: number;
}

/** A sample of the memory over time, held in the server's memory only. */
export interface MemoryUsageSample {
    at: string;
    /** The machine's memory in use (total less available). */
    machineUsedBytes: number;
    /** Jarvis's server and its processes (resident). */
    jarvisBytes: number;
}

/** `GET /system/maintenance/memory`: the machine's memory, Jarvis's share, and the database's estimate. */
export interface MemoryUsageView {
    machine: {
        totalBytes: number;
        availableBytes: number;
        /** Total less available. */
        usedBytes: number;
        /** True: the kernel's `MemAvailable` (Linux); false: only the free memory, which counts the page cache as used. */
        availableExact: boolean;
        swap: { totalBytes: number; usedBytes: number } | null;
    };
    /** The server's own process (`process.memoryUsage()`). */
    server: {
        pid: number;
        rssBytes: number;
        heapUsedBytes: number;
        heapTotalBytes: number;
        externalBytes: number;
        arrayBuffersBytes: number;
    };
    /** The engines and the other processes Jarvis started; null where the host has no `/proc` (not Linux). */
    processes: MemoryUsageProcess[] | null;
    /** The server and its processes, resident: the sum of their RSS. */
    jarvisBytes: number;
    /** The Ledger DB's share of the server's heap. */
    database: {
        fileBytes: number;
        records: number;
        versions: number;
        changes: number;
        changeBodies: number;
        /** An estimate: the index's entries times a per-entry figure measured once. */
        indexBytes: number;
        collections: MemoryUsageCollection[];
    };
    /** Samples, oldest first, one every `sampleSeconds`, for as long as the server has run (up to an hour). */
    history: MemoryUsageSample[];
    sampleSeconds: number;
}

// --- Monitor (docs/monitor.md) -----------------------------------------------

/** One graphics card. A figure the card or its driver doesn't report is null. */
export interface Gpu {
    /** Unique across vendors: `nvidia:0`, `amd:1`. */
    id: string;
    vendor: 'nvidia' | 'amd';
    /** The card's number within its vendor. */
    index: number;
    name: string;
    memoryUsedMb: number;
    memoryTotalMb: number;
    temperatureC: number | null;
    utilizationPct: number | null;
    powerDrawW: number | null;
    pcieGen: number | null;
    pcieWidth: number | null;
}

/** The machine's CPU, memory and disk. */
export interface SystemStats {
    cpu: {
        /** The average of the cores, 0 to 100. */
        overallPercent: number;
        coreCount: number;
        /** Cores above 5%. */
        activeCores: number;
        perCore: number[];
    };
    ram: { usedBytes: number; totalBytes: number };
    /** The disk the data folder is on. The throughput is null until two samples exist, and off Linux. */
    disk: { usedBytes: number; totalBytes: number; readMBs: number | null; writeMBs: number | null };
}

/** `GET /system/monitor`: the machine now, and each graphics card (none when no driver reports one). */
export interface MonitorView {
    system: SystemStats;
    gpus: Gpu[];
}

// --- Config editor (docs/config-editor.md) -----------------------------------

/** What a config setting holds: picks the editor's control. */
export type ConfigSettingKind = 'bool' | 'int' | 'number' | 'text' | 'email' | 'duration' | 'size' | 'time' | 'enum' | 'strings' | 'json' | 'section' | 'list';

/** One setting of the config file, from the server's schema. */
export interface ConfigSetting {
    key: string;
    /** The path from the top. A list's item fields are relative to the item. */
    path: string[];
    kind: ConfigSettingKind;
    description?: string;
    /** The default as written in the file; absent when there is none. */
    default?: unknown;
    /** An example, for a setting with no default. */
    example?: unknown;
    /** For `enum`: the accepted values. */
    options?: string[];
    min?: number;
    max?: number;
    /** Required (in a list item). */
    required?: boolean;
    /** For `section`: its settings. For `list`: the fields of one item. */
    fields?: ConfigSetting[];
    /** Only the owner sets it, on a screen: Jarvis's settings tools never write it (docs/setup-by-talking.md). */
    ownerOnly?: boolean;
    /** How the part is set up, for the model (docs/setup-by-talking.md, Setup notes). */
    setup?: string;
}

/** One problem with a config file, by the setting's path (`''`: the whole file). */
export interface ConfigIssue {
    path: string;
    message: string;
    level: 'error' | 'warning';
}

/** `GET /system/config`: the server's config file, and what the editor draws its form from. */
export interface ConfigView {
    file: string;
    text: string;
    /** A hash of the text: a save names it, so it never replaces a file changed since. */
    version: string;
    settings: ConfigSetting[];
    /** config.example.jsonc: every setting with its default. */
    example: string;
}

/** `PUT /system/config`: the file saved. `backup` is the copy of the old one (null when nothing changed); `issues` the warnings left. */
export interface ConfigSaved {
    version: string;
    backup: string | null;
    issues: ConfigIssue[];
}

/** `GET /system/settings`: the settings set in the app as one JSON document (docs/settings.md), and the form's settings. */
export interface SettingsView {
    /** The settings as written: what isn't there is its default. */
    document: Record<string, unknown>;
    /** What couldn't be read when they were last read: each used its default. */
    issues: ConfigIssue[];
    settings: ConfigSetting[];
    /** `safeMode` in the config file: every plugin and MCP server off. */
    safeMode: boolean;
}

/** A log level, lowest first. */
export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';

/** One record in the log viewer (`GET /system/log`). The time is an ISO string. */
export interface LogRecord {
    time: string;
    level: LogLevel;
    /** The record's module (see `LOG_MODULES` in `@jarvis/shared`); null when it has none. */
    module: string | null;
    msg: string;
    /** Every other field: bindings, call fields, `err`/`error`, and `truncated` on a record cut in the server's buffer. */
    fields: Record<string, unknown>;
}

/** Query of `GET /system/log`: none for the latest records; `before` (and `skip`) for the page before them. */
export interface LogQuery {
    /** The time (ISO) of the oldest record shown. */
    before?: string;
    /** How many records shown are at exactly `before`. */
    skip?: number;
}

/** `GET /system/log`. */
export interface LogView {
    /** False: the server keeps no records for the viewer (`log.bufferSize` is 0). */
    enabled: boolean;
    /** The server's `log.level`: records below it were never written. */
    level: LogLevel;
    /** Newest first. */
    records: LogRecord[];
    /** Older records may be in the log files: ask with `before` and `skip`. */
    more: boolean;
}

/** The first message of `GET /system/log/stream`. */
export interface LogStreamStart {
    /** When the server started (ISO): a new one means record numbers started again. */
    startedAt: string;
    /** The server's `log.level`: records below it are live only, never on disk. */
    level: LogLevel;
    /** False: the server keeps no buffer, so nothing is replayed. */
    enabled: boolean;
    /** There's a log file: Load older can read further back. */
    more: boolean;
}

/** A record of `GET /system/log/stream`. */
export interface LogStreamRecord extends LogRecord {
    /** Below the server's level: sent live only, not on disk. */
    live: boolean;
    /** Records skipped just before this one because the viewer couldn't keep up. */
    dropped?: number;
}

/** What `GET /system/log/stream` asks for: the level per module (`-`: no module, `*`: every module), and where to resume. */
export interface LogStreamQuery {
    levels: Record<string, LogLevel>;
    /** The number of the last record received. */
    after?: number;
    /** The `startedAt` last received. */
    since?: string;
}

/** What the log stream calls as it reads. */
export interface LogStreamHandlers {
    /** First, on each connection. */
    start(start: LogStreamStart): void;
    /** `seq`: the record's number in the server's buffer, null when it isn't buffered. */
    record(record: LogStreamRecord, seq: number | null): void;
}

/** System → Debug (docs/debug.md): a request to a model, as sent. */
export interface DebugRequest {
    id: number;
    at: string;
    /** The engine's name, and the model asked. */
    engine: string;
    model: string;
    method: 'POST';
    url: string;
    /** Keys and tokens are hidden. */
    headers: Record<string, string>;
    /** The JSON body as sent; a data URL (an image) as `[image/jpeg, 240 KB]`. */
    body: Record<string, unknown>;
}

/** Its answer, once it ended. */
export interface DebugResponse {
    id: number;
    at: string;
    /** 0: no answer (the engine couldn't be reached, or the request was stopped before one). */
    status: number;
    headers: Record<string, string>;
    /** The body as received: for a streamed reply, the raw Server-Sent Events. */
    raw: string;
    /** `raw` was cut (it was several MB). */
    truncated: boolean;
    /** From sending to the first byte of the body; null when none came. */
    firstByteMs: number | null;
    durationMs: number;
    /** `done`: as a reply ends; `stopped` (by the user, or a newer request); `noAnswer` (nothing for too long); `failed`. */
    ended: 'done' | 'stopped' | 'noAnswer' | 'failed';
    /** Why it failed, as the reply's error: its i18n key and values. */
    error: { key: string; params: Record<string, string | number> } | null;
}

/** What the debug stream calls as it reads. */
export interface DebugStreamHandlers {
    /** Connected: what is asked from now on follows. */
    start?(): void;
    request(request: DebugRequest): void;
    response(response: DebugResponse): void;
}

/** What an open screen is told on the app-wide event stream (docs/notifications.md, The Jarvis screen). */
export interface ScreenEventHandlers {
    /** Connected: what is still ringing or waiting follows as `notification`s. */
    ready?(): void;
    /** A notification to show, or one that changed (stopped, snoozed, sent again). */
    notification?(notification: Notification): void;
    /** The timers, alarms, reminders or tasks changed. */
    schedule?(): void;
    /** A script, a run or a rule changed (docs/scripts.md): Assistant → Scripts loads again. */
    script?(): void;
    /** The to-do lists changed (a to-do added, ticked, moved…). */
    todo?(): void;
    /** The skills changed (one added, edited or deleted, by hand or by Jarvis). */
    skill?(): void;
    /** The memories changed (one saved, changed, deleted or restored, by hand or by Jarvis). */
    memory?(): void;
    /** The people Jarvis knows by voice changed (named, let in, a clip learned): AI → People reloads. */
    person?(): void;
    /** A device was paired, renamed or removed, or went online or offline: AI → Devices reloads. */
    device?(): void;
    /** The conversation opened last changed, on this screen or another, or a device (null: New, or it was deleted). */
    lastConversation?(conversation: Id | null): void;
    /** A reply written for a device (docs/android.md), as it goes: a screen showing its conversation shows it live. */
    reply?(reply: LiveReply): void;
    /** A tool provider's state changed (a plugin's download, the browser opened or closed): the Tools screen loads again. */
    tool?(): void;
    /** The Vault changed: locked or unlocked, an account added, changed or deleted, a Google sign-in started or ended (docs/vault.md). */
    vault?(): void;
    /** A plugin told the screens something (docs/plugins.md): the browser's `handoff` opens its panel. */
    plugin?(plugin: string, name: string, data: Record<string, unknown>): void;
    /** Jarvis changed a file in the workspace (wrote, added to or deleted it), by its path there: the Workspace screen shows it again. */
    workspace?(path: string): void;
    /** A transcript changed: a line or a mark added to it (`item`), or something else (null: reload); `transcript` null: the list, or the record. */
    transcript?(transcript: Id | null, item: TranscriptItem | null): void;
    /** What was sent while no screen was open ("while you were away"), newest first; empty: it was closed. */
    away?(notifications: Notification[]): void;
    /** Something was changed, by you, Jarvis or an undo (docs/undo.md): System → History and the Undo toast follow. `collections`: the records' collections. */
    change?(change: number, collections: string[]): void;
}

/** The body of an error response, as the server sends it. */
export interface ApiErrorBody {
    statusCode: number;
    key: string;
    id?: string;
    params?: unknown;
    issues?: unknown;
    data?: unknown;
}

/** Options for `ApiClient.fetch`. */
export interface FetchOptions {
    /** When false, the call does not send an access token (the sign-in routes, and the health check when signed out). Defaults to true. */
    bearerToken?: boolean;
    query?: Record<string, string | number | boolean>;
    /** The answer is a file: resolved as an ArrayBuffer instead of JSON. */
    binary?: boolean;
    /** Aborting it cancels the call, which then throws the abort's reason. */
    signal?: AbortSignal;
    /** The call goes on when the page is closed (`fetch`'s `keepalive`): a file's version made as you leave it. */
    keepalive?: boolean;
}

/**
 * A failed call: the server's `statusCode` and i18n `key` (`api.<domain>.<leaf>`). A call that never reached the server
 * is status 0 with the key `api.error.network`.
 */
export class ApiError extends Error {
    readonly statusCode: number;
    readonly key: string;
    readonly params?: unknown;
    readonly issues?: unknown;
    readonly data?: unknown;
    readonly id?: string;

    constructor(statusCode: number, key: string, body: Partial<ApiErrorBody> = {}) {
        super(key);
        this.statusCode = statusCode;
        this.key = key;
        this.params = body.params;
        this.issues = body.issues;
        this.data = body.data;
        this.id = body.id;
    }
}

/** How hard a model thinks before it answers (docs/effort-and-sampling.md), weakest first. */
export const EFFORTS = ['off', 'low', 'medium', 'high', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

/** The lowest and highest temperature. */
export const TEMPERATURE_MIN = 0;
export const TEMPERATURE_MAX = 2;

/** An agent: named instructions a conversation replies with (docs/agents.md). Dates are ISO strings. */
export interface Agent {
    _id: Id;
    name: string;
    /** An emoji; '' for none. */
    icon: string;
    description: string;
    /** Its instructions, added to the system prompt after the shared instructions. */
    prompt: string;
    /** The model it replies with; absent: the default model. */
    model?: string;
    /** How hard it thinks; absent: the model's default. */
    effort?: Effort;
    /** Its temperature (0 to 2); absent: the model's. */
    temperature?: number;
    /** The tools it has (full names, `workspace__write`): exactly these, while each is on and its effect is on (docs/tools.md). Absent: none. */
    tools?: string[];
    /** The skills it has, by id (docs/skills.md). They get only its tools. */
    skills: Id[];
    /** The built-in agent (Jarvis): can be edited, not deleted. */
    builtIn: boolean;
    /** The agent new conversations start with. */
    isDefault: boolean;
    createdAt: string;
    updatedAt: string;
}

/** `GET /assistant/agent`: the shared instructions and every agent, the built-in one first. */
export interface AgentListView {
    sharedPrompt: string;
    agents: Agent[];
}

/** Body of `POST /assistant/agent`. */
export interface AgentCreate {
    name: string;
    icon?: string;
    description?: string;
    prompt?: string;
    model?: string;
    effort?: Effort;
    temperature?: number;
    /** Its tools, by full name. Absent: none. */
    tools?: string[];
    /** Its skills, by id. `400 api.agent.skillNotFound` for one that isn't there. */
    skills?: Id[];
}

/** Body of `PUT /assistant/agent/:id`: any of the fields; `null` clears its model, effort or temperature. */
export type AgentUpdate = Partial<Omit<AgentCreate, 'model' | 'effort' | 'temperature'>> & { model?: string | null; effort?: Effort | null; temperature?: number | null };

/** What a reply keeps of the agent that wrote it. */
export interface ReplyAgent {
    _id: Id;
    name: string;
    icon: string;
}

/** Who wrote a message: the user, or Jarvis (docs/conversations.md). */
export type ConversationRole = 'user' | 'assistant';

/** How a reply went: Jarvis's timing, and the engine's counts when it gives them (docs/conversations.md, Reply stats). */
export interface ReplyStats {
    /** From sending the request to the last word, in ms. */
    durationMs: number;
    /** From sending the request to the first word, in ms. */
    firstTokenMs?: number;
    /** Tokens read: the whole conversation sent. */
    inputTokens?: number;
    /** Tokens written: this reply. */
    outputTokens?: number;
    tokensPerSecond?: number;
    /** The model's context window, in tokens. */
    contextSize?: number;
    /** How long the model spent thinking, in ms. */
    thinkingMs?: number;
}

/** A part of the context (docs/conversations.md, Context breakdown). */
export type ContextPartKey = 'instructions' | 'agent' | 'memory' | 'toolNotes' | 'skills' | 'toolDefinitions' | 'messages' | 'files' | 'screen' | 'replies' | 'toolCalls';

/** How much of the context one part takes, in bytes of text. */
export interface ContextPart {
    key: ContextPartKey;
    bytes: number;
}

/** What the next reply would read, by part (`GET /assistant/conversation/:id/context`); empty parts are left out. */
export interface ContextBreakdown {
    parts: ContextPart[];
    /** All the parts added up. */
    bytes: number;
}

/**
 * How the model reads a file: `text` (text and code, as it is), `image` (sent as an image: a vision model reads it),
 * `pdf` (its text), `other` (kept; only its name, type and size are given).
 */
export type AttachmentKind = 'text' | 'image' | 'pdf' | 'other';

/** The largest file, in bytes. */
export const ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024;
/** The most files one message can carry. */
export const MESSAGE_ATTACHMENTS_MAX = 10;

/** A file given to Jarvis in a conversation (docs/attachments.md). The time is an ISO string. */
export interface Attachment {
    _id: Id;
    /** Its name, without folders. */
    name: string;
    /** Its media type. */
    type: string;
    /** In bytes. */
    size: number;
    kind: AttachmentKind;
    createdAt: string;
    /** A PDF: its page count. */
    pages?: number;
}

/** The longest `view` of a screen, in characters. */
export const SCREEN_VIEW_MAX = 8_000;
/** The most items a screen's `selected` lists. */
export const SCREEN_SELECTED_MAX = 50;

/** One selected thing on a screen: its kind (the record's domain: `todo`), the id its tools take, and its name. */
export interface ScreenItem {
    kind: string;
    _id: Id;
    label: string;
}

/** What the user has open as they talk to Jarvis (docs/bubble.md): the app, the screen in words, the selection, and what is shown. */
export interface ScreenContext {
    /** The app, by its domain: `todo`. */
    app: string;
    /** "To-do › Home". */
    title: string;
    selected?: ScreenItem[];
    /** What is on the screen, as short text the page writes (up to `SCREEN_VIEW_MAX`). */
    view?: string;
    /** What can be done on the page (docs/bubble.md, Step 5): offered to the model as `screen__act` in the reply to this message only. */
    actions?: ScreenAction[];
}

/** The tab's answer to a `screen__act` call (docs/bubble.md, Step 5): what the page did, or why it didn't. */
export type ScreenActionOutcome = { result: string } | { error: string };

/** One message: its text as written (Markdown). The time is an ISO string. */
export interface ConversationMessage {
    _id: Id;
    role: ConversationRole;
    text: string;
    createdAt: string;
    /** A reply: the model that wrote it (`<engine>/<model>`). */
    model?: string;
    /** A reply: how hard the model was asked to think; absent: nothing was sent. */
    effort?: Effort;
    /** A reply: its temperature; absent: the model's own. */
    temperature?: number;
    /** A reply: the agent it was written as, as it was then. */
    agent?: ReplyAgent;
    /** A reply cut short: stopped, or the model failed part-way. */
    stopped?: boolean;
    /** A reply: what the model thought before it answered, its rounds' thinking joined by a blank line (docs/conversations.md, Thinking). */
    thinking?: string;
    /** A reply: its timing and token counts. */
    stats?: ReplyStats;
    /** The user's: the files sent with it, as they were then. */
    attachments?: Attachment[];
    /** The user's, when it was spoken: its recordings, by id (`api.dictation.audio(id)`). */
    dictations?: Id[];
    /** The user's, sent from the bubble: what was on the screen and selected (docs/bubble.md). */
    screen?: ScreenContext;
    /** The user's, said hands-free by someone the owner let in (docs/hands-free.md): who. Absent: the owner. */
    speaker?: MessageSpeaker;
    /** The user's, said hands-free: how its voice matched (the owner's too). */
    voice?: MessageVoice;
    /** The user's, said hands-free: what others said nearby since the last message. */
    heard?: HeardLine[];
    /** The user's, said on a paired device (a phone) whose voice turn the server handled: which, by its name then. */
    device?: MessageDevice;
    /** The user's, written on a messenger (Telegram, docs/messengers.md), whose reply was sent back there: which. */
    messenger?: MessageMessenger;
    /** The user's: a form answered after its call expired (docs/a2ui.md). */
    form?: MessageForm;
    /** A reply: the tools it called, in order (docs/tools.md). */
    tools?: ToolCallRecord[];
}

/** One tool call of a reply (docs/tools.md, What is saved). */
export interface ToolCallRecord {
    id: string;
    /** 1, 2, …: the request to the model that made it. */
    round: number;
    /** Where in the reply's text it was made, in characters. */
    at: number;
    /** The provider's id (`skill` for `skill__load`); '' when the model named a tool that doesn't exist. */
    provider: string;
    tool: string;
    /** The arguments, as the model wrote them (JSON text). */
    args: string;
    /** What the model was given back. */
    result: string;
    isError: boolean;
    durationMs: number;
    /** The provider's name and icon as they were then. */
    providerName: string;
    providerIcon: string;
    /** When it asked the owner first (docs/tools.md, Asking before acting): what it said it would do, and the answer. */
    /** `alwaysLabel`: the Always it offered ("Always allow ffmpeg"); `always`: that was the answer (docs/scripts.md). */
    /** `secret`: passwords were typed in its form (never the values). */
    approval?: { summary: string; alwaysLabel?: string; always?: boolean; decision: ToolApprovalDecision; at: string; secret?: boolean };
    /** A form under the call (docs/a2ui.md, On the message): `form__ask`'s, or a call that asked with one. */
    form?: ToolCallForm;
}

/**
 * A form shown under a call (docs/a2ui.md): its title, the `createSurface` the screens draw, the answer (no secret), and
 * what became of it; `late`: answered after it expired, as the next message.
 */
export interface ToolCallForm {
    title: string;
    surface: SurfaceMessage;
    answer?: A2uiAction;
    outcome: ToolFormOutcome;
    late?: boolean;
}

/** What became of a form: answered, cancelled, not answered in time (it stays, answerable as a message), or the reply stopped. */
export type ToolFormOutcome = 'answered' | 'cancelled' | 'expired' | 'stopped';

/**
 * What became of a call that asked: `allowed`, `denied`; `expired`: no answer in time; `unattended`: no one to ask (a
 * scheduled task); `stopped`: the reply was.
 */
export type ToolApprovalDecision = 'allowed' | 'denied' | 'expired' | 'unattended' | 'stopped';

/**
 * A tool call as the reply's stream sends it: `waiting` when it asks the owner first (`approval.summary`, no decision
 * yet), `running` when it starts (no result yet), then `done`.
 */
export interface ToolCallView extends Omit<ToolCallRecord, 'approval' | 'form'> {
    status: 'waiting' | 'running' | 'done';
    approval?: { summary: string; alwaysLabel?: string; always?: boolean; decision?: ToolApprovalDecision; at?: string; secret?: boolean };
    /** Its form: no outcome while it waits. */
    form?: Omit<ToolCallForm, 'outcome'> & { outcome?: ToolFormOutcome };
}

/** A form answered after its call expired (docs/a2ui.md): the call, the form's title, and the answer. */
export interface MessageForm {
    callId: string;
    title: string;
    action: A2uiAction;
}

/** Whether a tool's calls ask the owner first, as you set it: every call, or none (docs/tools.md, Asking before acting). */
export type ToolAsk = 'always' | 'never';

/** What a tool does to data (docs/tools.md, Effects). Whether it leaves the machine is `external`, apart. */
export type ToolEffect = 'read' | 'write' | 'destructive';

/** The effects, in order. */
export const TOOL_EFFECTS: readonly ToolEffect[] = ['read', 'write', 'destructive'];

/** The effects' switches: off, no tool with that effect is offered to any agent. */
export interface ToolEffects {
    read: boolean;
    write: boolean;
    destructive: boolean;
    external: boolean;
}

/** Where a provider comes from. */
export type ProviderSource = 'builtin' | 'plugin' | 'mcp';

/** Whether a provider can be used now. A built-in one is always ready. */
export type ProviderStatus = 'ready' | 'starting' | 'failed';

/** One tool (`GET /assistant/tool`). */
export interface ToolView {
    /** Its full name: `workspace__write`. */
    name: string;
    /** Its name within its provider: `write`. */
    tool: string;
    description: string;
    effect: ToolEffect;
    external: boolean;
    /** What the tool itself says, before a change of yours. */
    declared: { effect: ToolEffect; external: boolean };
    enabled: boolean;
    /** Whether its calls ask first, as you set it; null: as the tool says. */
    ask: ToolAsk | null;
    /** Whether the tool asks, for some calls at least, when you haven't said. */
    asksByDefault: boolean;
    /** Every call asks, and Never can't be chosen (an email sent). */
    alwaysAsks: boolean;
    /** Never can't be chosen: every call asks, or whether it asks is the tool's own rule (scripts and commands). */
    neverRefused: boolean;
}

/** A group of tools: built in, or an MCP server (`GET /assistant/tool`). */
export interface ToolProviderView {
    id: string;
    name: string;
    /** An emoji. */
    icon: string;
    description: string;
    source: ProviderSource;
    /** An MCP server's: its folder (`mcp/weather`), or `config.jsonc`. */
    from: string | null;
    /** `off`: a plugin turned off (it has no tools then). */
    status: ProviderStatus | 'off';
    /** Why it failed, in the MCP server's (or the plugin's) words. */
    error: string | null;
    /** On as a whole: off, none of its tools is offered, whatever their own switches say. A plugin's is the plugin itself on or off (`api.plugin.update`). */
    enabled: boolean;
    /** What it says about itself on its card: what isn't working (a search API refusing), and how it is going. */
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

/** What a Vault account may be used for (docs/vault.md): Mail (IMAP and SMTP), Calendar (CalDAV), Contacts (CardDAV). */
export type VaultUse = 'mail' | 'calendar' | 'contacts';

/** Who an account is with, as found. */
export type VaultProvider = 'gmail' | 'icloud' | 'fastmail' | 'outlook' | 'other';

/** An IMAP or SMTP server. `none` only for a server on this machine. */
export interface MailServer {
    host: string;
    port: number;
    security: 'tls' | 'starttls' | 'none';
}

/** An account's servers, each optional. */
export interface VaultServers {
    imap: MailServer | null;
    smtp: MailServer | null;
    caldav: string | null;
    carddav: string | null;
}

/** A plugin, as the Vault's screen names it. */
export interface VaultPluginView {
    id: string;
    name: string;
    icon: string;
}

/** An earlier version of an account (never its content). */
export interface VaultHistoryView {
    version: number;
    at: string;
    why: 'changed' | 'deleted' | 'restored' | 'signedIn';
}

/** An account of the Vault: never its secret. */
export interface VaultAccountView {
    id: string;
    name: string;
    email: string;
    fromName: string | null;
    user: string | null;
    provider: VaultProvider;
    servers: VaultServers;
    uses: VaultUse[];
    signIn: 'password' | 'google';
    /** Google refused its sign-in: Sign in with Google again. */
    needsReconnect: boolean;
    createdAt: string;
    updatedAt: string;
    usedAt: string | null;
    deletedAt: string | null;
    history: VaultHistoryView[];
}

/** A Sign in with Google waiting for Google's answer. */
export interface VaultSignInView {
    id: string;
    url: string;
    account: string | null;
    expiresAt: string;
}

/** The lock. */
export interface VaultStateView {
    locked: boolean;
    passphrase: boolean;
    /** `vault.lockAfter` in milliseconds, or null. */
    lockAfter: number | null;
    /** Unlocking waits until then, after too many wrong passphrases. */
    lockedOutUntil: string | null;
}

/** `GET /system/vault`. */
export interface VaultView {
    state: VaultStateView;
    accounts: VaultAccountView[];
    deleted: VaultAccountView[];
    /** Whether Sign in with Google is offered (`accounts.google` is set up). */
    google: boolean;
    signIn: VaultSignInView | null;
}

/** A choice a plugin keeps for an account: Mail's watch, Calendar's calendars. */
export type AccountChoice = { key: string; label: string; kind: 'bool'; value: boolean } | { key: string; label: string; kind: 'set'; value: string[]; options: string[]; noneMeans: string };

/** A plugin's choices for an account. */
export interface VaultPluginChoices {
    plugin: VaultPluginView;
    choices: AccountChoice[];
}

/** `GET /system/vault/:id`. */
export interface VaultAccountPage {
    account: VaultAccountView;
    choices: VaultPluginChoices[];
}

/** `POST /system/vault/discover`'s answer. */
export interface VaultDiscovery {
    email: string;
    source: 'list' | 'autoconfig' | 'ispdb' | 'dns' | 'none';
    provider: VaultProvider;
    /** The domain's mail is Google's or Microsoft's (Workspace, Microsoft 365). */
    hostedBy: 'google' | 'microsoft' | null;
    servers: VaultServers;
    uses: VaultUse[];
    user: string | null;
    signIns: ('appPassword' | 'password' | 'google')[];
    appPasswordUrl: string | null;
    /** Nothing found without Thunderbird's list: ask whether it may be asked (only the domain is sent). */
    askIspdb: boolean;
}

/** An account as typed. `password` left out: the account's own is kept (a change). `force`: saved without trying. */
export interface VaultAccountInput {
    name: string;
    email: string;
    fromName?: string | null;
    user?: string | null;
    provider?: VaultProvider;
    servers: VaultServers;
    uses: VaultUse[];
    password?: string;
    force?: boolean;
}

/** `POST /system/vault/account/try`: `id`, a saved account being changed. */
export type VaultTry = Omit<VaultAccountInput, 'force'> & { id?: string };

/** One check of a try. `key` is an i18n key with `params`. */
export interface VaultCheck {
    plugin: VaultPluginView | null;
    server: string;
    ok: boolean;
    key: string;
    params: Record<string, string | number>;
}

export interface VaultTryResult {
    ok: boolean;
    checks: VaultCheck[];
}

/** An account saved (`id`), or not because its try failed (`id` null). */
export interface VaultSaved {
    id: string | null;
    tried: VaultTryResult | null;
}

/** `POST /system/vault/account/google`: for `account`, or a new one, asking for `uses`. */
export interface VaultGoogleStart {
    account?: string;
    uses: VaultUse[];
}

/** A Google sign-in started: `opened`, in Jarvis's browser; else open `url` here. */
export interface VaultSignInStarted {
    signIn: string;
    url: string;
    opened: boolean;
}

/** GET /plugin: the plugins running (docs/plugins.md). */
export interface PluginList {
    plugins: string[];
}

/** PUT /plugin/:id: a plugin on or off (`plugins.<id>.enabled` in the config file). */
export interface PluginUpdate {
    enabled: boolean;
}

/** Something the owner can do to a provider from the Tools screen: a button. */
export interface ProviderAction {
    id: string;
    /** An i18n key for its label: `plugin.browser.open`. */
    key: string;
    /** An i18n key for its tooltip. */
    hint?: string;
}

/** Something a provider reports about itself (a search API used up, or how much it was used): an i18n key and its values. */
export interface ToolNotice {
    /** An i18n key: `assistant.tool.searchRefused`. */
    key: string;
    params: Record<string, string | number>;
    /** `warning`: something isn't working; `info`: how it is going. */
    level: 'info' | 'warning';
    /** Since when (ISO), when it says. */
    since: string | null;
}

/** A problem with the MCP servers: by path in the config file (`tools.mcp[0].id`), or an MCP server's folder (`mcp/weather`). */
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

/** Body of `PUT /assistant/tool/:name`: `null` puts an MCP tool's effect or external back to what it declares. */
export interface ToolUpdate {
    enabled?: boolean;
    effect?: ToolEffect | null;
    external?: boolean | null;
    /** `null`: as the tool says. */
    ask?: ToolAsk | null;
}

/** `POST /assistant/tool/reload`. */
export interface ToolReloaded {
    success: true;
    issues: ToolIssue[];
}

/** Where a notification came from (docs/notifications.md). */
export interface NotificationSource {
    kind: 'conversation' | 'schedule' | 'script' | 'test' | 'system';
    id?: Id;
    /** A schedule's: when this run was due (ISO). */
    due?: string;
}

/** One send of a notification on a channel: the first, or a repeat. */
export interface NotificationSendRecord {
    at: string;
    channel: string;
    ok: boolean;
    error?: string;
    refs?: string[];
}

export type NotificationStatus = 'sending' | 'delivered' | 'failed' | 'waiting' | 'snoozed' | 'acknowledged' | 'expired' | 'cancelled';

/** A notification to the owner (docs/notifications.md). Dates are ISO strings; `repeat.every` is in ms. */
export interface Notification {
    _id: Id;
    createdAt: string;
    title: string;
    text: string;
    repeat: { every: number; times: number } | null;
    /** It rings (a timer, an alarm): ⏹ Stop rather than ✓ Got it. */
    ring: boolean;
    /** How long Snooze puts it off (ms); null: no Snooze. */
    snooze: number | null;
    /** Where the sends of its current round start (a snooze starts a new one). */
    round: number;
    /** No Jarvis screen was open when it was sent: shown "while you were away". */
    away: boolean;
    source: NotificationSource;
    status: NotificationStatus;
    sends: NotificationSendRecord[];
    nextAt: string | null;
    endedAt: string | null;
    acknowledgedVia: string | null;
}

/** A channel notifications go out on (Telegram), as the screen shows it. */
export interface NotificationChannelView {
    id: string;
    name: string;
    icon: string;
    status: 'ready' | 'off' | 'failed';
    error: string | null;
    target: string | null;
    lastStranger: { chatId: string; name: string; at: string } | null;
}

/** GET /assistant/notification. */
export interface NotificationListView {
    notifications: Notification[];
    waiting: number;
    channels: NotificationChannelView[];
}

/** POST /assistant/notification. `every` is a duration ("5min") or ms; `every` or `times` alone imply `untilAcknowledged`. */
export interface NotificationSend {
    text: string;
    title?: string;
    untilAcknowledged?: boolean;
    every?: string | number;
    times?: number;
}

export type ScheduleKind = 'timer' | 'alarm' | 'reminder' | 'task' | 'script';

/** When a script schedule tells you (docs/scripts.md, On a schedule). */
export type ScheduleNotifyOn = 'failure' | 'output' | 'always' | 'never';

/** A timer, alarm, reminder or task (docs/schedules.md). Dates are ISO strings; durations are ms. */
export interface Schedule {
    _id: Id;
    createdAt: string;
    updatedAt: string;
    kind: ScheduleKind;
    title: string;
    message: string;
    instructions: string;
    start: string;
    repeat: { every: 'minute' | 'hour' | 'day' | 'week' | 'month' | 'year'; interval?: number; days?: string[]; until?: string } | null;
    /** The next time it goes off; null: done, or a paused timer. */
    next: string | null;
    enabled: boolean;
    /** A timer's length, and what was left when it was paused. */
    duration: number | null;
    pausedLeft: number | null;
    notify: { untilAcknowledged: boolean; every?: number; times?: number };
    snooze: number;
    agent: Id | null;
    allowChanges: boolean;
    conversationId: Id | null;
    /** A script schedule's: the script's name ('' otherwise), its arguments, when to tell you, its failures in a row (five pause it). */
    script: string;
    args: string[];
    notifyOn: ScheduleNotifyOn;
    failures: number;
    source: { kind: 'conversation' | 'screen'; id?: Id };
    last: { at: string; result: 'sent' | 'late' | 'skipped' | 'failed' | 'quiet'; note?: string; notificationId?: Id; runId?: Id } | null;
    /** "every weekday at 06:45"; null when it doesn't repeat. */
    repeatText: string | null;
    /** Its notification ringing or waiting now. */
    ringing: { notificationId: Id; status: 'waiting' | 'snoozed' } | null;
}

/** GET /assistant/schedule. */
export interface ScheduleListView {
    schedules: Schedule[];
}

/** PUT /assistant/schedule/:id. `add` is ms. */
export interface ScheduleUpdate {
    enabled?: boolean;
    pause?: boolean;
    resume?: boolean;
    add?: number;
}

/** What a script needs, as its header says (docs/scripts.md, The header). */
export interface ScriptNeeds {
    programs: string[];
    network: boolean;
    timeoutMs: number;
    memoryMb: number;
}

export type ScriptRunKind = 'script' | 'oneoff' | 'command';
export type ScriptRunStatus = 'queued' | 'running' | 'done' | 'failed' | 'timeout' | 'output' | 'stopped' | 'refused';

/** What a run changed in the allowed folders, by path in the workspace. */
export interface ScriptChanges {
    created: string[];
    changed: string[];
    deleted: string[];
    inPlace: string[];
}

/** A run of a script, a one-off or a command (docs/scripts.md, The run's record). Dates are ISO strings. */
export interface ScriptRun {
    _id: Id;
    kind: ScriptRunKind;
    /** The script's name; '' for a one-off or a command. */
    script: string;
    /** A one-off's code, or a command's line; null for a script. */
    code: string | null;
    codeHash: string;
    args: string[];
    by: { kind: 'conversation' | 'screen' | 'schedule'; id?: Id };
    needs: { programs: string[]; network: boolean; destructive: boolean; classified: boolean };
    approval: { how: 'none' | 'rules' | 'once' | 'always' | 'screen'; rules: Id[] };
    readOutside: boolean;
    status: ScriptRunStatus;
    exitCode: number | null;
    queuedAt: string;
    startedAt: string | null;
    endedAt: string | null;
    durationMs: number | null;
    /** The start of its output, and the end of its errors. */
    output: string;
    errors: string;
    changes: ScriptChanges;
    /** Whether Undo can bring the folders back; when it was undone; how the snapshot went. */
    undo: { kept: boolean; undoneAt: string | null; note: string; files: number; ms: number | null };
    /** Why it was refused or stopped, in words. */
    note: string;
    notificationId: Id | null;
}

/** A rule you gave with Always: a program for commands and scripts, or a script's network. */
export interface ScriptRule {
    _id: Id;
    kind: 'program' | 'script';
    name: string;
    network: boolean;
    at: string;
    by: { kind: 'conversation' | 'screen'; id?: Id };
    lastUsedAt: string | null;
    uses: number;
}

/** An allowed folder, in the workspace; `undoBytes` is the space held by the undo snapshots. */
export interface ScriptFolder {
    _id: Id;
    path: string;
    access: 'read' | 'write';
    at: string;
    undoBytes: number;
}

/** A script's schedule, as the script lists it. */
export interface ScriptSchedule {
    id: Id;
    title: string;
    next: string | null;
    repeat: string;
    notifyOn: string;
    enabled: boolean;
}

/** A saved script (docs/scripts.md, Routes). */
export interface ScriptView {
    name: string;
    /** `scripts/extract-audio.ts`. */
    path: string;
    language: 'ts' | 'js';
    description: string;
    args: { name: string; description: string; optional: boolean }[];
    needs: ScriptNeeds;
    /** What has no rule yet: Run asks to allow it. */
    missing: { programs: string[]; network: boolean };
    changedSinceAllowed: boolean;
    problems: string[];
    running: ScriptRun | null;
    last: ScriptRun | null;
    schedules: ScriptSchedule[];
    bytes: number;
    updatedAt: string;
}

/** GET /assistant/script. */
export interface ScriptListView {
    scripts: ScriptView[];
    folders: ScriptFolder[];
    sandbox: { ok: boolean; error: string | null };
}

/** GET /assistant/script/:name. */
export interface ScriptDetailView {
    script: ScriptView;
    code: string;
    versions: { id: string; at: string; bytes: number }[];
}

/** POST /assistant/script/:name/run. `always`: save what it needs as rules (the default). */
export interface ScriptRunInput {
    args?: string[];
    always?: boolean;
}

/** GET /assistant/script/run. */
export interface ScriptRunQuery {
    script?: string;
    kind?: ScriptRunKind;
    limit?: number;
}

/** POST /assistant/script/run/:id/undo. */
export interface ScriptUndoResult {
    restored: string[];
    deleted: string[];
    skipped: string[];
}

/** A heading of a to-do list (docs/todos.md). */
export interface TodoHeading {
    _id: Id;
    name: string;
}

/** A to-do list: Home, Work… (docs/todos.md). Dates are ISO strings. */
export interface TodoList {
    _id: Id;
    createdAt: string;
    updatedAt: string;
    name: string;
    /** One emoji, or empty. */
    icon: string;
    /** Its to-dos go into the master. */
    inMaster: boolean;
    sort: TodoSort;
    /** In order. */
    headings: TodoHeading[];
    /** Its place in the right-hand panel (dragged). */
    order: number;
    /** How many to-dos are open, and how many of those are overdue. */
    open: number;
    overdue: number;
}

export interface TodoStep {
    title: string;
    done: boolean;
}

/** A to-do (docs/todos.md). Dates are ISO strings; `due.day` is a `YYYY-MM-DD` day. */
export interface Todo {
    _id: Id;
    createdAt: string;
    updatedAt: string;
    listId: Id;
    /** null: at the top of the list, under no heading. */
    headingId: Id | null;
    title: string;
    notes: string;
    steps: TodoStep[];
    priority: TodoPriority;
    due: TodoDue | null;
    pinned: boolean;
    /** Its place in the master: by its list, always, or never. */
    master: 'auto' | 'show' | 'hide';
    done: boolean;
    doneAt: string | null;
    /** Who made it: on the screen, in a conversation (its id), or brought over from v1. */
    createdBy: { kind: 'screen' | 'conversation' | 'import'; id?: Id };
    /** Its stage's id (docs/todos.md, Stages); null: in no stage. One no longer in the stages counts as none. */
    stage: string | null;
    /** When it entered its stage. */
    stageAt: string | null;
    /** What it waits on, or where it got to. */
    stageNote: string;
    /** Its place in its stage's column. */
    stageOrder: number;
    /** How long it should take, in minutes. */
    estimate: number | null;
    /** Its place among the to-dos its list's sort can't tell apart (dragged); null: by when it was made. */
    order: number | null;
}

/** A to-do in the master: with its list's and heading's names. */
export interface TodoMasterItem extends Todo {
    listName: string;
    listIcon: string;
    headingName: string | null;
}

/** GET /assistant/todo/list. */
export interface TodoListsView {
    lists: TodoList[];
}

/** GET /assistant/todo/list/:id: the list, and its to-dos: open ones in the list's order, then done ones. */
export interface TodoListDetail {
    list: TodoList;
    todos: Todo[];
}

/** GET /assistant/todo/master: its parts in order (empty ones too), and the lists. */
export interface TodoMasterView {
    parts: { part: TodoMasterPart; todos: TodoMasterItem[] }[];
    lists: TodoList[];
}

/**
 * PUT /assistant/todo/list/:id. `headings` is the whole list, in order: one with an `_id` is kept (and renamed), one
 * without is new, one left out is deleted (its to-dos move to the top of the list).
 */
export interface TodoListUpdate {
    name?: string;
    icon?: string;
    inMaster?: boolean;
    sort?: TodoSort;
    headings?: { _id?: Id; name: string }[];
}

/** POST /assistant/todo/item. */
export interface TodoCreate {
    listId: Id;
    headingId?: Id | null;
    title: string;
    notes?: string;
    steps?: TodoStep[];
    priority?: TodoPriority;
    due?: TodoDue | null;
    pinned?: boolean;
    master?: Todo['master'];
}

/** PUT /assistant/todo/item/:id: any of its fields; `listId` and `headingId` move it; `stage` puts it in a stage (last), or back in its list (null). */
export interface TodoUpdate extends Partial<TodoCreate> {
    done?: boolean;
    stage?: string | null;
    stageNote?: string;
    estimate?: number | null;
}

/** POST /assistant/todo/item/:id/move: dragged in a list. `index`: its place among the heading's open to-dos, as shown without it. */
export interface TodoMove {
    listId?: Id;
    headingId?: Id | null;
    index?: number;
}

/** POST /assistant/todo/item/:id/stage: moved on the board. `index`: its place in the column, as shown without it (none: last). */
export interface TodoStageMove {
    stage: string | null;
    index?: number;
    note?: string;
}

/** A column of the Now board: a stage, its open to-dos in order, and their estimates added up (minutes). */
export interface TodoColumn {
    stage: TodoStage;
    todos: TodoMasterItem[];
    minutes: number;
}

/** GET /assistant/todo/now: the Now board, and the lists. */
export interface TodoBoardView {
    columns: TodoColumn[];
    lists: TodoList[];
}

/** GET /assistant/todo/stages: the stages, each with how many open to-dos it holds. */
export interface TodoStagesView {
    stages: (TodoStage & { count: number })[];
}

/**
 * PUT /assistant/todo/stages: all of them, in order; one without an `id` is new. One left out that holds to-dos needs
 * `confirm` (`409 api.todo.stageInUse` without): they go back to their lists, in the same change.
 */
export interface TodoStagesUpdate {
    stages: { id?: string; name: string; icon?: string; limit?: number | null }[];
    confirm?: boolean;
}

/** A skill: how to do a task (docs/skills.md). Dates are ISO strings. */
export interface Skill {
    _id: Id;
    name: string;
    /** An emoji; '' for none. */
    icon: string;
    /** What it is for: the model reads it to decide when to load the skill. */
    description: string;
    /** The rules, in Markdown, with any templates in fenced blocks. */
    instructions: string;
    /** The tools it needs, by full name. It gets only those its agent has. */
    tools: string[];
    /** Its whole text in the system prompt from the start, rather than loaded when needed. */
    alwaysLoad: boolean;
    createdAt: string;
    updatedAt: string;
}

/** `GET /assistant/skill`: every skill, by name. */
export interface SkillListView {
    skills: Skill[];
}

/** Body of `POST /assistant/skill`. */
export interface SkillCreate {
    name: string;
    icon?: string;
    description?: string;
    instructions?: string;
    tools?: string[];
    alwaysLoad?: boolean;
}

/** Body of `PUT /assistant/skill/:id`: any of the fields. */
export type SkillUpdate = Partial<SkillCreate>;

/** The longest instructions, in characters. */
export const SKILL_TEXT_MAX = 20_000;

/** Who made a change to a memory, and in which conversation (when Jarvis did, in one). */
export interface MemorySource {
    by: MemoryBy;
    conversationId?: Id;
}

/** What a memory holds that can change. */
export interface MemoryFields {
    /** One self-contained sentence. */
    text: string;
    kind: MemoryKind;
    /** One or two words that group it; '' for none. */
    topic: string;
    mode: MemoryMode;
    /** The agents it is for, by id; empty: every agent. */
    agents: Id[];
    /** The last day it holds (`YYYY-MM-DD`); after it the memory is expired. Null: no end. */
    until: string | null;
    enabled: boolean;
}

/** One entry of a memory's history: a version of the memory, as that change made it, with who made it. Never trimmed. */
export interface MemoryVersion extends MemoryFields {
    /** The memory's version, from 1: what Restore names. */
    version: number;
    at: string;
    action: MemoryAction;
    by: MemoryBy;
    conversationId?: Id;
    /** Whether the memory was deleted in this version. */
    deleted: boolean;
}

/** `GET /assistant/memory/:id/history`: every version, oldest first. */
export interface MemoryHistoryView {
    versions: MemoryVersion[];
}

/** What Jarvis is told to remember (docs/memory.md). Dates are ISO strings. */
export interface Memory extends MemoryFields {
    _id: Id;
    /** Who first saved it. */
    source: MemorySource;
    /** When it was deleted; null: it is there. A deleted memory is kept, and can be restored. */
    deletedAt: string | null;
    createdAt: string;
    updatedAt: string;
}

/** How full the prompt's block of memories is, and what is not in it. */
export interface MemoryBudget {
    /** Characters in the block. */
    used: number;
    limit: number;
    facts: MemoryFacts;
    /** Rules and always-on memories that don't fit: never sent. */
    notSent: Id[];
    /** Facts left out of the block (looked up instead). */
    leftOut: Id[];
    /** Memories whose `until` has passed. */
    expired: Id[];
}

/** `GET /assistant/memory`: the memories (newest change first), the deleted ones, and the budget. */
export interface MemoryListView {
    memories: Memory[];
    deleted: Memory[];
    budget: MemoryBudget;
}

/** Body of `POST /assistant/memory`. */
export interface MemoryCreate {
    text: string;
    kind: MemoryKind;
    topic?: string;
    /** Absent: the kind's own mode. */
    mode?: MemoryMode;
    agents?: Id[];
    until?: string | null;
    enabled?: boolean;
}

/** Body of `PUT /assistant/memory/:id`: any of the fields. */
export type MemoryUpdate = Partial<MemoryCreate>;

/** A conversation with all its messages (`GET /assistant/conversation/:id`). */
export interface Conversation {
    _id: Id;
    /** Empty until named: show the first message instead. */
    title: string;
    pinned: boolean;
    createdAt: string;
    /** When its last message was added, or it was renamed. */
    updatedAt: string;
    /** The model that replies (`<engine>/<model>`); absent: the agent's model, else the default. */
    model?: string;
    /** The agent that replies; absent (or deleted): the default agent. */
    agent?: Id;
    /** How hard the model thinks; absent: the agent's, else the model's default. */
    effort?: Effort;
    /** The temperature; absent: the agent's, else the model's. */
    temperature?: number;
    messages: ConversationMessage[];
}

/** A conversation in the list (`GET /assistant/conversation`): no messages. */
export interface ConversationSummary {
    _id: Id;
    title: string;
    pinned: boolean;
    createdAt: string;
    updatedAt: string;
    messageCount: number;
    /** The first message from the user, on one line and cut; empty when there is none. */
    preview: string;
}

/**
 * Body of `POST /assistant/conversation/:id/message`: the message, the files with it (added first, by id), the
 * dictations it was spoken in (by id: it is marked as spoken), the screen it was sent from (the bubble), and whether to speak the reply. The text may be empty when
 * there are files.
 */
export interface ConversationMessageCreate {
    text: string;
    attachments?: Id[];
    dictations?: Id[];
    screen?: ScreenContext;
    /** Hands-free: who said it when not the owner, and what others said nearby. */
    speaker?: MessageSpeaker;
    voice?: MessageVoice;
    heard?: HeardLine[];
    /** A form answered after its call expired (docs/a2ui.md): the call, and the answer. */
    form?: { callId: string; action: A2uiAction };
    speak?: boolean;
}

/** Who said a message, when someone the owner let in said it hands-free (docs/hands-free.md, Grants). */
export interface MessageSpeaker {
    name: string;
    owner: false;
}

/**
 * The messenger a message was written on (docs/messengers.md): its id (`telegram`), its name and icon then, the message's
 * id there, and who wrote it when the owner forwarded someone else's message.
 */
export interface MessageMessenger {
    id: string;
    name: string;
    icon?: string;
    ref: string;
    forwarded?: { name: string };
}

/** The device a message was said on (docs/android.md): its id and its name then ("Pixel 6"). */
export interface MessageDevice {
    id: Id;
    name: string;
}

/**
 * A reply written for a device (docs/android.md), as the event stream's `reply` tells it: all its text, thinking and tool
 * calls so far; `done` once its text has ended (the conversation is then loaded again).
 */
export interface LiveReply {
    conversation: Id;
    text: string;
    thinking: string;
    tools: ToolCallView[];
    done: boolean;
}

/** How a message's voice matched: who, the person's name, and the match (0 to 1; to the person's clips for a person, to the owner's otherwise). */
export interface MessageVoice {
    who: 'owner' | 'person' | 'other' | 'unknown';
    name: string | null;
    score: number;
    /** Under a second of speech: a guess. */
    short: boolean;
}

/** A phrase someone else said near Jarvis since the owner's last message: who (null: a voice not known), what, when, and how close the voice was. */
export interface HeardLine {
    name: string | null;
    text: string;
    at: string;
    score?: number;
}

/** A message on the dictation socket, from the server (docs/dictation.md). */
export type DictationMessage =
    /** Listening: the recording's id, and the model (`engine/model`). */
    | { type: 'ready'; id: Id; model: string }
    /** Words recognised for good: append them. */
    | { type: 'text'; text: string }
    /** The words after those, not settled yet: they replace the last partial (empty clears it). */
    | { type: 'partial'; text: string }
    /** It failed: an i18n key and its params. The socket closes. */
    | { type: 'error'; key: string; params: Record<string, string | number> }
    /** All the text is sent. The socket closes. */
    | { type: 'done' };

/** Hands-free (docs/hands-free.md): idle, listening for the name; or in a conversation, where what is said is for Jarvis. */
export type ListenState = 'idle' | 'conversation';

/** What a heard phrase was: part of a request, a command, words not for Jarvis, or nothing to act on. */
export type PhraseUse = 'request' | 'command' | 'context' | 'ignored';

/** A clip of a known voice (docs/hands-free.md, Who is speaking): only the owner's for now. Removed ones keep `deletedAt`. */
export interface VoiceClip {
    _id: Id;
    /** Whose voice: the owner's, or a person's (by id). */
    person: 'owner' | Id;
    /** What was said in it. */
    text: string;
    /** The microphone it was recorded with; null when unknown. */
    device: string | null;
    /** Its speech, in seconds. */
    seconds: number;
    /** How close it was to the clips before it; null for the first. */
    similarity: number | null;
    /** The hands-free phrase it was taken from (its recording); null for a training clip. */
    recording: Id | null;
    createdAt: string;
    deletedAt: string | null;
}

/** Letting a person ask Jarvis things: once (their next request), or until revoked. */
export type GrantKind = 'once' | 'always';

/** What changed about a person. */
export type PersonAction = 'created' | 'renamed' | 'deleted' | 'restored' | 'granted' | 'revoked' | 'used' | 'merged' | 'unmerged' | 'ignored' | 'unignored';

/** Where a person was merged: into the owner, or another person. */
export type MergeTarget = 'owner' | Id;

/**
 * A person Jarvis knows by voice, other than the owner (docs/scribe.md, Speakers). A voice that matched nobody becomes one,
 * numbered ("Speaker 3", `named` false) until named. Deleted ones keep `deletedAt`; every change is in `history`.
 */
export interface Person {
    _id: Id;
    name: string;
    /** Their speaker number, when Jarvis made them from a voice; null when named from the start. */
    number: number | null;
    /** Named by the owner; false while "Speaker N". */
    named: boolean;
    /** Merged into the owner or another person: shown and matched as them. */
    mergedInto: MergeTarget | null;
    /** Ignored: still recognised, but hidden and not given to the model. */
    ignoredAt: string | null;
    grant: { kind: GrantKind; at: string } | null;
    createdAt: string;
    deletedAt: string | null;
    history: { at: string; action: PersonAction; name: string; grant?: GrantKind | null; into?: string; by: 'user' | 'jarvis' }[];
}

/** A person with their clips, as AI → People shows them. */
export interface PersonView extends Person {
    clips: VoiceClip[];
    /** When their voice was last heard, in the last three days. */
    lastHeard: string | null;
}

/** A phrase heard lately: its recording (a dictation id, to play and to name it), words, when, and who. */
export interface HeardPhrase {
    recording: Id;
    text: string;
    at: string;
    who: SpeakerTag['who'];
    name: string | null;
}

/** Naming voices heard: their phrases (recordings) become a person's clips. */
export interface NamePhrases {
    name: string;
    recordings: Id[];
}

/** Changing a person: their name, their grant (null ends it), or ignoring them. */
export interface PersonUpdate {
    name?: string;
    grant?: GrantKind | null;
    ignored?: boolean;
}

/** A training recording: the dictation of a sentence read aloud. */
export interface TrainClip {
    dictation: Id;
    text?: string;
    device?: string | null;
}

/** What a training recording came to: a clip, or why not. */
export type TrainResult = { kept: true; clip: VoiceClip } | { kept: false; reason: 'tooShort' | 'notSame' | 'noModel'; similarity: number | null; seconds: number };

/** AI → People. */
export interface PeopleView {
    /** Voices can be told apart (the voiceprint model is there). */
    enabled: boolean;
    /** Where the voiceprint model is looked for (in the data folder). */
    modelFile: string;
    /** The voice match threshold. */
    threshold: number;
    /** The owner's clips, newest first, removed ones too. */
    clips: VoiceClip[];
    /** The people, deleted ones too. */
    people: PersonView[];
    /** Phrases heard lately whose voice matched nobody, newest first: to name. */
    unknown: HeardPhrase[];
    /** Jarvis's own voice, once learned: the voice and model it was learned from. */
    jarvis: { voice: string | null; model: string | null } | null;
}

/** Who said a phrase, as hands-free tells it. */
export interface SpeakerTag {
    who: 'owner' | 'person' | 'jarvis' | 'other' | 'unknown';
    /** The person, when it is one: may they make requests now. */
    person: { _id: Id; name: string; granted: boolean; ignored: boolean } | null;
    /** How close to the closest person's clips; null when there are none. */
    match: number | null;
    /** How close to the owner's clips; null when there are none or no voiceprint. */
    owner: number | null;
    /** How close to Jarvis's own voice; null when it isn't known. */
    jarvis: number | null;
    /** Under a second of speech: a guess. */
    short: boolean;
}

/** What is being said in the browser: nothing, something, or something held (paused). */
export type ListenPlayback = 'idle' | 'playing' | 'paused';

/** What to do to what Jarvis is saying: pause it (a quick fade) or go on, stop it (and the reply being written), or say the last reply again. */
export type PlaybackAction = 'pause' | 'resume' | 'stop' | 'repeat';

/** How a hands-free conversation starts and ends (docs/hands-free.md, Modes): Jarvis's name, a button pressed to wake and to sleep, or held while you speak. */
export type ListenMode = 'wake' | 'button' | 'hold';

/** Why Jarvis went to sleep: the button, a dismissal ("that's all"), or the safety timer. */
export type AsleepReason = 'pressed' | 'dismissed' | 'timer';

/** A message on the hands-free socket, from the browser. */
export type ListenClientMessage =
    | { type: 'activity'; writing: boolean; playback: ListenPlayback }
    /** A sentence Jarvis is about to say; a reply's (`reply`) is a line of the transcript too (docs/scribe.md). */
    | { type: 'saying'; text: string; reply?: boolean }
    | { type: 'addressed' }
    | { type: 'stop' }
    /** The mode this device chose: it overrides `listen.mode`. */
    | { type: 'mode'; mode: ListenMode }
    /** The button pressed to wake (`button`), or held (`hold`); in `wake` mode, as `addressed`. */
    | { type: 'wake' }
    /** Pressed again (`button`): the phrase under way is dropped and the conversation ends. */
    | { type: 'sleep' }
    /** Let go (`hold`): the phrase ends now and the turn is sent. */
    | { type: 'release' };

/** A message on the hands-free socket, from the server (docs/hands-free.md). */
export type ListenMessage =
    /** Listening, with this speech-to-text model. */
    | { type: 'ready'; model: string }
    /**
     * Where things stand, when the conversation ends unless followed up, the mode, awake or asleep, and the key that is the
     * button. To a paired device, also what Jarvis is doing for it (`activity`), sent again whenever that changes.
     */
    | { type: 'state'; state: ListenState; nameOnly: boolean; followUpEndsAt: number | null; mode: ListenMode; awake: boolean; key: string; activity?: DeviceActivity }
    /** Jarvis went to sleep (`button`, `hold`): the falling chime, and the microphone closed. */
    | { type: 'asleep'; why: AsleepReason }
    /** Someone started or stopped talking. */
    | { type: 'speech'; on: boolean }
    /** The words of the phrase being said, so far. */
    | { type: 'hearing'; text: string }
    /** A phrase ended: its words, what it was, and its recording when kept. */
    | { type: 'heard'; text: string; use: PhraseUse; recording: Id | null; speaker: SpeakerTag | null }
    /** Send this to Jarvis, with the recordings it was said in. */
    | { type: 'request'; text: string; recordings: Id[]; speaker?: MessageSpeaker; voice?: MessageVoice; heard: HeardLine[] }
    /** Say "Yes?", "Okay.", "Meeting ended." or "Going to sleep.". */
    | { type: 'say'; what: 'yes' | 'okay' | 'ended' | 'sleeping' }
    /** Start a new conversation. */
    | { type: 'new' }
    /** Do this to what Jarvis is saying. */
    | { type: 'playback'; action: PlaybackAction }
    /** One phrase went wrong; listening goes on. */
    | { type: 'warning'; key: string; params: Record<string, string | number> }
    /** It failed; the socket closes. */
    | { type: 'error'; key: string; params: Record<string, string | number> };

/** Speech Jarvis sends a paired device on the listen socket (docs/android.md, The socket, for the phone): 24 kHz mono 16-bit PCM, 100 ms a message. */
export const DEVICE_SPEECH_RATE = 24_000;

/**
 * What Jarvis is doing for a paired device, on its `state` (docs/android.md, The socket, for the phone): asleep with nothing
 * under way, awake and waiting for words, writing a reply with nothing yet said of it, or saying something until the phone
 * has played it all.
 */
export type DeviceActivity = 'idle' | 'listening' | 'thinking' | 'speaking';

/** A message of the conversation, as a device shows it: who, the text (Markdown), cut for a phone, and the device it was said on, if any ("📱 Pixel 6"). */
export interface DeviceMessage {
    id: Id;
    role: ConversationRole;
    text: string;
    device?: MessageDevice;
}

/** The conversation a device talks into (the last opened): its id and its name (the first message, cut, while it has none). */
export interface DeviceConversation {
    id: Id;
    title: string;
}

/** What a phone's notification is (docs/android.md, Notifications). */
export type DeviceAlertKind = 'timer' | 'alarm' | 'reminder' | 'message';

/** What the phone's ⏹ Stop, 💤 Snooze and ✓ Got it send (`alert`). */
export type DeviceAlertAction = 'stop' | 'snooze' | 'ack';

/** A timer or alarm due in the next day (`upcoming`): `id` is `s:<schedule>:<due, epoch ms>`, as the `notify` of its ringing. */
export interface DeviceUpcomingAlarm {
    id: string;
    kind: 'timer' | 'alarm';
    title: string;
    /** Epoch ms. */
    at: number;
}

/** What a paired device sends on the listen socket, besides the browser's `wake`, `sleep`, `release`, `mode`, `addressed` and `stop` (docs/android.md). */
export type DeviceClientMessage =
    | { type: 'hello'; app?: string; firmware?: string; gated?: boolean }
    | { type: 'playback'; state: ListenPlayback }
    /** `stop`: what is said and the reply being written stop for good (the phrase "stop" holds it instead); `continue`, `repeat`: as "go on", "say that again". */
    | { type: 'control'; action: 'stop' | 'continue' | 'repeat' }
    | { type: 'new' }
    | { type: 'answer'; id: string; yes: boolean }
    | { type: 'conversation' }
    | { type: 'alert'; id: string; action: DeviceAlertAction };

/** What Jarvis sends only to a paired device, besides the browser's messages but `request`, `new` and `say { what }` (docs/android.md). */
export type DeviceMessageFromServer =
    | { type: 'welcome'; device: { id: Id; name: string }; mode: ListenMode; awake: boolean; appVersion: string | null; conversation: DeviceConversation | null; messages: DeviceMessage[] }
    | { type: 'conversation'; conversation: DeviceConversation | null; messages: DeviceMessage[] }
    | { type: 'reply'; conversation: Id; text: string; done: boolean }
    | { type: 'say'; begin: { seq: number; text: string } }
    | { type: 'say'; end: { seq: number } }
    | { type: 'ask'; id: string; text: string }
    | { type: 'answered'; id: string; yes: boolean | null }
    /** A workspace image the messages or the reply show: its type and bytes (base64), or `missing` (not there, not an image, too large). */
    | { type: 'image'; path: string; mime: string; data: string }
    | { type: 'image'; path: string; missing: true }
    | { type: 'notify'; id: string; kind: DeviceAlertKind; title: string; text: string; ring: boolean; ack: boolean; snooze: number | null; at: number }
    | { type: 'finished'; id: string }
    | { type: 'upcoming'; alarms: DeviceUpcomingAlarm[] };

/** The dictation socket's audio: 16 kHz mono 16-bit little-endian PCM. */
export const DICTATION_SAMPLE_RATE = 16_000;

/** A spoken sentence of a reply: 16-bit little-endian PCM, base64. */
export interface ReplyAudio {
    /** 0, 1, 2…: the order to play them in. */
    seq: number;
    rate: number;
    channels: number;
    pcm: string;
    /** What it says. */
    text: string;
}

/** Body of `POST /assistant/conversation`: the first message, and the agent, model, effort and temperature to reply with (absent: the defaults). */
export interface ConversationCreate extends ConversationMessageCreate {
    model?: string;
    agent?: Id;
    effort?: Effort;
    temperature?: number;
}

/**
 * Body of `PUT /assistant/conversation/:id`: a rename, a pin, another model, effort or temperature (`null` clears them), or
 * another agent (which clears the model, effort and temperature, unless they come with it).
 */
export interface ConversationUpdate {
    title?: string;
    pinned?: boolean;
    model?: string;
    agent?: Id;
    effort?: Effort | null;
    temperature?: number | null;
}

/** The conversation opened last, on any screen or device (docs/conversations.md, The last conversation opened); null: New, or none yet. */
export interface LastConversation {
    conversation: Id | null;
}

/** What a device is (docs/devices.md): a phone with the Jarvis app; a satellite later. */
export type DeviceKind = 'android' | 'satellite';

/** A paired device as AI → Devices shows it: never its token. */
export interface Device {
    _id: Id;
    kind: DeviceKind;
    name: string;
    /** The app's (or firmware's) version it last said it runs; null until it says. */
    app: string | null;
    /** The owner's voice is trained on its microphone (until then, a press on it counts as the owner). */
    voiceTrained: boolean;
    createdAt: string;
    /** When its listen socket last opened; null until it first does. */
    lastSeenAt: string | null;
    /** Its listen socket is open now. */
    online: boolean;
}

/** A pairing code (six digits, ten minutes, good once), with the two links AI → Devices draws as QR codes. */
export interface PairingCode {
    code: string;
    expireAt: string;
    /** `jarvis://pair?host=<host>&code=<code>`: opens the app, which pairs. */
    link: string;
    /** The APK's absolute address on Jarvis's public host. */
    appUrl: string;
}

/** The public exchange: the code, the phone's name, its app's version. */
export interface DevicePair {
    code: string;
    name: string;
    app?: string;
    kind?: DeviceKind;
}

/** What the exchange answers: the device token, given this once, and the device. */
export interface DevicePaired {
    success: true;
    token: string;
    device: Device;
}

/** The APK Jarvis serves (docs/devices.md, The APK): whether it is there, and its version when known. */
export interface AndroidAppInfo {
    available: boolean;
    version: string | null;
    versionCode: number | null;
}

/** What a streamed reply calls as it goes. */
export interface ReplyHandlers {
    /** The user's message is saved (not on a retry); for a new conversation, this is when its id is known. */
    saved?(message: ConversationMessage, conversationId: Id): void;
    /** More of the reply. */
    delta?(text: string): void;
    /** More of the model's thinking; a later round's starts with a blank line. */
    thinking?(text: string): void;
    /** A tool call started, or ended (docs/skills.md). */
    tool?(call: ToolCallView): void;
    /** A sentence spoken, when the reply is spoken. */
    audio?(audio: ReplyAudio): void;
    /** Speaking failed (once); the text goes on. */
    audioError?(error: ApiError): void;
}

/**
 * How a streamed reply ended: the reply, when anything was written (saved; `stopped` when cut short), and the error, when
 * it failed (the user's message is kept: `retry` asks again). A reply that failed part-way has both.
 */
export interface ReplyEnd {
    message: ConversationMessage | null;
    error: ApiError | null;
}

/**
 * What an engine is (docs/engines.md, Kinds): one of the core's (`openai`, `anthropic`, `llamacpp`, `audiocpp`) or a kind
 * a plugin brings (`basalt`; docs/engine-plugins.md). `GET /ai/engine/kinds` lists them.
 */
export type EngineKind = string;

/** An engine kind, as the Add engine form sees it (`GET /ai/engine/kinds`). */
export interface EngineKindView {
    kind: string;
    /** The plugin that brings it, and whether it is on; null for a kind of the core's. */
    plugin: { id: string; name: string; on: boolean } | null;
    apis: ('openai' | 'anthropic')[];
    /** What the form fills in for it (a plugin's kind); null for the core's, whose presets are the client's. */
    preset: { url: string; args: string[] } | null;
    /** Its models can be set up on AI → Engines → Models. */
    models: boolean;
    /** Its Models dialog can import the engine's own file. */
    import: boolean;
}

/** How an engine's API key is kept: in the Vault, named there but missing, in the config file (`apiKey`), or none. Never the key. */
export type EngineKeyState = 'vault' | 'missing' | 'config' | 'none';

/** Where an engine is in its life. `unreachable`: an engine Jarvis doesn't start that isn't answering. */
export type EngineStatus = 'stopped' | 'starting' | 'running' | 'stopping' | 'failed' | 'unreachable';

/** What a model is for: chat, speech-to-text or text-to-speech. */
export type ModelTask = 'chat' | 'stt' | 'tts';

/** A model on an engine. */
export interface EngineModelInfo {
    /** `<engine>/<model>`. */
    ref: string;
    id: string;
    name: string;
    /** The other names the engine answers to (llama.cpp's `alias`); empty for none. */
    aliases: string[];
    task: ModelTask | null;
    /** What the engine says about it; null when it doesn't. */
    state: 'loaded' | 'loading' | 'unloaded' | 'failed' | null;
    /** `engine`: reported by the running engine. `file`: from the config, or from the preset while the engine isn't running it. */
    source: 'engine' | 'file';
    /** A llama.cpp preset model: whether it is in the INI (on) or kept out of it (off). Null for any other model. */
    enabled: boolean | null;
    /** A llama.cpp preset model: whether the router loads it when it starts (`load-on-startup`). Null for any other model. */
    loadOnStartup: boolean | null;
    /** Whether it can be dictated to (docs/dictation.md): a speech-to-text model that streams, or a llama.cpp model with audio input. */
    listens: boolean;
    /** A llama.cpp preset model's default effort (docs/effort-and-sampling.md); null for none, and for any other model. */
    effort: Effort | null;
}

/** An engine's base URLs: OpenAI (`…/v1`) and, when it serves it, Anthropic. */
export interface EngineUrls {
    openai: string;
    anthropic: string | null;
}

/** One engine, as the Engines screen sees it. `startedAt` is an ISO string. */
export interface EngineView {
    id: string;
    name: string;
    kind: EngineKind;
    /** A cloud engine (docs/engines.md, Cloud engines): the provider it sends your messages to; null for one on this machine or the local network. */
    cloud: string | null;
    /** How its API key is kept. */
    key: EngineKeyState;
    /** Jarvis starts and stops it (it has a command). */
    managed: boolean;
    /** On (`enabled` in its settings). Off: never started, its models can't be chosen, not on the gateway. */
    enabled: boolean;
    /**
     * The plugin its kind needs (docs/engine-plugins.md), and whether it is on; null for a kind of the core's. Its plugin
     * off: held back as an engine turned off is, and its card says to turn the plugin on.
     */
    plugin: { id: string; name: string; on: boolean } | null;
    autoStart: boolean;
    /** llama.cpp: its models are set up on AI → Engines (a preset Jarvis writes). */
    preset: boolean;
    status: EngineStatus;
    /** Stopped as far as Jarvis knows, but its URL answers: a copy started outside Jarvis. */
    elsewhere: boolean;
    /** Running with what the file no longer says: restart to apply. */
    outdated: boolean;
    pid: number | null;
    startedAt: string | null;
    /** Why it failed: an i18n key. */
    error: string | null;
    exitCode: number | null;
    urls: EngineUrls;
    directUrls: EngineUrls;
    models: EngineModelInfo[];
}

/** A problem with the engines file, by path (`''`: the whole file). */
export interface EngineFileIssue {
    path: string;
    message: string;
    level: 'error' | 'warning';
}

/** `GET /ai/engine`: the config file the engines are in, their problems, and every engine. */
export interface EngineListView {
    issues: EngineFileIssue[];
    defaultModel: string | null;
    /** The speech models (`ai.voice`); null when not set. */
    voice: { stt: string | null; tts: string | null };
    /** The gateway, when it listens; null when it is off (or could not listen). */
    gateway: GatewayView | null;
    engines: EngineView[];
}

/** The gateway while it listens (docs/engines.md, The gateway). */
export interface GatewayView {
    /** Its base URL: an engine's is this with `/<engine id>` after it. */
    url: string;
    /** Open to the local network, not only this machine. */
    network: boolean;
    /** A client must send one of the keys in `ai.gateway.keys`. */
    keyRequired: boolean;
}

/** `GET /ai/engine/:id/log`: the log from an offset on. */
export interface EngineLogView {
    text: string;
    /** Where the next read starts: pass it as `after`. */
    offset: number;
    /** The log started over (a new start) since `after`: replace what is shown. */
    reset: boolean;
}

/** `POST /ai/engine/reload`: the file's problems now. */
export interface EngineReloaded {
    success: true;
    issues: EngineFileIssue[];
}

/**
 * An engine's settings as the dialog on AI → Engines edits them (docs/engines.md, Adding and editing engines on the screen):
 * its block in `ai.engines` as written (a `${NAME}` kept as it is), without its key. A flag may be text when the file has it so.
 */
export interface EngineSettings {
    id: string;
    name: string;
    kind: EngineKind;
    url: string;
    command?: string;
    args?: string[];
    cwd?: string;
    modelDir?: string;
    env?: Record<string, string>;
    apis?: ('openai' | 'anthropic')[];
    enabled?: boolean | string;
    gateway?: boolean | string;
    preset?: boolean | string;
    autoStart?: boolean | string;
    startTimeout?: string;
}

/** How a block's key is kept: in the Vault, named there but missing, a `${NAME}` from .env (`ref`), written out in the file, or none. */
export interface EngineSettingsKey {
    state: 'vault' | 'missing' | 'env' | 'file' | 'none';
    ref: string | null;
}

/** `GET /ai/engine/:id/settings`: the engine's block, and how its key is kept. */
export interface EngineSettingsView {
    settings: EngineSettings;
    key: EngineSettingsKey;
}

/** `POST /ai/engine`, `PUT /ai/engine/:id`, `DELETE /ai/engine/:id`: done, with the warnings left in the file. */
export interface EngineSaved {
    success: true;
    issues: EngineFileIssue[];
}

/** `POST /ai/engine/test`: whether the engine answered its model list, how many models, and why not (an i18n key and its params). */
export interface EngineTestResult {
    ok: boolean;
    models: number;
    error: string | null;
    params: Record<string, string | number>;
}

/**
 * One row of a model's settings. A setting: the argument without its dashes (`ctx-size`), its value (empty for a flag),
 * on or off. A header (`header: true`) separates groups of settings: no argument, its name in `value`.
 */
export interface LlamaParam {
    key: string;
    value: string;
    enabled: boolean;
    header?: boolean;
}

/** One model of a llama.cpp router preset. */
export interface LlamaModel {
    /** Its identity here, the INI section, and the `id` the router reports. Unique (whatever the case). */
    name: string;
    /** llama.cpp's `alias` argument: another name a client may ask for. Empty for none; several are comma-separated. */
    alias: string;
    /** The .gguf file: absolute, or relative to the engine's `modelDir`. */
    model: string;
    /** The multimodal projector file; empty for none. */
    mmproj: string;
    notes: string;
    /** Off: kept, but left out of the INI. */
    enabled: boolean;
    params: LlamaParam[];
    /** Its default effort (docs/effort-and-sampling.md): Jarvis's own setting, not written to the INI. Absent: none. */
    effort?: Effort;
}

/** `GET /ai/engine/:id/preset`: the models set up on AI → Engines (llama.cpp's, or a plugin's kind's), and the file they make. `updatedAt` is an ISO string. */
export interface LlamaPresetView {
    engine: string;
    file: string;
    /** Where a relative model file starts from: the engine's `modelDir`, else the folder it runs in. */
    modelDir: string;
    global: LlamaParam[];
    models: LlamaModel[];
    text: string;
    updatedAt: string | null;
}

/** `POST /ai/engine/:id/preset/import`: what the engine's own file holds, to look at and save in the dialog. Nothing is saved yet. */
export interface LlamaPresetImported {
    global: LlamaParam[];
    models: LlamaModel[];
    /** What was left out or changed on the way in, and what a save would refuse. */
    warnings: string[];
}

/** Body of `PUT /ai/engine/:id/preset`. */
export interface LlamaPresetUpdate {
    global: LlamaParam[];
    models: LlamaModel[];
}

/** `POST /ai/engine/:id/preset/enabled` and `…/startup`: whether the running engine needs a restart to apply it. */
export interface LlamaModelToggled {
    success: true;
    restart: boolean;
}

/** `PUT /ai/engine/:id/preset`: the INI written, missing files (by path: `models[0].params[2].value`), and whether the running engine needs a restart. */
export interface LlamaPresetSaved {
    success: true;
    text: string;
    warnings: EngineFileIssue[];
    restart: boolean;
}

/** One row of an audio.cpp setting: a JSON key (`lazy`, or `load_options.language` for an option of a map), its value (empty for a flag), on or off. */
export interface AudioParam {
    key: string;
    value: string;
    enabled: boolean;
}

/** One model of audio.cpp's server. */
export interface AudioModel {
    /** Its `id` in the file: what a client asks for. Unique (whatever the case). */
    name: string;
    /** The model file: absolute, or relative to the engine's `modelDir`. */
    path: string;
    /** The family audio.cpp loads it as (`qwen3_asr`): see its `model_specs/`. */
    family: string;
    /** What it does: `asr`, `tts`, … */
    task: string;
    /** Empty for audio.cpp's default (offline). */
    mode: '' | 'offline' | 'streaming';
    /** Kept in Jarvis only: JSON has no comments. */
    notes: string;
    /** Off: kept, but left out of the file. */
    enabled: boolean;
    params: AudioParam[];
    /** More keys of the model as JSON text (an object), such as `voice_presets`. Empty for none. */
    extras: string;
}

/** `GET /ai/engine/:id/audio`: an audio.cpp engine's models, and the JSON file they make. `updatedAt` is an ISO string. */
export interface AudioPresetView {
    engine: string;
    file: string;
    /** Where a relative path starts from: the engine's `modelDir`, else the folder it runs in. */
    modelDir: string;
    /** The server settings: the top-level keys of the file. */
    global: AudioParam[];
    /** More top-level keys as JSON text (an object), such as `live_ingest`. */
    extras: string;
    models: AudioModel[];
    text: string;
    updatedAt: string | null;
}

/** Body of `PUT /ai/engine/:id/audio`. */
export interface AudioPresetUpdate {
    global: AudioParam[];
    extras: string;
    models: AudioModel[];
}

/** `PUT /ai/engine/:id/audio`: the file written, missing files (by path: `models[0].path`), and whether the running engine needs a restart. */
export interface AudioPresetSaved {
    success: true;
    text: string;
    warnings: EngineFileIssue[];
    restart: boolean;
}

/** `POST /ai/engine/:id/audio/import`: what an audio.cpp config file holds. Nothing is saved yet. */
export interface AudioImported {
    global: AudioParam[];
    extras: string;
    models: AudioModel[];
    /** What was left out or changed on the way in. */
    warnings: string[];
}

// The voices Jarvis speaks with (docs/voices.md).

/** One voice of the library: a recording and what it says. */
export interface VoiceInfo {
    name: string;
    transcript: string;
    /** The recording's size in bytes, and its length in seconds. */
    bytes: number;
    seconds: number;
    rate: number;
    channels: number;
}

/** `GET /ai/voice`: the library, and what speaks. */
export interface VoiceListView {
    /** The folder the voices are in, on the server. */
    dir: string;
    voices: VoiceInfo[];
    /** The speech model chosen; null: the default. */
    model: string | null;
    /** The default speech model (`ai.voice.tts`); null when none is set. */
    defaultModel: string | null;
    /** The voice chosen; null: none from the library (the engine's own). */
    voice: string | null;
    /** How fast Jarvis speaks: 1 as the model speaks, 1.2 a fifth faster (0.5 to 2). */
    speed: number;
    /** The speech-to-text model chosen to listen with (docs/dictation.md); null: the default. */
    stt: string | null;
    /** The default speech-to-text model (`ai.voice.stt`); null when none is set. */
    sttDefault: string | null;
    /** When the waiting lines are said (`ai.voice.wait`), in milliseconds. */
    wait: VoiceWait;
}

/** When one kind of waiting line is said, in milliseconds from the wait's start (0: never); `every`, again after the third. */
export interface VoiceWaitStages {
    first: number;
    second: number;
    third: number;
    every: number;
}

/** The waiting lines' times (docs/voices.md, Waiting lines): while the model thinks, and while a tool runs. */
export interface VoiceWait {
    thinking: VoiceWaitStages;
    tool: VoiceWaitStages;
}

/** Body of `POST /ai/voice`: the name, what the recording says, and the recording (a 16-bit PCM WAV, base64, up to 5 MB). */
export interface VoiceCreate {
    name: string;
    transcript: string;
    audio: string;
}

/** Body of `PUT /ai/voice/:name`: a new transcript and/or a new recording (base64 WAV); the name stays. */
export interface VoiceUpdate {
    transcript?: string;
    audio?: string;
}

/** Body of `PUT /ai/voice/choice`: any of them; null goes back to the default. */
export interface VoiceChoiceUpdate {
    model?: string | null;
    voice?: string | null;
    speed?: number;
    /** The speech-to-text model to listen with; null: the default. */
    stt?: string | null;
}

/** `POST /ai/voice/speak`: the words said, as 16-bit little-endian PCM, base64. */
export interface VoiceSpoken {
    rate: number;
    channels: number;
    pcm: string;
}

/** A text kept to read aloud (Applications → Read aloud), and the sentence reading stopped at. */
export interface Reading {
    _id: Id;
    /** Empty until named: the list shows the text's start instead. */
    title: string;
    text: string;
    sentence: number;
    /** Kept at the top of the list; absent: not pinned. */
    pinned?: boolean;
    createdAt: string;
    updatedAt: string;
}

/** A text in the list: its start instead of the text. */
export interface ReadingSummary {
    _id: Id;
    title: string;
    pinned: boolean;
    /** The text's start, on one line and cut; empty when it has none. */
    preview: string;
    /** The text's length, in characters. */
    length: number;
    createdAt: string;
    updatedAt: string;
}

/** Body of `POST /app/reading`: a new text, empty unless given. */
export type ReadingCreate = Partial<Pick<Reading, 'title' | 'text'>>;

/** Body of `PUT /app/reading/:id`: a new text goes back to the first sentence, unless `sentence` comes with it. */
export type ReadingUpdate = Partial<Pick<Reading, 'title' | 'text' | 'sentence'>> & { pinned?: boolean };

// Workspace (docs/workspace.md): the text files Jarvis keeps in the data folder's workspace/, browsed, read aloud and edited.

/** A file or folder in the tree, by its path in the workspace: `recipes/soup.md`. */
export interface WorkspaceEntry {
    path: string;
    folder: boolean;
    /** A file's size in bytes; 0 for a folder. */
    bytes: number;
    updatedAt: string;
}

/** An open file: its text, and when it last changed (sent back when saving). */
export interface WorkspaceContent {
    path: string;
    text: string;
    bytes: number;
    updatedAt: string;
}

/**
 * Body of `PUT /assistant/workspace/content`. `updatedAt`: when it last changed as the editor knows it; absent: saved over
 * whatever is there. `version`: a save you mean (Ctrl+S, Save), which makes a version in the file's history; an
 * autosave makes none (docs/ledger-db.md, When a version is made).
 */
export interface WorkspaceSave {
    path: string;
    text: string;
    updatedAt?: string;
    version?: boolean;
}

/** `GET /assistant/workspace/file?path=`: a file's record in its history, for its History (docs/ledger-db.md, The workspace's history). */
export interface WorkspaceFileInfo {
    /** Its record in `workspace.file`: the History lists its changes (`change.list({ collection: 'workspace.file', id })`). */
    id: number;
    path: string;
    bytes: number;
    /** Its MIME type. */
    type: string;
    /** Its content is kept: it can be restored, and a delete undone. */
    kept: boolean;
}

/** `GET /assistant/workspace/file/:id/version/:version`: one version of a file, its text when it is text and kept. */
export interface WorkspaceVersion {
    id: number;
    version: number;
    path: string;
    bytes: number;
    type: string;
    /** The version is a delete. */
    deleted: boolean;
    text: string | null;
}

/**
 * `GET /assistant/workspace/trash`: a file in the trash (docs/workspace.md, Trash), a deleted text file or one moved to
 * the trash folder, the same to the screen. `id` is its file's record, which Restore takes.
 */
export interface WorkspaceTrashItem {
    id: number;
    /** Where it was in the workspace. */
    path: string;
    bytes: number;
    /** Its MIME type. */
    type: string;
    deletedAt: string;
    by: ChangeBy;
    conversationId?: number;
}

/** `GET /assistant/workspace/media-link`: a URL's token to play one audio or video file, and when it stops working. */
export interface WorkspaceMediaLink {
    token: string;
    expireAt: string;
}

/** A file saved: its size and when it changed now. */
export interface FileSaved {
    success: true;
    bytes: number;
    updatedAt: string;
}

// Transcripts (docs/scribe.md): everything hands-free hears, a day at a time, with who said it.

/** A day's transcript, or a meeting's. */
export type TranscriptKind = 'day' | 'meeting';

/** A transcript, as the list shows it. */
export interface TranscriptSummary {
    _id: Id;
    kind: TranscriptKind;
    /** The local day it started: `2026-12-01`. */
    date: string;
    /** A meeting's title; null for a day. */
    title: string | null;
    startedAt: string;
    endedAt: string;
    lines: number;
    /** The people heard in it (as they were tagged). */
    people: Id[];
    /** Their names as they are now (ignored ones left out). */
    names: string[];
    /** A meeting going on: what is heard goes to it. */
    open: boolean;
    /** The minutes (Markdown), when written. */
    minutes: { text: string; at: string; by: 'user' | 'jarvis' } | null;
    deletedAt: string | null;
    history: { at: string; action: 'created' | 'renamed' | 'deleted' | 'restored' | 'ended' | 'minutes'; title?: string | null; minutes?: string | null; by: 'user' | 'jarvis' }[];
}

/** A meeting, as a day's transcript and the record show it. */
export interface MeetingMark {
    _id: Id;
    title: string | null;
    startedAt: string;
    endedAt: string;
    open: boolean;
}

/** Who said a line, as shown: whom they are now, with their name (null for the owner, Jarvis, and a voice put to nobody). */
export interface ShownSpeaker {
    who: 'owner' | 'person' | 'jarvis' | 'other';
    person: Id | null;
    name: string | null;
    /** An ignored voice: greyed. */
    ignored: boolean;
    /** How close the voice was; null when nothing was matched. */
    score: number | null;
    /** Not a guess. */
    sure: boolean;
}

/** A line of a transcript. */
export interface TranscriptLine {
    line: number;
    at: string;
    speaker: ShownSpeaker;
    text: string;
    /** Its recording (a dictation id), when kept: to play it. */
    recording: Id | null;
    use: 'request' | 'command' | 'context' | 'reply';
    /** Its speaker was changed by hand. */
    changed: boolean;
}

/** An item of the sheet: a line, off/back on the record, or a meeting (in a day's). */
export type TranscriptItem = ({ type: 'line' } & TranscriptLine) | { type: 'mark'; at: string; mark: 'off' | 'on' } | { type: 'meeting'; at: string; meeting: MeetingMark };

/** One transcript, as the sheet shows it. */
export interface TranscriptView {
    transcript: TranscriptSummary;
    items: TranscriptItem[];
}

/** On the record (Jarvis writes), or off until when (the next day); and the meeting going on. */
export interface RecordState {
    on: boolean;
    offUntil: string | null;
    meeting: MeetingMark | null;
}

/** The transcripts, newest first (deleted ones too), and whether Jarvis is writing. */
export interface TranscriptList {
    transcripts: TranscriptSummary[];
    record: RecordState;
}

/** Which transcripts to list: from and to a day (`2026-12-01`), and words in them. */
export interface TranscriptListQuery {
    from?: string;
    to?: string;
    q?: string;
}

/** Changing a transcript: its title, or deleting and restoring it. */
export interface TranscriptUpdate {
    title?: string;
    deleted?: boolean;
}

/** Giving a line to someone: the owner, a person, or nobody ("not sure"). */
export interface LineSpeakerUpdate {
    who: 'owner' | 'person' | 'other';
    person?: Id | null;
}

/** A line that may be a person's (Find matches): where it is, what was said, and how close the voice is. */
export interface MatchLine {
    transcript: Id;
    date: string;
    title: string | null;
    line: number;
    at: string;
    text: string;
    recording: Id;
    score: number;
}

/** The lines that may be a person's, by whom they are now: a voice put to nobody, or another person. */
export interface MatchGroup {
    from: { who: 'person' | 'other'; person: Id | null; name: string | null; named: boolean };
    /** Best first. */
    lines: MatchLine[];
    /** How many of their lines were looked at. */
    total: number;
    /** Most of their lines match: likely the same person (merge them). */
    sameVoice: boolean;
}

/** Find matches for a person: the lines found, grouped. */
export interface PersonMatches {
    person: Id;
    name: string;
    threshold: number;
    days: number;
    groups: MatchGroup[];
    looked: number;
    /** There were more lines than are looked at in one go. */
    more: boolean;
}

// Records (docs/records.md): the collections the owner keeps by talking. The server's zod schemas are in
// apps/server/src/types/record.ts.

/** What a field holds. */
export type RecordFieldKind = 'text' | 'number' | 'yesNo' | 'choice' | 'date' | 'datetime';

/** A value of a field: a date is a string (`"2026-12-05"`, or an instant in UTC). */
export type RecordValue = string | number | boolean;

/** A collection's field, as Records reads it. */
export interface RecordField {
    name: string;
    kind: RecordFieldKind;
    required: boolean;
    description?: string;
    default?: RecordValue;
    unit?: string;
    options?: string[];
    min?: number;
    max?: number;
    integer?: boolean;
}

/** A collection, with its fields, count, last record, and what uses it. */
export interface RecordCollectionView {
    /** `user.meal`. */
    name: string;
    description: string;
    noun: [string, string];
    /** The field naming a record. */
    title: string | null;
    icon: string;
    fields: RecordField[];
    count: number;
    /** When the newest record was added (ISO). */
    last: string | null;
    /** The views that may change it or read it. */
    views: { id: number; name: string }[];
    /** Empty until skills have `collections`. */
    skills: { id: number; name: string }[];
}

/** What a field must be: every operator given must hold. */
export interface RecordOperators {
    eq?: RecordValue;
    ne?: RecordValue;
    in?: (string | number)[];
    contains?: string;
    gt?: number;
    gte?: number;
    lt?: number;
    lte?: number;
    /** A date as said: `today`, `-7d`, `startOfMonth`, `2026-12-04`. */
    on?: string;
    after?: string;
    before?: string;
    empty?: boolean;
}

/** A query, less its collection (the path's): rows, or one figure. */
export interface RecordFind {
    where?: Record<string, RecordValue | RecordOperators>;
    sort?: [string, 'asc' | 'desc'];
    limit?: number;
    skip?: number;
    sum?: string;
    avg?: string;
    min?: string;
    max?: string;
    count?: true | string;
}

/** A record as stored: `_id` and its fields. */
export type RecordRow = { _id: number } & { [field: string]: RecordValue };

/** Rows, with how many matched; or one figure (a date's `min` or `max`: its string), with the records it is over. */
export type RecordQueryResult = { kind: 'rows'; rows: RecordRow[]; total: number } | { kind: 'figure'; value: number | string | null; count: number };

/** A record as given: `null` or `""` is none; a one-item list is a choice. */
export type RecordInput = Record<string, RecordValue | null | string[]>;

// Saved views (docs/a2ui.md, Saved views). The server's zod schemas are in apps/server/src/types/view.ts.

/** A view's query: a Records query with its collection. */
export interface RecordQuery extends RecordFind {
    collection: string;
}

/** A saved view, as stored. Dates are ISO strings. */
export interface View {
    _id: Id;
    name: string;
    /** An emoji; '' for none. */
    icon: string;
    /** For the model: what it shows. */
    description: string;
    /** The `user.*` collections its buttons may change. */
    collections: string[];
    /** Each fills `/<name>` of its data model when it opens. */
    sources: Record<string, RecordQuery>;
    /** The rest of its starting data (a draft's empty fields). */
    dataModel: Record<string, unknown>;
    /** The flat list, `root` among them. */
    components: A2uiComponent[];
    createdAt: string;
    updatedAt: string;
}

/** What no longer fits in a view: a collection gone or renamed, a field gone, a source or the surface that no longer passes. */
export interface ViewProblem {
    kind: 'collectionMissing' | 'fieldMissing' | 'sourceInvalid' | 'surfaceInvalid';
    collection: string | null;
    field: string | null;
    /** Where in the view: `sources/meals`, `components/7 (Table 'meal_table')`. */
    at: string;
    /** In words, for the model (English). */
    message: string;
}

/** A view as the list gives it. */
export interface ViewSummary {
    _id: Id;
    name: string;
    icon: string;
    description: string;
    collections: string[];
    updatedAt: string;
    problems: ViewProblem[];
}

/** `GET /assistant/view`. */
export interface ViewListView {
    views: ViewSummary[];
}

/** `GET /assistant/view/:id`. */
export interface ViewDetail extends View {
    problems: ViewProblem[];
}

/** `GET /assistant/view/:id/open`: one `createSurface` (`view_<id>`), what no longer fits, and how many records each rows source matched. */
export interface ViewOpen {
    messages: [SurfaceMessage];
    problems: ViewProblem[];
    totals: Record<string, number>;
}

/** `POST /assistant/view/:id/call`: `agentFunctionResponse`, then an `updateDataModel` per source that changed. */
export interface ViewCallAnswer {
    messages: AgentMessage[];
}

/** `PUT /assistant/view/:id`. */
export interface ViewUpdate {
    name?: string;
    icon?: string;
    description?: string;
}

// Undo and System → History (docs/undo.md). The server's zod schemas are in apps/server/src/types/change.ts.

/** The apps History filters by: each collection belongs to one. */
export type ChangeApp =
    'todo' | 'schedule' | 'memory' | 'agent' | 'skill' | 'person' | 'engine' | 'tool' | 'script' | 'conversation' | 'transcript' | 'reading' | 'settings' | 'record' | 'view' | 'workspace';
export const CHANGE_APPS: readonly ChangeApp[] = [
    'todo',
    'schedule',
    'memory',
    'agent',
    'skill',
    'person',
    'engine',
    'tool',
    'script',
    'conversation',
    'transcript',
    'reading',
    'settings',
    'record',
    'view',
    'workspace'
];

/** What happened to a record. */
export type ChangeVerb = 'added' | 'deleted' | 'changed' | 'restored' | 'ticked' | 'unticked' | 'turnedOn' | 'turnedOff' | 'pinned' | 'unpinned' | 'purged' | 'renamed' | 'moved' | 'reordered';

/** A record's noun: `undo.noun.<noun>` (one) and `undo.nouns.<noun>` (many) in the client's catalog. */
export type ChangeNoun =
    | 'todo'
    | 'todoList'
    | 'schedule'
    | 'memory'
    | 'agent'
    | 'skill'
    | 'person'
    | 'voiceClip'
    | 'preset'
    | 'tool'
    | 'script'
    | 'rule'
    | 'folder'
    | 'conversation'
    | 'message'
    | 'transcript'
    | 'reading'
    | 'setting'
    | 'engine'
    | 'plugin'
    | 'record'
    | 'collection'
    | 'view'
    | 'file';

/** Who made a change: you, Jarvis, or the server on its own (hidden by default, never undone). */
export type ChangeBy = 'owner' | 'jarvis' | 'system';

/** What a change did, to make words from: its first record, the verb, the fields changed, and how many more of each noun. */
export interface ChangeLine {
    verb: ChangeVerb;
    noun: ChangeNoun;
    title: string;
    fields: string[];
    more: { noun: ChangeNoun; nounText?: [string, string]; count: number }[];
    /** A `user.*` collection's own noun, one and many ("oil change", "oil changes"), in place of `noun`'s words (docs/records.md). */
    nounText?: [string, string];
    /** Where a record `moved` went, by name: a to-do's stage ("Doing"), or its list and heading ("Home › Repairs"). */
    to?: string;
    /** The change is an undo (or a redo) of the one described. */
    undo?: 'undid' | 'redid';
}

/** A change, as History lists it. Dates are ISO strings. */
export interface ChangeSummary {
    id: number;
    at: string;
    by: ChangeBy;
    conversationId?: Id;
    /** Made by a view's button: the view, by its name now (or its last), which History adds: "(Meals)". */
    via?: { view: Id; name: string };
    line: ChangeLine;
    records: number;
    app: ChangeApp | null;
    /** It is an undo of this change. */
    undoes?: number;
    /** The undo that took it back, still in effect. */
    undoneBy?: { id: number; at: string; by: ChangeBy };
    /** Undo (or, for an undo, Redo) is offered. */
    undoable: boolean;
    purge: boolean;
    /** Listed for one record (`collection` and `id`): the version of it this change wrote, which Restore goes back to. */
    version?: number;
    /** A change to the workspace's files seen outside Jarvis (your editor, a script, a copy). */
    outside?: true;
    /** A delete that moved the file to the trash (docs/workspace.md, Trash): "(in the trash)". */
    trashed?: true;
}

/** One record of a change, before and after (secret fields masked). `null`: there was none, or it was deleted. */
export interface ChangeRecordView {
    collection: string;
    id: Id;
    noun: ChangeNoun;
    app: ChangeApp | null;
    title: string;
    verb: ChangeVerb;
    /** The version it wrote; the one before is less one. */
    version: number;
    fields: string[];
    before: unknown;
    after: unknown;
}

/** `GET /system/change/:id`. */
export interface ChangeDetail extends ChangeSummary {
    items: ChangeRecordView[];
    /** More records than the detail shows. */
    truncated: boolean;
}

/** `GET /system/change`: a page, newest first; `next` is the next page's cursor (`before`), null at the end. */
export interface ChangeListView {
    changes: ChangeSummary[];
    next: number | null;
}

/** What `GET /system/change` lists. */
export interface ChangeListQuery {
    /** One collection's changes, or with `id` one record's. */
    collection?: string;
    id?: Id;
    app?: ChangeApp;
    /** Who; none: everyone. */
    by?: ChangeBy[];
    /** ISO times. */
    since?: string;
    until?: string;
    /** The page before this change. */
    before?: number;
    limit?: number;
}

/** `409 api.change.changedSince`'s data: the later change that is in the way. */
export interface ChangeRefusal {
    later: ChangeSummary;
}
