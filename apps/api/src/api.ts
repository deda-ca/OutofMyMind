import type { A2uiAction, CallAgentFunctionMessage } from '@jarvis/a2ui';
import {
    ApiError,
    type Agent,
    type AgentCreate,
    type AgentListView,
    type AgentUpdate,
    type PluginList,
    type PluginUpdate,
    type VaultAccountInput,
    type VaultAccountPage,
    type VaultDiscovery,
    type VaultGoogleStart,
    type VaultSaved,
    type VaultSignInStarted,
    type VaultTry,
    type VaultTryResult,
    type VaultView,
    type AccessToken,
    type AuthEvents,
    type ChangeDetail,
    type ChangeListener,
    type ChangeListQuery,
    type ChangeListView,
    type ChangeSummary,
    type BackupRun,
    type ConfigIssue,
    type ConfigSaved,
    type SettingsView,
    type ConfigView,
    type Attachment,
    type ContextBreakdown,
    type Conversation,
    type ConversationCreate,
    type ConversationMessage,
    type ConversationMessageCreate,
    type ConversationSummary,
    type ScreenActionOutcome,
    type ConversationUpdate,
    type LastConversation,
    type AndroidAppInfo,
    type Device,
    type DevicePair,
    type DevicePaired,
    type PairingCode,
    type EngineKind,
    type EngineListView,
    type EngineLogView,
    type EngineSaved,
    type EngineSettings,
    type EngineSettingsView,
    type EngineTestResult,
    type EngineReloaded,
    type Id,
    type AudioImported,
    type AudioPresetSaved,
    type AudioPresetUpdate,
    type AudioPresetView,
    type LlamaModelToggled,
    type EngineKindView,
    type LlamaPresetImported,
    type LlamaPresetSaved,
    type LlamaPresetUpdate,
    type LlamaPresetView,
    type RestartStarted,
    type MaintenanceView,
    type MemoryUsageView,
    type MonitorView,
    type PasswordChange,
    type ReplyAudio,
    type ReplyEnd,
    type ReplyHandlers,
    type SkillCreate,
    type NotificationListView,
    type NotificationSend,
    type ScheduleListView,
    type ScriptDetailView,
    type ScriptListView,
    type ScriptRule,
    type ScriptRun,
    type ScriptRunInput,
    type ScriptRunQuery,
    type ScriptUndoResult,
    type ScheduleUpdate,
    type TodoBoardView,
    type TodoCreate,
    type TodoListDetail,
    type TodoListUpdate,
    type TodoListsView,
    type TodoMasterView,
    type TodoMove,
    type TodoStageMove,
    type TodoStagesUpdate,
    type TodoStagesView,
    type TodoUpdate,
    type ScreenEventHandlers,
    type Notification,
    type MemoryCreate,
    type MemoryHistoryView,
    type MemoryListView,
    type PeopleView,
    type NamePhrases,
    type MergeTarget,
    type PersonMatches,
    type PersonUpdate,
    type LineSpeakerUpdate,
    type RecordState,
    type TranscriptItem,
    type LiveReply,
    type TranscriptLine,
    type TranscriptList,
    type TranscriptListQuery,
    type TranscriptUpdate,
    type TranscriptView,
    type TrainClip,
    type TrainResult,
    type MemoryUpdate,
    type SkillListView,
    type SkillUpdate,
    type ToolCallView,
    type ToolEffects,
    type ToolListView,
    type ToolReloaded,
    type ToolUpdate,
    type SuccessResponse,
    type UserProfile,
    type ApiConfig,
    type ApiErrorBody,
    type ApiMethod,
    type FetchOptions,
    type Health,
    type LogQuery,
    type LogStreamHandlers,
    type DebugStreamHandlers,
    type LogStreamQuery,
    type LogView,
    type SystemInfo,
    type VoiceChoiceUpdate,
    type VoiceCreate,
    type VoiceListView,
    type VoiceSpoken,
    type VoiceUpdate,
    type Reading,
    type ReadingCreate,
    type ReadingSummary,
    type ReadingUpdate,
    type WorkspaceContent,
    type WorkspaceEntry,
    type WorkspaceSave,
    type WorkspaceMediaLink,
    type WorkspaceFileInfo,
    type WorkspaceTrashItem,
    type WorkspaceVersion,
    type FileSaved,
    type RecordCollectionView,
    type RecordFind,
    type RecordInput,
    type RecordQueryResult,
    type ViewCallAnswer,
    type ViewDetail,
    type ViewListView,
    type ViewOpen,
    type ViewUpdate,
    type RecordRow
} from './types.ts';

/** The header a call that changed something answers with: the changes it made (docs/undo.md). */
export const CHANGE_HEADER = 'Jarvis-Change';

/** How long before an access token expires to get a new one. */
const REFRESH_BUFFER_MS = 60_000;

export const Events = {
    authenticated: 'auth.authenticated',
    loggedOut: 'auth.loggedOut'
} as const satisfies Record<string, keyof AuthEvents>;

/** Reads `exp` (seconds) from a JWT payload, as ms. The signature is not checked; the server does that. */
function tokenExpiry(jwt: string): number | null {
    const part = jwt.split('.')[1];
    if (part == null || part === '') return null;
    try {
        const payload = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: unknown };
        return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
    } catch {
        return null;
    }
}

/** The set values of a query, for a query string. */
function definedOnly(query: object): Record<string, string | number | boolean> {
    return Object.fromEntries(Object.entries(query).filter(([, value]) => value !== undefined && value !== null && value !== '')) as Record<string, string | number | boolean>;
}

/**
 * Reads a Server-Sent Events body until it ends or `signal` aborts, calling `onEvent` for each event that has data.
 * Comments (`: keepalive`) are skipped.
 */
async function readEventStream(body: ReadableStream<Uint8Array>, signal: AbortSignal, onEvent: (name: string, data: string, id: string | null) => void): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    const stop = () => void reader.cancel().catch(() => {});
    signal.addEventListener('abort', stop);
    let buffer = '';
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) return;
            buffer += decoder.decode(value, { stream: true });
            let end: number;
            while ((end = buffer.indexOf('\n\n')) >= 0) {
                const block = buffer.slice(0, end);
                buffer = buffer.slice(end + 2);
                let name = 'message';
                let id: string | null = null;
                const data: string[] = [];
                for (const line of block.split('\n')) {
                    if (line === '' || line.startsWith(':')) continue;
                    const colon = line.indexOf(':');
                    const field = colon < 0 ? line : line.slice(0, colon);
                    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
                    if (field === 'event') name = value;
                    else if (field === 'id') id = value;
                    else if (field === 'data') data.push(value);
                }
                if (data.length > 0) onEvent(name, data.join('\n'), id);
            }
        }
    } catch (error) {
        // Aborted by the caller: the stream just ends.
        if (!signal.aborted) throw error;
    } finally {
        signal.removeEventListener('abort', stop);
    }
}

function queryString(query?: Record<string, string | number | boolean>): string {
    if (query == null) return '';
    const parts = Object.entries(query)
        .filter((entry) => entry[1] != null)
        .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
    return parts.length > 0 ? `?${parts.join('&')}` : '';
}

/**
 * The Jarvis REST client. The session is a cookie the server sets (the browser handles it: `credentials: 'include'`).
 * Every other call sends a short-lived access token, which the client gets from the session and renews a minute before
 * it expires. There is one user, so one token.
 */
export default class ApiClient {
    readonly options: ApiConfig;

    /** The profile from the last sign-in or `auth.getProfile`. */
    userProfile: UserProfile | null = null;

    private token: AccessToken | null = null;
    private refreshing: Promise<string> | null = null;
    private readonly authenticated = new Set<(profile: UserProfile) => void>();
    private readonly loggedOut = new Set<() => void>();
    private readonly changed = new Set<ChangeListener>();

    constructor(config: ApiConfig) {
        this.options = { baseUrl: config.baseUrl.replace(/\/$/, '') };
    }

    on(name: 'auth.authenticated', listener: (profile: UserProfile) => void): void;
    on(name: 'auth.loggedOut', listener: () => void): void;
    /** A call changed something: the changes from its `Jarvis-Change` header (docs/undo.md), for the Undo toast. */
    on(name: 'change', listener: ChangeListener): void;
    on(name: keyof AuthEvents | 'change', listener: ((profile: UserProfile) => void) | (() => void) | ChangeListener): void {
        if (name === 'auth.authenticated') this.authenticated.add(listener as (profile: UserProfile) => void);
        else if (name === 'change') this.changed.add(listener as ChangeListener);
        else this.loggedOut.add(listener as () => void);
    }

    /** Stops telling a `change` listener. */
    off(name: 'change', listener: ChangeListener): void {
        if (name === 'change') this.changed.delete(listener);
    }

    private emit(name: 'auth.authenticated', profile: UserProfile): void;
    private emit(name: 'auth.loggedOut'): void;
    private emit(name: keyof AuthEvents, profile?: UserProfile): void {
        if (name === 'auth.authenticated' && profile != null) for (const listener of this.authenticated) listener(profile);
        else if (name === 'auth.loggedOut') for (const listener of this.loggedOut) listener();
    }

    /** Forgets the profile and the token, and tells the listeners. */
    private endSession(): void {
        this.userProfile = null;
        this.token = null;
        this.refreshing = null;
        this.emit('auth.loggedOut');
    }

    /**
     * A valid access token. Gets one from the session cookie when there is none, or it is within
     * {@link REFRESH_BUFFER_MS} of expiring. Calls made together share one request. When the server no longer knows the
     * session (401), the session has ended: `auth.loggedOut` is emitted and the call fails.
     */
    async getAccessToken(): Promise<string> {
        if (this.token != null && Date.now() <= this.token.exp - REFRESH_BUFFER_MS) return this.token.jwt;
        this.refreshing ??= this.auth
            .refresh()
            .then(({ jwt }) => {
                const exp = tokenExpiry(jwt);
                if (exp == null) throw new ApiError(0, 'api.auth.invalidToken');
                this.token = { jwt, exp };
                return jwt;
            })
            .catch((error: unknown) => {
                if (error instanceof ApiError && error.statusCode === 401) this.endSession();
                throw error;
            })
            .finally(() => {
                this.refreshing = null;
            });
        return this.refreshing;
    }

