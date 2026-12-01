import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

import { describeSettings } from '../config.ts';
import { AppError, StatusCode, type Logger } from '../utility/index.ts';
import { checkConfigText, writeConfigExample, type ConfigIssue } from '../utility/config-editor.ts';
import type { ConfigSave, ConfigSaved, ConfigView } from '../types/index.ts';

/** How many copies of the config file the backup folder keeps. */
export const CONFIG_BACKUPS_KEPT = 20;

/** What the config model receives. */
export interface ConfigContext {
    /** The config file the server started with; null when the configuration was built in code (tests). */
    file: string | null;
    /** Where the copies of it go (`backup.configDir`). */
    dir: string;
    logger: Logger;
    /** Called after a save, with the file as saved: the engines are read again from it, with no restart (docs/engines.md). */
    onSaved?: () => void | Promise<void>;
    /** The clock. Tests replace it. */
    now?: () => Date;
}

/** A text's version: its SHA-256, so a save can tell the file changed since the editor read it. */
export function versionOf(text: string): string {
    return crypto.createHash('sha256').update(text).digest('hex');
}

/** A backup's name: `config-<YYYYMMDD>-<HHMMSS>.jsonc` (UTC), with `-<n>` when one of that second exists. */
function backupName(dir: string, at: Date): string {
    const stamp = at.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    for (let n = 1; ; n++) {
        const name = n === 1 ? `config-${stamp}.jsonc` : `config-${stamp}-${n}.jsonc`;
        if (!fs.existsSync(path.join(dir, name))) return name;
    }
}

/**
 * Admin → Configuration (docs/config-editor.md): reads the server's own config file, checks a text by the server's rules,
 * and saves it over the file after copying the old one to the config backup folder (`backup.configDir`, by default `backups/config/` in the data folder). Saving changes nothing in the
 * running server except the AI engines, which are read again at once: the other settings apply at the next start (Restart server, docs/restart.md).
 */
export class ConfigModel {
    private readonly file: string | null;
    private readonly dir: string;
    private readonly logger: Logger;
    private readonly onSaved?: () => void | Promise<void>;
    private readonly now: () => Date;

    constructor(ctx: ConfigContext) {
        this.file = ctx.file;
        this.dir = ctx.dir;
        this.logger = ctx.logger;
        this.onSaved = ctx.onSaved;
        this.now = ctx.now ?? (() => new Date());
    }

    public start(): void {
        this.logger.debug('Config model started.');
    }

    public stop(): void {}

    /** The folder the copies go to: `backup.configDir`. */
    public get backupDir(): string {
        return this.dir;
    }

    /** The config file's text and version, every setting, and the example. */
    public get(): ConfigView {
        const file = this.requireFile();
        const text = this.read(file);
        return { file, text, version: versionOf(text), settings: describeSettings(), example: writeConfigExample() };
    }

    /** Checks a text by the server's rules. A `${NAME}` reference isn't resolved. */
    public validate(text: string): ConfigIssue[] {
        return checkConfigText(text);
    }

    /**
     * Saves the text over the config file. Refused when it has errors (`422 api.config.invalid`) or when the file changed
     * since `version` was read (`409 api.config.changed`). The file as it was is copied to the backup folder first; the
     * new one is written beside it and renamed over it, so the file is never half written. Its mode is kept.
     */
    public save(input: ConfigSave): ConfigSaved {
        const file = this.requireFile();
        const issues = checkConfigText(input.text);
        const errors = issues.filter((issue) => issue.level === 'error').length;
        if (errors > 0) throw new AppError(StatusCode.UnprocessableEntity, 'api.config.invalid', { params: { count: errors } });

        const current = this.read(file);
        if (versionOf(current) !== input.version) throw new AppError(StatusCode.Conflict, 'api.config.changed');
        const warnings = issues.filter((issue) => issue.level === 'warning');
        if (current === input.text) return { version: input.version, backup: null, issues: warnings };

        const dir = this.dir;
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const backup = backupName(dir, this.now());
        const mode = fs.statSync(file).mode & 0o777;
        fs.writeFileSync(path.join(dir, backup), current, { mode: 0o600, flag: 'wx' });

        const temp = `${file}.${process.pid}.tmp`;
        try {
            fs.writeFileSync(temp, input.text, { mode });
            fs.chmodSync(temp, mode);
            fs.renameSync(temp, file);
        } catch (error) {
            fs.rmSync(temp, { force: true });
            throw error;
        }
        const deleted = this.prune(dir);
        this.logger.info({ file, backup, deleted, warnings: warnings.length }, 'Saved the config file. It applies at the next start (the AI engines at once).');
        // The AI engines don't wait for a restart. A failure here is theirs to report: the file is saved.
        void Promise.resolve()
            .then(() => this.onSaved?.())
            .catch((error: unknown) => this.logger.warn({ err: error }, 'The saved config could not be applied to the engines.'));
        return { version: versionOf(input.text), backup, issues: warnings };
    }

    /** Deletes the oldest copies beyond CONFIG_BACKUPS_KEPT. Returns their names. */
    private prune(dir: string): string[] {
        const copies = fs
            .readdirSync(dir)
            .filter((name) => /^config-\d{8}-\d{6}(-\d+)?\.jsonc$/.test(name))
            .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
        const old = copies.slice(CONFIG_BACKUPS_KEPT);
        for (const name of old) fs.rmSync(path.join(dir, name), { force: true });
        return old;
    }

    private requireFile(): string {
        if (!this.file) throw new AppError(StatusCode.NotFound, 'api.config.noFile');
        return this.file;
    }

    private read(file: string): string {
        try {
            return fs.readFileSync(file, 'utf8');
        } catch {
            throw new AppError(StatusCode.NotFound, 'api.config.noFile');
        }
    }
}
