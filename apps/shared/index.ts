/** `GET /health` to a caller neither signed in nor on the machine itself (docs/auth.md): the status only. */
export type HealthStatus = Pick<HealthResponse, 'status'>;

/** `GET /health` to a signed-in caller or the machine itself. */
export interface HealthResponse {
    status: 'ok';
    /** The server package's version. */
    version: string;
    /** The repository's release version (the root package.json). */
    repoVersion: string | null;
    /** The commit that is deployed, `<commit>-dirty` for a deploy with uncommitted changes, null when run from a checkout. */
    commit: string | null;
    /** When the deploy was built (ISO), null when run from a checkout. */
    builtAt: string | null;
    /** When this server process started (ISO). A restart is done once it changes (docs/restart.md). */
    startedAt: string;
}

/** The port the API server listens on. */
export const DEFAULT_SERVER_PORT = 6080;

/**
 * The `module` every server log record carries, set once per class with `logger.child({ module })`. Add a name here
 * for each new class that logs.
 */
export const LOG_MODULES = [
    'Server',
    'Routes',
    'System',
    'Auth',
    'DB',
    'Backup',
    'Maintenance',
    'Monitor',
    'Config',
    'Settings',
    'Conversation',
    'Engine',
    'Agent',
    'Voice',
    'Reading',
    'Workspace',
    'Attachment',
    'Dictation',
    'Gateway',
    'Tool',
    'Skill',
    'Vault',
    'Notification',
    'Android',
    'Schedule',
    'Script',
    'Event',
    'Todo',
    'Memory',
    'Listen',
    'Person',
    'Device',
    'Transcript',
    'Web',
    'Browser',
    'Weather',
    'Mail',
    'Calendar',
    'Contacts',
    'Telegram',
    'Basalt',
    'Messenger',
    'Debug',
    'Change',
    'Record',
    'View'
] as const;

/** One of `LOG_MODULES`. */
export type LogModule = (typeof LOG_MODULES)[number];
export * from './src/preset.ts';
export * from './src/audio-preset.ts';
export * from './src/speech-text.ts';
export * from './src/todo.ts';
export * from './src/memory.ts';
export * from './src/when.ts';
export * from './src/screen.ts';
export * from './src/message-images.ts';
