// The data folder's layout (docs/config.md, The data folder): the user's files in `workspace/`, everything Jarvis needs
// to run in `system/`, grouped by what it is, and `.env` and `config.jsonc` at the top. Standalone: nothing here reads
// the config or the server, so the config, the plugins' host and the tests all use it.

/** Where things live in the data folder, from its top, with `/`. A new feature picks one of `system/`'s groups. */
export const DATA_PATHS = {
    /** The user's files (docs/workspace.md): what Jarvis keeps with its Workspace tools, shown on Assistant → Workspace. */
    workspace: 'workspace',
    /** Everything Jarvis needs to run. */
    system: 'system',
    /** The database: every record, the conversations, texts to read aloud and transcripts among them (docs/database.md). */
    db: 'system/data/db.ledger',
    /** The files given to Jarvis in conversations: a folder each (docs/attachments.md). */
    attachments: 'system/media/attachments',
    /** What the user said to the microphone: a WAV per dictation (docs/dictation.md). */
    dictations: 'system/media/dictations',
    /** The clips of known voices: a WAV and a voiceprint each (docs/hands-free.md, Who is speaking). */
    people: 'system/media/people',
    /** The voices Jarvis speaks with: a folder each, with the recording and its transcript (docs/voices.md). */
    voices: 'system/media/voices',
    /** The plugins' own folders: `system/plugins/<id>/data/` (docs/plugins.md). */
    plugins: 'system/plugins',
    /** The workspace's files deleted that their history doesn't keep (images, media): a folder each until restored or emptied (docs/workspace.md, Trash). */
    trash: 'system/trash',
    /** Scripts and commands (docs/scripts.md): the runs' output, the scripts' state and versions, and the undo snapshots. */
    scripts: 'system/scripts',
    /** The MCP servers: an MCP server per folder (docs/tools.md, The MCP folder). */
    mcp: 'system/mcp',
    /** Model files Jarvis runs itself, kept with the data so they never depend on a download: the voiceprint model (docs/hands-free.md). */
    models: 'system/models',
    /** The files Jarvis writes for the engines: llama.cpp router presets, audio.cpp's config (docs/engines.md). */
    engineFiles: 'system/engines',
    /** The Android app phones download from Jarvis (docs/devices.md, The APK): `jarvis.apk`, and `jarvis.json` with its version. Put there by the release. */
    android: 'system/android',
    /** The secret that encrypts the private signing keys in the database. Created on first start. */
    keyEncryptionFile: 'system/secrets/.key-encryption.key',
    /** The user's generated password, written when the server creates them. Delete it after signing in. */
    adminPasswordFile: 'system/secrets/.admin-password',
    /** Path prefix of the TLS files: <prefix>-key.pem and <prefix>-cert.pem. */
    tls: 'system/secrets/tls/server',
    /** Jarvis's logs, unless `log.file` is set. */
    logs: 'system/logs',
    /** The engines' output, one log file each (docs/engines.md). */
    engineLogs: 'system/logs/engines',
    /** What a relaunched server printed (docs/restart.md). */
    restartLog: 'system/logs/restart.log',
    /** The backup zips, unless `backup.dir` is set; the config editor's copies in its `config/` (docs/backup.md). */
    backups: 'system/backups',
    /** Keeps a second server off the data folder (`InstanceLock`). */
    lock: 'system/server.lock'
} as const;

/** A plugin's own data, inside its folder: `system/plugins/<id>/data/` (docs/plugins.md). */
export const PLUGIN_DATA = 'data';

/** A plugin's data folder, from the data folder's top: `system/plugins/web/data`. */
export function pluginDataPath(id: string): string {
    return `${DATA_PATHS.plugins}/${id}/${PLUGIN_DATA}`;
}