    /** The server's status. Public; the versions and start time are told only when signed in, so the token is sent then. */
    health(): Promise<Health> {
        return this.fetch<Health>('GET', '/health', undefined, { bearerToken: this.userProfile != null });
    }

    auth = {
        /** Signs in. Sets the session cookie and returns the profile. */
        signIn: async (email: string, password: string, rememberMe = false): Promise<UserProfile> => {
            const result = await this.fetch<{ success: true; profile: UserProfile }>('POST', '/auth/sign-in', { email, password, rememberMe }, { bearerToken: false });
            this.userProfile = result.profile;
            this.emit('auth.authenticated', result.profile);
            return result.profile;
        },

        /** Ends the session, clears the cookie, and drops the token. */
        signOut: async (): Promise<SuccessResponse> => {
            try {
                return await this.fetch<SuccessResponse>('DELETE', '/auth/sign-out', undefined, { bearerToken: false });
            } finally {
                this.endSession();
            }
        },

        /** The signed-in user, from the session cookie. Fails with 401 when not signed in. */
        getProfile: async (): Promise<UserProfile> => {
            this.userProfile = await this.fetch<UserProfile>('GET', '/auth/profile', undefined, { bearerToken: false });
            this.emit('auth.authenticated', this.userProfile);
            return this.userProfile;
        },

        /** An access token for the session. Use `getAccessToken`, which keeps one. */
        refresh: (): Promise<{ success: true; jwt: string }> => {
            return this.fetch<{ success: true; jwt: string }>('GET', '/auth/refresh', undefined, { bearerToken: false });
        },

        /** Sets a new password. The other devices are signed out; this one stays. */
        changePassword: (change: PasswordChange): Promise<SuccessResponse> => {
            return this.fetch<SuccessResponse>('PUT', '/auth/password', change);
        }
    };

    system = {
        /** The server's name, version, environment and uptime. */
        info: (): Promise<SystemInfo> => this.fetch<SystemInfo>('GET', '/system/info'),
        /**
         * The app-wide event stream for this screen (Server-Sent Events): `ready`, then what is still ringing or waiting,
         * then each notification and schedule change. Resolves when it ends (the access token expired, or `signal`
         * aborted): call again to reconnect. A failed connection is thrown as an {@link ApiError}.
         */
        events: async (handlers: ScreenEventHandlers, signal: AbortSignal, retried = false): Promise<void> => {
            const headers = { Accept: 'text/event-stream', Authorization: `Bearer ${await this.getAccessToken()}` };
            let response: Response;
            try {
                response = await fetch(this.options.baseUrl + '/system/event', { headers, credentials: 'include', signal });
            } catch {
                if (signal.aborted) return;
                throw new ApiError(0, 'api.error.network');
            }
            if (response.status === 401 && !retried) {
                this.token = null;
                return this.system.events(handlers, signal, true);
            }
            if (!response.ok || !response.body) {
                const body = (await response.json().catch(() => null)) as Partial<ApiErrorBody> | null;
                throw new ApiError(body?.statusCode ?? response.status, body?.key ?? 'api.error.network', body ?? {});
            }
            await readEventStream(response.body, signal, (name, data) => {
                const json = JSON.parse(data) as Record<string, unknown>;
                if (name === 'ready') handlers.ready?.();
                else if (name === 'notification') handlers.notification?.(json.notification as Notification);
                else if (name === 'schedule') handlers.schedule?.();
                else if (name === 'script') handlers.script?.();
                else if (name === 'todo') handlers.todo?.();
                else if (name === 'skill') handlers.skill?.();
                else if (name === 'memory') handlers.memory?.();
                else if (name === 'person') handlers.person?.();
                else if (name === 'device') handlers.device?.();
                else if (name === 'lastConversation') handlers.lastConversation?.((json.conversation as Id | null) ?? null);
                else if (name === 'reply') handlers.reply?.(json as unknown as LiveReply);
                else if (name === 'tool') handlers.tool?.();
                else if (name === 'vault') handlers.vault?.();
                else if (name === 'plugin') handlers.plugin?.(json.plugin as string, json.name as string, (json.data as Record<string, unknown>) ?? {});
                else if (name === 'workspace') handlers.workspace?.(json.path as string);
                else if (name === 'transcript') handlers.transcript?.((json.transcript as Id | null) ?? null, (json.item as TranscriptItem | null) ?? null);
                else if (name === 'away') handlers.away?.(json.notifications as Notification[]);
                else if (name === 'change') handlers.change?.(json.change as number, (json.collections as string[]) ?? []);
            });
        }
    };

    /**
     * System → History (docs/undo.md): every change by you or Jarvis, named, and taken back whole. Undo of an undo is
     * Redo. A refused undo is `409 api.change.changedSince` with the later change in `data.later` ({@link ChangeRefusal}).
     */
    change = {
        /** A page of changes, newest first. */
        list: (query: ChangeListQuery = {}, signal?: AbortSignal): Promise<ChangeListView> => {
            const { by, ...rest } = query;
            const params: Record<string, string | number> = {};
            for (const [key, value] of Object.entries(rest)) if (value != null) params[key] = value as string | number;
            if (by != null && by.length > 0) params.by = by.join(',');
            return this.fetch<ChangeListView>('GET', '/system/change', undefined, { query: params, signal });
        },
        /** One change, with each record before and after. `404 api.change.notFound`. */
        get: (id: number): Promise<ChangeDetail> => this.fetch<ChangeDetail>('GET', `/system/change/${id}`),
        /**
         * Undoes a change (Redo: undoes its undo); the answer is the undo, itself a change. `409 api.change.changedSince`
         * (a record changed since), `409 api.change.undone`, `410 api.change.purged`, `400 api.change.notUndoable`.
         */
        undo: (id: number): Promise<ChangeSummary> => this.fetch<ChangeSummary>('POST', `/system/change/${id}/undo`),
        /** Puts a record back as it was in one of its versions (a new change). `409 api.change.alreadyThat`. */
        revert: (collection: string, id: Id, version: number): Promise<ChangeSummary> => this.fetch<ChangeSummary>('POST', '/system/change/revert', { collection, id, version })
    };

    /** System → Vault (docs/vault.md): the lock, the accounts and their servers, trying, Sign in with Google. */
    vault = {
        /** The lock, the accounts (no secret), what the config file has to import, the Google sign-in waiting. */
        get: (): Promise<VaultView> => this.fetch<VaultView>('GET', '/system/vault'),
        /** `403 api.vault.wrongPassphrase`, `429 .tooManyTries`. */
        unlock: (passphrase: string): Promise<SuccessResponse> => this.fetch<SuccessResponse>('POST', '/system/vault/unlock', { passphrase }),
        lock: (): Promise<SuccessResponse> => this.fetch<SuccessResponse>('POST', '/system/vault/lock'),
        /** Sets the passphrase, or changes it (`current`). */
        setPassphrase: (passphrase: string, current?: string): Promise<SuccessResponse> =>
            this.fetch<SuccessResponse>('PUT', '/system/vault/passphrase', current ? { current, passphrase } : { passphrase }),
        removePassphrase: (current: string): Promise<SuccessResponse> => this.fetch<SuccessResponse>('DELETE', '/system/vault/passphrase', { current }),
        /** Every account deleted for good. */
        reset: (): Promise<SuccessResponse & { deleted: number }> => this.fetch<SuccessResponse & { deleted: number }>('POST', '/system/vault/reset', { confirm: 'reset' }),
        /** The servers found for an address; `ispdb`: Thunderbird's list may be asked (only the domain is sent). */
        discover: (email: string, ispdb = false): Promise<VaultDiscovery> => this.fetch<VaultDiscovery>('POST', '/system/vault/discover', { email, ispdb }),
        /** Signs in to each server of the account as typed; nothing saved. */
        try: (input: VaultTry): Promise<VaultTryResult> => this.fetch<VaultTryResult>('POST', '/system/vault/account/try', input),
        /** Adds an account, tried first unless `force`. */
        add: (input: VaultAccountInput): Promise<VaultSaved> => this.fetch<VaultSaved>('POST', '/system/vault/account', input),
        /** Changes an account, tried first unless `force`. */
        change: (id: string, input: VaultAccountInput): Promise<VaultSaved> => this.fetch<VaultSaved>('PUT', `/system/vault/account/${encodeURIComponent(id)}`, input),
        /** An account for its page, with the plugins' choices. */
        account: (id: string): Promise<VaultAccountPage> => this.fetch<VaultAccountPage>('GET', `/system/vault/${encodeURIComponent(id)}`),
        /** A plugin's choices for an account. */
        choose: (id: string, plugin: string, values: Record<string, boolean | string[]>): Promise<SuccessResponse> =>
            this.fetch<SuccessResponse>('PUT', `/system/vault/account/${encodeURIComponent(id)}/choices`, { plugin, values }),
        /** Marks an account deleted. */
        delete: (id: string): Promise<SuccessResponse> => this.fetch<SuccessResponse>('DELETE', `/system/vault/${encodeURIComponent(id)}`),
        /** Back from deleted, or `version` for an earlier one. */
        restore: (id: string, version?: number): Promise<SuccessResponse> =>
            this.fetch<SuccessResponse>('POST', `/system/vault/${encodeURIComponent(id)}/restore`, version === undefined ? {} : { version }),
        /** Starts Sign in with Google (`409 api.vault.googleNotSetUp` without `accounts.google`). */
        startGoogle: (input: VaultGoogleStart): Promise<VaultSignInStarted> => this.fetch<VaultSignInStarted>('POST', '/system/vault/account/google', input),
        /** Finishes it with the address Google's page went to, pasted from another device. */
        finishGoogle: (signIn: string, address: string): Promise<SuccessResponse> => this.fetch<SuccessResponse>('POST', `/system/vault/account/google/${encodeURIComponent(signIn)}`, { address }),
        cancelGoogle: (signIn: string): Promise<SuccessResponse> => this.fetch<SuccessResponse>('DELETE', `/system/vault/account/google/${encodeURIComponent(signIn)}`)
    };

