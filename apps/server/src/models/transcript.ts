import type { Database } from '../db/index.ts';
import { AppError, StatusCode, generateId, type Logger } from '../utility/index.ts';
import {
    TRANSCRIPT_TEXT_MAX,
    type Id,
    type MeetingMark,
    type AssignLines,
    type LineSpeaker,
    type MatchGroup,
    type PersonMatches,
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

/** Who a person is now (the person model): the owner, when merged into them; or the person, by name. And voices, to find matches. */
export interface TranscriptPeople {
    whois(id: Id): { who: 'owner' } | { who: 'person'; _id: Id; name: string; ignored: boolean; named?: boolean } | null;
    /** A kept phrase's voiceprint; null when there is none. */
    printOf?(recording: Id): Promise<Float32Array | null>;
    /** How close a voiceprint is to a person's voice; null when they have no clips. */
    matchScore?(id: Id, print: Float32Array): number | null;
    speakerThreshold?(): number;
}

/** What the transcript model receives. */
export interface TranscriptContext {
    logger: Logger;
    db: Database;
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
/** A meeting with nothing said for this long has ended (it was forgotten). */
export const MEETING_IDLE_MS = 30 * 60_000;
/** How often an idle meeting is looked for. */
const MEETING_CHECK_MS = 60_000;
/** Find matches looks at most at this many lines in one go (the newest). */
const MATCH_LINES_MAX = 3000;
/** Another speaker is likely the same person when this share of their lines (at least `SAME_VOICE_MIN`) match. */
const SAME_VOICE_SHARE = 0.6;
const SAME_VOICE_MIN = 3;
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

/** A meeting, as a day's transcript and the record show it. */
function mark(meeting: Transcript): MeetingMark {
    return { _id: meeting._id, title: meeting.title, startedAt: meeting.startedAt, endedAt: meeting.endedAt, open: meeting.open };
}

/** The words of a search, as matched: lower case, one space. */
const words = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Transcripts (docs/scribe.md): Jarvis as a scribe. Every phrase hands-free hears, and every sentence Jarvis says in a
 * reply, is a line of today's transcript, with who said it, unless it is off the record (until said otherwise, or the next
 * day). The list is in `index.json`; each transcript's lines are a file of rows, appended and never rewritten, so a change (a
 * line given to someone else) is a row too, and can be undone by another. Names are looked up when read: a person named
 * or merged later shows as who they are now, in every transcript.
 */
