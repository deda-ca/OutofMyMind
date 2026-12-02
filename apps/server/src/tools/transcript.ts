import z from 'zod';

import { AppError } from '../utility/index.ts';
import { MINUTES_MAX, PERSON_NAME_MAX, TRANSCRIPT_TITLE_MAX, type Id, type Person, type Transcript, type TranscriptLine, type TranscriptSummary } from '../types/index.ts';
import { BuiltInProvider, ToolFailure, defineTool, type Tool } from './tool.ts';

/** What the Transcript tools need: the transcript model's reads, and the people by name. */
export interface TranscriptBackend {
    search(query: string, options: { from?: string; to?: string; person?: Id | 'owner' }): Promise<{ transcript: TranscriptSummary; lines: TranscriptLine[] }[]>;
    read(id: Id, from?: Date, to?: Date): Promise<{ transcript: TranscriptSummary; lines: TranscriptLine[] }>;
    /** A day's transcript (`2026-12-01`; today's when not given); null when there is none. */
    byDay(day?: string): Promise<TranscriptSummary | null>;
    /** A person by name; `404 api.person.notFound`. */
    named(name: string): Promise<Person>;
    /** `409 api.transcript.meetingOpen` while one is going on. */
    startMeeting(title: string, by: 'jarvis'): Promise<TranscriptSummary>;
    /** `409 api.transcript.noMeeting` when none is. */
    endMeeting(by: 'jarvis'): Promise<TranscriptSummary>;
    /** The meeting going on. */
    meeting(): Promise<Transcript | null>;
    /** The latest meeting (going on or not); null when there was none. */
    lastMeeting(): Promise<TranscriptSummary | null>;
    /** `404 api.transcript.notFound`. */
    setMinutes(id: Id, text: string, by: 'jarvis'): Promise<TranscriptSummary>;
}

/** The most lines `transcript__read` gives at once: the last ones, when there are more. */
const READ_MAX = 300;
const DAY = z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .describe('A day, YYYY-MM-DD.');
const TIME = z
    .string()
    .regex(/^\d{1,2}:\d{2}$/)
    .describe('A time of that day, HH:MM (24 h).');

/** "14:32", in the server's local time. */
const clock = (at: Date) => at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** A line as the model reads it: when, who, what. */
function line(item: TranscriptLine): string {
    const speaker = item.speaker;
    let who = speaker.name ?? 'Someone (not sure who)';
    if (speaker.who === 'owner') who = 'The owner';
    else if (speaker.who === 'jarvis') who = 'Jarvis';
    else if (speaker.who === 'person' && !speaker.sure) who = `${who} (a guess)`;
    return `[${clock(item.at)}] ${who}: ${item.text}`;
}

/** A transcript's heading: its day (or meeting), and who was in it. */
function heading(transcript: TranscriptSummary): string {
    const what = transcript.kind === 'meeting' ? `Meeting "${transcript.title ?? ''}" on ${transcript.date}` : `${transcript.date}`;
    return `${what} (transcript ${transcript._id}${transcript.names.length ? `; people: ${transcript.names.join(', ')}` : ''})`;
}

/** A time of a day, as a Date in the server's local time. */
function at(day: string, time: string): Date {
    const [hours, minutes] = time.split(':').map(Number);
    const [year, month, date] = day.split('-').map(Number);
    return new Date(year!, month! - 1, date!, hours, minutes);
}

/**
 * 📝 Transcripts (docs/scribe.md): what was said near Jarvis, written down a day at a time with who said it. The model
 * searches it ("what did Zoe say about the deadline?") and reads a day or part of one. Read-only.
 */
export class TranscriptProvider extends BuiltInProvider {
    readonly id = 'transcript';
    readonly name = 'Transcripts';
    readonly icon = '📝';
    readonly description = 'What was said near Jarvis, day by day and meeting by meeting, with who said it: searched and read; meetings started and ended; the minutes.';
    readonly instructions =
        'transcript__ tools read what Jarvis heard and wrote down while it listened hands-free: every phrase, by anyone, with who said it ("Speaker 3" until named), and what Jarvis answered. For "what did Zoe say about…", "what did we decide this morning", "who mentioned…", search with transcript__search, then read around it with transcript__read. Quote what was said; say when a speaker is a guess. "Start a meeting about the budget": transcript__meeting_start with a short title ("Budget"), then answer only "Meeting started: Budget." (during a meeting you hear everything but answer nothing, unless the bubble is tapped). "Write up the minutes": transcript__read the meeting (or the day) whole, write the minutes (a summary, the decisions, the action items with who and by when), save them with transcript__minutes, answer with them, and offer to add the action items as to-dos.';
    private readonly backend: () => TranscriptBackend;

    /** `backend` is a getter: the transcript model is made after the tools. */
    constructor(backend: () => TranscriptBackend) {
        super();
        this.backend = backend;
    }