    /** The Maintenance page (docs/backup.md): the backups, the server and the storage; and "Back up now". */
    maintenance = {
        get: (): Promise<MaintenanceView> => this.fetch<MaintenanceView>('GET', '/system/maintenance'),
        /** Runs a backup and waits for it. `409 api.backup.running` while one runs, `507 api.backup.noSpace` without room. */
        backup: (): Promise<BackupRun> => this.fetch<BackupRun>('POST', '/system/maintenance/backup'),
        /**
         * Restarts the server (docs/restart.md) a moment after answering. `422 api.maintenance.wouldNotStart` when the
         * server would not start with the config file as it is (nothing happens), `409 api.maintenance.restarting` while
         * one is under way. Wait for `/health` to report a `startedAt` other than the one returned.
         */
        restart: (): Promise<RestartStarted> => this.fetch<RestartStarted>('POST', '/system/maintenance/restart'),
        /** The memory: the machine's, the server's, its engines' and other processes' (Linux), and the database's estimate. */
        memory: (): Promise<MemoryUsageView> => this.fetch<MemoryUsageView>('GET', '/system/maintenance/memory')
    };

    /** The machine now (docs/monitor.md): CPU, memory, disk and graphics cards. Read it every couple of seconds. */
    monitor = {
        get: (): Promise<MonitorView> => this.fetch<MonitorView>('GET', '/system/monitor')
    };

    /** The config editor (docs/config-editor.md): the server's own config file. Saving applies at the next start. */
    config = {
        get: (): Promise<ConfigView> => this.fetch<ConfigView>('GET', '/system/config'),
        /** Checks a text by the server's rules. No side effects. */
        validate: (text: string): Promise<{ issues: ConfigIssue[] }> => this.fetch<{ issues: ConfigIssue[] }>('POST', '/system/config/validate', { text }),
        /** Saves over the file after a copy. `422 api.config.invalid` with errors, `409 api.config.changed` when the file changed since `version`. */
        save: (text: string, version: string): Promise<ConfigSaved> => this.fetch<ConfigSaved>('PUT', '/system/config', { text, version })
    };

    /** The settings set in the app (docs/settings.md), seen as one JSON document: checked, and saved or imported whole, applied at once. */
    settings = {
        get: (): Promise<SettingsView> => this.fetch<SettingsView>('GET', '/system/settings'),
        /** Checks a document by the settings' rules. No side effects. */
        validate: (document: Record<string, unknown>): Promise<{ issues: ConfigIssue[] }> => this.fetch<{ issues: ConfigIssue[] }>('POST', '/system/settings/validate', { document }),
        /** Puts it in place of every setting, in one change (undo can take it back). `422 api.settings.invalid`. Returns the warnings. */
        save: (document: Record<string, unknown>): Promise<{ issues: ConfigIssue[] }> => this.fetch<{ issues: ConfigIssue[] }>('PUT', '/system/settings', { document })
    };

    /** Conversations with Jarvis (docs/conversations.md). */
    conversation = {
        /** The summaries: pinned first, then the most recent. */
        list: (): Promise<ConversationSummary[]> => this.fetch<ConversationSummary[]>('GET', '/assistant/conversation'),
        /** What the next reply would read, by part: instructions, tools, skills, messages… `404 api.conversation.notFound`. */
        context: (id: Id): Promise<ContextBreakdown> => this.fetch<ContextBreakdown>('GET', `/assistant/conversation/${id}/context`),
        /** The conversation opened last, on any screen or device; null after New, or before any. */
        last: (): Promise<LastConversation> => this.fetch<LastConversation>('GET', '/assistant/conversation/last'),
        /** Makes a conversation the last opened (null: New); every screen and device follows. `404 api.conversation.notFound`. */
        setLast: (conversation: Id | null): Promise<SuccessResponse> => this.fetch<SuccessResponse>('PUT', '/assistant/conversation/last', { conversation }),
        /** The conversation and its messages. `404 api.conversation.notFound` when it doesn't exist. */
        get: (id: Id): Promise<Conversation> => this.fetch<Conversation>('GET', `/assistant/conversation/${id}`),
        /**
         * A new conversation with its first message, then the reply, streamed (`handlers.saved` gives its id). Throws an
         * {@link ApiError} only when the message wasn't saved; a reply that failed is the end's `error`.
         */
        create: (input: ConversationCreate, handlers: ReplyHandlers = {}): Promise<ReplyEnd> => this.streamReply('/assistant/conversation', input, handlers),
        /** A rename, a pin, or another model. */
        update: (id: Id, input: ConversationUpdate): Promise<SuccessResponse> => this.fetch<SuccessResponse>('PUT', `/assistant/conversation/${id}`, input),
        delete: (id: Id): Promise<SuccessResponse> => this.fetch<SuccessResponse>('DELETE', `/assistant/conversation/${id}`),
        /** Sends a message, then the reply, streamed. Throws only when the message wasn't saved; a reply that failed is the end's `error`. */
        send: (id: Id, input: ConversationMessageCreate, handlers: ReplyHandlers = {}): Promise<ReplyEnd> => this.streamReply(`/assistant/conversation/${id}/message`, input, handlers),
        /**
         * Asks again for the reply to the last message, streamed (and spoken, with `speak`): one with no reply, or one whose
         * reply was stopped, which the new one replaces (`goOn`: building on it). `409 api.conversation.nothingToRetry` otherwise.
         */
        retry: (id: Id, handlers: ReplyHandlers = {}, options: { speak?: boolean; goOn?: boolean } = {}): Promise<ReplyEnd> =>
            this.streamReply(
                `/assistant/conversation/${id}/reply`,
                options.speak || options.goOn ? { ...(options.speak ? { speak: true } : {}), ...(options.goOn ? { goOn: true } : {}) } : undefined,
                handlers
            ),
        /**
         * Says a reply again (its play button): an `audio` handler call per sentence. Resolves when it has all been said, with
         * `error` when speaking failed part-way; aborting `signal` stops it (resolving with no error). Throws an
         * {@link ApiError} when it can't start (`404 api.conversation.messageNotFound`, `409 api.engine.noVoice`).
         */
        speak: (id: Id, messageId: Id, handlers: Pick<ReplyHandlers, 'audio'>, signal?: AbortSignal): Promise<ReplyEnd> =>
            this.streamReply(`/assistant/conversation/${id}/message/${messageId}/speak`, undefined, handlers, false, signal),
        /** Stops the reply being written: its stream ends with what was written, saved. `stopped` is false when none was. */
        stop: (id: Id): Promise<{ success: true; stopped: boolean }> => this.fetch('POST', `/assistant/conversation/${id}/stop`),

        /**
         * The owner's answer to a call waiting for it (docs/tools.md, Asking before acting). `404` when it isn't waiting any
         * more. A call that asked with a form (docs/a2ui.md, Secrets) takes its answer, and what was typed in its password
         * boxes, by slot: `400 formRequired`, `422 formInvalid`, `400 secretNotAsked`, `422 secretMissing`.
         */
        approve: (id: Id, callId: string, allow: boolean, always = false, form: { action?: A2uiAction; secrets?: Record<string, string> } = {}): Promise<SuccessResponse> =>
            this.fetch<SuccessResponse>('POST', `/assistant/conversation/${id}/tool/${encodeURIComponent(callId)}/approval`, {
                allow,
                ...(always ? { always: true } : {}),
                ...(form.action ? { action: form.action } : {}),
                ...(form.secrets ? { secrets: form.secrets } : {})
            }),
        /**
         * The answer to `form__ask`'s form waiting under a call (docs/a2ui.md, End to end). `404 api.conversation.formNotFound`
         * when it isn't waiting any more (one that expired is sent as a message: `send` with `form`); `422 formInvalid`.
         */
        answerForm: (id: Id, callId: string, action: A2uiAction): Promise<SuccessResponse> =>
            this.fetch<SuccessResponse>('POST', `/assistant/conversation/${id}/tool/${encodeURIComponent(callId)}/form`, { action }),
        /** The tab's answer to a `screen__act` call of a reply it sent (docs/bubble.md, Step 5). `404 api.conversation.actionNotFound` when it isn't waiting any more. */
        actionResult: (id: Id, callId: string, outcome: ScreenActionOutcome): Promise<SuccessResponse> =>
            this.fetch<SuccessResponse>('POST', `/assistant/conversation/${id}/tool/${encodeURIComponent(callId)}/action`, outcome)
    };

    /** The agents a conversation replies as, and the instructions they share (docs/agents.md). */
    agent = {
        /** The shared instructions and every agent, the built-in one first. */
        list: (): Promise<AgentListView> => this.fetch<AgentListView>('GET', '/assistant/agent'),
        /** Adds an agent. `409 api.agent.nameTaken` when another has its name; `400 api.agent.skillNotFound` for a skill that isn't there. */
        create: (input: AgentCreate): Promise<SuccessResponse & { _id: Id }> => this.fetch('POST', '/assistant/agent', input),
        /** Changes an agent; `model: null` clears its model. */
        update: (id: Id, input: AgentUpdate): Promise<SuccessResponse> => this.fetch<SuccessResponse>('PUT', `/assistant/agent/${id}`, input),
        /** Deletes an agent. `409 api.agent.builtIn` for Jarvis, `409 api.agent.isDefault` for the default one. */
        delete: (id: Id): Promise<SuccessResponse> => this.fetch<SuccessResponse>('DELETE', `/assistant/agent/${id}`),
        /** Makes an agent the one new conversations start with. */
        setDefault: (id: Id): Promise<SuccessResponse> => this.fetch<SuccessResponse>('POST', `/assistant/agent/${id}/default`),
        /** Saves the instructions every agent shares. */
        setSharedPrompt: (text: string): Promise<SuccessResponse> => this.fetch<SuccessResponse>('PUT', '/assistant/agent/shared-prompt', { text })
    };

