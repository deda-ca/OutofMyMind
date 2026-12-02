import type { JsonDB } from '../db/index.ts';
import { AppError, StatusCode, generateId, type Logger } from '../utility/index.ts';
import {
    TRANSCRIPT_TEXT_MAX,
    type Id,
    type LineSpeaker,
    type LineSpeakerUpdate,
    type RecordState,
    type ShownSpeaker,
    type SpeakerTag,
    type Transcript,
    type TranscriptItem,
    type TranscriptLine,
    type TranscriptLineRow,
    type TranscriptList,
    type TranscriptListQuery,
    type TranscriptRow,
    type TranscriptSummary,
    type TranscriptUpdate,
    type TranscriptView
} from '../types/index.ts';

/** Who a person is now (the person model): the owner, when merged into them; or the person, by name. */
export interface TranscriptPeople {
    whois(id: Id): { who: 'owner' } | { who: 'person'; _id: Id; name: string; ignored: boolean } | null;
}

/** What the transcript model receives. */
export interface TranscriptContext {
    logger: Logger;
    db: JsonDB;
    people: TranscriptPeople;
    /** Told when a line or a mark is added (`item`), or something else changed (null: reload). */
    onChange?: (transcript: Id | null, item: TranscriptItem | null) => void;
    /** The clock; tests give their own. */
    now?: () => Date;
}

/** A phrase heard, as hands-free gives it. */
export interface HeardEntry {
    at: Date;
    text: string;
    /** Who said it; null when it couldn't be told (counts as the owner's, a guess). */
    tag: SpeakerTag | null;
    recording: Id | null;
    use: 'request' | 'command' | 'context';
}

/** A sentence Jarvis said twice within this long (two screens saying it) is written once. */
const SAID_TWICE_MS = 5000;
/** The most lines a search returns, and the lines around each. */
const SEARCH_MAX = 30;
const AROUND = 1;

/** The local day of a time: `2026-12-01`. */
export function localDay(at: Date): string {
    const pad = (value: number) => String(value).padStart(2, '0');
    return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/** The next local midnight after a time. */
function nextMidnight(at: Date): Date {
    return new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1);
}

/** How a phrase's voice tag is kept on its line. Jarvis's own voice heard back isn't a line (null). */
export function lineSpeaker(tag: SpeakerTag | null): LineSpeaker | null {
    if (!tag || tag.who === 'unknown') return { who: 'owner', person: null, score: tag?.owner ?? null, sure: false };
    if (tag.who === 'jarvis') return null;
    if (tag.who === 'owner') return { who: 'owner', person: null, score: tag.owner, sure: !tag.short };
    if (tag.who === 'person' && tag.person) return { who: 'person', person: tag.person._id, score: tag.match, sure: !tag.short };
    return { who: 'other', person: null, score: tag.match, sure: false };
}

/** The words of a search, as matched: lower case, one space. */
const words = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Transcripts (docs/scribe.md): Jarvis as a scribe. Every phrase hands-free hears, and every sentence Jarvis says in a
 * reply, is a line of today's transcript, with who said it, unless it is off the record (until said otherwise, or the next
 * day). The list is in db.json; each transcript's lines are a file of rows, appended and never rewritten, so a change (a
 * line given to someone else) is a row too, and can be undone by another. Names are looked up when read: a person named
 * or merged later shows as who they are now, in every transcript.
 */
export class TranscriptModel {
    private readonly logger: Logger;
    private readonly db: JsonDB;
    private readonly people: TranscriptPeople;
    private readonly onChange: (transcript: Id | null, item: TranscriptItem | null) => void;
    private readonly now: () => Date;
    /** The lines being added, one after another, so their numbers follow. */
    private adding: Promise<unknown> = Promise.resolve();
    /** The last sentence Jarvis said, to write it once. */
    private lastSaid: { text: string; at: number } | null = null;

    constructor(ctx: TranscriptContext) {
        this.logger = ctx.logger;
        this.db = ctx.db;
        this.people = ctx.people;
        this.onChange = ctx.onChange ?? (() => undefined);
        this.now = ctx.now ?? (() => new Date());
    }