    protected makeTools(): Tool[] {
        return [
            defineTool({
                name: 'search',
                effect: 'read',
                description: 'Lines of the transcripts with all the words given, newest first, each with the line before and after. Optionally only some days, or one person.',
                args: z.object({
                    words: z.string().trim().min(1).max(200).describe('The words to find (all of them, any order).'),
                    from: DAY.optional(),
                    to: DAY.optional(),
                    person: z.string().trim().min(1).max(PERSON_NAME_MAX).optional().describe('Only what this person said: their name, or "owner".')
                }),
                run: async (args) => {
                    let person: Id | 'owner' | undefined;
                    if (args.person) {
                        if (args.person.toLowerCase() === 'owner') person = 'owner';
                        else
                            person = (
                                await this.backend()
                                    .named(args.person)
                                    .catch((error: unknown) => {
                                        if (error instanceof AppError) throw new ToolFailure('There is nobody by that name. people__list lists the people known.');
                                        throw error;
                                    })
                            )._id;
                    }
                    const found = await this.backend().search(args.words, {
                        ...(args.from ? { from: args.from } : {}),
                        ...(args.to ? { to: args.to } : {}),
                        ...(person !== undefined ? { person } : {})
                    });
                    if (!found.length) return `Nothing found for "${args.words}".`;
                    return found.map((item) => `${heading(item.transcript)}\n${item.lines.map(line).join('\n')}`).join('\n\n');
                }
            }),
            defineTool({
                name: 'meeting_start',
                effect: 'write',
                description:
                    'Starts a meeting, when the owner asks ("start a meeting about the budget"): what is heard goes to a transcript of its own, with this title, until it ends ("end the meeting", or 30 minutes with nothing said). During it, Jarvis answers nothing unless the bubble is tapped.',
                args: z.object({ title: z.string().trim().min(1).max(TRANSCRIPT_TITLE_MAX).describe('A short title: "Budget", "Weekly review".') }),
                run: async (args) => {
                    const open = await this.backend().meeting();
                    if (open)
                        throw new ToolFailure(`A meeting is going on already: "${open.title ?? ''}" (transcript ${open._id}). End it first (transcript__meeting_end), if the owner wants a new one.`);
                    const meeting = await this.backend().startMeeting(args.title, 'jarvis');
                    return `The meeting "${meeting.title ?? ''}" started (transcript ${meeting._id}). Answer only "Meeting started: ${meeting.title ?? ''}."`;
                }
            }),
            defineTool({
                name: 'meeting_end',
                effect: 'write',
                description: "Ends the meeting going on: what is heard goes to the day's transcript again, and Jarvis answers as usual.",
                args: z.object({}),
                run: async () => {
                    if (!(await this.backend().meeting())) return 'No meeting is going on: nothing to end.';
                    const meeting = await this.backend().endMeeting('jarvis');
                    return `The meeting "${meeting.title ?? ''}" ended (transcript ${meeting._id}, ${meeting.lines} lines).`;
                }
            }),
            defineTool({
                name: 'minutes',
                effect: 'write',
                description:
                    "Saves the minutes you wrote of a transcript (the latest meeting's by default): shown at its top on the Transcripts screen. Minutes saved before are kept in its history. Markdown.",
                args: z.object({
                    text: z.string().trim().min(1).max(MINUTES_MAX).describe('The minutes: a summary, the decisions, the action items (who, what, by when).'),
                    transcript: z.number().int().positive().optional().describe('The transcript, by number; default: the latest meeting.')
                }),
                run: async (args) => {
                    const id = args.transcript ?? (await this.backend().lastMeeting())?._id;
                    if (id === undefined) throw new ToolFailure("There was no meeting: give the transcript's number (transcript__read tells it).");
                    const saved = await this.backend()
                        .setMinutes(id, args.text, 'jarvis')
                        .catch((error: unknown) => {
                            if (error instanceof AppError) throw new ToolFailure('There is no transcript by that number.');
                            throw error;
                        });
                    return `The minutes were saved with ${heading(saved)}.`;
                }
            }),
            defineTool({
                name: 'read',
                effect: 'read',
                description: `A day's transcript (today's by default), or a transcript by its number, or part of it between two times. At most the last ${READ_MAX} lines of what is asked.`,
                args: z.object({
                    day: DAY.optional(),
                    transcript: z.number().int().positive().optional().describe('A transcript by its number (from transcript__search), instead of a day.'),
                    from: TIME.optional(),
                    to: TIME.optional()
                }),
                run: async (args) => {
                    let id = args.transcript;
                    if (id === undefined) {
                        const found = await this.backend().byDay(args.day);
                        if (!found) return `There is no transcript for ${args.day ?? 'today'}.`;
                        id = found._id;
                    }
                    const transcript = await this.backend()
                        .read(id)
                        .catch((error: unknown) => {
                            if (error instanceof AppError) throw new ToolFailure('There is no transcript by that number.');
                            throw error;
                        });
                    const day = transcript.transcript.date;
                    const from = args.from ? at(day, args.from) : undefined;
                    const to = args.to ? at(day, args.to) : undefined;
                    const lines = transcript.lines.filter((item) => (!from || item.at >= from) && (!to || item.at <= to));
                    if (!lines.length) return `${heading(transcript.transcript)}: nothing was said${from || to ? ' then' : ''}.`;
                    const shown = lines.slice(-READ_MAX);
                    const more = lines.length > shown.length ? `(${lines.length - shown.length} earlier lines not shown: ask for an earlier time.)\n` : '';
                    return `${heading(transcript.transcript)}\n${more}${shown.map(line).join('\n')}`;
                }
            })
        ];
    }
}