    /** What Jarvis can do while it replies: the built-in tools and the MCP servers, and the effects (docs/tools.md). */
    tool = {
        /** Every provider with its tools (effect, on or off), the effects' switches, and the MCP servers' problems. */
        list: (): Promise<ToolListView> => this.fetch<ToolListView>('GET', '/assistant/tool'),
        /** Changes a tool: on or off; an MCP tool's effect or external (`null` puts it back). `404 api.tool.notFound`, `400 api.tool.builtInEffect`. */
        update: (name: string, input: ToolUpdate): Promise<SuccessResponse> => this.fetch<SuccessResponse>('PUT', `/assistant/tool/${encodeURIComponent(name)}`, input),
        /** Turns effects on or off for every agent. */
        setEffects: (effects: Partial<ToolEffects>): Promise<SuccessResponse> => this.fetch<SuccessResponse>('PUT', '/assistant/tool/effects', effects),
        /** Turns a whole provider on or off; its tools keep their own switches. `404 api.tool.providerNotFound`. */
        setProvider: (id: string, enabled: boolean): Promise<SuccessResponse> => this.fetch<SuccessResponse>('PUT', `/assistant/tool/provider/${encodeURIComponent(id)}`, { enabled }),
        /** One of a provider's actions (the browser's Open). `404 api.tool.providerNotFound`, `404 api.tool.actionNotFound`. */
        act: (id: string, action: string): Promise<SuccessResponse> => this.fetch<SuccessResponse>('POST', `/assistant/tool/provider/${encodeURIComponent(id)}/action/${encodeURIComponent(action)}`),
        /** Keeps a plugin's own secret (Telegram's bot token) in the Vault. `404 api.tool.secretNotFound`, `423 api.tool.secretLocked`. */
        setSecret: (id: string, name: string, value: string): Promise<SuccessResponse> =>
            this.fetch<SuccessResponse>('PUT', `/assistant/tool/provider/${encodeURIComponent(id)}/secret/${encodeURIComponent(name)}`, { value }),
        /** Removes a plugin's own secret from the Vault. `404 api.tool.secretNotFound`, `423 api.tool.secretLocked`. */
        removeSecret: (id: string, name: string): Promise<SuccessResponse> =>
            this.fetch<SuccessResponse>('DELETE', `/assistant/tool/provider/${encodeURIComponent(id)}/secret/${encodeURIComponent(name)}`),
        /** Finds the MCP servers again (the MCP folder and `tools.mcp`), and starts the ones that changed or failed. The issues say what was left out. */
        reload: (): Promise<ToolReloaded> => this.fetch<ToolReloaded>('POST', '/assistant/tool/reload')
    };

    /** Notifications to the owner, on Telegram, repeated until acknowledged (docs/notifications.md). */
    notification = {
        /** The notifications, newest first; how many wait for ✓ Got it; the channels. */
        list: (): Promise<NotificationListView> => this.fetch<NotificationListView>('GET', '/assistant/notification'),
        /** Sends one now. `409 api.notification.noChannel`. */
        send: (input: NotificationSend): Promise<SuccessResponse & { _id: Id }> => this.fetch('POST', '/assistant/notification', input),
        /** Sends a test that waits for ✓ Got it. `409 api.notification.noChannel`. */
        test: (): Promise<SuccessResponse & { _id: Id }> => this.fetch('POST', '/assistant/notification/test'),
        /** As if ✓ Got it was pressed. `404 api.notification.notFound`. */
        acknowledge: (id: Id): Promise<SuccessResponse> => this.fetch<SuccessResponse>('POST', `/assistant/notification/${id}/acknowledge`),
        /** Stops it repeating, without it being acknowledged. `404 api.notification.notFound`. */
        cancel: (id: Id): Promise<SuccessResponse> => this.fetch<SuccessResponse>('POST', `/assistant/notification/${id}/cancel`),
        /** Closes "while you were away" on every screen. */
        clearAway: (): Promise<SuccessResponse> => this.fetch<SuccessResponse>('POST', '/assistant/notification/away/clear'),
        /** Snoozes it: it stops now and comes again after `minutes` (default: its own snooze). */
        snooze: (id: Id, minutes?: number): Promise<SuccessResponse> => this.fetch<SuccessResponse>('POST', `/assistant/notification/${id}/snooze`, minutes !== undefined ? { minutes } : {})
    };

    /** Timers, alarms, reminders and tasks (docs/schedules.md): made by talking to Jarvis; the screen lists and controls them. */
    schedule = {
        /** Soonest first; paused and done last. */
        list: (): Promise<ScheduleListView> => this.fetch<ScheduleListView>('GET', '/assistant/schedule'),
        /** On or off, a timer's pause, resume or more time. `404 api.schedule.notFound`, `400 api.schedule.notTimer`. */
        update: (id: Id, input: ScheduleUpdate): Promise<SuccessResponse> => this.fetch<SuccessResponse>('PUT', `/assistant/schedule/${id}`, input),
        /** Goes off now; its next time doesn't move. */
        run: (id: Id): Promise<SuccessResponse> => this.fetch<SuccessResponse>('POST', `/assistant/schedule/${id}/run`),
        /** Deletes it, and stops it ringing. */
        delete: (id: Id): Promise<SuccessResponse> => this.fetch<SuccessResponse>('DELETE', `/assistant/schedule/${id}`)
    };

    /** Scripts and commands (docs/scripts.md): made and run by talking to Jarvis; the screen lists, runs, stops and undoes. */
    script = {
        /** The scripts, the allowed folders, and whether the sandbox works here. */
        list: (): Promise<ScriptListView> => this.fetch<ScriptListView>('GET', '/assistant/script'),
        /** A script with its code and earlier versions. `404 api.script.notFound`. */
        get: (name: string): Promise<ScriptDetailView> => this.fetch<ScriptDetailView>('GET', `/assistant/script/${encodeURIComponent(name)}`),
        /** Your run, queued at once; `always` saves what it needs as rules. `409 api.script.running`, `503 .sandbox`, `429 .busy`. */
        run: (name: string, input: ScriptRunInput = {}): Promise<{ run: ScriptRun }> => this.fetch<{ run: ScriptRun }>('POST', `/assistant/script/${encodeURIComponent(name)}/run`, input),
        /** An earlier version back. `404 api.script.versionNotFound`. */
        restore: (name: string, version: string): Promise<SuccessResponse> => this.fetch<SuccessResponse>('POST', `/assistant/script/${encodeURIComponent(name)}/restore`, { version }),
        /** The runs, newest first. */
        runs: (query: ScriptRunQuery = {}): Promise<{ runs: ScriptRun[] }> => this.fetch<{ runs: ScriptRun[] }>('GET', '/assistant/script/run', undefined, { query: definedOnly({ ...query }) }),
        /** A run and its whole output. `404 api.script.runNotFound`. */
        runDetail: (id: Id): Promise<{ run: ScriptRun; output: string }> => this.fetch<{ run: ScriptRun; output: string }>('GET', `/assistant/script/run/${id}`),
        /** Stops a run waiting or running. */
        stop: (id: Id): Promise<SuccessResponse> => this.fetch<SuccessResponse>('POST', `/assistant/script/run/${id}/stop`),
        /** Undoes a run's changes in the allowed folders. `410 api.script.undoGone`. */
        undo: (id: Id): Promise<ScriptUndoResult> => this.fetch<ScriptUndoResult>('POST', `/assistant/script/run/${id}/undo`),
        /** Your rules, newest first. */
        rules: (): Promise<{ rules: ScriptRule[] }> => this.fetch<{ rules: ScriptRule[] }>('GET', '/assistant/script/rule'),
        /** Takes a rule back; `schedules` are the script schedules now refused. `404 api.script.ruleNotFound`. */
        removeRule: (id: Id): Promise<SuccessResponse & { schedules: string[] }> => this.fetch<SuccessResponse & { schedules: string[] }>('DELETE', `/assistant/script/rule/${id}`)
    };

    /** To-do lists and the master to-do (docs/todos.md): Jarvis keeps them by talking; the screen shows and ticks them. */
    todo = {
        /** Every list, in order, with its open and overdue counts. */
        lists: (): Promise<TodoListsView> => this.fetch<TodoListsView>('GET', '/assistant/todo/list'),
        /** One list and its to-dos. `404 api.todo.listNotFound`. */
        list: (id: Id): Promise<TodoListDetail> => this.fetch<TodoListDetail>('GET', `/assistant/todo/list/${id}`),
        /** A new list. `409 api.todo.listTaken`, `400 api.todo.tooMany`. */
        createList: (input: { name: string; icon?: string }): Promise<{ _id: Id }> => this.fetch<{ _id: Id }>('POST', '/assistant/todo/list', input),
        /** Its name, icon, place in the master, order or headings. `409 api.todo.listTaken`, `409 api.todo.headingTaken`. */
        updateList: (id: Id, input: TodoListUpdate): Promise<SuccessResponse> => this.fetch<SuccessResponse>('PUT', `/assistant/todo/list/${id}`, input),
        /** Deletes the list and its to-dos. */
        deleteList: (id: Id): Promise<SuccessResponse> => this.fetch<SuccessResponse>('DELETE', `/assistant/todo/list/${id}`),
        /** Deletes the list's done to-dos. */
        clearDone: (id: Id): Promise<{ deleted: number }> => this.fetch<{ deleted: number }>('DELETE', `/assistant/todo/list/${id}/done`),
        /** A v1 to-do file (Markdown) as a new list. `400 api.todo.importEmpty`. */
        importList: (input: { name?: string; markdown: string }): Promise<TodoListDetail> => this.fetch<TodoListDetail>('POST', '/assistant/todo/list/import', input),
        /** The master to-do, built from the lists now. */
        master: (): Promise<TodoMasterView> => this.fetch<TodoMasterView>('GET', '/assistant/todo/master'),
        /** A new to-do. */
        create: (input: TodoCreate): Promise<{ _id: Id }> => this.fetch<{ _id: Id }>('POST', '/assistant/todo/item', input),
        /** Any of its fields; `done` ticks it. `404 api.todo.notFound`. */
        update: (id: Id, input: TodoUpdate): Promise<SuccessResponse> => this.fetch<SuccessResponse>('PUT', `/assistant/todo/item/${id}`, input),
        delete: (id: Id): Promise<SuccessResponse> => this.fetch<SuccessResponse>('DELETE', `/assistant/todo/item/${id}`),
        /** Dragged in a list: to its place in a heading, another heading or list (docs/todos.md, Dragging). */
        move: (id: Id, input: TodoMove): Promise<SuccessResponse> => this.fetch<SuccessResponse>('POST', `/assistant/todo/item/${id}/move`, input),
        /** Moved on the board: into a stage, within one, or back to its list (`stage` null). `404 api.todo.stageNotFound`. */
        moveStage: (id: Id, input: TodoStageMove): Promise<SuccessResponse> => this.fetch<SuccessResponse>('POST', `/assistant/todo/item/${id}/stage`, input),
        /** A list dragged in the panel, to its place. */
        moveList: (id: Id, index: number): Promise<SuccessResponse> => this.fetch<SuccessResponse>('POST', `/assistant/todo/list/${id}/move`, { index }),
        /** The Now board: a column per stage. */
        board: (): Promise<TodoBoardView> => this.fetch<TodoBoardView>('GET', '/assistant/todo/now'),
        /** The stages, with how many to-dos each holds. */
        stages: (): Promise<TodoStagesView> => this.fetch<TodoStagesView>('GET', '/assistant/todo/stages'),
        /** The stages, all of them in order. `409 api.todo.stageInUse` for one removed that holds to-dos, without `confirm`. */
        setStages: (input: TodoStagesUpdate): Promise<{ stages: TodoStagesView['stages'] }> => this.fetch<{ stages: TodoStagesView['stages'] }>('PUT', '/assistant/todo/stages', input)
    };

