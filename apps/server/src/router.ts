import type http from 'node:http';
import type { Duplex } from 'node:stream';
import rateLimit, { type Options as RateLimitOptions } from 'express-rate-limit';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { WebSocketServer, type WebSocket } from 'ws';

import { CallAgentFunctionMessageSchema, type CallAgentFunctionMessage } from '@jarvis/a2ui';
import type { PluginSocket } from '@jarvis/plugin';
import type { ViewerErrorCode, ViewerHandler } from '@jarvis/ledger-viewer';

import type { HealthResponse, HealthStatus, LogModule } from '@jarvis/shared';
import { DEFAULT_RATE_LIMITS, describeSettings, type Config, type RateLimitName } from './config.ts';
import { changesBy } from './db/index.ts';
import { type Logger, AppError, StatusCode, version, build } from './utility/index.ts';
import { type Model, type ReplyEnd, type ReplyEvents, LOG_STREAMS } from './models/index.ts';
import {
    AgentCreateSchema,
    ChangeListQuerySchema,
    ChangeRevertSchema,
    AgentUpdateSchema,
    SharedPromptSchema,
    MemoryCreateSchema,
    MemoryRestoreSchema,
    MemoryUpdateSchema,
    type MemoryHistoryView,
    SkillCreateSchema,
    SkillUpdateSchema,
    ViewUpdateSchema,
    NotificationSendSchema,
    NotificationSnoozeSchema,
    ScheduleUpdateSchema,
    ScriptNameSchema,
    ScriptRestoreSchema,
    ScriptRunBodySchema,
    ScriptRunQuerySchema,
    TodoCreateSchema,
    TodoImportSchema,
    TodoListCreateSchema,
    RecordAddSchema,
    RecordChangeSchema,
    RecordCollectionParamsSchema,
    RecordDeleteSchema,
    RecordFindSchema,
    RecordPurgeSchema,
    TrainClipSchema,
    NamePhrasesSchema,
    PersonMergeSchema,
    PersonUpdateSchema,
    TodoListMoveSchema,
    TodoListUpdateSchema,
    TodoMoveSchema,
    TodoStageMoveSchema,
    TodoStagesUpdateSchema,
    TodoUpdateSchema,
    ToolEffectsUpdateSchema,
    ProviderIdSchema,
    ToolNameSchema,
    ToolProviderUpdateSchema,
    PluginSettingParamsSchema,
    PluginSettingSetSchema,
    PluginUpdateSchema,
    ProviderActionParamsSchema,
    ProviderSecretParamsSchema,
    ProviderSecretSetSchema,
    ToolUpdateSchema,
    ToolApprovalSchema,
    ToolFormAnswerSchema,
    ToolCallIdParamSchema,
    ScreenActionOutcomeSchema,
    ConfigSaveSchema,
    SettingsDocumentSchema,
    ConfigValidateSchema,
    ConversationCreateSchema,
    ConversationMessageCreateSchema,
    ConversationRetrySchema,
    ConversationUpdateSchema,
    EngineAddSchema,
    EngineChangeSchema,
    EngineIdParamSchema,
    EngineTestSchema,
    EngineLogQuerySchema,
    IdParamSchema,
    LlamaModelEnabledSchema,
    EngineEnabledSchema,
    LlamaModelStartupSchema,
    AudioImportSchema,
    AudioPresetUpdateSchema,
    LlamaPresetUpdateSchema,
    PresetImportSchema,
    LogQuerySchema,
    VoiceChoiceUpdateSchema,
    VoiceCreateSchema,
    VoiceNameParamSchema,
    VoiceSpeakSchema,
    VoicePrepareSchema,
    VoiceUpdateSchema,
    ReadingCreateSchema,
    WorkspaceMediaQuerySchema,
    WorkspaceFileQuerySchema,
    WorkspaceReadQuerySchema,
    WorkspaceRestoreSchema,
    WorkspaceSaveSchema,
    WorkspaceTrashParamsSchema,
    WorkspaceVersionParamsSchema,
    WorkspaceVersionSchema,
    ReadingUpdateSchema,
    AttachmentUploadQuerySchema,
    LogStreamQuerySchema,
    DICTATION_FRAME_MAX,
    DICTATION_PROTOCOL,
    DICTATION_TOKEN_PREFIX,
    DEVICE_TOKEN_PREFIX,
    DevicePairSchema,
    DeviceUpdateSchema,
    LastConversationSchema,
    AssignLinesSchema,
    LineSpeakerUpdateSchema,
    MatchesQuerySchema,
    MeetingStartSchema,
    RecordUpdateSchema,
    TranscriptListQuerySchema,
    TranscriptUpdateSchema,
    SignInIdSchema,
    VaultAccountInputSchema,
    VaultChoicesSchema,
    VaultDiscoverSchema,
    VaultGoogleFinishSchema,
    VaultGoogleStartSchema,
    VaultIdParamSchema,
    VaultPassphraseRemoveSchema,
    VaultPassphraseSchema,
    VaultResetSchema,
    VaultRestoreSchema,
    VaultTrySchema,
    VaultUnlockSchema
} from './types/index.ts';

/** The path the session cookie is sent on: only the auth routes need it. */
const SESSION_COOKIE_PATH = '/api/v1/auth/';

/** A comment on a quiet live log stream, so nothing between closes it. */
const LOG_STREAM_KEEPALIVE_MS = 15_000;
/** Bytes waiting on a live log stream's socket above which its records are skipped. */
const LOG_STREAM_BACKLOG = 1024 * 1024;
/** A comment on a reply stream while the model is quiet (loading, reading a long prompt), so nothing between closes it. */
const REPLY_KEEPALIVE_MS = 15_000;
/** The dictation WebSocket's path (docs/dictation.md). */
const DICTATION_PATH = '/api/v1/assistant/dictation';
/** The hands-free WebSocket's path (docs/hands-free.md): the same audio and protocol as dictation. */
const LISTEN_PATH = '/api/v1/assistant/listen';
/** How a device's listen socket is closed when the device is removed on AI → Devices: its token is no good any more. */
const DEVICE_REMOVED_CLOSE = 4001;
/** The APK's content type. */
const APK_TYPE = 'application/vnd.android.package-archive';
/** A plugin's WebSocket (docs/plugins.md, Its socket): `/api/v1/plugin/<id>/socket`. */
const PLUGIN_SOCKET_PATH = /^\/api\/v1\/plugin\/([a-z0-9][a-z0-9-]{0,29})\/socket$/;
/** The most a screen sends a plugin at once: clicks, keys and text, not files. */
const PLUGIN_MESSAGE_MAX = 64 * 1024;

/** The header a request's changes that can be undone are given back in, by id, comma separated (docs/undo.md). */
const CHANGE_HEADER = 'Jarvis-Change';

/** Where the ledger viewer is mounted on the `authed` router. */
const DATABASE_PREFIX = '/system/database';

/** The ledger viewer's refusals, as Jarvis's errors. */
const DATABASE_ERRORS: Record<ViewerErrorCode, { status: StatusCode; key: string }> = {
    'not-found': { status: StatusCode.NotFound, key: 'api.database.notFound' },
    'bad-request': { status: StatusCode.BadRequest, key: 'api.database.badRequest' },
    busy: { status: StatusCode.Conflict, key: 'api.database.busy' },
    'too-large': { status: StatusCode.PayloadTooLarge, key: 'api.database.tooLarge' },
    masked: { status: StatusCode.Forbidden, key: 'api.database.masked' }
};

