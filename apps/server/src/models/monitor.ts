import type { Logger } from '../utility/index.ts';
import { queryGpus } from '../utility/gpu.ts';
import { SystemSampler } from '../utility/system-stats.ts';
import type { MonitorView } from '../types/index.ts';

/** A reading is reused for this long, so several open pages cost one read, and the CPU's change is over a real interval. */
const MIN_AGE_MS = 900;

/** What the monitor model receives. */
export interface MonitorContext {
    logger: Logger;
    /** A folder on the disk to report: the data folder. */
    diskPath: string;
    /** Reads the graphics cards. Tests replace it. */
    gpus?: typeof queryGpus;
}

/** The machine now: CPU, memory, disk and graphics cards. Read when asked; nothing is kept but the last reading. */
export class MonitorModel {
    private readonly logger: Logger;
    private readonly sampler: SystemSampler;
    private readonly readGpus: typeof queryGpus;
    private last: { at: number; view: Promise<MonitorView> } | null = null;

    constructor(ctx: MonitorContext) {
        this.logger = ctx.logger;
        this.sampler = new SystemSampler(ctx.diskPath);
        this.readGpus = ctx.gpus ?? queryGpus;
    }

    /** Takes the first reading, which only gives the CPU something to compare the next with. */
    public start(): void {
        void this.get();
        this.logger.debug('Monitor model started.');
    }

    public stop(): void {}

    /** The reading: a fresh one, or the last when it is under a second old. */
    public get(): Promise<MonitorView> {
        const now = Date.now();
        if (this.last && now - this.last.at < MIN_AGE_MS) return this.last.view;
        const view = Promise.all([this.sampler.sample(), this.readGpus()]).then(([system, gpus]) => ({ system, gpus }));
        this.last = { at: now, view };
        // A failed reading is not kept: the next request tries again.
        view.catch((error: unknown) => {
            this.logger.warn({ err: error }, 'Reading the machine failed.');
            if (this.last?.view === view) this.last = null;
        });
        return view;
    }
}