    /**
     * Records (docs/records.md): the collections the owner keeps by talking, to look at and tidy; made and changed by
     * talking, not here. `name` is the whole name, `user.meal`. Each write answers with `Jarvis-Change`.
     */
    record = {
        /** Every collection, in the order made. */
        collections: (): Promise<{ collections: RecordCollectionView[] }> => this.fetch<{ collections: RecordCollectionView[] }>('GET', '/assistant/record'),
        /** One collection. `404 api.record.collectionNotFound`. */
        collection: (name: string): Promise<RecordCollectionView> => this.fetch<RecordCollectionView>('GET', `/assistant/record/${encodeURIComponent(name)}`),
        /** Rows, or one figure. `400 api.record.queryInvalid`, with the problems as `issues`. */
        find: (name: string, query: RecordFind): Promise<RecordQueryResult> => this.fetch<RecordQueryResult>('POST', `/assistant/record/${encodeURIComponent(name)}/find`, query),
        /** Adds records, in one change; as added. `422 api.record.invalid`. */
        add: (name: string, records: RecordInput[]): Promise<{ records: RecordRow[] }> => this.fetch<{ records: RecordRow[] }>('POST', `/assistant/record/${encodeURIComponent(name)}`, { records }),
        /** Changes records, in one change (`null` takes a field off); as they are now. `404 api.record.notFound`. */
        change: (name: string, changes: { id: Id; fields: RecordInput }[]): Promise<{ records: RecordRow[] }> =>
            this.fetch<{ records: RecordRow[] }>('PATCH', `/assistant/record/${encodeURIComponent(name)}`, { changes }),
        /** Deletes records, in one change. */
        delete: (name: string, ids: Id[]): Promise<SuccessResponse> => this.fetch<SuccessResponse>('POST', `/assistant/record/${encodeURIComponent(name)}/delete`, { ids }),
        /** Deletes the collection with its records, in one change (undone with undo). */
        deleteCollection: (name: string): Promise<SuccessResponse> => this.fetch<SuccessResponse>('DELETE', `/assistant/record/${encodeURIComponent(name)}`),
        /** Gone from the file for good: `confirm` is its whole name, typed. `400 api.record.purgeConfirm`. */
        purgeCollection: (name: string, confirm: string): Promise<SuccessResponse> => this.fetch<SuccessResponse>('POST', `/assistant/record/${encodeURIComponent(name)}/purge`, { confirm })
    };

    /**
     * Saved views (docs/a2ui.md, Saved views): made and changed by talking; here opened, their buttons called, renamed
     * and deleted. A write's change comes back in `Jarvis-Change`, for the Undo toast.
     */
    view = {
        /** Every view, by name, each with its problems. */
        list: (): Promise<ViewListView> => this.fetch<ViewListView>('GET', '/assistant/view'),
        /** One view as stored, and its problems. `404 api.view.notFound`. */
        get: (id: Id): Promise<ViewDetail> => this.fetch<ViewDetail>('GET', `/assistant/view/${id}`),
        /** The view to draw: one `createSurface`, its data from the sources; its problems; each rows source's total. */
        open: (id: Id): Promise<ViewOpen> => this.fetch<ViewOpen>('GET', `/assistant/view/${id}/open`),
        /** A button's `callAgentFunction` → the messages for the renderer (a refusal is an `agentFunctionResponse` error, its code an i18n key). */
        call: (id: Id, message: CallAgentFunctionMessage): Promise<ViewCallAnswer> => this.fetch<ViewCallAnswer>('POST', `/assistant/view/${id}/call`, message),
        /** Renames it, or changes its icon or description. `409 api.view.nameTaken`. */
        update: (id: Id, input: ViewUpdate): Promise<SuccessResponse> => this.fetch<SuccessResponse>('PUT', `/assistant/view/${id}`, input),
        /** Deletes it (undone like any change). */
        delete: (id: Id): Promise<SuccessResponse> => this.fetch<SuccessResponse>('DELETE', `/assistant/view/${id}`)
    };

    /** What Jarvis is told to remember, with every change kept (docs/memory.md). */
    /** Transcripts (docs/scribe.md): what was said near Jarvis, a day at a time, with who said it. */
    transcript = {
        /** The transcripts, newest first (deleted ones too), and whether Jarvis is writing now. */
        list: (query: TranscriptListQuery = {}): Promise<TranscriptList> => this.fetch<TranscriptList>('GET', '/assistant/transcript', undefined, { query: definedOnly(query) }),
        /** One transcript: its lines and marks. `404 api.transcript.notFound`. */
        get: (id: Id): Promise<TranscriptView> => this.fetch<TranscriptView>('GET', `/assistant/transcript/${id}`),
        /** Renames, deletes or restores a transcript. `404 api.transcript.notFound`. */
        update: (id: Id, input: TranscriptUpdate): Promise<SuccessResponse> => this.fetch<SuccessResponse>('PUT', `/assistant/transcript/${id}`, input),
        /** Who said a line (undone by giving it back). `404 api.transcript.lineNotFound`, `404 api.person.notFound`. */
        setSpeaker: (id: Id, line: number, input: LineSpeakerUpdate): Promise<SuccessResponse & { line: TranscriptLine }> => this.fetch('PUT', `/assistant/transcript/${id}/line/${line}`, input),
        /** Starts a meeting: what is heard goes to a transcript of its own until it ends. `409 api.transcript.meetingOpen`. */
        startMeeting: (title: string): Promise<SuccessResponse & { _id: Id }> => this.fetch('POST', '/assistant/transcript/meeting', { title }),
        /** Ends the meeting going on. `409 api.transcript.noMeeting`. */
        endMeeting: (): Promise<SuccessResponse> => this.fetch<SuccessResponse>('POST', '/assistant/transcript/meeting/end'),
        /** Whether Jarvis is writing (on the record), or off until when; and the meeting going on. */
        recordState: (): Promise<RecordState> => this.fetch<RecordState>('GET', '/assistant/transcript/record'),
        /** Off the record (until the next day), or back on. */
        record: (on: boolean): Promise<RecordState> => this.fetch<RecordState>('PUT', '/assistant/transcript/record', { on })
    };

    memory = {
        /** The memories (newest change first), the deleted ones, and how full the prompt's block is. */
        list: (): Promise<MemoryListView> => this.fetch<MemoryListView>('GET', '/assistant/memory'),
        /** Saves a memory; one that says the same as another is merged into it (its `_id` answers). `400 api.memory.agentNotFound`, `400 api.memory.tooMany`. */
        create: (input: MemoryCreate): Promise<SuccessResponse & { _id: Id }> => this.fetch('POST', '/assistant/memory', input),
        /** Changes a memory; the version it replaces stays in its history. `404 api.memory.notFound`. */
        update: (id: Id, input: MemoryUpdate): Promise<SuccessResponse> => this.fetch<SuccessResponse>('PUT', `/assistant/memory/${id}`, input),
        /** Deletes a memory: hidden and not sent, but kept with its history. */
        delete: (id: Id): Promise<SuccessResponse> => this.fetch<SuccessResponse>('DELETE', `/assistant/memory/${id}`),
        /** A memory's history, a deleted one's too: every version, oldest first. `404 api.memory.notFound`. */
        history: (id: Id): Promise<MemoryHistoryView> => this.fetch<MemoryHistoryView>('GET', `/assistant/memory/${id}/history`),
        /** Goes back to a version (its `version`), or, without one, to the version before the last change (a deleted memory: before it was deleted). `404 api.memory.versionNotFound`. */
        restore: (id: Id, version?: number): Promise<SuccessResponse> => this.fetch<SuccessResponse>('POST', `/assistant/memory/${id}/restore`, version === undefined ? {} : { version })
    };

    /** How to do a task: instructions (templates in them) and the tools it needs (docs/skills.md). */
    skill = {
        /** Every skill, by name. */
        list: (): Promise<SkillListView> => this.fetch<SkillListView>('GET', '/assistant/skill'),
        /** Adds a skill. `409 api.skill.nameTaken` when another has its name. */
        create: (input: SkillCreate): Promise<SuccessResponse & { _id: Id }> => this.fetch('POST', '/assistant/skill', input),
        /** Changes a skill. `404 api.skill.notFound`, `409 api.skill.nameTaken`. */
        update: (id: Id, input: SkillUpdate): Promise<SuccessResponse> => this.fetch<SuccessResponse>('PUT', `/assistant/skill/${id}`, input),
        /** Deletes a skill, and takes it off the agents that have it. */
        delete: (id: Id): Promise<SuccessResponse> => this.fetch<SuccessResponse>('DELETE', `/assistant/skill/${id}`)
    };