    /** Called when the server starts: the latest transcripts' counts checked against their files (a crash between the two). */
    public async start(): Promise<void> {
        const since = this.now().getTime() - 2 * 24 * 3600_000;
        for (const transcript of await this.db.assistant.transcript.findAll()) {
            if (transcript.endedAt.getTime() < since) continue;
            const { rows, bad } = await this.db.assistant.transcript.rows(transcript._id);
            if (bad) this.logger.warn({ transcript: transcript._id, bad }, 'Some lines of a transcript could not be read: they are left as they are.');
            const lines = rows.reduce((max, row) => (row.type === 'line' ? Math.max(max, row.line) : max), 0);
            if (lines !== transcript.lines) await this.db.assistant.transcript.replaceOne({ ...transcript, lines }, { soon: true });
        }
        this.logger.debug('Transcript model started.');
    }

    /** On the record (writing) now, or off until when. */
    public async record(): Promise<RecordState> {
        const { offUntil } = await this.db.assistant.scribe.get();
        const off = offUntil !== null && offUntil.getTime() > this.now().getTime();
        return { on: !off, offUntil: off ? offUntil : null };
    }

    /** On the record now: Jarvis writes, and hands-free keeps and learns from what it hears. */
    public async isOn(): Promise<boolean> {
        return (await this.record()).on;
    }

    /** Off the record (until the next day), or back on. A mark is written where it happened, in today's transcript. */
    public async setRecord(on: boolean): Promise<RecordState> {
        const was = await this.record();
        if (was.on === on) return was;
        const now = this.now();
        await this.db.assistant.scribe.set({ offUntil: on ? null : nextMidnight(now) });
        this.logger.info({ on }, on ? 'Back on the record.' : 'Off the record.');
        const today = await this.today(now, false);
        if (today) {
            const row: TranscriptRow = { type: 'mark', at: now, mark: on ? 'on' : 'off' };
            await this.db.assistant.transcript.append(today._id, row);
            this.onChange(today._id, row);
        }
        this.onChange(null, null);
        return this.record();
    }

    /** A phrase heard: a line of today's transcript, unless it is off the record. Jarvis's own voice heard back isn't one. */
    public async heard(entry: HeardEntry): Promise<void> {
        const speaker = lineSpeaker(entry.tag);
        if (!speaker || !entry.text.trim()) return;
        await this.add({ at: entry.at, speaker, text: entry.text, recording: entry.recording, use: entry.use });
    }

    /** A sentence Jarvis says in a reply: a line of its own. */
    public async said(text: string): Promise<void> {
        const at = this.now();
        const trimmed = text.trim();
        if (!trimmed) return;
        if (this.lastSaid?.text === trimmed && at.getTime() - this.lastSaid.at < SAID_TWICE_MS) return;
        this.lastSaid = { text: trimmed, at: at.getTime() };
        await this.add({ at, speaker: { who: 'jarvis', person: null, score: null, sure: true }, text: trimmed, recording: null, use: 'reply' });
    }