export class TranscriptModel {
    private readonly logger: Logger;
    private readonly db: Database;
    private readonly people: TranscriptPeople;
    private readonly onChange: (transcript: Id | null, item: TranscriptItem | null) => void;
    private readonly now: () => Date;
    /** The lines being added, one after another, so their numbers follow. */
    private adding: Promise<unknown> = Promise.resolve();
    /** The last sentence Jarvis said, to write it once. */
    private lastSaid: { text: string; at: number } | null = null;
    /** Looks for a meeting left idle, while the server runs. */
    private idleTimer: ReturnType<typeof setInterval> | null = null;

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
        await this.endIdleMeeting();
        this.idleTimer = setInterval(() => void this.endIdleMeeting().catch((error: unknown) => this.logger.warn({ err: error }, 'An idle meeting could not be ended.')), MEETING_CHECK_MS);
        this.idleTimer.unref();
        this.logger.debug('Transcript model started.');
    }

    /** Stops looking for idle meetings. */
    public stop(): void {
        if (this.idleTimer) clearInterval(this.idleTimer);
        this.idleTimer = null;
    }

    /**
     * Starts a meeting (docs/scribe.md, Using it): a transcript of its own, with a title, where what is heard goes until it
     * ends; today's transcript marks where it started. `409 meetingOpen` while one is going on.
     */
    public async startMeeting(title: string, by: 'user' | 'jarvis'): Promise<TranscriptSummary> {
        if (await this.meeting()) throw new AppError(StatusCode.Conflict, 'api.transcript.meetingOpen');
        const at = this.now();
        const meeting: Transcript = {
            _id: generateId(),
            kind: 'meeting',
            date: localDay(at),
            title: title.trim(),
            startedAt: at,
            endedAt: at,
            lines: 0,
            people: [],
            open: true,
            minutes: null,
            deletedAt: null,
            history: [{ at, action: 'created', title: title.trim(), by }]
        };
        await this.db.assistant.transcript.insertOne(meeting);
        const day = (await this.today(at, true))!;
        const row: TranscriptRow = { type: 'meeting', at, meeting: meeting._id };
        await this.db.assistant.transcript.append(day._id, row);
        this.logger.info({ transcript: meeting._id, title, by }, 'A meeting started.');
        this.onChange(day._id, { type: 'meeting', at, meeting: mark(meeting) });
        this.onChange(null, null);
        return this.summary(meeting);
    }

    /**
     * Ends the meeting going on: what is heard goes to the day's transcript again. `ended` is when (now, or its last line
     * for one left idle). `409 noMeeting` when there is none.
     */
    public async endMeeting(by: 'user' | 'jarvis', ended?: Date): Promise<TranscriptSummary> {
        const meeting = await this.meeting();
        if (!meeting) throw new AppError(StatusCode.Conflict, 'api.transcript.noMeeting');
        const at = ended ?? this.now();
        meeting.open = false;
        meeting.endedAt = at;
        meeting.history.push({ at: this.now(), action: 'ended', by });
        await this.db.assistant.transcript.replaceOne(meeting);
        this.logger.info({ transcript: meeting._id, by }, 'A meeting ended.');
        this.onChange(meeting._id, null);
        this.onChange(null, null);
        return this.summary(meeting);
    }

    /** The latest meeting, going on or not (not deleted); null when there was none. */
    public async lastMeeting(): Promise<TranscriptSummary | null> {
        const meetings = (await this.db.assistant.transcript.findAll()).filter((item) => item.kind === 'meeting' && !item.deletedAt);
        const last = meetings.sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())[0];
        return last ? this.summary(last) : null;
    }

    /** The meeting going on, if one is. */
    public async meeting(): Promise<Transcript | null> {
        return (await this.db.assistant.transcript.findAll()).find((item) => item.kind === 'meeting' && item.open && !item.deletedAt) ?? null;
    }

    /** Ends a meeting with nothing said for `MEETING_IDLE_MS` (forgotten), as of its last line. */
    public async endIdleMeeting(): Promise<boolean> {
        const meeting = await this.meeting();
        if (!meeting || this.now().getTime() - meeting.endedAt.getTime() < MEETING_IDLE_MS) return false;
        await this.endMeeting('jarvis', meeting.endedAt);
        return true;
    }

    /**
     * Saves the minutes of a transcript (`transcript__minutes`): the model's write-up. The minutes it replaces stay in its
     * history. `404 notFound`.
     */
    public async setMinutes(id: Id, text: string, by: 'user' | 'jarvis'): Promise<TranscriptSummary> {
        const transcript = await this.require(id);
        const at = this.now();
        transcript.history.push({ at, action: 'minutes', minutes: transcript.minutes?.text ?? null, by });
        transcript.minutes = { text, at, by };
        await this.db.assistant.transcript.replaceOne(transcript);
        this.onChange(id, null);
        this.onChange(null, null);
        return this.summary(transcript);
    }

    /**
     * Find matches (docs/scribe.md): the lines of the last `days` with a recording, not the person's already (nor the
     * owner's or Jarvis's), whose voice is close to the person's, grouped by whom they are now, best first. A group
     * whose lines mostly match is likely the same person. `404 api.person.notFound`.
     */
    public async matches(id: Id, days: number): Promise<PersonMatches> {
        const who = this.people.whois(id);
        if (!who || who.who !== 'person' || !this.people.printOf || !this.people.matchScore) throw new AppError(StatusCode.NotFound, 'api.person.notFound');
        const target = who._id;
        const threshold = this.people.speakerThreshold?.() ?? 0.43;
        const since = localDay(new Date(this.now().getTime() - days * 24 * 3600_000));
        const transcripts = (await this.db.assistant.transcript.findAll()).filter((item) => !item.deletedAt && item.date >= since).sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
        const groups = new Map<string, MatchGroup>();
        let looked = 0;
        let more = false;
        for (const transcript of transcripts) {
            const lines = (await this.lines(transcript._id)).reverse();
            for (const line of lines) {
                if (line.recording === null) continue;
                const speaker = this.speaker(line.kept);
                if (speaker.who === 'owner' || speaker.who === 'jarvis' || (speaker.who === 'person' && speaker.person === target)) continue;
                if (looked >= MATCH_LINES_MAX) {
                    more = true;
                    break;
                }
                looked++;
                const key = speaker.who === 'person' ? `person:${speaker.person}` : 'other';
                let group = groups.get(key);
                if (!group) {
                    const person = speaker.who === 'person' ? speaker.person : null;
                    group = {
                        from: { who: speaker.who === 'person' ? 'person' : 'other', person, name: speaker.name, named: person !== null && this.isNamed(person) },
                        lines: [],
                        total: 0,
                        sameVoice: false
                    };
                    groups.set(key, group);
                }
                group.total++;
                const print = await this.people.printOf(line.recording);
                const score = print ? this.people.matchScore(target, print) : null;
                if (score === null || score < threshold) continue;
                group.lines.push({
                    transcript: transcript._id,
                    date: transcript.date,
                    title: transcript.title,
                    line: line.line,
                    at: line.at,
                    text: line.text,
                    recording: line.recording,
                    score: Math.round(score * 100) / 100
                });
            }
            if (more) break;
        }
        const found = [...groups.values()].filter((group) => group.lines.length);
        for (const group of found) {
            group.lines.sort((a, b) => b.score - a.score);
            group.sameVoice = group.from.who === 'person' && group.lines.length >= SAME_VOICE_MIN && group.lines.length / group.total >= SAME_VOICE_SHARE;
        }
        // The voice put to nobody first, then the likeliest people.
        found.sort((a, b) => Number(a.from.who === 'person') - Number(b.from.who === 'person') || b.lines.length / b.total - a.lines.length / a.total);
        return { person: target, name: who.name, threshold, days, groups: found, looked, more };
    }

    /** A person is named (not "Speaker N"). */
    private isNamed(id: Id): boolean {
        const now = this.people.whois(id);
        return now?.who === 'person' && now.named !== false;
    }

    /** Gives lines to a person (Find matches): a speaker change each, undone as any is. Returns how many changed. */
    public async assign(id: Id, input: AssignLines, by: 'user' | 'jarvis'): Promise<number> {
        const who = this.people.whois(id);
        if (!who || who.who !== 'person') throw new AppError(StatusCode.NotFound, 'api.person.notFound');
        let changed = 0;
        for (const item of input.lines) {
            const line = (await this.lines(item.transcript)).find((candidate) => candidate.line === item.line);
            if (
                !line ||
                (line.kept.who === 'person' &&
                    line.kept.person !== null &&
                    this.people.whois(line.kept.person)?.who === 'person' &&
                    (this.people.whois(line.kept.person) as { _id: Id })._id === who._id)
            )
                continue;
            await this.setSpeaker(item.transcript, item.line, { who: 'person', person: who._id }, by);
            changed++;
        }
        this.logger.info({ person: who._id, lines: changed, by }, 'Lines were given to a person.');
        return changed;
    }

    /** The transcript a line said now goes to: the meeting going on, or the day's (made when there is none and `create`). */
    private async target(at: Date, create: boolean): Promise<Transcript | null> {
        return (await this.meeting()) ?? (await this.today(at, create));
    }

    /** On the record (writing) now, or off until when; and the meeting going on. */
    public async record(): Promise<RecordState> {
        const { offUntil } = await this.db.assistant.scribe.get();
        const off = offUntil !== null && offUntil.getTime() > this.now().getTime();
        const meeting = await this.meeting();
        return { on: !off, offUntil: off ? offUntil : null, meeting: meeting ? mark(meeting) : null };
    }

    /** For hands-free: on the record now (it keeps and learns from what it hears), and in a meeting (Jarvis doesn't answer). */
    public async state(): Promise<{ on: boolean; meeting: boolean }> {
        const record = await this.record();
        return { on: record.on, meeting: record.meeting !== null };
    }

    /** Off the record (until the next day), or back on. A mark is written where it happened: in the meeting, or today's transcript. */
    public async setRecord(on: boolean): Promise<RecordState> {
        const was = await this.record();
        if (was.on === on) return was;
        const now = this.now();
        await this.db.assistant.scribe.set({ offUntil: on ? null : nextMidnight(now) });
        this.logger.info({ on }, on ? 'Back on the record.' : 'Off the record.');
        const today = await this.target(now, false);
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

    /**
     * Adds a line to the meeting going on, or today's transcript (made with its first line), one after another so their
     * numbers follow.
     */
    private add(line: Omit<TranscriptLineRow, 'type' | 'line'>): Promise<void> {
        const run = this.adding.then(async () => {
            if (!(await this.record()).on) return;
            const transcript = (await this.target(line.at, true))!;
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
            open: false,
            minutes: null,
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

    /** The sheet: the lines, the marks and the meetings, in order. */
    private async items(id: Id): Promise<TranscriptItem[]> {
        const lines = new Map((await this.lines(id)).map((line) => [line.line, line]));
        const items: TranscriptItem[] = [];
        for (const row of (await this.db.assistant.transcript.rows(id)).rows) {
            if (row.type === 'mark') items.push(row);
            else if (row.type === 'meeting') {
                const meeting = await this.db.assistant.transcript.findOne(row.meeting);
                if (meeting && !meeting.deletedAt) items.push({ type: 'meeting', at: row.at, meeting: mark(meeting) });
            } else if (row.type === 'line') items.push({ ...this.shown(lines.get(row.line)!), type: 'line' });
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