    /** The AI engines (docs/engines.md). */
    engine = {
        /** The engines file, its problems, and every engine with its status and models. */
        list: (): Promise<EngineListView> => this.fetch<EngineListView>('GET', '/ai/engine'),
        /** Reads the engines file again. Invalid: the issues say why, and the engines stay as they were. */
        reload: (): Promise<EngineReloaded> => this.fetch<EngineReloaded>('POST', '/ai/engine/reload'),
        /** An engine's block in the config file as written (no key), and how its key is kept. */
        settings: (id: string): Promise<EngineSettingsView> => this.fetch<EngineSettingsView>('GET', `/ai/engine/${encodeURIComponent(id)}/settings`),
        /** Adds an engine to the config file; a key goes to the Vault. `409 api.engine.duplicateId`, `422 api.engine.settingsInvalid`, `423 api.engine.keyLocked`. */
        add: (settings: EngineSettings, key?: string): Promise<EngineSaved> => this.fetch<EngineSaved>('POST', '/ai/engine', { settings, key }),
        /** Changes an engine's block (its id can't change); `key` replaces its key in the Vault, `removeKey` removes it. */
        change: (id: string, settings: EngineSettings, options: { key?: string; removeKey?: boolean } = {}): Promise<EngineSaved> =>
            this.fetch<EngineSaved>('PUT', `/ai/engine/${encodeURIComponent(id)}`, { settings, key: options.key, removeKey: options.removeKey }),
        /** Deletes an engine from the config file (a running one is stopped), and its key from the Vault. */
        remove: (id: string): Promise<EngineSaved> => this.fetch<EngineSaved>('DELETE', `/ai/engine/${encodeURIComponent(id)}`),
        /** Whether an engine, as typed, answers its model list: with `key`, or the saved engine's (only at its own URL). */
        test: (settings: { id?: string; kind: EngineKind; url: string }, key?: string): Promise<EngineTestResult> => this.fetch<EngineTestResult>('POST', '/ai/engine/test', { settings, key }),
        /** Starts an engine; it is `starting` until it answers. `409 api.engine.portInUse`, `api.engine.alreadyRunning`, `422 api.engine.missingFiles`, … */
        start: (id: string): Promise<SuccessResponse> => this.fetch<SuccessResponse>('POST', `/ai/engine/${encodeURIComponent(id)}/start`),
        /** Turns an engine on or off (`enabled` in its block). Off, a running one is stopped; on, it isn't started. */
        setEnabled: (id: string, enabled: boolean): Promise<EngineSaved> => this.fetch<EngineSaved>('POST', `/ai/engine/${encodeURIComponent(id)}/enabled`, { enabled }),
        /** Stops an engine; resolves once it has exited. */
        stop: (id: string): Promise<SuccessResponse> => this.fetch<SuccessResponse>('POST', `/ai/engine/${encodeURIComponent(id)}/stop`),
        /** The engine's output from `after` on; without it, its end. */
        log: (id: string, after?: number): Promise<EngineLogView> => this.fetch<EngineLogView>('GET', `/ai/engine/${encodeURIComponent(id)}/log`, undefined, { query: definedOnly({ after }) }),
        /** The engine kinds, the core's and the plugins', for the Add engine form. */
        kinds: (): Promise<{ kinds: EngineKindView[] }> => this.fetch<{ kinds: EngineKindView[] }>('GET', '/ai/engine/kinds'),
        /** The models set up on AI → Engines (llama.cpp's router preset, or a plugin's kind's) and the file they make. `409 api.engine.noPreset` without `"preset": true`, `409 api.engine.kindOff` while its kind's plugin is off. */
        preset: (id: string): Promise<LlamaPresetView> => this.fetch<LlamaPresetView>('GET', `/ai/engine/${encodeURIComponent(id)}/preset`),
        /** Turns one model of a llama.cpp preset on or off, by name. `409 api.engine.presetInvalid` when it would clash with another model that is on. */
        setModelEnabled: (id: string, name: string, enabled: boolean): Promise<LlamaModelToggled> =>
            this.fetch<LlamaModelToggled>('POST', `/ai/engine/${encodeURIComponent(id)}/preset/enabled`, { name, enabled }),
        /** Loads one model of a llama.cpp preset when the router starts, or not (its `load-on-startup` setting), by name. */
        setModelStartup: (id: string, name: string, loadOnStartup: boolean): Promise<LlamaModelToggled> =>
            this.fetch<LlamaModelToggled>('POST', `/ai/engine/${encodeURIComponent(id)}/preset/startup`, { name, loadOnStartup }),
        /** Saves a llama.cpp engine's models and writes the INI. A running engine needs a restart to use them (`restart`). */
        savePreset: (id: string, input: LlamaPresetUpdate): Promise<LlamaPresetSaved> => this.fetch<LlamaPresetSaved>('PUT', `/ai/engine/${encodeURIComponent(id)}/preset`, input),
        /** Reads the engine's own file (a path on the server: Basalt's basalt_config.json) into models to look at; nothing is saved. `409 api.engine.noImport`, `422 api.engine.importFailed`. */
        importPreset: (id: string, file: string): Promise<LlamaPresetImported> => this.fetch<LlamaPresetImported>('POST', `/ai/engine/${encodeURIComponent(id)}/preset/import`, { file }),
        /** An audio.cpp engine's models and the JSON file they make. `409 api.engine.noPreset` without `"preset": true`. */
        audioPreset: (id: string): Promise<AudioPresetView> => this.fetch<AudioPresetView>('GET', `/ai/engine/${encodeURIComponent(id)}/audio`),
        /** Saves an audio.cpp engine's models and writes the JSON. A running engine needs a restart to use them (`restart`). */
        saveAudioPreset: (id: string, input: AudioPresetUpdate): Promise<AudioPresetSaved> => this.fetch<AudioPresetSaved>('PUT', `/ai/engine/${encodeURIComponent(id)}/audio`, input),
        /** Reads an audio.cpp config file (a path on the server's machine) into models to look at. Nothing is saved. `422 api.engine.importFailed` when it can't be read. */
        importAudio: (id: string, file: string): Promise<AudioImported> => this.fetch<AudioImported>('POST', `/ai/engine/${encodeURIComponent(id)}/audio/import`, { file })
    };

    /** The voices Jarvis speaks with, and the speech model and voice chosen (docs/voices.md). */
    voice = {
        /** The library, and the speech model and voice chosen. */
        list: (): Promise<VoiceListView> => this.fetch<VoiceListView>('GET', '/ai/voice'),
        /** Adds a voice. `409 api.voice.nameTaken`, `413 api.voice.tooLarge`, `422 api.voice.badAudio` (not a 16-bit PCM WAV). */
        add: (input: VoiceCreate): Promise<SuccessResponse> => this.fetch<SuccessResponse>('POST', '/ai/voice', input),
        /** Changes a voice's transcript and/or recording. `404 api.voice.notFound`, `413 api.voice.tooLarge`, `422 api.voice.badAudio`. */
        update: (name: string, input: VoiceUpdate): Promise<SuccessResponse> => this.fetch<SuccessResponse>('PUT', `/ai/voice/${encodeURIComponent(name)}`, input),
        /** Chooses the speech model, the voice (null goes back to the default) or the speed (0.5 to 2). `404 api.voice.notFound`. */
        choose: (input: VoiceChoiceUpdate): Promise<SuccessResponse> => this.fetch<SuccessResponse>('PUT', '/ai/voice/choice', input),
        /**
         * A few words said with a voice (absent: the chosen one; null: none from the library), the chosen model and speed: to
         * try a voice, or a sentence read aloud. Aborting `signal` cancels it (it throws the abort's reason, not an ApiError).
         */
        speak: (text: string, voice?: string | null, signal?: AbortSignal): Promise<VoiceSpoken> =>
            this.fetch<VoiceSpoken>('POST', '/ai/voice/speak', voice === undefined ? { text } : { text, voice }, signal ? { signal } : {}),
        /** A few words said with the chosen voice, kept in the speech cache (docs/voices.md): said again from there, at once. */
        speakCached: (text: string, signal?: AbortSignal): Promise<VoiceSpoken> => this.fetch<VoiceSpoken>('POST', '/ai/voice/speak', { text, cache: true }, signal ? { signal } : {}),
        /** Says texts ahead into the speech cache, in the background, with the chosen voice: `added` were not waiting already. */
        prepare: (texts: string[]): Promise<{ added: number }> => this.fetch<{ added: number }>('POST', '/ai/voice/prepare', { texts }),
        /** A voice's recording, as a WAV. */
        audio: (name: string): Promise<ArrayBuffer> => this.fetch<ArrayBuffer>('GET', `/ai/voice/${encodeURIComponent(name)}/audio`, undefined, { binary: true }),
        delete: (name: string): Promise<SuccessResponse> => this.fetch<SuccessResponse>('DELETE', `/ai/voice/${encodeURIComponent(name)}`)
    };

    /** The files given to Jarvis in conversations (docs/attachments.md). */
    attachment = {
        /**
         * Keeps a file, to send with a message (by its `_id`). `413 api.attachment.tooLarge` past 20 MB, `422
         * api.attachment.empty`.
         */
        add: async (file: Blob, name: string, signal?: AbortSignal): Promise<Attachment> =>
            (await this.fetch<{ success: true; attachment: Attachment }>('POST', '/assistant/attachment', file, { query: { name }, signal })).attachment,
        /** What a file is. `404 api.attachment.notFound`. */
        get: (id: Id): Promise<Attachment> => this.fetch<Attachment>('GET', `/assistant/attachment/${id}`),
        /** The file's bytes, to save it. */
        content: (id: Id): Promise<ArrayBuffer> => this.fetch<ArrayBuffer>('GET', `/assistant/attachment/${id}/content`, undefined, { binary: true }),
        /** Deletes a file taken off the message box before it was sent. */
        delete: (id: Id): Promise<SuccessResponse> => this.fetch<SuccessResponse>('DELETE', `/assistant/attachment/${id}`)
    };