    /** The list, newest first (deleted ones too), and whether Jarvis is writing: by days, and words in them. */
    public async list(query: TranscriptListQuery = {}): Promise<TranscriptList> {
        let transcripts = (await this.db.assistant.transcript.findAll()).filter((item) => (!query.from || item.date >= query.from) && (!query.to || item.date <= query.to));
        if (query.q) {
            const wanted = words(query.q);
            const found: Transcript[] = [];
            for (const transcript of transcripts) if ((await this.lines(transcript._id)).some((line) => words(line.text).includes(wanted))) found.push(transcript);
            transcripts = found;
        }
        return {
            transcripts: transcripts.sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime()).map((item) => this.summary(item)),
            record: await this.record()
        };
    }

    /** One transcript, as the sheet shows it. `404 notFound`. */
    public async get(id: Id): Promise<TranscriptView> {
        const transcript = await this.require(id);
        return { transcript: this.summary(transcript), items: await this.items(id) };
    }

    /** Renames a transcript, or deletes or restores it. `404 notFound`. */
    public async update(id: Id, input: TranscriptUpdate, by: 'user' | 'jarvis'): Promise<TranscriptSummary> {
        const transcript = await this.require(id);
        const now = this.now();
        if (input.title !== undefined && input.title !== transcript.title) {
            transcript.title = input.title;
            transcript.history.push({ at: now, action: 'renamed', title: input.title, by });
        }
        if (input.deleted !== undefined && input.deleted !== (transcript.deletedAt !== null)) {
            transcript.deletedAt = input.deleted ? now : null;
            transcript.history.push({ at: now, action: input.deleted ? 'deleted' : 'restored', by });
        }
        await this.db.assistant.transcript.replaceOne(transcript);
        this.onChange(id, null);
        return this.summary(transcript);
    }

    /**
     * Gives a line to someone (the owner, a person, or nobody: "not sure"): a row that knows what it was, so giving it back
     * undoes it. `404 notFound`, `lineNotFound`; `api.person.notFound`.
     */
    public async setSpeaker(id: Id, line: number, to: LineSpeakerUpdate, by: 'user' | 'jarvis'): Promise<TranscriptLine> {
        const transcript = await this.require(id);
        const current = (await this.lines(id)).find((item) => item.line === line);
        if (!current) throw new AppError(StatusCode.NotFound, 'api.transcript.lineNotFound');
        if (to.who === 'person' && (to.person === null || !this.people.whois(to.person))) throw new AppError(StatusCode.NotFound, 'api.person.notFound');
        const speaker: LineSpeaker = { who: to.who, person: to.who === 'person' ? to.person : null, score: null, sure: to.who !== 'other' };
        const from = current.kept;
        await this.db.assistant.transcript.append(id, { type: 'speaker', at: this.now(), line, from, to: speaker, by });
        if (speaker.person !== null && !transcript.people.includes(speaker.person)) await this.db.assistant.transcript.replaceOne({ ...transcript, people: [...transcript.people, speaker.person] });
        this.onChange(id, null);
        const changed = (await this.lines(id)).find((item) => item.line === line)!;
        return this.shown(changed);
    }

    /**
     * Lines with all the words (`transcript__search`), newest first, with the lines around each: in days `from` to `to`,
     * said by a person (by id, as they are now) if given.
     */
    public async search(query: string, options: { from?: string; to?: string; person?: Id | 'owner' } = {}): Promise<{ transcript: TranscriptSummary; lines: TranscriptLine[] }[]> {
        const wanted = words(query).split(' ').filter(Boolean);
        const results: { transcript: TranscriptSummary; lines: TranscriptLine[] }[] = [];
        let count = 0;
        const transcripts = (await this.db.assistant.transcript.findAll())
            .filter((item) => !item.deletedAt && (!options.from || item.date >= options.from) && (!options.to || item.date <= options.to))
            .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
        for (const transcript of transcripts) {
            if (count >= SEARCH_MAX) break;
            const lines = (await this.lines(transcript._id)).map((line) => this.shown(line));
            const hits = new Set<number>();
            for (let index = lines.length - 1; index >= 0 && count < SEARCH_MAX; index--) {
                const line = lines[index]!;
                const text = words(line.text);
                if (!wanted.every((word) => text.includes(word))) continue;
                if (options.person !== undefined && (options.person === 'owner' ? line.speaker.who !== 'owner' : line.speaker.person !== options.person)) continue;
                for (let at = Math.max(0, index - AROUND); at <= Math.min(lines.length - 1, index + AROUND); at++) hits.add(at);
                count++;
            }
            if (hits.size) results.push({ transcript: this.summary(transcript), lines: [...hits].sort((a, b) => a - b).map((at) => lines[at]!) });
        }
        return results;
    }

    /** A transcript's lines (`transcript__read`), between two times if given. `404 notFound`. */
    public async read(id: Id, from?: Date, to?: Date): Promise<{ transcript: TranscriptSummary; lines: TranscriptLine[] }> {
        const transcript = await this.require(id);
        const lines = (await this.lines(id)).map((line) => this.shown(line)).filter((line) => (!from || line.at >= from) && (!to || line.at <= to));
        return { transcript: this.summary(transcript), lines };
    }

    /** A transcript by day (`2026-12-01`, today's when not given), the day's not deleted. Null when there is none. */
    public async byDay(day?: string): Promise<TranscriptSummary | null> {
        const wanted = day ?? localDay(this.now());
        const found = (await this.db.assistant.transcript.findAll()).find((item) => item.kind === 'day' && item.date === wanted && !item.deletedAt);
        return found ? this.summary(found) : null;
    }

    // Internals.

    /** Adds a line to today's transcript (made with its first line), one after another so their numbers follow. */
    private add(line: Omit<TranscriptLineRow, 'type' | 'line'>): Promise<void> {
        const run = this.adding.then(async () => {
            if (!(await this.record()).on) return;
            const transcript = (await this.today(line.at, true))!;
            const row: TranscriptLineRow = { type: 'line', line: transcript.lines + 1, ...line, text: line.text.slice(0, TRANSCRIPT_TEXT_MAX) };
            await this.db.assistant.transcript.append(transcript._id, row);
            const people = line.speaker.person !== null && !transcript.people.includes(line.speaker.person) ? [...transcript.people, line.speaker.person] : transcript.people;
            // The list is written a few seconds later: one write for several lines.
            await this.db.assistant.transcript.replaceOne({ ...transcript, lines: row.line, endedAt: line.at, people }, { soon: true });
            this.onChange(transcript._id, { ...this.shown({ ...row, kept: row.speaker, changed: false }), type: 'line' });
        });
        this.adding = run.catch((error: unknown) => this.logger.warn({ err: error }, 'A line could not be written.'));
        return run;
    }

    /** The day's transcript (not deleted), made when there is none and `create`. */
    private async today(at: Date, create: boolean): Promise<Transcript | null> {
        const date = localDay(at);
        const found = (await this.db.assistant.transcript.findAll()).find((item) => item.kind === 'day' && item.date === date && !item.deletedAt);
        if (found || !create) return found ?? null;
        const transcript: Transcript = {
            _id: generateId(),
            kind: 'day',
            date,
            title: null,
            startedAt: at,
            endedAt: at,
            lines: 0,
            people: [],
            deletedAt: null,
            history: [{ at, action: 'created', title: null, by: 'jarvis' }]
        };
        await this.db.assistant.transcript.insertOne(transcript);
        this.logger.info({ transcript: transcript._id, date }, 'A day’s transcript was started.');
        this.onChange(null, null);
        return transcript;
    }

    /** A transcript's lines, with each one's speaker as changed last (`kept`), in order. */
    private async lines(id: Id): Promise<(TranscriptLineRow & { kept: LineSpeaker; changed: boolean })[]> {
        const { rows } = await this.db.assistant.transcript.rows(id);
        const lines = new Map<number, TranscriptLineRow & { kept: LineSpeaker; changed: boolean }>();
        for (const row of rows) {
            if (row.type === 'line') lines.set(row.line, { ...row, kept: row.speaker, changed: false });
            else if (row.type === 'speaker') {
                const line = lines.get(row.line);
                if (line) {
                    line.kept = row.to;
                    line.changed = true;
                }
            }
        }
        return [...lines.values()];
    }

    /** The sheet: the lines and the marks, in order. */
    private async items(id: Id): Promise<TranscriptItem[]> {
        const lines = new Map((await this.lines(id)).map((line) => [line.line, line]));
        const items: TranscriptItem[] = [];
        for (const row of (await this.db.assistant.transcript.rows(id)).rows) {
            if (row.type === 'mark') items.push(row);
            else if (row.type === 'line') items.push({ ...this.shown(lines.get(row.line)!), type: 'line' });
        }
        return items;
    }

    /** A line as shown: its speaker as they are now. */
    private shown(line: TranscriptLineRow & { kept: LineSpeaker; changed: boolean }): TranscriptLine {
        return { line: line.line, at: line.at, speaker: this.speaker(line.kept), text: line.text, recording: line.recording, use: line.use, changed: line.changed };
    }

    /** A kept speaker as they are now: a person by name (whom they were merged into), the owner if merged into them. */
    private speaker(kept: LineSpeaker): ShownSpeaker {
        const base = { score: kept.score, sure: kept.sure };
        if (kept.who !== 'person' || kept.person === null) return { ...base, who: kept.who === 'person' ? 'other' : kept.who, person: null, name: null, ignored: false };
        const now = this.people.whois(kept.person);
        if (!now) return { ...base, who: 'other', person: null, name: null, ignored: false };
        if (now.who === 'owner') return { ...base, who: 'owner', person: null, name: null, ignored: false };
        return { ...base, who: 'person', person: now._id, name: now.name, ignored: now.ignored };
    }

    /** A transcript with the names of the people in it, as they are now (ignored ones left out). */
    private summary(transcript: Transcript): TranscriptSummary {
        const names = new Set<string>();
        for (const id of transcript.people) {
            const now = this.people.whois(id);
            if (now?.who === 'person' && !now.ignored) names.add(now.name);
        }
        return { ...transcript, names: [...names] };
    }

    private async require(id: Id): Promise<Transcript> {
        const transcript = await this.db.assistant.transcript.findOne(id);
        if (!transcript) throw new AppError(StatusCode.NotFound, 'api.transcript.notFound');
        return transcript;
    }
}
