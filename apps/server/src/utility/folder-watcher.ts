import { watch, type FSWatcher } from 'node:fs';
import type { Logger } from './logger.ts';

/** What a folder watcher is given. */
export interface FolderWatcherOptions {
    logger: Logger;
    /** Told the paths (relative, with `/`) that changed, once they have been quiet for `settle` ms (at most `maxWait` after the first). */
    onChange: (paths: string[]) => void | Promise<void>;
    /** A path left out: never told. */
    ignore?: (path: string) => boolean;
    /** How long the folder must be quiet before the paths are told (ms; 1000). */
    settle?: number;
    /** The longest the first path waits, however busy the folder (ms; 5000). */
    maxWait?: number;
}

/**
 * Watches a folder and everything under it (`fs.watch`, recursive), and tells which paths changed, gathered while the
 * folder is busy: a save that writes a temporary file and renames it, or a copy of many files, is told once. It says
 * only that a path may have changed: the listener looks at the disk. A watch that fails (too many folders for the
 * system's limit) is logged, and nothing is told: what changed is still found at the next start.
 *
 * The workspace's history listens (docs/ledger-db.md, When a version is made); Search will listen to the same one.
 */
export class FolderWatcher {
    private readonly dir: string;
    private readonly options: FolderWatcherOptions;
    private watcher: FSWatcher | null = null;
    private readonly paths = new Set<string>();
    private timer: ReturnType<typeof setTimeout> | null = null;
    private first = 0;
    private telling: Promise<void> = Promise.resolve();

    constructor(dir: string, options: FolderWatcherOptions) {
        this.dir = dir;
        this.options = options;
    }

    public start(): void {
        if (this.watcher) return;
        try {
            this.watcher = watch(this.dir, { recursive: true }, (_event, name) => {
                if (name) this.heard(String(name).split('\\').join('/'));
            });
            this.watcher.on('error', (error) => {
                this.options.logger.warn({ err: error, dir: this.dir }, 'The folder watcher stopped: changes are found at the next start.');
                this.stopWatching();
            });
        } catch (error) {
            this.options.logger.warn({ err: error, dir: this.dir }, 'The folder could not be watched: changes are found at the next start.');
        }
    }

    /** Stops watching; what was heard and not yet told is told first. */
    public async stop(): Promise<void> {
        this.stopWatching();
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.tell();
        await this.telling;
    }

    private stopWatching(): void {
        this.watcher?.close();
        this.watcher = null;
    }

    private heard(name: string): void {
        if (this.options.ignore?.(name)) return;
        if (!this.paths.size) this.first = Date.now();
        this.paths.add(name);
        if (this.timer) clearTimeout(this.timer);
        const settle = this.options.settle ?? 1000;
        const wait = Math.max(0, Math.min(settle, this.first + (this.options.maxWait ?? 5000) - Date.now()));
        this.timer = setTimeout(() => {
            this.timer = null;
            this.tell();
        }, wait);
    }

    /** The paths heard, told in order: one telling at a time. */
    private tell(): void {
        if (!this.paths.size) return;
        const paths = [...this.paths];
        this.paths.clear();
        this.telling = this.telling.then(async () => {
            try {
                await this.options.onChange(paths);
            } catch (error) {
                this.options.logger.warn({ err: error }, 'A change in the folder could not be handled.');
            }
        });
    }
}
