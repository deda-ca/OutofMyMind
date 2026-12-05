import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Server } from './server.ts';

/** Returns true when run() was invoked from a .ts file that is the process entry point. */
export function isMainApp(importMetaUrl: string): boolean {
    // The file name is passed in as the second parameter.
    if (!process.argv[1]) return false;

    // Get the current file path from the import meta URL. And the entry file name from process.argv[1].
    const currentFile = fileURLToPath(importMetaUrl);
    const entryFile = path.resolve(process.argv[1]);

    // If the current file path is the same as the entry file, then we're in the main plugin.
    return currentFile === entryFile;
}

/**
 * Stops the server cleanly on SIGTERM (sent by process managers and Passenger) and SIGINT (Ctrl+C): finishes the
 * requests in progress, closes the database, flushes the log, then exits. A second signal, or a shutdown that takes
 * longer than `timeoutMs`, exits at once with code 1. Returns a function that removes the listeners.
 */
export function handleShutdownSignals(server: Server, options: { timeoutMs?: number; exit?: (code: number) => void } = {}): () => void {
    const { timeoutMs = 15_000, exit = (code: number) => process.exit(code) } = options;
    let stopping = false;

    const onSignal = (signal: NodeJS.Signals) => {
        if (stopping) {
            server.log.warn(`${signal} again; exiting now.`);
            return exit(1);
        }
        stopping = true;
        server.log.info(`${signal} received; shutting down.`);
        const timer = setTimeout(() => {
            server.log.error(`Shutdown took longer than ${timeoutMs}ms; exiting.`);
            exit(1);
        }, timeoutMs);
        timer.unref();

        server
            .destroy()
            .then(async () => {
                server.log.info('Server stopped.');
                await server.logger.$shutdown();
                clearTimeout(timer);
                exit(0);
            })
            .catch((error: unknown) => {
                server.log.error({ err: error }, 'Shutdown failed');
                clearTimeout(timer);
                exit(1);
            });
    };

    process.on('SIGTERM', onSignal);
    process.on('SIGINT', onSignal);
    return () => {
        process.off('SIGTERM', onSignal);
        process.off('SIGINT', onSignal);
    };
}

/* If this is the main plugin, run the main function. */
if (isMainApp(import.meta.url)) {
    Server.create()
        .then((server) => handleShutdownSignals(server))
        .catch((error) => {
            console.error(error);
            process.exit(1);
        });
}
