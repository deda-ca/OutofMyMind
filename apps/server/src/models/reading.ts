import { AppError, StatusCode, generateId, type Logger } from '../utility/index.ts';
import type { Database } from '../db/index.ts';
import type { Id, Reading, ReadingCreate, ReadingSummary, ReadingUpdate } from '../types/index.ts';

/** What the reading model receives. */
export interface ReadingContext {
    logger: Logger;
    db: Database;
}

/** The most texts kept: past it, the oldest are deleted when a new one is made (never a pinned one). */
export const MAX_READINGS = 500;

/**
 * Applications → Read aloud (docs/reading.md): the texts kept to read aloud, each with where reading stopped. The reading
 * itself happens in the client, sentence by sentence, through `POST /ai/voice/speak`.
 */
export class ReadingModel {
    private readonly logger: Logger;
    private readonly db: Database;

    constructor(ctx: ReadingContext) {
        this.logger = ctx.logger;
        this.db = ctx.db;
    }

    public start(): void {
        this.logger.debug('Reading model started.');
    }

    public stop(): void {}

    /** The summaries: pinned first, then the most recently changed. */
    public async list(): Promise<ReadingSummary[]> {
        const summaries = await this.db.app.reading.findAllSummaries();
        return summaries.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.getTime() - a.updatedAt.getTime() || b._id - a._id);
    }

    public async get(id: Id): Promise<Reading> {
        const reading = await this.db.app.reading.findOne(id);
        if (!reading) throw new AppError(StatusCode.NotFound, 'api.reading.notFound');
        return reading;
    }

    /** A new text (empty unless given), read from its start. Past `MAX_READINGS`, the oldest not pinned go. */
    public async create(input: ReadingCreate): Promise<Id> {
        const now = new Date();
        const _id = generateId();
        await this.db.app.reading.insertOne({ _id, title: input.title ?? '', text: input.text ?? '', sentence: 0, createdAt: now, updatedAt: now });
        const stale = (await this.list()).slice(MAX_READINGS).filter((summary) => !summary.pinned);
        for (const summary of stale) await this.db.app.reading.deleteOne(summary._id);
        if (stale.length) this.logger.info({ count: stale.length }, 'The oldest texts to read aloud were deleted, to keep the newest.');
        return _id;
    }

    /**
     * Changes its title, its text, where reading is, or pins it. A new text is read from its start (unless a sentence
     * comes with it); moving through it or pinning it doesn't move it up the list (pinned ones are first anyway).
     */
    public async update(id: Id, input: ReadingUpdate): Promise<void> {
        const edited = input.title !== undefined || input.text !== undefined;
        const changed = await this.db.app.reading.update(id, {
            ...input,
            ...(input.text !== undefined && input.sentence === undefined ? { sentence: 0 } : {}),
            ...(edited ? { updatedAt: new Date() } : {})
        });
        if (!changed) throw new AppError(StatusCode.NotFound, 'api.reading.notFound');
    }

    public async delete(id: Id): Promise<void> {
        if (!(await this.db.app.reading.deleteOne(id))) throw new AppError(StatusCode.NotFound, 'api.reading.notFound');
        this.logger.info({ readingId: id }, 'Text to read aloud deleted.');
    }
}