    /** The plugins (docs/plugins.md): which are on, turning one on or off, and a plugin's socket. */
    plugin = {
        /** The ids of the plugins running: the client shows their screens. */
        list: (): Promise<PluginList> => this.fetch<PluginList>('GET', '/plugin'),
        /**
         * Turns a plugin on or off (its switch on the Tools screen): written into the config file, and started or stopped at
         * once. `404 api.plugin.notFound`, `422 api.plugin.configInvalid`, `409 api.config.changed`.
         */
        update: (id: string, input: PluginUpdate): Promise<SuccessResponse> => this.fetch<SuccessResponse>('PUT', `/plugin/${encodeURIComponent(id)}`, input),
        /** Sets one of the settings on a plugin's card (Weather's home), applied at once. `404 api.plugin.notFound`, `api.plugin.settingNotFound`; `422 api.plugin.configInvalid`. */
        setSetting: (id: string, key: string, value: string): Promise<SuccessResponse> =>
            this.fetch<SuccessResponse>('PUT', `/plugin/${encodeURIComponent(id)}/setting/${encodeURIComponent(key)}`, { value }),
        /**
         * Opens a plugin's socket (the browser's panel). Text messages are JSON the plugin defines; binary ones its own.
         * The access token goes in the protocol list, as dictation's. A plugin that is off, or has none, refuses it.
         */
        open: async (id: string): Promise<WebSocket> => {
            const token = await this.getAccessToken();
            const url = new URL(`${this.options.baseUrl}/plugin/${encodeURIComponent(id)}/socket`, globalThis.location?.href);
            url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
            const socket = new WebSocket(url, ['jarvis', `bearer.${token}`]);
            socket.binaryType = 'arraybuffer';
            return socket;
        }
    };

    /** Dictation (docs/dictation.md): the microphone's socket, and the recordings. */
    dictation = {
        /**
         * Opens a dictation socket. Send it 16 kHz mono 16-bit PCM (binary) and `{ "type": "stop" }` at the end; it answers
         * with `DictationMessage`s. A browser can't set `Authorization` on a WebSocket, so the access token goes in the
         * protocol list. A refused token closes it before it opens (as a 401, which a browser doesn't show).
         */
        open: async (): Promise<WebSocket> => {
            const token = await this.getAccessToken();
            const url = new URL(`${this.options.baseUrl}/assistant/dictation`, globalThis.location?.href);
            url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
            const socket = new WebSocket(url, ['jarvis', `bearer.${token}`]);
            socket.binaryType = 'arraybuffer';
            return socket;
        },
        /** A dictation's recording, as a WAV. `404 api.dictation.notFound`. */
        audio: (id: Id): Promise<ArrayBuffer> => this.fetch<ArrayBuffer>('GET', `/assistant/dictation/${id}/audio`, undefined, { binary: true })
    };

    /** AI → People (docs/hands-free.md, Who is speaking): the voices Jarvis knows. */
    /** AI → Devices (docs/devices.md): the paired phones, pairing codes, and the phone's own public routes. */
    device = {
        /** Every device, oldest first, with whether it is online. */
        list: (): Promise<{ devices: Device[] }> => this.fetch<{ devices: Device[] }>('GET', '/ai/device'),
        /** A new pairing code, in place of the live one, with its links. `409 api.device.tooMany`. */
        code: (): Promise<PairingCode> => this.fetch<PairingCode>('POST', '/ai/device/code'),
        /** `404 api.device.notFound`. */
        rename: (id: Id, name: string): Promise<SuccessResponse> => this.fetch<SuccessResponse>('PUT', `/ai/device/${id}`, { name }),
        /** Its token ends at once and its socket closes. `404 api.device.notFound`. */
        remove: (id: Id): Promise<SuccessResponse> => this.fetch<SuccessResponse>('DELETE', `/ai/device/${id}`),
        /** The phone's exchange (public, no token): the code for a device token. `401 api.device.invalidCode`, `409 api.device.tooMany`. */
        pair: (input: DevicePair): Promise<DevicePaired> => this.fetch<DevicePaired>('POST', '/ai/device/pair', input, { bearerToken: false }),
        /** The APK's version (public), for the app's Update. The APK itself is `<origin>/api/v1/android/app.apk`. */
        appInfo: (): Promise<AndroidAppInfo> => this.fetch<AndroidAppInfo>('GET', '/android/version', undefined, { bearerToken: false })
    };

    person = {
        /** Whether voices are told apart, the threshold, the owner's clips (removed ones too), and Jarvis's own voice. */
        view: (): Promise<PeopleView> => this.fetch<PeopleView>('GET', '/ai/person'),
        /** A sentence read aloud (its dictation), kept as a clip of the owner's voice, or why not. `404 api.dictation.notFound`. */
        train: (input: TrainClip): Promise<TrainResult> => this.fetch<TrainResult>('POST', '/ai/person/owner/clip', input),
        /** A clip, as a WAV. `404 api.person.clipNotFound`. */
        audio: (id: Id): Promise<ArrayBuffer> => this.fetch<ArrayBuffer>('GET', `/ai/person/clip/${id}/audio`, undefined, { binary: true }),
        /** Removes a clip: not matched against, restorable. */
        removeClip: (id: Id): Promise<SuccessResponse> => this.fetch<SuccessResponse>('DELETE', `/ai/person/clip/${id}`),
        /** A removed clip back. */
        restoreClip: (id: Id): Promise<SuccessResponse> => this.fetch<SuccessResponse>('POST', `/ai/person/clip/${id}/restore`),
        /** Names the voice in phrases heard (their recordings): a new person, or one known by that name. `409 api.person.noModel`. */
        name: (input: NamePhrases): Promise<SuccessResponse & { _id: Id; kept: number }> => this.fetch('POST', '/ai/person', input),
        /** Renames a person, gives or ends their grant, or ignores them. `404 api.person.notFound`, `409 api.person.nameTaken` (`params.other`: who has the name). */
        update: (id: Id, input: PersonUpdate): Promise<SuccessResponse> => this.fetch<SuccessResponse>('PUT', `/ai/person/${id}`, input),
        /** Find matches: the lines of the last `days` (30) whose voice is close to the person's, grouped by whom they are now. */
        matches: (id: Id, days?: number): Promise<PersonMatches> => this.fetch<PersonMatches>('GET', `/ai/person/${id}/matches`, undefined, { query: definedOnly({ days }) }),
        /** Gives lines to the person (each a change on its transcript, undoable). */
        assign: (id: Id, lines: { transcript: Id; line: number }[]): Promise<SuccessResponse & { changed: number }> => this.fetch('POST', `/ai/person/${id}/assign`, { lines }),
        /** Merges a person into the owner or another person; null unmerges them. `404 api.person.notFound`, `409 api.person.mergeSelf`. */
        merge: (id: Id, into: MergeTarget | null): Promise<SuccessResponse> => this.fetch<SuccessResponse>('POST', `/ai/person/${id}/merge`, { into }),
        /** Deletes a person: hidden, not matched against, their grant ended; restorable. */
        remove: (id: Id): Promise<SuccessResponse> => this.fetch<SuccessResponse>('DELETE', `/ai/person/${id}`),
        /** A deleted person back. `409 api.person.nameTaken`. */
        restore: (id: Id): Promise<SuccessResponse> => this.fetch<SuccessResponse>('POST', `/ai/person/${id}/restore`)
    };

    /** Hands-free (docs/hands-free.md): the microphone kept open, and Jarvis deciding what is said to it. */
    listen = {
        /**
         * Opens a hands-free socket. Send it 16 kHz mono 16-bit PCM (binary) while it is open, and `ListenClientMessage`s; it
         * answers with `ListenMessage`s. The access token goes in the protocol list, as for dictation.
         */
        open: async (): Promise<WebSocket> => {
            const token = await this.getAccessToken();
            const url = new URL(`${this.options.baseUrl}/assistant/listen`, globalThis.location?.href);
            url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
            const socket = new WebSocket(url, ['jarvis', `bearer.${token}`]);
            socket.binaryType = 'arraybuffer';
            return socket;
        }
    };

    /** Applications → Read aloud: the texts kept to read aloud (docs/reading.md). */
    reading = {
        /** The summaries, the most recently changed first. */
        list: (): Promise<ReadingSummary[]> => this.fetch<ReadingSummary[]>('GET', '/app/reading'),
        /** The text, and the sentence reading stopped at. `404 api.reading.notFound`. */
        get: (id: Id): Promise<Reading> => this.fetch<Reading>('GET', `/app/reading/${id}`),
        create: (input: ReadingCreate = {}): Promise<{ success: true; _id: Id }> => this.fetch('POST', '/app/reading', input),
        /** A new text goes back to the first sentence, unless `sentence` comes with it. */
        update: (id: Id, input: ReadingUpdate): Promise<SuccessResponse> => this.fetch<SuccessResponse>('PUT', `/app/reading/${id}`, input),
        delete: (id: Id): Promise<SuccessResponse> => this.fetch<SuccessResponse>('DELETE', `/app/reading/${id}`)
    };

    /** Assistant → Workspace: the files Jarvis keeps, browsed, read aloud and edited (docs/workspace.md). */
    workspace = {
        /** Every file and folder, by path. */
        list: (): Promise<WorkspaceEntry[]> => this.fetch<WorkspaceEntry[]>('GET', '/assistant/workspace'),
        /** A file's text. `404 api.workspace.notFound`, `422 api.workspace.tooLarge` or `api.workspace.notText`. */
        read: (path: string): Promise<WorkspaceContent> => this.fetch<WorkspaceContent>('GET', '/assistant/workspace/content', undefined, { query: { path } }),
        /** An image's bytes, to show in a file. `422 api.workspace.notImage`. */
        image: (path: string): Promise<ArrayBuffer> => this.fetch<ArrayBuffer>('GET', '/assistant/workspace/image', undefined, { query: { path }, binary: true }),
        /**
         * A URL that plays an audio or video file, for a `<video src>` or `<audio src>`: it carries a link token for that
         * one file, since the element can't send the access token (docs/auth.md, Link tokens). The server sends it in
         * pieces, so it starts at once and seeks. `422 api.workspace.notMedia`, `404 api.workspace.notFound`.
         */
        mediaUrl: async (path: string): Promise<{ url: string; expireAt: string }> => {
            const { token, expireAt } = await this.fetch<WorkspaceMediaLink>('GET', '/assistant/workspace/media-link', undefined, { query: { path } });
            const url = new URL(this.options.baseUrl + '/assistant/workspace/media' + queryString({ path, token }), globalThis.location?.href).href;
            return { url, expireAt };
        },
        /** Saves its text; with `version`, a version in its history. `409 api.workspace.changed` when it changed since `updatedAt`. */
        save: (input: WorkspaceSave): Promise<FileSaved> => this.fetch<FileSaved>('PUT', '/assistant/workspace/content', input),
        /**
         * Makes a version of what was autosaved since the last one, as you leave the file (another file, another screen,
         * the page closed: the call goes on). `versioned: false` when there was nothing new.
         */
        version: (path: string): Promise<{ success: true; versioned: boolean }> => this.fetch('POST', '/assistant/workspace/version', { path }, { keepalive: true }),
        /** A file's record in its history. `404 api.workspace.noHistory` when it has none yet. */
        file: (path: string): Promise<WorkspaceFileInfo> => this.fetch<WorkspaceFileInfo>('GET', '/assistant/workspace/file', undefined, { query: { path } }),
        /** One version of a file, with its text when it is text and kept. `404 api.workspace.versionGone`. */
        fileVersion: (id: Id, version: number): Promise<WorkspaceVersion> => this.fetch<WorkspaceVersion>('GET', `/assistant/workspace/file/${id}/version/${version}`),
        /** What is in the trash, newest first (docs/workspace.md, Trash). */
        trash: (): Promise<WorkspaceTrashItem[]> => this.fetch<WorkspaceTrashItem[]>('GET', '/assistant/workspace/trash'),
        /**
         * Brings a file back from the trash, at its path or at `as`. `409 api.workspace.pathTaken` when another file holds
         * it (ask for another name); `404 api.workspace.notInTrash`.
         */
        restore: (id: Id, as?: string): Promise<{ success: true; path: string }> => this.fetch('POST', `/assistant/workspace/trash/${id}/restore`, as === undefined ? {} : { as }),
        /** Empty trash: everything in it deleted for good. */
        emptyTrash: (): Promise<{ success: true; removed: number }> => this.fetch('DELETE', '/assistant/workspace/trash')
    };