/** The headers of a Server-Sent Events answer. */
const SSE_HEADERS = { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' };

/** This router class contains all the routes for the api server. */
export class Routes {
    private readonly logger: Logger;
    private readonly settings: Config;
    private readonly model: Model;
    /** The ledger viewer's routes (docs/ledger-viewer.md), in no framework: `this.database.handle` mounts them. */
    private readonly viewer: ViewerHandler;

    // The configuration is `settings` here: `config` is the config editor's handlers.

    /** Takes the dictation WebSockets (docs/dictation.md) from `upgrade`: only with the `jarvis` protocol, at most a frame of audio a message. */
    private readonly sockets = new WebSocketServer({
        noServer: true,
        maxPayload: DICTATION_FRAME_MAX,
        handleProtocols: (protocols) => (protocols.has(DICTATION_PROTOCOL) ? DICTATION_PROTOCOL : false)
    });

    /** Takes the plugins' WebSockets from `upgrade`: the same protocol and token as dictation, small messages. */
    private readonly pluginSockets = new WebSocketServer({
        noServer: true,
        maxPayload: PLUGIN_MESSAGE_MAX,
        handleProtocols: (protocols) => (protocols.has(DICTATION_PROTOCOL) ? DICTATION_PROTOCOL : false)
    });

    /** Creates a new router. */
    constructor(params: { logger: Logger; config: Config; model: Model; database: ViewerHandler }) {
        this.logger = params.logger.child({ module: 'Routes' satisfies LogModule });
        this.settings = params.config;
        this.model = params.model;
        this.viewer = params.database;
    }

    /** Build the router and return it. It is mounted at `/api/v1`. */
    public getRouter(): Router {
        const router = Router();
        // Every change a request makes is the owner's (docs/database.md, Who made a change): there is one user. A tool Jarvis
        // calls while answering says it is Jarvis's instead (the toolset).
        // The changes it made that can be undone go back in a header, so the client can offer Undo (docs/undo.md, After a
        // change on a screen): no route's body changes.
        router.use((_request, response, next) => {
            const made: number[] = [];
            const writeHead = response.writeHead;
            response.writeHead = function (this: Response, ...args: unknown[]) {
                const status = typeof args[0] === 'number' ? args[0] : this.statusCode;
                if (made.length > 0 && status < 300 && !this.headersSent) this.setHeader(CHANGE_HEADER, made.join(','));
                return (writeHead as (...items: unknown[]) => Response).apply(this, args);
            } as typeof response.writeHead;
            changesBy({ by: 'owner' }, next, made);
        });

        // Public.
        router.get('/health', this.healthCheck);

        // Auth. The session is the cookie, so these need no token. One limiter, so its counts are its own.
        const authLimiter = this.rateLimiter('auth');
        router.post('/auth/sign-in', authLimiter, this.auth.signIn);
        router.delete('/auth/sign-out', this.auth.signOut);
        router.get('/auth/profile', this.auth.profile);
        router.get('/auth/refresh', authLimiter, this.auth.refresh);

        // Devices (docs/devices.md): a phone exchanges the pairing code shown on AI → Devices for its device token (it isn't
        // signed in yet), and downloads the app and checks its version (no secret in either). Rate limited apart from sign-in.
        router.post('/ai/device/pair', this.rateLimiter('pair'), this.device.pair);
        router.get('/android/app.apk', this.device.app);
        router.get('/android/version', this.device.appVersion);

        // An audio or video file played on the Workspace screen: a `<video src>` can't send the access token, so the URL
        // carries a link token for that one file (docs/auth.md, Link tokens), checked by the handler.
        router.get('/assistant/workspace/media', this.workspace.media);

        // Everything below needs the signed-in user's access token (`Authorization: Bearer <jwt>`). There is one user,
        // who is the admin: no roles or permissions to check.
        const authed = Router();
        authed.use(this.authenticate);
        router.use(authed);

        authed.put('/auth/password', this.auth.changePassword);
        authed.get('/system/info', this.system.info);
        // The log viewer (docs/logger.md, Log viewer): the latest records or older ones from the files, and live records.
        authed.get('/system/log', this.log.list);
        authed.get('/system/log/stream', this.log.stream);
        // System → Debug (docs/debug.md): each request to a model and its answer, live.
        authed.get('/system/debug/stream', this.debug.stream);
        // The app-wide event stream (docs/notifications.md, The Jarvis screen): one per open screen.
        authed.get('/system/event', this.event.stream);
        // The Maintenance page (docs/backup.md): the backups, the server and the storage; and "Back up now".
        authed.get('/system/maintenance', this.maintenance.get);
        authed.post('/system/maintenance/backup', this.maintenance.backup);
        // Restart server (docs/restart.md).
        authed.post('/system/maintenance/restart', this.maintenance.restart);
        // Its Memory card: the machine's, Jarvis's processes', and the database's estimate (docs/backup.md, Memory).
        authed.get('/system/maintenance/memory', this.maintenance.memory);
        // The Maintenance page's machine cards: CPU, memory, disk and graphics cards.
        authed.get('/system/monitor', this.monitor.get);
        // The config editor (docs/config-editor.md): the server's own config file, checked and saved.
        authed.get('/system/config', this.config.get);
        authed.post('/system/config/validate', this.config.validate);
        authed.put('/system/config', this.config.save);
        // The settings set in the app (docs/settings.md): seen as one JSON document, checked, and saved or imported whole.
        authed.get('/system/settings', this.config.settings);
        authed.post('/system/settings/validate', this.config.validateSettings);
        authed.put('/system/settings', this.config.saveSettings);
        // The database, read only (System → Database, docs/ledger-viewer.md): collections, records, versions, changes, health.
        // Its secrets are masked by `db/ledger-viewer.mask.json`. GET only: the viewer has no write.
        authed.get('/system/database/*path', this.database.handle);
        // System → History (docs/undo.md): the changes, named; undo (redo: an undo's undo) and a version put back. `revert` before `:id`.
        authed.get('/system/change', this.change.list);
        authed.post('/system/change/revert', this.change.revert);
        authed.get('/system/change/:id', this.change.get);
        authed.post('/system/change/:id/undo', this.change.undo);
        // The Vault (docs/vault.md): the accounts Mail and Calendar use, their secrets, the lock and Sign in with Google.
        // No answer holds a secret.
        authed.get('/system/vault', this.vault.view);
        authed.post('/system/vault/unlock', this.vault.unlock);
        authed.post('/system/vault/lock', this.vault.lock);
        authed.put('/system/vault/passphrase', this.vault.setPassphrase);
        authed.delete('/system/vault/passphrase', this.vault.removePassphrase);
        authed.post('/system/vault/reset', this.vault.reset);
        authed.post('/system/vault/discover', this.vault.discover);
        authed.post('/system/vault/account/try', this.vault.try);
        authed.post('/system/vault/account/google', this.vault.startGoogle);
        authed.post('/system/vault/account/google/:signIn', this.vault.finishGoogle);
        authed.delete('/system/vault/account/google/:signIn', this.vault.cancelGoogle);
        authed.post('/system/vault/account', this.vault.add);
        authed.put('/system/vault/account/:id', this.vault.change);
        authed.put('/system/vault/account/:id/choices', this.vault.choose);
        authed.get('/system/vault/:id', this.vault.page);
        authed.delete('/system/vault/:id', this.vault.delete);
        authed.post('/system/vault/:id/restore', this.vault.restore);
        // Conversations (docs/conversations.md). The last opened first, so `last` isn't taken for an id.
        authed.get('/assistant/conversation/last', this.conversation.last);
        authed.put('/assistant/conversation/last', this.conversation.setLast);
        authed.get('/assistant/conversation', this.conversation.list);
        authed.post('/assistant/conversation', this.conversation.create);
        authed.get('/assistant/conversation/:id', this.conversation.get);
        authed.get('/assistant/conversation/:id/context', this.conversation.context);
        authed.put('/assistant/conversation/:id', this.conversation.update);
        authed.delete('/assistant/conversation/:id', this.conversation.delete);
        authed.post('/assistant/conversation/:id/message', this.conversation.send);
        authed.post('/assistant/conversation/:id/reply', this.conversation.retry);
        authed.post('/assistant/conversation/:id/stop', this.conversation.stop);
        authed.post('/assistant/conversation/:id/tool/:callId/approval', this.conversation.approve);
        authed.post('/assistant/conversation/:id/tool/:callId/form', this.conversation.form);
        authed.post('/assistant/conversation/:id/tool/:callId/action', this.conversation.action);
        authed.post('/assistant/conversation/:id/message/:messageId/speak', this.conversation.speak);
        // The files given in conversations (docs/attachments.md).
        authed.post('/assistant/attachment', this.attachment.add);
        authed.get('/assistant/attachment/:id', this.attachment.get);
        authed.get('/assistant/attachment/:id/content', this.attachment.content);
        authed.delete('/assistant/attachment/:id', this.attachment.delete);
        // Agents (docs/agents.md). The shared instructions first, so `shared-prompt` isn't taken for an id.
        authed.get('/assistant/agent', this.agent.list);
        authed.post('/assistant/agent', this.agent.create);
        authed.put('/assistant/agent/shared-prompt', this.agent.setSharedPrompt);
        authed.put('/assistant/agent/:id', this.agent.update);
        authed.delete('/assistant/agent/:id', this.agent.delete);
        authed.post('/assistant/agent/:id/default', this.agent.setDefault);
        // Tools (docs/tools.md). Effects and reload first, so they aren't taken for a tool's name.
        authed.get('/assistant/tool', this.tool.list);
        authed.put('/assistant/tool/effects', this.tool.setEffects);
        authed.put('/assistant/tool/provider/:id', this.tool.setProvider);
        authed.post('/assistant/tool/provider/:id/action/:action', this.tool.act);
        authed.put('/assistant/tool/provider/:id/secret/:name', this.tool.setSecret);
        authed.delete('/assistant/tool/provider/:id/secret/:name', this.tool.removeSecret);
        // The plugins that are on, for the client's screens (docs/plugins.md); a plugin's socket is `upgrade`.
        authed.get('/plugin', this.plugin.list);
        authed.put('/plugin/:id', this.plugin.update);
        authed.put('/plugin/:id/setting/:key', this.plugin.setSetting);
        authed.post('/assistant/tool/reload', this.tool.reload);
        authed.put('/assistant/tool/:name', this.tool.update);
        // Notifications (docs/notifications.md): the list and the channels, send, test, acknowledge, stop.
        authed.get('/assistant/notification', this.notification.list);
        authed.post('/assistant/notification', this.notification.send);
        authed.post('/assistant/notification/test', this.notification.test);
        authed.post('/assistant/notification/away/clear', this.notification.clearAway);
        authed.post('/assistant/notification/:id/acknowledge', this.notification.acknowledge);
        authed.post('/assistant/notification/:id/cancel', this.notification.cancel);
        authed.post('/assistant/notification/:id/snooze', this.notification.snooze);
        // Timers, alarms, reminders and tasks (docs/schedules.md): made by talking to Jarvis; here, what the screen does.
        authed.get('/assistant/schedule', this.schedule.list);
        authed.put('/assistant/schedule/:id', this.schedule.update);
        authed.post('/assistant/schedule/:id/run', this.schedule.run);
        authed.delete('/assistant/schedule/:id', this.schedule.delete);
        // Scripts and commands (docs/scripts.md): made and run by talking to Jarvis; here, what the screen does. `run` and `rule` before `:name`.
        authed.get('/assistant/script', this.script.list);
        authed.get('/assistant/script/run', this.script.runs);
        authed.get('/assistant/script/run/:id', this.script.runDetail);
        authed.post('/assistant/script/run/:id/stop', this.script.stopRun);
        authed.post('/assistant/script/run/:id/undo', this.script.undo);
        authed.get('/assistant/script/rule', this.script.rules);
        authed.delete('/assistant/script/rule/:id', this.script.removeRule);
        authed.get('/assistant/script/:name', this.script.get);
        authed.post('/assistant/script/:name/run', this.script.run);
        authed.post('/assistant/script/:name/restore', this.script.restore);
        // To-do lists and the master to-do (docs/todos.md): what the screen does; Jarvis has the To-do tools.
        authed.get('/assistant/todo/list', this.todo.lists);
        authed.post('/assistant/todo/list', this.todo.createList);
        authed.post('/assistant/todo/list/import', this.todo.importList);
        authed.get('/assistant/todo/list/:id', this.todo.list);
        authed.put('/assistant/todo/list/:id', this.todo.updateList);
        authed.delete('/assistant/todo/list/:id', this.todo.deleteList);
        authed.delete('/assistant/todo/list/:id/done', this.todo.clearDone);
        authed.post('/assistant/todo/list/:id/move', this.todo.moveList);
        authed.get('/assistant/todo/master', this.todo.master);
        authed.get('/assistant/todo/now', this.todo.board);
        authed.get('/assistant/todo/stages', this.todo.stages);
        authed.put('/assistant/todo/stages', this.todo.setStages);
        authed.post('/assistant/todo/item', this.todo.create);
        authed.put('/assistant/todo/item/:id', this.todo.update);
        authed.delete('/assistant/todo/item/:id', this.todo.delete);
        authed.post('/assistant/todo/item/:id/move', this.todo.move);
        authed.post('/assistant/todo/item/:id/stage', this.todo.moveStage);
        // Records (docs/records.md): the collections the owner keeps by talking, to look at and tidy. No route makes or
        // changes a collection: that is by talking. Each write answers with Jarvis-Change, for the Undo toast.
        authed.get('/assistant/record', this.record.collections);
        authed.get('/assistant/record/:collection', this.record.collection);
        authed.post('/assistant/record/:collection/find', this.record.find);
        authed.post('/assistant/record/:collection/delete', this.record.delete);
        authed.post('/assistant/record/:collection/purge', this.record.purge);
        authed.post('/assistant/record/:collection', this.record.add);
        authed.patch('/assistant/record/:collection', this.record.change);
        authed.delete('/assistant/record/:collection', this.record.deleteCollection);
        // Saved views (docs/a2ui.md, Saved views): made and changed by talking; here listed, opened, their buttons called,
        // renamed and deleted. Each write answers with Jarvis-Change, for the Undo toast.
        authed.get('/assistant/view', this.view.list);
        authed.get('/assistant/view/:id', this.view.get);
        authed.get('/assistant/view/:id/open', this.view.open);
        authed.post('/assistant/view/:id/call', this.view.call);
        authed.put('/assistant/view/:id', this.view.update);
        authed.delete('/assistant/view/:id', this.view.delete);
        // Skills (docs/skills.md).
        authed.get('/assistant/skill', this.skill.list);
        authed.post('/assistant/skill', this.skill.create);
        authed.put('/assistant/skill/:id', this.skill.update);
        authed.delete('/assistant/skill/:id', this.skill.delete);

        // Memory (docs/memory.md).
        authed.get('/assistant/memory', this.memory.list);
        authed.post('/assistant/memory', this.memory.create);
        authed.put('/assistant/memory/:id', this.memory.update);
        authed.delete('/assistant/memory/:id', this.memory.delete);
        authed.get('/assistant/memory/:id/history', this.memory.history);
        authed.post('/assistant/memory/:id/restore', this.memory.restore);
        authed.get('/assistant/transcript', this.transcript.list);
        authed.get('/assistant/transcript/record', this.transcript.recordState);
        authed.put('/assistant/transcript/record', this.transcript.record);
        authed.post('/assistant/transcript/meeting', this.transcript.startMeeting);
        authed.post('/assistant/transcript/meeting/end', this.transcript.endMeeting);
        authed.get('/assistant/transcript/:id', this.transcript.get);
        authed.put('/assistant/transcript/:id', this.transcript.update);
        authed.put('/assistant/transcript/:id/line/:line', this.transcript.setSpeaker);
        // The AI engines (docs/engines.md).
        authed.get('/ai/engine', this.engine.list);
        authed.post('/ai/engine/reload', this.engine.reload);
        authed.get('/ai/engine/kinds', this.engine.kinds);
        // Adding and editing engines on the screen (docs/engines.md, Adding and editing engines on the screen).
        authed.post('/ai/engine', this.engine.add);
        authed.post('/ai/engine/test', this.engine.test);
        authed.get('/ai/engine/:id/settings', this.engine.settings);
        authed.put('/ai/engine/:id', this.engine.change);
        authed.delete('/ai/engine/:id', this.engine.remove);
        authed.post('/ai/engine/:id/start', this.engine.start);
        authed.post('/ai/engine/:id/stop', this.engine.stop);
        authed.post('/ai/engine/:id/enabled', this.engine.setEnabled);
        authed.get('/ai/engine/:id/log', this.engine.log);
        authed.get('/ai/engine/:id/preset', this.engine.preset);
        authed.put('/ai/engine/:id/preset', this.engine.savePreset);
        authed.post('/ai/engine/:id/preset/enabled', this.engine.setModelEnabled);
        authed.post('/ai/engine/:id/preset/import', this.engine.importPreset);
        authed.post('/ai/engine/:id/preset/startup', this.engine.setModelStartup);
        authed.get('/ai/engine/:id/audio', this.engine.audioPreset);
        authed.put('/ai/engine/:id/audio', this.engine.saveAudioPreset);
        authed.post('/ai/engine/:id/audio/import', this.engine.importAudio);
        // The voices (docs/voices.md).
        // Dictation (docs/dictation.md): the socket itself is `upgrade`, below; this gives a recording back.
        authed.get('/assistant/dictation/:id/audio', this.dictation.audio);
        authed.get('/ai/voice', this.voice.list);
        authed.post('/ai/voice', this.voice.add);
        authed.put('/ai/voice/choice', this.voice.choose);
        authed.post('/ai/voice/speak', this.voice.speak);
        authed.post('/ai/voice/prepare', this.voice.prepare);
        authed.get('/ai/voice/:name/audio', this.voice.audio);
        authed.put('/ai/voice/:name', this.voice.update);
        authed.delete('/ai/voice/:name', this.voice.delete);
        // AI → People: the voices Jarvis knows (docs/hands-free.md, Who is speaking).
        authed.get('/ai/person', this.person.view);
        authed.post('/ai/person/owner/clip', this.person.train);
        authed.post('/ai/person', this.person.name);
        authed.put('/ai/person/:id', this.person.update);
        authed.delete('/ai/person/:id', this.person.remove);
        authed.post('/ai/person/:id/restore', this.person.restore);
        authed.post('/ai/person/:id/merge', this.person.merge);
        authed.get('/ai/person/:id/matches', this.person.matches);
        authed.post('/ai/person/:id/assign', this.person.assign);
        authed.get('/ai/person/clip/:id/audio', this.person.audio);
        authed.delete('/ai/person/clip/:id', this.person.removeClip);
        authed.post('/ai/person/clip/:id/restore', this.person.restoreClip);
        // AI → Devices (docs/devices.md): the paired phones, a pairing code, rename, remove. Pairing itself is public, above.
        authed.get('/ai/device', this.device.list);
        authed.post('/ai/device/code', this.device.code);
        authed.put('/ai/device/:id', this.device.rename);
        authed.delete('/ai/device/:id', this.device.remove);

        // Applications → Read aloud: the texts kept to read aloud (docs/reading.md).
        authed.get('/app/reading', this.reading.list);
        authed.post('/app/reading', this.reading.create);
        authed.get('/app/reading/:id', this.reading.get);
        authed.put('/app/reading/:id', this.reading.update);
        authed.delete('/app/reading/:id', this.reading.delete);

        // Assistant → Workspace: the files Jarvis keeps, browsed, read aloud and edited (docs/workspace.md).
        authed.get('/assistant/workspace', this.workspace.list);
        authed.get('/assistant/workspace/content', this.workspace.read);
        authed.get('/assistant/workspace/image', this.workspace.image);
        authed.get('/assistant/workspace/media-link', this.workspace.mediaLink);
        authed.put('/assistant/workspace/content', this.workspace.save);
        // A file's history (docs/ledger-db.md, The workspace's history): a version when the file is left, its record, one version.
        authed.post('/assistant/workspace/version', this.workspace.version);
        authed.get('/assistant/workspace/file', this.workspace.file);
        authed.get('/assistant/workspace/file/:id/version/:version', this.workspace.fileVersion);
        // The trash (docs/workspace.md, Trash): what can be restored, a restore, and Empty trash.
        authed.get('/assistant/workspace/trash', this.workspace.trash);
        authed.post('/assistant/workspace/trash/:id/restore', this.workspace.restore);
        authed.delete('/assistant/workspace/trash', this.workspace.emptyTrash);

        return router;
    }

    /**
     * GET /health: `{ status }` to anyone; the versions, commit, build and start times too only to the machine itself
     * (`request.ip` is loopback: behind a proxy and with `trustProxy`, the visitor's forwarded address, not the proxy's)
     * or to a caller with a valid access token. They would tell someone on the internet which bugs to try (docs/auth.md).
     */
    private healthCheck = async (request: Request, response: Response): Promise<void> => {
        if (!isLoopbackAddress(request.ip) && !(await this.model.auth.isSignedIn(request.headers.authorization))) {
            response.json({ status: 'ok' } satisfies HealthStatus);
            return;
        }
        const body: HealthResponse = { status: 'ok', version, repoVersion: build.repoVersion, commit: build.commit, builtAt: build.builtAt, startedAt: this.model.system.info().startedAt };
        response.json(body);
    };

    /**
     * Requires a valid access token and sets `request.ctx` (the user and session). Throws `401` otherwise. Mounted once
     * on the router of every route that needs a user, so a route can't forget it.
     */
    authenticate = async (request: Request, _response: Response, next: NextFunction): Promise<void> => {
        request.ctx = await this.model.auth.authenticate(request.headers.authorization);
        next();
    };

    /**
     * The HTTP server's `upgrade` event: the dictation WebSocket (`GET /api/v1/assistant/dictation`, docs/dictation.md) and the
     * hands-free one (`GET /api/v1/assistant/listen`, docs/hands-free.md). A
     * browser can't set `Authorization` on a WebSocket, so the access token comes in the protocol list (`bearer.<jwt>`) and
     * is checked as a bearer token is; refused, it is a `401` and no socket. Any other path is a `404`.
     *
     * A paired device signs in with `device.<token>` instead (docs/devices.md), **only on the listen path**: anywhere else it
     * is a `401`. Its session knows its device (`ListenClient`), it is online while the socket is open, and Remove on
     * AI → Devices closes the socket (`4001`).
     */
    upgrade = (request: http.IncomingMessage, socket: Duplex, head: Buffer): void => {
        const refuse = (status: 401 | 404) => {
            socket.end(`HTTP/1.1 ${status} ${status === 401 ? 'Unauthorized' : 'Not Found'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
        };
        socket.on('error', () => socket.destroy());
        const path = new URL(request.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '').toLowerCase();
        // A plugin's socket: only a running plugin that takes one.
        const pluginId = PLUGIN_SOCKET_PATH.exec(path)?.[1];
        const pluginSocket = pluginId ? this.model.plugins.socket(pluginId) : null;
        if (path !== DICTATION_PATH && path !== LISTEN_PATH && !pluginSocket) return refuse(404);
        const offered = String(request.headers['sec-websocket-protocol'] ?? '')
            .split(',')
            .map((item) => item.trim());
        const deviceToken = offered.find((item) => item.startsWith(DEVICE_TOKEN_PREFIX))?.slice(DEVICE_TOKEN_PREFIX.length);
        if (deviceToken !== undefined) {
            // A device token opens the listen socket and nothing else.
            if (path !== LISTEN_PATH) return refuse(401);
            void this.model.device.authenticate(deviceToken).then(
                (device) =>
                    this.sockets.handleUpgrade(request, socket, head, (ws) => {
                        ws.once(
                            'close',
                            this.model.device.connect(device, () => ws.close(DEVICE_REMOVED_CLOSE, 'removed'))
                        );
                        this.model.listen.run(ws, { device });
                    }),
                (error: unknown) => {
                    this.logger.debug({ err: error }, 'A device socket was refused.');
                    refuse(401);
                }
            );
            return;
        }
        const token = offered.find((item) => item.startsWith(DICTATION_TOKEN_PREFIX))?.slice(DICTATION_TOKEN_PREFIX.length);
        void this.model.auth.authenticate(token ? `Bearer ${token}` : undefined).then(
            () => {
                if (pluginSocket) return this.pluginSockets.handleUpgrade(request, socket, head, (ws) => pluginSocket(pluginSocketOf(ws)));
                this.sockets.handleUpgrade(request, socket, head, (ws) => (path === LISTEN_PATH ? this.model.listen.run(ws) : this.model.dictation.run(ws)));
            },
            (error: unknown) => {
                this.logger.debug({ err: error }, 'A dictation socket was refused.');
                refuse(401);
            }
        );
    };

    /** The plugins' handlers (docs/plugins.md). */
    private readonly plugin = {
        /** GET /plugin: `{ plugins }`, the ids of the plugins running (the client shows the Browser screen when it is). */
        list: (_request: Request, response: Response): void => {
            response.json({ plugins: this.model.plugins.ids() });
        },

        /** PUT /plugin/:id: `{ enabled }`, a plugin on or off, written into the config file and applied at once. `404 api.plugin.notFound`. */
        update: async (request: Request, response: Response): Promise<void> => {
            await this.model.tool.setPlugin(ProviderIdSchema.parse(request.params.id), PluginUpdateSchema.parse(request.body).enabled);
            response.json({ success: true });
        },

        /** PUT /plugin/:id/setting/:key: `{ value }`, one of the settings on its card (Weather's home), applied at once. `404 api.plugin.notFound`, `api.plugin.settingNotFound`; `422 api.plugin.configInvalid`. */
        setSetting: async (request: Request, response: Response): Promise<void> => {
            const { id, key } = PluginSettingParamsSchema.parse(request.params);
            await this.model.tool.setPluginSetting(id, key, PluginSettingSetSchema.parse(request.body).value);
            response.json({ success: true });
        }
    };

    /** The auth routes' handlers (docs/auth.md). */
    private readonly auth = {
        /** POST /auth/sign-in: `{ email, password, rememberMe? }`. Sets the session cookie and returns the profile. */
        signIn: async (request: Request, response: Response): Promise<void> => {
            const { sessionId, session, profile } = await this.model.auth.signIn(request.body, request.ip ?? '', request.get('user-agent') ?? '');
            // Remember me keeps the cookie until the session expires; otherwise it ends with the browser.
            this.setSessionCookie(response, sessionId, request.body?.rememberMe === true ? session.expireAt : undefined);
            response.json({ success: true, profile });
        },

        /** DELETE /auth/sign-out: ends the session and clears the cookie. */
        signOut: async (request: Request, response: Response): Promise<void> => {
            await this.model.auth.signOut(this.sessionCookie(request));
            this.clearSessionCookie(response);
            response.json({ success: true });
        },

        /** GET /auth/profile: the signed-in user, from the cookie. `401` when not signed in. */
        profile: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.auth.profile(this.sessionCookie(request)));
        },

        /** GET /auth/refresh: an access token for the session in the cookie. */
        refresh: async (request: Request, response: Response): Promise<void> => {
            const { jwt } = await this.model.auth.refresh(this.sessionCookie(request), request.get('user-agent') ?? '');
            response.json({ success: true, jwt });
        },

        /** PUT /auth/password: `{ currentPassword, newPassword }`. */
        changePassword: async (request: Request, response: Response): Promise<void> => {
            await this.model.auth.changePassword(request.ctx!, request.body, request.ip ?? '');
            response.json({ success: true });
        }
    };

    /** The engines' handlers (docs/engines.md). */
    private readonly engine = {
        /** GET /ai/engine: the engines file, its problems, and every engine with its status and models. */
        list: async (_request: Request, response: Response): Promise<void> => {
            response.json(await this.model.engine.list());
        },

        /** GET /ai/engine/kinds: the engine kinds, the core's and the plugins', for the Add engine form (docs/engine-plugins.md). */
        kinds: async (_request: Request, response: Response): Promise<void> => {
            response.json({ kinds: this.model.engine.kindList() });
        },

        /** POST /ai/engine/reload: reads the engines file again. */
        reload: async (_request: Request, response: Response): Promise<void> => {
            const issues = await this.model.engine.reload();
            response.json({ success: true, issues });
        },

        /** POST /ai/engine: `{ settings, key? }`. Adds an engine to the config file (its key to the Vault). */
        add: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.engine.addEngine(EngineAddSchema.parse(request.body)));
        },

        /** POST /ai/engine/test: `{ settings: { id?, kind, url }, key? }`. Whether it answers its model list. */
        test: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.engine.testEngine(EngineTestSchema.parse(request.body)));
        },

        /** GET /ai/engine/:id/settings: the engine's block as the file says, and how its key is kept (never the key). */
        settings: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.engine.engineSettings(EngineIdParamSchema.parse(request.params.id)));
        },

        /** PUT /ai/engine/:id: `{ settings, key?, removeKey? }`. Changes its block, field by field. */
        change: async (request: Request, response: Response): Promise<void> => {
            const id = EngineIdParamSchema.parse(request.params.id);
            response.json(await this.model.engine.changeEngine(id, EngineChangeSchema.parse(request.body)));
        },

        /** DELETE /ai/engine/:id: removes it from the config file (and stops it), and its key from the Vault. */
        remove: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.engine.deleteEngine(EngineIdParamSchema.parse(request.params.id)));
        },

        /** POST /ai/engine/:id/start: returns once its process runs; it is `starting` until it answers. */
        start: async (request: Request, response: Response): Promise<void> => {
            await this.model.engine.startEngine(EngineIdParamSchema.parse(request.params.id));
            response.json({ success: true });
        },

        /** POST /ai/engine/:id/stop: returns once it has exited. */
        stop: async (request: Request, response: Response): Promise<void> => {
            await this.model.engine.stopEngine(EngineIdParamSchema.parse(request.params.id));
            response.json({ success: true });
        },

        /** POST /ai/engine/:id/enabled: `{ enabled }`. Turns the engine on or off in the config file (off: stopped if running). */
        setEnabled: async (request: Request, response: Response): Promise<void> => {
            const { enabled } = EngineEnabledSchema.parse(request.body);
            response.json(await this.model.engine.setEngineEnabled(EngineIdParamSchema.parse(request.params.id), enabled));
        },

        /** GET /ai/engine/:id/log?after=<offset>: the engine's output from an offset on (without one, its end). */
        log: async (request: Request, response: Response): Promise<void> => {
            const { after } = EngineLogQuerySchema.parse(request.query);
            response.json(await this.model.engine.log(EngineIdParamSchema.parse(request.params.id), after));
        },

        /** GET /ai/engine/:id/preset: the models set up on AI → Engines (llama.cpp's router preset, or a plugin's kind's), and the file they make. */
        preset: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.engine.preset(EngineIdParamSchema.parse(request.params.id)));
        },

        /** POST /ai/engine/:id/preset/enabled: `{ name, enabled }`. Turns one model of the preset on or off. */
        setModelEnabled: async (request: Request, response: Response): Promise<void> => {
            const { name, enabled } = LlamaModelEnabledSchema.parse(request.body);
            response.json(await this.model.engine.setModelEnabled(EngineIdParamSchema.parse(request.params.id), name, enabled));
        },

        /** POST /ai/engine/:id/preset/startup: `{ name, loadOnStartup }`. Loads one model of the preset when the router starts, or not. */
        setModelStartup: async (request: Request, response: Response): Promise<void> => {
            const { name, loadOnStartup } = LlamaModelStartupSchema.parse(request.body);
            response.json(await this.model.engine.setModelStartup(EngineIdParamSchema.parse(request.params.id), name, loadOnStartup));
        },

        /** PUT /ai/engine/:id/preset: `{ global, models }`. Saves them and writes the INI. */
        savePreset: async (request: Request, response: Response): Promise<void> => {
            const id = EngineIdParamSchema.parse(request.params.id);
            response.json(await this.model.engine.savePreset(id, LlamaPresetUpdateSchema.parse(request.body)));
        },

        /** POST /ai/engine/:id/preset/import: `{ file }`. Reads the engine's own file (Basalt's basalt_config.json) into models to look at; nothing is saved. */
        importPreset: async (request: Request, response: Response): Promise<void> => {
            const { file } = PresetImportSchema.parse(request.body);
            response.json(await this.model.engine.importPreset(EngineIdParamSchema.parse(request.params.id), file));
        },

        /** GET /ai/engine/:id/audio: an audio.cpp engine's models, and the JSON file it is started with. */
        audioPreset: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.engine.audioPreset(EngineIdParamSchema.parse(request.params.id)));
        },

        /** PUT /ai/engine/:id/audio: `{ global, extras, models }`. Saves them and writes the JSON. */
        saveAudioPreset: async (request: Request, response: Response): Promise<void> => {
            const id = EngineIdParamSchema.parse(request.params.id);
            response.json(await this.model.engine.saveAudioPreset(id, AudioPresetUpdateSchema.parse(request.body)));
        },

        /** POST /ai/engine/:id/audio/import: `{ file }`. Reads an audio.cpp config file into models to look at; nothing is saved. */
        importAudio: async (request: Request, response: Response): Promise<void> => {
            const { file } = AudioImportSchema.parse(request.body);
            response.json(await this.model.engine.importAudio(EngineIdParamSchema.parse(request.params.id), file));
        }
    };

    /** The agents' handlers (docs/agents.md). */
    private readonly agent = {
        /** GET /assistant/agent: the shared instructions and every agent, the built-in one first. */
        list: async (_request: Request, response: Response): Promise<void> => {
            response.json(await this.model.agent.list());
        },

        /** POST /assistant/agent: `{ name, icon?, description?, prompt?, model?, tools?, skills? }`. */
        create: async (request: Request, response: Response): Promise<void> => {
            const _id = await this.model.agent.create(AgentCreateSchema.parse(request.body));
            response.status(StatusCode.Created).json({ success: true, _id });
        },

        /** PUT /assistant/agent/:id: any of the create fields; `model: null` clears its model. */
        update: async (request: Request, response: Response): Promise<void> => {
            await this.model.agent.update(IdParamSchema.parse(request.params.id), AgentUpdateSchema.parse(request.body));
            response.json({ success: true });
        },

        /** DELETE /assistant/agent/:id: not the built-in agent, nor the default one. */
        delete: async (request: Request, response: Response): Promise<void> => {
            await this.model.agent.delete(IdParamSchema.parse(request.params.id));
            response.json({ success: true });
        },

        /** POST /assistant/agent/:id/default: new conversations start with this agent. */
        setDefault: async (request: Request, response: Response): Promise<void> => {
            await this.model.agent.setDefault(IdParamSchema.parse(request.params.id));
            response.json({ success: true });
        },

        /** PUT /assistant/agent/shared-prompt: `{ text }`, the instructions every agent shares. */
        setSharedPrompt: async (request: Request, response: Response): Promise<void> => {
            await this.model.agent.setSharedPrompt(SharedPromptSchema.parse(request.body).text);
            response.json({ success: true });
        }
    };

    /** The tools' handlers (docs/tools.md). */
    private readonly tool = {
        /** GET /assistant/tool: every provider with its tools (effect, on or off), the effects' switches, and the MCP servers' problems. */
        list: async (_request: Request, response: Response): Promise<void> => {
            response.json(await this.model.tool.list());
        },

        /** PUT /assistant/tool/:name: any of `{ enabled, effect, external }`; `null` puts an MCP tool's effect or external back. */
        update: async (request: Request, response: Response): Promise<void> => {
            await this.model.tool.update(ToolNameSchema.parse(request.params.name), ToolUpdateSchema.parse(request.body));
            response.json({ success: true });
        },

        /** PUT /assistant/tool/effects: any of `{ read, write, destructive, external }`. */
        setEffects: async (request: Request, response: Response): Promise<void> => {
            await this.model.tool.setEffects(ToolEffectsUpdateSchema.parse(request.body));
            response.json({ success: true });
        },

        /** PUT /assistant/tool/provider/:id: `{ enabled }`, a whole provider on or off. `404 api.tool.providerNotFound`. */
        setProvider: async (request: Request, response: Response): Promise<void> => {
            await this.model.tool.setProvider(ProviderIdSchema.parse(request.params.id), ToolProviderUpdateSchema.parse(request.body).enabled);
            response.json({ success: true });
        },

        /** POST /assistant/tool/provider/:id/action/:action: one of its `actions` (the browser's Open). `404 api.tool.providerNotFound`, `404 api.tool.actionNotFound`. */
        act: async (request: Request, response: Response): Promise<void> => {
            const { id, action } = ProviderActionParamsSchema.parse(request.params);
            await this.model.tool.act(id, action);
            response.json({ success: true });
        },

        /** PUT /assistant/tool/provider/:id/secret/:name: `{ value }`, a plugin's own secret kept in the Vault. `404 api.tool.secretNotFound`, `423 api.tool.secretLocked`. */
        setSecret: async (request: Request, response: Response): Promise<void> => {
            const { id, name } = ProviderSecretParamsSchema.parse(request.params);
            await this.model.tool.setSecret(id, name, ProviderSecretSetSchema.parse(request.body).value);
            response.json({ success: true });
        },

        /** DELETE /assistant/tool/provider/:id/secret/:name: removes it from the Vault (kept in its history). `404`, `423` as above. */
        removeSecret: async (request: Request, response: Response): Promise<void> => {
            const { id, name } = ProviderSecretParamsSchema.parse(request.params);
            await this.model.tool.setSecret(id, name, null);
            response.json({ success: true });
        },

        /** POST /assistant/tool/reload: finds the MCP servers again (the MCP folder and `tools.mcp`); starts the ones that changed or failed. */
        reload: async (_request: Request, response: Response): Promise<void> => {
            response.json({ success: true, issues: await this.model.tool.reload() });
        }
    };

    /** The skills' handlers (docs/skills.md). */
    private readonly skill = {
        /** GET /assistant/skill: every skill, by name. */
        list: async (_request: Request, response: Response): Promise<void> => {
            response.json(await this.model.skill.list());
        },

        /** POST /assistant/skill: `{ name, icon?, description?, instructions?, tools?, alwaysLoad? }`. */
        create: async (request: Request, response: Response): Promise<void> => {
            const _id = await this.model.skill.create(SkillCreateSchema.parse(request.body));
            response.status(StatusCode.Created).json({ success: true, _id });
        },

        /** PUT /assistant/skill/:id: any of the create fields. */
        update: async (request: Request, response: Response): Promise<void> => {
            await this.model.skill.update(IdParamSchema.parse(request.params.id), SkillUpdateSchema.parse(request.body));
            response.json({ success: true });
        },

        /** DELETE /assistant/skill/:id: also takes it off the agents that have it. */
        delete: async (request: Request, response: Response): Promise<void> => {
            await this.model.skill.delete(IdParamSchema.parse(request.params.id));
            response.json({ success: true });
        }
    };

    /** The transcripts' handlers (docs/scribe.md). A change made here is the user's. */
    private readonly transcript = {
        /** GET /assistant/transcript?from&to&q: the transcripts, newest first (deleted ones too), and whether Jarvis is writing. */
        list: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.transcript.list(TranscriptListQuerySchema.parse(request.query)));
        },

        /** GET /assistant/transcript/:id: its lines and marks, with who said each as they are now. */
        get: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.transcript.get(IdParamSchema.parse(request.params.id)));
        },

        /** PUT /assistant/transcript/:id: `{ title?, deleted? }`. */
        update: async (request: Request, response: Response): Promise<void> => {
            await this.model.transcript.update(IdParamSchema.parse(request.params.id), TranscriptUpdateSchema.parse(request.body), 'user');
            response.json({ success: true });
        },

        /** PUT /assistant/transcript/:id/line/:line: `{ who, person? }`: who said the line (undone by giving it back). */
        setSpeaker: async (request: Request, response: Response): Promise<void> => {
            const line = await this.model.transcript.setSpeaker(IdParamSchema.parse(request.params.id), IdParamSchema.parse(request.params.line), LineSpeakerUpdateSchema.parse(request.body), 'user');
            response.json({ success: true, line });
        },

        /** POST /assistant/transcript/meeting: `{ title }`: starts a meeting. `409 meetingOpen`. */
        startMeeting: async (request: Request, response: Response): Promise<void> => {
            const meeting = await this.model.transcript.startMeeting(MeetingStartSchema.parse(request.body).title, 'user');
            response.status(StatusCode.Created).json({ success: true, _id: meeting._id });
        },

        /** POST /assistant/transcript/meeting/end: ends the meeting going on. `409 noMeeting`. */
        endMeeting: async (_request: Request, response: Response): Promise<void> => {
            await this.model.transcript.endMeeting('user');
            response.json({ success: true });
        },

        /** GET /assistant/transcript/record: whether Jarvis is writing (on the record), or off until when; and the meeting going on. */
        recordState: async (_request: Request, response: Response): Promise<void> => {
            response.json(await this.model.transcript.record());
        },

        /** PUT /assistant/transcript/record: `{ on }`: off the record (until the next day), or back on. */
        record: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.transcript.setRecord(RecordUpdateSchema.parse(request.body).on));
        }
    };

    /** The memories' handlers (docs/memory.md). A change made here is the user's. */
    private readonly memory = {
        /** GET /assistant/memory: `{ memories, deleted, budget }`. */
        list: async (_request: Request, response: Response): Promise<void> => {
            response.json(await this.model.memory.list());
        },

        /** POST /assistant/memory: `{ text, kind, topic?, mode?, agents?, until?, enabled? }`. One that says the same as another is merged into it. */
        create: async (request: Request, response: Response): Promise<void> => {
            const { _id } = await this.model.memory.create(MemoryCreateSchema.parse(request.body), { by: 'user' });
            response.status(StatusCode.Created).json({ success: true, _id });
        },

        /** PUT /assistant/memory/:id: any of the create fields. The version it replaces stays in its history. */
        update: async (request: Request, response: Response): Promise<void> => {
            await this.model.memory.update(IdParamSchema.parse(request.params.id), MemoryUpdateSchema.parse(request.body), { by: 'user' });
            response.json({ success: true });
        },

        /** DELETE /assistant/memory/:id: hides it; it is kept, with its history, and can be restored. */
        delete: async (request: Request, response: Response): Promise<void> => {
            await this.model.memory.delete(IdParamSchema.parse(request.params.id), { by: 'user' });
            response.json({ success: true });
        },

        /** GET /assistant/memory/:id/history: `{ versions }`, oldest first, a deleted memory's too. */
        history: async (request: Request, response: Response): Promise<void> => {
            const view: MemoryHistoryView = { versions: await this.model.memory.history(IdParamSchema.parse(request.params.id)) };
            response.json(view);
        },

        /** POST /assistant/memory/:id/restore: `{ version? }`: goes back to a version of its history, or to the one before the last change. */
        restore: async (request: Request, response: Response): Promise<void> => {
            await this.model.memory.restore(IdParamSchema.parse(request.params.id), MemoryRestoreSchema.parse(request.body ?? {}).version, { by: 'user' });
            response.json({ success: true });
        }
    };

    /** The schedules' handlers (docs/schedules.md). */
    private readonly schedule = {
        /** GET /assistant/schedule: `{ schedules }`, soonest first. */
        list: async (_request: Request, response: Response): Promise<void> => {
            response.json(await this.model.schedule.list());
        },

        /** PUT /assistant/schedule/:id: any of `{ enabled, pause, resume, add }`. `404 notFound`, `400 notTimer`. */
        update: async (request: Request, response: Response): Promise<void> => {
            await this.model.schedule.update(IdParamSchema.parse(request.params.id), ScheduleUpdateSchema.parse(request.body));
            response.json({ success: true });
        },

        /** POST /assistant/schedule/:id/run: goes off now; its next time doesn't move. */
        run: async (request: Request, response: Response): Promise<void> => {
            await this.model.schedule.runNow(IdParamSchema.parse(request.params.id));
            response.json({ success: true });
        },

        /** DELETE /assistant/schedule/:id: stops it ringing too. */
        delete: async (request: Request, response: Response): Promise<void> => {
            await this.model.schedule.delete(IdParamSchema.parse(request.params.id));
            response.json({ success: true });
        }
    };

    /** The scripts' handlers (docs/scripts.md, Routes). There is no route that makes a rule outside a run you start, nor one that adds a folder. */
    private readonly script = {
        /** GET /assistant/script: `{ scripts, folders, sandbox }`. */
        list: async (_request: Request, response: Response): Promise<void> => {
            response.json(await this.model.script.list());
        },

        /** GET /assistant/script/:name: `{ script, code, versions }`. `404 notFound`. */
        get: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.script.get(this.scriptName(request)));
        },

        /** POST /assistant/script/:name/run: `{ run }`, queued at once; with `always`, what it needs is saved as rules. `409 running`, `503 sandbox`, `429 busy`. */
        run: async (request: Request, response: Response): Promise<void> => {
            const run = await this.model.script.runFromScreen(this.scriptName(request), ScriptRunBodySchema.parse(request.body ?? {}));
            response.json({ run });
        },

        /** POST /assistant/script/:name/restore: an earlier version back. `404 versionNotFound`. */
        restore: async (request: Request, response: Response): Promise<void> => {
            await this.model.script.restore(this.scriptName(request), ScriptRestoreSchema.parse(request.body).version);
            response.json({ success: true });
        },

        /** GET /assistant/script/run: `{ runs }`, newest first. */
        runs: async (request: Request, response: Response): Promise<void> => {
            response.json({ runs: await this.model.script.runs(ScriptRunQuerySchema.parse(request.query)) });
        },

        /** GET /assistant/script/run/:id: `{ run, output }`. `404 runNotFound`. */
        runDetail: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.script.runDetail(IdParamSchema.parse(request.params.id)));
        },

        /** POST /assistant/script/run/:id/stop. `404 runNotFound`. */
        stopRun: async (request: Request, response: Response): Promise<void> => {
            await this.model.script.stopRun(IdParamSchema.parse(request.params.id));
            response.json({ success: true });
        },

        /** POST /assistant/script/run/:id/undo: `{ restored, deleted, skipped }`. `410 undoGone`. */
        undo: async (request: Request, response: Response): Promise<void> => {
            const { restored, deleted, skipped } = await this.model.script.undo(IdParamSchema.parse(request.params.id));
            response.json({ restored, deleted, skipped });
        },

        /** GET /assistant/script/rule: `{ rules }`, newest first. */
        rules: async (_request: Request, response: Response): Promise<void> => {
            response.json({ rules: await this.model.script.rules() });
        },

        /** DELETE /assistant/script/rule/:id: `{ success, schedules }`, the schedules now refused. `404 ruleNotFound`. */
        removeRule: async (request: Request, response: Response): Promise<void> => {
            const { schedules } = await this.model.script.removeRule(IdParamSchema.parse(request.params.id));
            response.json({ success: true, schedules });
        }
    };

    /** A script's name from the path: `404 api.script.notFound` when it can't be one. */
    private scriptName(request: Request): string {
        const name = ScriptNameSchema.safeParse(request.params.name);
        if (!name.success) throw new AppError(StatusCode.NotFound, 'api.script.notFound');
        return name.data;
    }

    /** The to-do lists' handlers (docs/todos.md). */
    private readonly todo = {
        /** GET /assistant/todo/list: `{ lists }`, each with its open and overdue counts. */
        lists: async (_request: Request, response: Response): Promise<void> => {
            response.json(await this.model.todo.lists());
        },

        /** POST /assistant/todo/list: `{ name, icon? }` → `{ _id }`. `409 listTaken`, `400 tooMany`. */
        createList: async (request: Request, response: Response): Promise<void> => {
            const list = await this.model.todo.createList(TodoListCreateSchema.parse(request.body));
            response.json({ _id: list._id });
        },

        /** POST /assistant/todo/list/import: `{ name?, markdown }`, a v1 to-do file → the new list and its to-dos. `400 importEmpty`. */
        importList: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.todo.importList(TodoImportSchema.parse(request.body)));
        },

        /** GET /assistant/todo/list/:id: `{ list, todos }`, open ones in the list's order, then done ones. `404 listNotFound`. */
        list: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.todo.list(IdParamSchema.parse(request.params.id)));
        },

        /** PUT /assistant/todo/list/:id: any of `{ name, icon, inMaster, sort, headings }`. `409 listTaken`, `409 headingTaken`. */
        updateList: async (request: Request, response: Response): Promise<void> => {
            await this.model.todo.updateList(IdParamSchema.parse(request.params.id), TodoListUpdateSchema.parse(request.body));
            response.json({ success: true });
        },

        /** DELETE /assistant/todo/list/:id: the list and its to-dos. */
        deleteList: async (request: Request, response: Response): Promise<void> => {
            await this.model.todo.deleteList(IdParamSchema.parse(request.params.id));
            response.json({ success: true });
        },

        /** DELETE /assistant/todo/list/:id/done: Clear done → `{ deleted }`. */
        clearDone: async (request: Request, response: Response): Promise<void> => {
            response.json({ deleted: await this.model.todo.clearDone(IdParamSchema.parse(request.params.id)) });
        },

        /** GET /assistant/todo/master: `{ parts, lists }`, built from the lists now. */
        master: async (_request: Request, response: Response): Promise<void> => {
            response.json(await this.model.todo.master());
        },

        /** POST /assistant/todo/item: a new to-do, made on the screen → `{ _id }`. */
        create: async (request: Request, response: Response): Promise<void> => {
            const todo = await this.model.todo.create(TodoCreateSchema.parse(request.body), { kind: 'screen' });
            response.json({ _id: todo._id });
        },

        /** PUT /assistant/todo/item/:id: any of its fields, `done`, `master`. `404 notFound`. */
        update: async (request: Request, response: Response): Promise<void> => {
            await this.model.todo.update(IdParamSchema.parse(request.params.id), TodoUpdateSchema.parse(request.body));
            response.json({ success: true });
        },

        /** DELETE /assistant/todo/item/:id. */
        delete: async (request: Request, response: Response): Promise<void> => {
            await this.model.todo.delete(IdParamSchema.parse(request.params.id));
            response.json({ success: true });
        },

        /** POST /assistant/todo/item/:id/move: dragged in a list, `{ listId?, headingId?, index? }` (docs/todos.md, Dragging). */
        move: async (request: Request, response: Response): Promise<void> => {
            await this.model.todo.move(IdParamSchema.parse(request.params.id), TodoMoveSchema.parse(request.body));
            response.json({ success: true });
        },

        /** POST /assistant/todo/item/:id/stage: moved on the board, `{ stage, index?, note? }`. `404 stageNotFound`, `400 stageDone`. */
        moveStage: async (request: Request, response: Response): Promise<void> => {
            await this.model.todo.moveStage(IdParamSchema.parse(request.params.id), TodoStageMoveSchema.parse(request.body));
            response.json({ success: true });
        },

        /** POST /assistant/todo/list/:id/move: a list dragged in the panel, `{ index }`. */
        moveList: async (request: Request, response: Response): Promise<void> => {
            await this.model.todo.moveList(IdParamSchema.parse(request.params.id), TodoListMoveSchema.parse(request.body).index);
            response.json({ success: true });
        },

        /** GET /assistant/todo/now: the Now board, `{ columns, lists }`. */
        board: async (_request: Request, response: Response): Promise<void> => {
            response.json(await this.model.todo.board());
        },

        /** GET /assistant/todo/stages: `{ stages }`, each with how many open to-dos it holds. */
        stages: async (_request: Request, response: Response): Promise<void> => {
            response.json(await this.model.todo.stagesView());
        },

        /** PUT /assistant/todo/stages: `{ stages, confirm? }`, all of them in order → `{ stages }`. `409 stageInUse`, `409 stageTaken`. */
        setStages: async (request: Request, response: Response): Promise<void> => {
            response.json({ stages: await this.model.todo.setStages(TodoStagesUpdateSchema.parse(request.body)) });
        }
    };

    /**
     * Records' handlers (docs/records.md, Routes): `:collection` is the whole name, `user.meal`; one that isn't `user.*`
     * is answered as one that isn't there (`404 api.record.collectionNotFound`), so nothing can be probed.
     */
    private readonly record = {
        /** GET /assistant/record: `{ collections }`, in the order made. */
        collections: async (_request: Request, response: Response): Promise<void> => {
            response.json({ collections: await this.model.record.collections() });
        },

        /** GET /assistant/record/:collection: its fields, count, last record, views and skills. */
        collection: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.record.collection(this.recordCollection(request)));
        },

        /** POST /assistant/record/:collection/find: a query, less its collection → `RecordQueryResult`. `400 queryInvalid`. */
        find: async (request: Request, response: Response): Promise<void> => {
            const collection = this.recordCollection(request);
            const { result } = await this.model.record.find({ ...RecordFindSchema.parse(request.body), collection }, 'view');
            response.json(result);
        },

        /** POST /assistant/record/:collection: `{ records }` → `{ records }` as added. `422 invalid`. */
        add: async (request: Request, response: Response): Promise<void> => {
            const collection = this.recordCollection(request);
            response.json({ records: await this.model.record.add(collection, RecordAddSchema.parse(request.body).records) });
        },

        /** PATCH /assistant/record/:collection: `{ changes }` → `{ records }` as they are now. `404 notFound`. */
        change: async (request: Request, response: Response): Promise<void> => {
            const collection = this.recordCollection(request);
            response.json({ records: await this.model.record.change(collection, RecordChangeSchema.parse(request.body).changes) });
        },

        /** POST /assistant/record/:collection/delete: `{ ids }`, deleted in one change (a `POST`: a `DELETE` carries no body). */
        delete: async (request: Request, response: Response): Promise<void> => {
            const collection = this.recordCollection(request);
            await this.model.record.delete(collection, RecordDeleteSchema.parse(request.body).ids);
            response.json({ success: true });
        },

        /** DELETE /assistant/record/:collection: the collection with its records, in one change (undone with undo). */
        deleteCollection: async (request: Request, response: Response): Promise<void> => {
            await this.model.record.deleteCollection(this.recordCollection(request));
            response.json({ success: true });
        },

        /** POST /assistant/record/:collection/purge: `{ confirm }`, its whole name typed → gone from the file. `400 purgeConfirm`. */
        purge: async (request: Request, response: Response): Promise<void> => {
            const collection = this.recordCollection(request);
            await this.model.record.purgeCollection(collection, RecordPurgeSchema.parse(request.body).confirm);
            response.json({ success: true });
        }
    };

    /** Saved views' handlers (docs/a2ui.md, Saved views). A change made here is the owner's. */
    private readonly view = {
        /** GET /assistant/view: `{ views }`, by name, each with its problems. */
        list: async (_request: Request, response: Response): Promise<void> => {
            response.json(await this.model.view.list());
        },

        /** GET /assistant/view/:id: the view as stored, and its problems. `404 api.view.notFound`. */
        get: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.view.detail(IdParamSchema.parse(request.params.id)));
        },

        /** GET /assistant/view/:id/open: `{ messages, problems, totals }`: one `createSurface`, its data from the sources. */
        open: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.view.open(IdParamSchema.parse(request.params.id)));
        },

        /**
         * POST /assistant/view/:id/call: a `callAgentFunction` → `{ messages }`: `agentFunctionResponse` (its error an i18n
         * key when refused), then the data that changed. The record's change in Jarvis-Change.
         */
        call: async (request: Request, response: Response): Promise<void> => {
            const id = IdParamSchema.parse(request.params.id);
            response.json(await this.model.view.call(id, CallAgentFunctionMessageSchema.parse(request.body) as CallAgentFunctionMessage));
        },

        /** PUT /assistant/view/:id: `{ name?, icon?, description? }`. `409 api.view.nameTaken`. */
        update: async (request: Request, response: Response): Promise<void> => {
            await this.model.view.update(IdParamSchema.parse(request.params.id), ViewUpdateSchema.parse(request.body));
            response.json({ success: true });
        },

        /** DELETE /assistant/view/:id: no confirm, the Undo toast is there (docs/a2ui.md, Decided 9). */
        delete: async (request: Request, response: Response): Promise<void> => {
            await this.model.view.delete(IdParamSchema.parse(request.params.id));
            response.json({ success: true });
        }
    };

    /** A Records route's collection: `user.*`, or 404 as one that isn't there. */
    private recordCollection(request: Request): string {
        const parsed = RecordCollectionParamsSchema.safeParse(request.params);
        if (!parsed.success) throw new AppError(StatusCode.NotFound, 'api.record.collectionNotFound', { params: { name: String(request.params.collection ?? '') } });
        return parsed.data.collection;
    }

    /** The notifications' handlers (docs/notifications.md). */
    private readonly notification = {
        /** GET /assistant/notification: `{ notifications, waiting, channels }`, newest first. */
        list: async (_request: Request, response: Response): Promise<void> => {
            response.json(await this.model.notification.list());
        },

        /** POST /assistant/notification: `{ text, title?, untilAcknowledged?, every?, times? }`. `409 api.notification.noChannel`. */
        send: async (request: Request, response: Response): Promise<void> => {
            const notification = await this.model.notification.send(NotificationSendSchema.parse(request.body), { kind: 'system' });
            response.status(StatusCode.Created).json({ success: true, _id: notification._id });
        },

        /** POST /assistant/notification/away/clear: "While you were away" was closed; every screen takes it down. */
        clearAway: async (_request: Request, response: Response): Promise<void> => {
            await this.model.notification.clearAway();
            this.model.event.publish({ type: 'away', notifications: [] });
            response.json({ success: true });
        },

        /** POST /assistant/notification/test: a test that waits for ✓ Got it, sent twice a minute apart. */
        test: async (_request: Request, response: Response): Promise<void> => {
            const notification = await this.model.notification.test();
            response.status(StatusCode.Created).json({ success: true, _id: notification._id });
        },

        /** POST /assistant/notification/:id/acknowledge. `404 api.notification.notFound`. */
        acknowledge: async (request: Request, response: Response): Promise<void> => {
            await this.model.notification.acknowledge(IdParamSchema.parse(request.params.id), 'screen');
            response.json({ success: true });
        },

        /** POST /assistant/notification/:id/snooze: `{ minutes? }`: it stops now and comes again then. `404 api.notification.notFound`. */
        snooze: async (request: Request, response: Response): Promise<void> => {
            const { minutes } = NotificationSnoozeSchema.parse(request.body ?? {});
            await this.model.notification.snooze(IdParamSchema.parse(request.params.id), minutes !== undefined ? minutes * 60_000 : undefined);
            response.json({ success: true });
        },

        /** POST /assistant/notification/:id/cancel: stops it repeating. `404 api.notification.notFound`. */
        cancel: async (request: Request, response: Response): Promise<void> => {
            await this.model.notification.cancel(IdParamSchema.parse(request.params.id));
            response.json({ success: true });
        }
    };

    /** The conversations' handlers (docs/conversations.md). */
    private readonly conversation = {
        /** GET /assistant/conversation: the summaries, pinned first, then the most recent. */
        list: async (_request: Request, response: Response): Promise<void> => {
            response.json(await this.model.conversation.list());
        },

        /** GET /assistant/conversation/last: `{ conversation }`, the one opened last on any screen or device; null after New, or before any. */
        last: async (_request: Request, response: Response): Promise<void> => {
            response.json({ conversation: await this.model.conversation.lastOpened() });
        },

        /** PUT /assistant/conversation/last: `{ conversation }` (null: New). The open screens are told. `404 notFound`. */
        setLast: async (request: Request, response: Response): Promise<void> => {
            await this.model.conversation.setLastOpened(LastConversationSchema.parse(request.body).conversation);
            response.json({ success: true });
        },

        /** POST /assistant/conversation: `{ text, model?, agent?, speak? }`. A new conversation with its first message, then the reply, streamed (see `streamReply`). */
        create: async (request: Request, response: Response): Promise<void> => {
            const input = ConversationCreateSchema.parse(request.body);
            await this.streamReply(response, (events, signal) => this.model.conversation.create(input, events, signal));
        },

        /** GET /assistant/conversation/:id: the conversation and its messages. */
        get: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.conversation.get(IdParamSchema.parse(request.params.id)));
        },

        /** GET /assistant/conversation/:id/context: what the next reply would read, by part, in bytes. */
        context: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.conversation.context(IdParamSchema.parse(request.params.id)));
        },

        /** PUT /assistant/conversation/:id: `{ title?, pinned?, model?, agent? }`. Another agent clears the model, unless one comes with it. */
        update: async (request: Request, response: Response): Promise<void> => {
            await this.model.conversation.update(IdParamSchema.parse(request.params.id), ConversationUpdateSchema.parse(request.body));
            response.json({ success: true });
        },

        /** DELETE /assistant/conversation/:id */
        delete: async (request: Request, response: Response): Promise<void> => {
            await this.model.conversation.delete(IdParamSchema.parse(request.params.id));
            response.json({ success: true });
        },

        /** POST /assistant/conversation/:id/message: `{ text, speak? }`. Saves it, then the reply, streamed (see `streamReply`). */
        send: async (request: Request, response: Response): Promise<void> => {
            const id = IdParamSchema.parse(request.params.id);
            const input = ConversationMessageCreateSchema.parse(request.body);
            await this.streamReply(response, (events, signal) => this.model.conversation.send(id, input, events, signal));
        },

        /**
         * POST /assistant/conversation/:id/reply: `{ speak?, goOn? }`. Asks again for the reply to the last message, streamed:
         * one it has none, or one whose reply was stopped (replaced; `goOn` builds on it). `409` otherwise.
         */
        retry: async (request: Request, response: Response): Promise<void> => {
            const id = IdParamSchema.parse(request.params.id);
            const options = ConversationRetrySchema.parse(request.body ?? {});
            await this.streamReply(response, (events, signal) => this.model.conversation.retry(id, events, signal, options));
        },

        /**
         * POST /assistant/conversation/:id/message/:messageId/speak: says a reply again, streamed like a reply: an `audio`
         * event per sentence, then `done` (`{ message: null }`) or `error`. Closing the connection stops it.
         */
        speak: async (request: Request, response: Response): Promise<void> => {
            const id = IdParamSchema.parse(request.params.id);
            const messageId = IdParamSchema.parse(request.params.messageId);
            await this.streamReply(response, (events, signal) => this.model.conversation.speakMessage(id, messageId, events, signal));
        },

        /** POST /assistant/conversation/:id/stop: stops the reply being written; it is saved as it is, and its stream ends with `done`. */
        stop: (request: Request, response: Response): void => {
            const stopped = this.model.conversation.stopReply(IdParamSchema.parse(request.params.id));
            response.json({ success: true, stopped });
        },

        /**
         * POST /assistant/conversation/:id/tool/:callId/approval: `{ allow, always?, action?, secrets? }`, the owner's answer
         * to a call waiting for it (docs/tools.md, Asking before acting); a call that asked with a form takes its answer and
         * the secrets typed in it (docs/a2ui.md, Secrets). The body is never logged. The reply's stream goes on. `404` when
         * no such call is waiting.
         */
        approve: (request: Request, response: Response): void => {
            const { allow, always, action, secrets } = ToolApprovalSchema.parse(request.body);
            this.model.conversation.approve(IdParamSchema.parse(request.params.id), ToolCallIdParamSchema.parse(request.params.callId), allow, always ?? false, {
                ...(action ? { action } : {}),
                ...(secrets ? { secrets } : {})
            });
            response.json({ success: true });
        },

        /**
         * POST /assistant/conversation/:id/tool/:callId/form: `{ action }`, the answer to `form__ask`'s form waiting for it
         * (docs/a2ui.md, End to end), checked against the form. The reply's stream goes on. `404 formNotFound` when no form
         * of that call is waiting (one that expired is answered as a message); `422 formInvalid` for an answer it refuses.
         */
        form: (request: Request, response: Response): void => {
            const { action } = ToolFormAnswerSchema.parse(request.body);
            this.model.conversation.answerForm(IdParamSchema.parse(request.params.id), ToolCallIdParamSchema.parse(request.params.callId), action);
            response.json({ success: true });
        },

        /**
         * POST /assistant/conversation/:id/tool/:callId/action: `{ result } | { error }`, the tab's answer to a `screen__act`
         * call waiting for it (docs/bubble.md, Step 5). The reply's stream goes on. `404` when no such call is waiting.
         */
        action: (request: Request, response: Response): void => {
            const outcome = ScreenActionOutcomeSchema.parse(request.body);
            this.model.conversation.actionResult(IdParamSchema.parse(request.params.id), ToolCallIdParamSchema.parse(request.params.callId), outcome);
            response.json({ success: true });
        }
    };

    /** The files given in conversations (docs/attachments.md). */
    private readonly attachment = {
        /**
         * POST /assistant/attachment?name=…: the body is the file, its `Content-Type` the browser's type. Answers `201 {
         * success, attachment }`; `413 api.attachment.tooLarge`, `422 api.attachment.empty`.
         */
        add: async (request: Request, response: Response): Promise<void> => {
            const { name } = AttachmentUploadQuerySchema.parse(request.query);
            const bytes = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
            const attachment = await this.model.attachment.add(name, request.get('Content-Type') ?? '', bytes);
            response.status(StatusCode.Created).json({ success: true, attachment });
        },

        /** GET /assistant/attachment/:id: what the file is. */
        get: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.attachment.get(IdParamSchema.parse(request.params.id)));
        },

        /** GET /assistant/attachment/:id/content: the file, as a download (never shown in place). */
        content: async (request: Request, response: Response): Promise<void> => {
            const { attachment, bytes } = await this.model.attachment.content(IdParamSchema.parse(request.params.id));
            response.set('X-Content-Type-Options', 'nosniff');
            response
                .attachment(attachment.name)
                .type(attachment.type || 'application/octet-stream')
                .send(bytes);
        },

        /** DELETE /assistant/attachment/:id: a file taken off the message box before it was sent. */
        delete: async (request: Request, response: Response): Promise<void> => {
            await this.model.attachment.delete(IdParamSchema.parse(request.params.id));
            response.json({ success: true });
        }
    };

    /** The texts kept to read aloud (docs/reading.md). */
    private readonly reading = {
        /** GET /app/reading: the summaries, pinned first, then the most recently changed. */
        list: async (_request: Request, response: Response): Promise<void> => {
            response.json(await this.model.reading.list());
        },

        /** POST /app/reading: `{ title?, text? }`. */
        create: async (request: Request, response: Response): Promise<void> => {
            const _id = await this.model.reading.create(ReadingCreateSchema.parse(request.body ?? {}));
            response.status(StatusCode.Created).json({ success: true, _id });
        },

        /** GET /app/reading/:id: the text, and the sentence reading stopped at. */
        get: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.reading.get(IdParamSchema.parse(request.params.id)));
        },

        /** PUT /app/reading/:id: `{ title?, text?, sentence? }`. */
        update: async (request: Request, response: Response): Promise<void> => {
            await this.model.reading.update(IdParamSchema.parse(request.params.id), ReadingUpdateSchema.parse(request.body));
            response.json({ success: true });
        },

        /** DELETE /app/reading/:id */
        delete: async (request: Request, response: Response): Promise<void> => {
            await this.model.reading.delete(IdParamSchema.parse(request.params.id));
            response.json({ success: true });
        }
    };

    /** The files Jarvis keeps, for the Workspace screen (docs/workspace.md). */
    private readonly workspace = {
        /** GET /assistant/workspace: every file and folder, by path. */
        list: async (_request: Request, response: Response): Promise<void> => {
            response.json(await this.model.workspace.list());
        },

        /** GET /assistant/workspace/content?path=: a file's text, and when it last changed. */
        read: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.workspace.read(WorkspaceReadQuerySchema.parse(request.query).path));
        },

        /** GET /assistant/workspace/image?path=: an image's bytes, to show in a file. */
        image: async (request: Request, response: Response): Promise<void> => {
            const { type, bytes } = await this.model.workspace.image(WorkspaceReadQuerySchema.parse(request.query).path);
            response.set('X-Content-Type-Options', 'nosniff');
            response.type(type).send(bytes);
        },

        /** GET /assistant/workspace/media-link?path=: a link token to play an audio or video file. `422 api.workspace.notMedia`, `404 api.workspace.notFound`. */
        mediaLink: async (request: Request, response: Response): Promise<void> => {
            const { path } = WorkspaceReadQuerySchema.parse(request.query);
            await this.model.workspace.media(path);
            response.json(this.model.auth.linkToken(request.ctx!, `workspace:${path}`));
        },

        /**
         * GET /assistant/workspace/media?path=&token=: an audio or video file, played in the page. Public, but the link token
         * must be for this file and a session still signed in. Sent in pieces as the player asks (`Range`), so a long
         * film starts at once and seeks; only audio and video types, with `nosniff` and a sandbox, so nothing else can
         * be served from here as a page.
         */
        media: async (request: Request, response: Response): Promise<void> => {
            const { path, token } = WorkspaceMediaQuerySchema.parse(request.query);
            await this.model.auth.checkLink(token, `workspace:${path}`);
            const { file, type } = await this.model.workspace.media(path);
            response.set({ 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'private, no-cache' });
            response.type(type);
            await new Promise<void>((resolve, reject) => {
                response.sendFile(file, { dotfiles: 'allow', acceptRanges: true, etag: true, lastModified: true }, (error?: Error & { code?: string }) => {
                    // The player stops reading when it seeks or the page closes: not a failure.
                    if (!error || response.headersSent || error.code === 'ECONNABORTED' || error.code === 'ECONNRESET' || error.code === 'EPIPE') resolve();
                    else reject(error);
                });
            });
        },

        /**
         * PUT /assistant/workspace/content: `{ path, text, updatedAt?, version? }`; `409 api.workspace.changed` when it changed
         * since `updatedAt`. With `version` (Ctrl+S), a version in the ledger; without, an autosave.
         */
        save: async (request: Request, response: Response): Promise<void> => {
            const saved = await this.model.workspace.save(WorkspaceSaveSchema.parse(request.body));
            response.json({ success: true, ...saved });
        },

        /** POST /assistant/workspace/version: `{ path }`, the file left: what autosave wrote since its last version, made one. `{ versioned }`. */
        version: async (request: Request, response: Response): Promise<void> => {
            response.json({ success: true, versioned: await this.model.workspace.version(WorkspaceVersionSchema.parse(request.body).path) });
        },

        /** GET /assistant/workspace/file?path=: a file's record, for its History. `404 api.workspace.notFound` when it has none. */
        file: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.workspace.fileInfo(WorkspaceFileQuerySchema.parse(request.query).path));
        },

        /** GET /assistant/workspace/file/:id/version/:version: one version of a file, its text when it is kept. */
        fileVersion: async (request: Request, response: Response): Promise<void> => {
            const { id, version } = WorkspaceVersionParamsSchema.parse(request.params);
            response.json(await this.model.workspace.fileVersion(id, version));
        },

        /** GET /assistant/workspace/trash: what can be restored, newest first: deleted text files and the files moved to the trash. */
        trash: async (_request: Request, response: Response): Promise<void> => {
            response.json(await this.model.workspace.trash());
        },

        /**
         * POST /assistant/workspace/trash/:id/restore: `{ as? }`, a file back at its path or at `as`. `{ path }`;
         * `409 api.workspace.pathTaken` when another file holds it, `404 api.workspace.notInTrash`.
         */
        restore: async (request: Request, response: Response): Promise<void> => {
            const { id } = WorkspaceTrashParamsSchema.parse(request.params);
            const { as } = WorkspaceRestoreSchema.parse(request.body ?? {});
            response.json({ success: true, path: await this.model.workspace.restore(id, as) });
        },

        /** DELETE /assistant/workspace/trash: Empty trash, everything in it deleted for good. `{ removed }`. */
        emptyTrash: async (_request: Request, response: Response): Promise<void> => {
            response.json({ success: true, removed: await this.model.workspace.emptyTrash() });
        }
    };

    /** The voices' handlers (docs/voices.md). */
    /** Dictation's handlers (docs/dictation.md); the socket itself is `upgrade`. */
    private readonly dictation = {
        /** GET /assistant/dictation/:id/audio: a recording, as a WAV. */
        audio: async (request: Request, response: Response): Promise<void> => {
            const wav = await this.model.dictation.audio(IdParamSchema.parse(request.params.id));
            response.type('audio/wav').send(wav);
        }
    };

    /** AI → People's handlers (docs/hands-free.md, Who is speaking). */
    private readonly person = {
        /** GET /ai/person: whether voices are told apart, the threshold, the owner's clips, and Jarvis's own voice. */
        view: async (_request: Request, response: Response): Promise<void> => {
            response.json(await this.model.person.view());
        },

        /** POST /ai/person/owner/clip: `{ dictation, text?, device? }`: a sentence read aloud, kept as a clip of the owner's voice, or why not. */
        train: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.person.train(TrainClipSchema.parse(request.body)));
        },

        /** GET /ai/person/clip/:id/audio: a clip, as a WAV. */
        audio: async (request: Request, response: Response): Promise<void> => {
            response.type('audio/wav').send(await this.model.person.audio(IdParamSchema.parse(request.params.id)));
        },

        /** DELETE /ai/person/clip/:id: removes a clip (restorable). */
        removeClip: async (request: Request, response: Response): Promise<void> => {
            await this.model.person.removeClip(IdParamSchema.parse(request.params.id));
            response.json({ success: true });
        },

        /** POST /ai/person/clip/:id/restore: a removed clip back. */
        restoreClip: async (request: Request, response: Response): Promise<void> => {
            await this.model.person.restoreClip(IdParamSchema.parse(request.params.id));
            response.json({ success: true });
        },

        /** POST /ai/person: `{ name, recordings }`: names the voice in phrases heard (a new person, or one known by that name). */
        name: async (request: Request, response: Response): Promise<void> => {
            const { person, kept } = await this.model.person.name(NamePhrasesSchema.parse(request.body), 'user');
            response.json({ success: true, _id: person._id, kept });
        },

        /** PUT /ai/person/:id: `{ name?, grant?, ignored? }`: renames them, gives (`once`, `always`) or ends (null) their grant, or ignores them or stops. */
        update: async (request: Request, response: Response): Promise<void> => {
            await this.model.person.update(IdParamSchema.parse(request.params.id), PersonUpdateSchema.parse(request.body), 'user');
            response.json({ success: true });
        },

        /** DELETE /ai/person/:id: deletes a person (hidden, restorable). */
        remove: async (request: Request, response: Response): Promise<void> => {
            await this.model.person.remove(IdParamSchema.parse(request.params.id), 'user');
            response.json({ success: true });
        },

        /** POST /ai/person/:id/restore: a deleted person back. */
        restore: async (request: Request, response: Response): Promise<void> => {
            await this.model.person.restore(IdParamSchema.parse(request.params.id), 'user');
            response.json({ success: true });
        },

        /** GET /ai/person/:id/matches?days: Find matches: the lines of the last days whose voice is close to the person's (docs/scribe.md). */
        matches: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.transcript.matches(IdParamSchema.parse(request.params.id), MatchesQuerySchema.parse(request.query).days));
        },

        /** POST /ai/person/:id/assign: `{ lines: [{ transcript, line }] }`: gives lines to the person (each undoable). */
        assign: async (request: Request, response: Response): Promise<void> => {
            const changed = await this.model.transcript.assign(IdParamSchema.parse(request.params.id), AssignLinesSchema.parse(request.body), 'user');
            response.json({ success: true, changed });
        },

        /** POST /ai/person/:id/merge: `{ into }`: merges them into the owner (`owner`) or another person (an id); null unmerges them. */
        merge: async (request: Request, response: Response): Promise<void> => {
            await this.model.person.merge(IdParamSchema.parse(request.params.id), PersonMergeSchema.parse(request.body).into, 'user');
            response.json({ success: true });
        }
    };

    /** AI → Devices' handlers (docs/devices.md), the public pairing and the APK's. */
    private readonly device = {
        /** GET /ai/device: `{ devices }`, oldest first, each with `online`; never a token. */
        list: async (_request: Request, response: Response): Promise<void> => {
            response.json({ devices: await this.model.device.list() });
        },

        /** POST /ai/device/code: a new pairing code (the live one is replaced), with its two links. `409 api.device.tooMany`. */
        code: async (_request: Request, response: Response): Promise<void> => {
            response.status(StatusCode.Created).json(await this.model.device.pairingCode());
        },

        /** PUT /ai/device/:id: `{ name }`. `404 api.device.notFound`. */
        rename: async (request: Request, response: Response): Promise<void> => {
            await this.model.device.rename(IdParamSchema.parse(request.params.id), DeviceUpdateSchema.parse(request.body));
            response.json({ success: true });
        },

        /** DELETE /ai/device/:id: its token ends at once and its socket closes. `404 api.device.notFound`. */
        remove: async (request: Request, response: Response): Promise<void> => {
            await this.model.device.remove(IdParamSchema.parse(request.params.id));
            response.json({ success: true });
        },

        /**
         * POST /ai/device/pair (public, rate limited): `{ code, name, app?, kind? }` → `201 { success, token, device }`. The
         * token is given here once. `401 api.device.invalidCode` (wrong, used, expired or out of tries), `409 api.device.tooMany`.
         */
        pair: async (request: Request, response: Response): Promise<void> => {
            const { token, device } = await this.model.device.pair(DevicePairSchema.parse(request.body));
            response.set('Cache-Control', 'no-store');
            response.status(StatusCode.Created).json({ success: true, token, device });
        },

        /** GET /android/app.apk (public): the Android app, as a download. `404 api.device.noApp` until the release puts it there. */
        app: async (_request: Request, response: Response): Promise<void> => {
            const file = await this.model.device.appFile();
            response.set({ 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache' });
            response.attachment('jarvis.apk').type(APK_TYPE);
            await new Promise<void>((resolve, reject) => {
                response.sendFile(file, { dotfiles: 'allow', acceptRanges: true, etag: true, lastModified: true }, (error?: Error & { code?: string }) => {
                    // The phone stopped the download: not a failure.
                    if (!error || response.headersSent || error.code === 'ECONNABORTED' || error.code === 'ECONNRESET' || error.code === 'EPIPE') resolve();
                    else reject(error);
                });
            });
        },

        /** GET /android/version (public): `{ available, version, versionCode }`, for the app's Update. */
        appVersion: async (_request: Request, response: Response): Promise<void> => {
            response.set('Cache-Control', 'no-cache');
            response.json(await this.model.device.appInfo());
        }
    };

    private readonly voice = {
        /** GET /ai/voice: the library, and the speech model and voice chosen. */
        list: async (_request: Request, response: Response): Promise<void> => {
            response.json(await this.model.voice.list());
        },

        /** POST /ai/voice: `{ name, transcript, audio }` (a 16-bit PCM WAV, base64, up to 5 MB). */
        add: async (request: Request, response: Response): Promise<void> => {
            await this.model.voice.add(VoiceCreateSchema.parse(request.body));
            response.status(StatusCode.Created).json({ success: true });
        },

        /** PUT /ai/voice/choice: `{ model?, voice? }`; null goes back to the default. */
        choose: async (request: Request, response: Response): Promise<void> => {
            await this.model.voice.choose(VoiceChoiceUpdateSchema.parse(request.body));
            response.json({ success: true });
        },

        /** POST /ai/voice/speak: `{ text, voice?, cache? }`. The words said, as `{ rate, channels, pcm }`. The client closing the connection stops it. */
        speak: async (request: Request, response: Response): Promise<void> => {
            const input = VoiceSpeakSchema.parse(request.body);
            const controller = new AbortController();
            response.on('close', () => {
                if (!response.writableEnded) controller.abort();
            });
            response.json(await this.model.voice.try(input, controller.signal));
        },

        /** POST /ai/voice/prepare: `{ texts }`. Says them ahead into the speech cache, in the background; `{ added }` were not waiting already. */
        prepare: (request: Request, response: Response): void => {
            const { texts } = VoicePrepareSchema.parse(request.body);
            response.json({ added: this.model.voice.prepare(texts) });
        },

        /** GET /ai/voice/:name/audio: the recording, as a WAV. */
        audio: async (request: Request, response: Response): Promise<void> => {
            const wav = await this.model.voice.audio(VoiceNameParamSchema.parse(request.params.name));
            response.type('audio/wav').send(wav);
        },

        /** PUT /ai/voice/:name: `{ transcript?, audio? }`. */
        update: async (request: Request, response: Response): Promise<void> => {
            await this.model.voice.update(VoiceNameParamSchema.parse(request.params.name), VoiceUpdateSchema.parse(request.body));
            response.json({ success: true });
        },

        /** DELETE /ai/voice/:name */
        delete: async (request: Request, response: Response): Promise<void> => {
            await this.model.voice.delete(VoiceNameParamSchema.parse(request.params.name));
            response.json({ success: true });
        }
    };

    /** The system routes' handlers. */
    private readonly system = {
        /** GET /system/info */
        info: (_request: Request, response: Response): void => {
            response.json(this.model.system.info());
        }
    };

    /** The log viewer's handlers (docs/logger.md, Log viewer). */
    private readonly log = {
        /** GET /system/log: no query for the latest records (the buffer); `before` (and `skip`) for the page before them, from the files. */
        list: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.log.list(LogQuerySchema.parse(request.query)));
        },

        /**
         * GET /system/log/stream: Server-Sent Events. `start`, then each record as a `record` event (`id:` its number when
         * buffered). It ends when the access token expires; the client reconnects with `after` and `since`.
         */
        stream: async (request: Request, response: Response): Promise<void> => {
            const query = LogStreamQuerySchema.parse(request.query);
            const logs = this.model.log;
            if (logs.streams >= LOG_STREAMS) throw new AppError(StatusCode.TooManyRequests, 'api.log.streamBusy');

            response.writeHead(StatusCode.OK, SSE_HEADERS);
            let ended = false;
            let dropped = 0;
            let close: (() => void) | undefined;
            const send = (event: string, data: unknown, id?: number | null) => {
                if (ended) return;
                response.write(`${id == null ? '' : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
            };
            const end = () => {
                if (ended) return;
                ended = true;
                close?.();
                clearInterval(keepalive);
                clearTimeout(expiry);
                response.end();
            };
            const keepalive = setInterval(() => response.write(': keepalive\n\n'), LOG_STREAM_KEEPALIVE_MS);
            const expiry = setTimeout(end, Math.max(0, request.ctx!.expireAt.getTime() - Date.now()));
            request.on('close', end);
            close = await logs.open(query, {
                start: (start) => send('start', start),
                record: (record, seq, live) => {
                    // A viewer that can't keep up: its records are skipped and counted, and the next one says how many.
                    if (response.writableLength > LOG_STREAM_BACKLOG) return void dropped++;
                    send('record', { ...record, live, ...(dropped > 0 ? { dropped } : {}) }, seq);
                    dropped = 0;
                },
                end
            });
            // The viewer left while the buffer was being refilled.
            if (ended) close();
        }
    };

    /** System → Debug's handler (docs/debug.md). */
    private readonly debug = {
        /**
         * GET /system/debug/stream: Server-Sent Events. `start`, then each request to a model as `request` and its answer,
         * once it ended, as `response`. Nothing before it is sent: nothing is kept. It ends when the access token
         * expires; the page reconnects. `429 api.debug.busy` past DEBUG_STREAMS.
         */
        stream: (request: Request, response: Response): void => {
            let ended = false;
            let keepalive: ReturnType<typeof setInterval> | undefined;
            let expiry: ReturnType<typeof setTimeout> | undefined;
            const write = (name: string, data: unknown) => {
                if (!ended) response.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
            };
            const end = () => {
                if (ended) return;
                ended = true;
                close?.();
                clearInterval(keepalive);
                clearTimeout(expiry);
                response.end();
            };
            const close = this.model.debug.listen((event) => (event.type === 'request' ? write('request', event.request) : write('response', event.response)), end);
            if (!close) throw new AppError(StatusCode.TooManyRequests, 'api.debug.busy');
            response.writeHead(StatusCode.OK, SSE_HEADERS);
            keepalive = setInterval(() => response.write(': keepalive\n\n'), LOG_STREAM_KEEPALIVE_MS);
            expiry = setTimeout(end, Math.max(0, request.ctx!.expireAt.getTime() - Date.now()));
            request.on('close', end);
            write('start', {});
        }
    };

    /** The app-wide event stream's handler (docs/notifications.md, The Jarvis screen). */
    private readonly event = {
        /**
         * GET /system/event: Server-Sent Events for one open screen. First what is still ringing or waiting (a
         * `notification` each), then each `notification` and `schedule` as it happens. It ends when the access token
         * expires; the screen reconnects. `429 api.event.tooMany` past MAX_SCREENS.
         */
        stream: async (request: Request, response: Response): Promise<void> => {
            let ended = false;
            const write = (name: string, data: unknown) => {
                if (!ended) response.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
            };
            let keepalive: ReturnType<typeof setInterval> | undefined;
            let expiry: ReturnType<typeof setTimeout> | undefined;
            let close: (() => void) | null = null;
            const end = () => {
                if (ended) return;
                ended = true;
                close?.();
                clearInterval(keepalive);
                clearTimeout(expiry);
                response.end();
            };
            close = this.model.event.connect((event) => {
                const { type, ...data } = event;
                write(type, data);
            }, end);
            if (!close) throw new AppError(StatusCode.TooManyRequests, 'api.event.tooMany');
            response.writeHead(StatusCode.OK, SSE_HEADERS);
            keepalive = setInterval(() => response.write(': keepalive\n\n'), LOG_STREAM_KEEPALIVE_MS);
            expiry = setTimeout(end, Math.max(0, request.ctx!.expireAt.getTime() - Date.now()));
            request.on('close', end);
            write('ready', {});
            for (const notification of await this.model.notification.open()) write('notification', { notification });
            const away = await this.model.notification.away();
            if (away.length) write('away', { notifications: away });
        }
    };

    /** The Maintenance page's handlers (docs/backup.md). */
    private readonly maintenance = {
        /** GET /system/maintenance: the backups, the server and the storage. */
        get: async (_request: Request, response: Response): Promise<void> => {
            response.json(await this.model.maintenance.get());
        },

        /** POST /system/maintenance/backup: runs a backup now and waits for it. `409` while one runs, `507` without room. */
        backup: async (_request: Request, response: Response): Promise<void> => {
            response.json(await this.model.backup.runNow());
        },

        /** POST /system/maintenance/restart: checks the server would start again, then restarts it a moment after answering. */
        restart: (_request: Request, response: Response): void => {
            response.json(this.model.maintenance.restart());
        },

        /** GET /system/maintenance/memory: the machine's memory, the server's, the engines' and the database's estimate. */
        memory: async (_request: Request, response: Response): Promise<void> => {
            response.json(await this.model.maintenance.memory());
        }
    };

    /** The Vault's handlers (docs/vault.md). The bodies may hold a password or a passphrase: never logged; no answer holds a secret. */
    private readonly vault = {
        /** GET /system/vault: the lock, the accounts (no secret), what the config file has to import, the Google sign-in waiting. */
        view: async (_request: Request, response: Response): Promise<void> => {
            response.json(await this.model.vault.view());
        },

        /** POST /system/vault/unlock: `{ passphrase }`. `403 api.vault.wrongPassphrase`, `429 .tooManyTries`. */
        unlock: async (request: Request, response: Response): Promise<void> => {
            await this.model.vault.unlock(VaultUnlockSchema.parse(request.body).passphrase);
            response.json({ success: true });
        },

        /** POST /system/vault/lock: lock now. `409 api.vault.noPassphrase` without one. */
        lock: (_request: Request, response: Response): void => {
            this.model.vault.lock();
            response.json({ success: true });
        },

        /** PUT /system/vault/passphrase: `{ current?, passphrase }`, set or changed. */
        setPassphrase: async (request: Request, response: Response): Promise<void> => {
            const { current, passphrase } = VaultPassphraseSchema.parse(request.body);
            await this.model.vault.setPassphrase(passphrase, current);
            response.json({ success: true });
        },

        /** DELETE /system/vault/passphrase: `{ current }`: the Vault opens by itself again. */
        removePassphrase: async (request: Request, response: Response): Promise<void> => {
            await this.model.vault.removePassphrase(VaultPassphraseRemoveSchema.parse(request.body).current);
            response.json({ success: true });
        },

        /** POST /system/vault/reset: `{ confirm: 'reset' }`: every account deleted for good. */
        reset: async (request: Request, response: Response): Promise<void> => {
            VaultResetSchema.parse(request.body);
            response.json({ success: true, deleted: await this.model.vault.reset() });
        },

        /** POST /system/vault/discover: `{ email, ispdb? }`: the servers found for it. */
        discover: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.vault.discover(VaultDiscoverSchema.parse(request.body)));
        },

        /** POST /system/vault/account/try: an account as typed, signed in to; nothing saved. */
        try: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.vault.try(VaultTrySchema.parse(request.body)));
        },

        /** POST /system/vault/account/google: starts Sign in with Google; `{ signIn, url, opened }`. */
        startGoogle: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.vault.startGoogle(VaultGoogleStartSchema.parse(request.body)));
        },

        /** POST /system/vault/account/google/:signIn: finishes it with the address pasted from another device. */
        finishGoogle: async (request: Request, response: Response): Promise<void> => {
            await this.model.vault.finishGoogle(SignInIdSchema.parse(request.params.signIn), VaultGoogleFinishSchema.parse(request.body).address);
            response.json({ success: true });
        },

        /** DELETE /system/vault/account/google/:signIn: cancels it. */
        cancelGoogle: (request: Request, response: Response): void => {
            this.model.vault.cancelGoogle(SignInIdSchema.parse(request.params.signIn));
            response.json({ success: true });
        },

        /** POST /system/vault/account: adds one, tried first unless `force`; `{ id: null, tried }` when the try failed. */
        add: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.vault.add(VaultAccountInputSchema.parse(request.body)));
        },

        /** PUT /system/vault/account/:id: changes one, tried first unless `force`. */
        change: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.vault.change(VaultIdParamSchema.parse(request.params.id), VaultAccountInputSchema.parse(request.body)));
        },

        /** PUT /system/vault/account/:id/choices: `{ plugin, values }`, a plugin's choices for it. */
        choose: async (request: Request, response: Response): Promise<void> => {
            await this.model.vault.choose(VaultIdParamSchema.parse(request.params.id), VaultChoicesSchema.parse(request.body));
            response.json({ success: true });
        },

        /** GET /system/vault/:id: an account for its page, with the plugins' choices; never its secret. */
        page: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.vault.page(VaultIdParamSchema.parse(request.params.id)));
        },

        /** DELETE /system/vault/:id: marks it deleted. */
        delete: async (request: Request, response: Response): Promise<void> => {
            await this.model.vault.delete(VaultIdParamSchema.parse(request.params.id));
            response.json({ success: true });
        },

        /** POST /system/vault/:id/restore: back from deleted, or `{ version }` for an earlier one. */
        restore: async (request: Request, response: Response): Promise<void> => {
            await this.model.vault.restore(VaultIdParamSchema.parse(request.params.id), VaultRestoreSchema.parse(request.body ?? {}).version);
            response.json({ success: true });
        }
    };

    /** The machine monitor's handlers (docs/monitor.md). */
    private readonly monitor = {
        /** GET /system/monitor: the CPU, memory, disk and every graphics card, now. */
        get: async (_request: Request, response: Response): Promise<void> => {
            response.json(await this.model.monitor.get());
        }
    };

    /** The ledger viewer's handler (docs/ledger-viewer.md): its routes below `/system/database`, its refusals as `api.database.*`. */
    /** System → History's handlers (docs/undo.md). An undo made here is the user's, and is itself in the history. */
    private readonly change = {
        /** GET /system/change: `?collection&id&app&by&since&until&before&limit`: `{ changes, next }`, newest first. */
        list: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.change.list(ChangeListQuerySchema.parse(request.query)));
        },

        /** GET /system/change/:id: the change, each record before and after. `404 notFound`. */
        get: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.change.get(IdParamSchema.parse(request.params.id)));
        },

        /** POST /system/change/:id/undo: the undo's summary (redo: an undo's id). `409 changedSince` with the later change, `409 notUndoable`, `409 undone`, `410 purged`. */
        undo: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.change.undo(IdParamSchema.parse(request.params.id)));
        },

        /** POST /system/change/revert: `{ collection, id, version }`: the record put back to that version, as a new change. */
        revert: async (request: Request, response: Response): Promise<void> => {
            const { collection, id, version } = ChangeRevertSchema.parse(request.body);
            response.json(await this.model.change.revert(collection, id, version));
        }
    };

    private readonly database = {
        /** GET /system/database/*: the viewer's answer, or its refusal as an AppError. */
        handle: async (request: Request, response: Response): Promise<void> => {
            const answer = await this.viewer({ method: request.method, path: request.path.slice(DATABASE_PREFIX.length), query: request.query as Record<string, unknown> });
            if (answer.status !== 200) {
                const refusal = DATABASE_ERRORS[(answer.body as { error: ViewerErrorCode }).error] ?? DATABASE_ERRORS['bad-request'];
                throw new AppError(refusal.status, refusal.key);
            }
            response.json(answer.body);
        }
    };

    /** The config editor's handlers (docs/config-editor.md). The request bodies hold the file: never logged. */
    private readonly config = {
        /** GET /system/config: the config file's text and version, every setting, and the example. */
        get: (_request: Request, response: Response): void => {
            response.json(this.model.config.get());
        },

        /** POST /system/config/validate: `{ text }` → `{ issues }`, by the server's rules. No side effects. */
        validate: (request: Request, response: Response): void => {
            const { text } = ConfigValidateSchema.parse(request.body);
            response.json({ issues: this.model.config.validate(text) });
        },

        /** PUT /system/config: `{ text, version }`. Saves over the file after a copy; `422` with errors, `409` when it changed since. */
        save: (request: Request, response: Response): void => {
            response.json(this.model.config.save(ConfigSaveSchema.parse(request.body)));
        },

        /** GET /system/settings: the settings as written, what couldn't be read, every setting, and whether safe mode is on. */
        settings: (_request: Request, response: Response): void => {
            const settings = this.model.settings;
            response.json({ document: settings.document(), issues: settings.issues, settings: describeSettings(settings.settingsSchema), safeMode: settings.safe });
        },

        /** POST /system/settings/validate: `{ document }` → `{ issues }`, by the settings' rules. No side effects. */
        validateSettings: (request: Request, response: Response): void => {
            const { document } = SettingsDocumentSchema.parse(request.body);
            response.json({ issues: this.model.settings.check(document) });
        },

        /** PUT /system/settings: `{ document }`. Puts it in place of every setting, in one change, applied at once; `422 api.settings.invalid`. */
        saveSettings: async (request: Request, response: Response): Promise<void> => {
            const { document } = SettingsDocumentSchema.parse(request.body);
            response.json({ issues: await this.model.settings.replace(document) });
        }
    };

    ///////////////////////////////////
    // Helpers
    ///////////////////////////////////

    /**
     * A reply as Server-Sent Events (docs/conversations.md, The stream): `message` once the user's message is saved
     * (`{ conversationId, message }`), a `delta` per piece of text (`{ text }`) and a `thinking` per piece of the model's thinking (`{ text }`), then `done` (`{ message }`, the saved
     * reply, null when stopped before a word) or `error` (the error's client body, with `message` when part of the reply
     * was saved). A reply with tools carries a `tool` event as each call starts and ends (`{ call }`, docs/tools.md). A spoken reply also carries an `audio` event per sentence (`{ seq, rate, channels, pcm, text }`, base64
     * 16-bit PCM), and `audio-error` once if speaking fails; `done` comes after the last audio. The stream opens with the first event: a failure before it (a bad id, no conversation) is a JSON error
     * as usual. The client closing the connection stops the reply.
     */
    private async streamReply(response: Response, run: (events: ReplyEvents, signal: AbortSignal) => Promise<ReplyEnd>): Promise<void> {
        const controller = new AbortController();
        response.on('close', () => {
            if (!response.writableEnded) controller.abort();
        });
        let keepalive: ReturnType<typeof setInterval> | undefined;
        const send = (event: string, data: unknown) => {
            if (!response.headersSent) {
                response.writeHead(StatusCode.Created, SSE_HEADERS);
                keepalive = setInterval(() => response.write(': keepalive\n\n'), REPLY_KEEPALIVE_MS);
            }
            if (!response.writableEnded) response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };
        try {
            const events: ReplyEvents = {
                saved: (message, conversationId) => send('message', { conversationId, message }),
                delta: (text) => send('delta', { text }),
                thinking: (text) => send('thinking', { text }),
                tool: (call) => send('tool', { call }),
                audio: (audio) => send('audio', audio),
                audioError: (error) => send('audio-error', error.toClientResponse())
            };
            const end = await run(events, controller.signal);
            if (end.error) send('error', { ...end.error.toClientResponse(), ...(end.message ? { message: end.message } : {}) });
            else send('done', { message: end.message ?? null });
        } catch (error) {
            // Before the stream opened: a JSON error, as for any route.
            if (!response.headersSent) throw error;
            const appError = error instanceof AppError ? error : new AppError(StatusCode.ServerError, 'api.conversation.replyFailed', { cause: error });
            this.logger.error({ err: error }, 'A reply stream failed.');
            send('error', appError.toClientResponse());
        } finally {
            clearInterval(keepalive);
        }
        response.end();
    }

    /** The session id in the cookie, if any. */
    private sessionCookie(request: Request): string | undefined {
        const value: unknown = request.cookies?.[this.settings.auth.token.refreshTokenCookieName];
        return typeof value === 'string' ? value : undefined;
    }

    /** Whether the browser sees HTTPS: the server's own TLS, or a proxy in front of it that ends TLS. */
    private get secureCookie(): boolean {
        return this.settings.tls || this.settings.trustProxy !== false;
    }

    private setSessionCookie(response: Response, sessionId: string, expires?: Date): void {
        response.cookie(this.settings.auth.token.refreshTokenCookieName, sessionId, { httpOnly: true, secure: this.secureCookie, sameSite: 'strict', path: SESSION_COOKIE_PATH, expires });
    }

    private clearSessionCookie(response: Response): void {
        response.clearCookie(this.settings.auth.token.refreshTokenCookieName, { httpOnly: true, secure: this.secureCookie, sameSite: 'strict', path: SESSION_COOKIE_PATH });
    }

    /** A rate limiter from the config's `rateLimit` section (`limit: 0` is none): per IP address, then `429 api.error.tooManyRequests`. */
    private rateLimiter(name: RateLimitName, options: Partial<Pick<RateLimitOptions, 'keyGenerator' | 'skipSuccessfulRequests' | 'skipFailedRequests'>> = {}) {
        const { limit, window } = this.settings.rateLimit[name] ?? DEFAULT_RATE_LIMITS[name];
        if (limit === 0) return (_request: Request, _response: Response, next: NextFunction) => next();
        return rateLimit({
            windowMs: window,
            limit,
            ...options,
            standardHeaders: 'draft-8',
            legacyHeaders: false,
            handler: (_request, _response, next) => next(new AppError(StatusCode.TooManyRequests, 'api.error.tooManyRequests'))
        });
    }
}

/** Whether the address is this machine's own: 127.0.0.0/8 or ::1, also as an IPv4-mapped IPv6 address. */
export function isLoopbackAddress(ip: string | undefined): boolean {
    if (!ip) return false;
    const v4 = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
    return v4.startsWith('127.') || ip === '::1';
}

/** A WebSocket as a plugin sees it (`PluginSocket`, @jarvis/plugin): it never sees `ws` itself. */
function pluginSocketOf(ws: WebSocket): PluginSocket {
    return {
        send: (data) => {
            if (ws.readyState === ws.OPEN) ws.send(data);
        },
        close: () => ws.close(),
        onMessage: (listener) => ws.on('message', (data, binary) => listener(binary ? new Uint8Array(Array.isArray(data) ? Buffer.concat(data) : (data as Buffer)) : data.toString(), binary)),
        onClose: (listener) => ws.on('close', listener),
        get buffered() {
            return ws.bufferedAmount;
        }
    };
}