    /** The log viewer (docs/logger.md, Log viewer). */
    log = {
        /** No query: the latest records (the server's buffer). With `before` and `skip`: the page before them, from the log files. */
        list: (query: LogQuery = {}): Promise<LogView> => this.fetch<LogView>('GET', '/system/log', undefined, { query: definedOnly(query) }),

        /**
         * The live log stream (Server-Sent Events): `start`, the buffered records the levels allow (after `after` when
         * `since` is still the server's start), then each new one, until the access token expires or `signal` aborts.
         * Resolves when the stream ends; call again to reconnect. A failed connection is thrown as an {@link ApiError}.
         */
        stream: async (query: LogStreamQuery, handlers: LogStreamHandlers, signal: AbortSignal, retried = false): Promise<void> => {
            const levels = Object.entries(query.levels)
                .map(([key, level]) => `${key}:${level}`)
                .join(',');
            const url = this.options.baseUrl + '/system/log/stream' + queryString(definedOnly({ levels, after: query.after, since: query.since }));
            const headers = { Accept: 'text/event-stream', Authorization: `Bearer ${await this.getAccessToken()}` };
            let response: Response;
            try {
                response = await fetch(url, { headers, credentials: 'include', signal });
            } catch {
                if (signal.aborted) return;
                throw new ApiError(0, 'api.error.network');
            }
            // The token was refused (the server restarted): get a new one once, as `fetch` does.
            if (response.status === 401 && !retried) {
                this.token = null;
                return this.log.stream(query, handlers, signal, true);
            }
            if (!response.ok || !response.body) {
                const body = (await response.json().catch(() => null)) as Partial<ApiErrorBody> | null;
                throw new ApiError(body?.statusCode ?? response.status, body?.key ?? 'api.error.network', body ?? {});
            }
            await readEventStream(response.body, signal, (name, data, id) => {
                if (name === 'start') handlers.start(JSON.parse(data));
                else if (name === 'record') handlers.record(JSON.parse(data), id == null ? null : Number(id));
            });
        }
    };

    /** System → Debug (docs/debug.md). */
    debug = {
        /**
         * The live stream of what the models are sent and answer (Server-Sent Events): `start`, then each request and,
         * once it ended, its response, until the access token expires or `signal` aborts. Nothing earlier is sent. Resolves
         * when the stream ends; call again to reconnect. A failed connection is thrown as an {@link ApiError}
         * (`429 api.debug.busy`: too many Debug pages listen).
         */
        stream: async (handlers: DebugStreamHandlers, signal: AbortSignal, retried = false): Promise<void> => {
            const headers = { Accept: 'text/event-stream', Authorization: `Bearer ${await this.getAccessToken()}` };
            let response: Response;
            try {
                response = await fetch(this.options.baseUrl + '/system/debug/stream', { headers, credentials: 'include', signal });
            } catch {
                if (signal.aborted) return;
                throw new ApiError(0, 'api.error.network');
            }
            if (response.status === 401 && !retried) {
                this.token = null;
                return this.debug.stream(handlers, signal, true);
            }
            if (!response.ok || !response.body) {
                const body = (await response.json().catch(() => null)) as Partial<ApiErrorBody> | null;
                throw new ApiError(body?.statusCode ?? response.status, body?.key ?? 'api.error.network', body ?? {});
            }
            await readEventStream(response.body, signal, (name, data) => {
                if (name === 'start') handlers.start?.();
                else if (name === 'request') handlers.request(JSON.parse(data));
                else if (name === 'response') handlers.response(JSON.parse(data));
            });
        }
    };

    /**
     * Posts to a route that answers with a streamed reply (docs/conversations.md, The stream) and reads it to the end.
     * A failure before the stream opens (the message wasn't saved) is thrown; one after it is the end's `error`, and so
     * is a stream cut off before its end (`api.error.network`).
     */
    private async streamReply(path: string, body: object | undefined, handlers: ReplyHandlers, retried = false, signal?: AbortSignal): Promise<ReplyEnd> {
        const headers: Record<string, string> = { Accept: 'text/event-stream', Authorization: `Bearer ${await this.getAccessToken()}` };
        if (body != null) headers['Content-Type'] = 'application/json';
        // Aborted: the stream ends quietly, as when the server ends it.
        const stopped = (): ReplyEnd => ({ message: null, error: null });
        let response: Response;
        try {
            response = await fetch(this.options.baseUrl + path, { method: 'POST', credentials: 'include', headers, body: body != null ? JSON.stringify(body) : undefined, signal });
        } catch {
            if (signal?.aborted) return stopped();
            throw new ApiError(0, 'api.error.network');
        }
        if (response.status === 401 && !retried) {
            this.token = null;
            return this.streamReply(path, body, handlers, true, signal);
        }
        if (!response.ok || !response.body) {
            const error = (await response.json().catch(() => null)) as Partial<ApiErrorBody> | null;
            throw new ApiError(error?.statusCode ?? response.status, error?.key ?? (response.status >= 500 ? 'api.error.network' : 'api.error.unknown'), error ?? {});
        }

        const end: ReplyEnd = { message: null, error: null };
        let ended = false;
        try {
            await readEventStream(response.body, signal ?? new AbortController().signal, (name, data) => {
                const json = JSON.parse(data) as Record<string, unknown>;
                if (name === 'message') handlers.saved?.(json.message as ConversationMessage, json.conversationId as Id);
                else if (name === 'delta') handlers.delta?.(json.text as string);
                else if (name === 'thinking') handlers.thinking?.(json.text as string);
                else if (name === 'tool') handlers.tool?.(json.call as ToolCallView);
                else if (name === 'audio') handlers.audio?.(json as unknown as ReplyAudio);
                else if (name === 'audio-error') {
                    const error = json as Partial<ApiErrorBody>;
                    handlers.audioError?.(new ApiError(error.statusCode ?? 0, error.key ?? 'api.error.unknown', error));
                } else if (name === 'done' || name === 'error') {
                    ended = true;
                    end.message = (json.message as ConversationMessage | null | undefined) ?? null;
                    if (name === 'error') {
                        const error = json as Partial<ApiErrorBody>;
                        end.error = new ApiError(error.statusCode ?? 0, error.key ?? 'api.error.unknown', error);
                    }
                }
            });
        } catch {
            // The connection broke: below.
        }
        if (!ended) {
            if (signal?.aborted) return stopped();
            end.error = new ApiError(0, 'api.error.network');
        }
        return end;
    }

    /**
     * Calls the API. Resolves with the JSON answer (or an ArrayBuffer with `options.binary`); a failed response is
     * thrown as an {@link ApiError} with the server's status and key. A `Blob` body (a file) is sent as it is, with its
     * own type; any other is sent as JSON.
     */
    async fetch<T>(method: ApiMethod, path: string, body?: object, options: FetchOptions = {}, retried = false): Promise<T> {
        const url = this.options.baseUrl + path + queryString(options.query);
        const headers: Record<string, string> = { Accept: 'application/json' };
        const file = typeof Blob !== 'undefined' && body instanceof Blob ? body : null;
        if (file) headers['Content-Type'] = file.type || 'application/octet-stream';
        else if (body != null) headers['Content-Type'] = 'application/json';
        if (options.bearerToken !== false) headers.Authorization = `Bearer ${await this.getAccessToken()}`;

        let response: Response;
        try {
            response = await fetch(url, {
                method,
                credentials: 'include',
                headers,
                body: file ?? (body != null ? JSON.stringify(body) : undefined),
                signal: options.signal,
                keepalive: options.keepalive
            });
        } catch (error) {
            if (options.signal?.aborted) throw error;
            throw new ApiError(0, 'api.error.network');
        }

        if (response.ok) {
            const result = (options.binary ? await response.arrayBuffer() : await response.json()) as T;
            this.tellChanged(response.headers.get(CHANGE_HEADER));
            return result;
        }

        // The token was refused (the server restarted, or the session ended): get a new one once. If the session is gone,
        // getting it fails with 401, which ends the session and tells the listeners.
        if (response.status === 401 && options.bearerToken !== false && !retried) {
            this.token = null;
            return this.fetch<T>(method, path, body, options, true);
        }

        const error = (await response.json().catch(() => null)) as Partial<ApiErrorBody> | null;
        const key = error?.key ?? (response.status >= 500 ? 'api.error.network' : 'api.error.unknown');
        throw new ApiError(error?.statusCode ?? response.status, key, error ?? {});
    }

    /** Tells the `change` listeners of the changes a call made, from its `Jarvis-Change` header (ids, comma separated). */
    private tellChanged(header: string | null): void {
        if (!header || this.changed.size === 0) return;
        const changes = header
            .split(',')
            .map(Number)
            .filter((id) => Number.isInteger(id) && id > 0);
        if (changes.length > 0) for (const listener of this.changed) listener(changes);
    }
}
