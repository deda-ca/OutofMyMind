import z from 'zod';

import { AppError } from '../utility/index.ts';
import { GRANT_KINDS, PERSON_NAME_MAX, type HeardPhrase, type Id, type NameRecentResult, type Person, type PersonUpdate } from '../types/index.ts';
import { BuiltInProvider, ToolFailure, defineTool, type Tool } from './tool.ts';

/** What the People tools need: the person model's methods. */
export interface PeopleBackend {
    /** Names the latest voice heard other than the owner's: a numbered speaker, or a voice that matched nobody. Null: none was heard. */
    nameRecent(name: string): Promise<NameRecentResult | null>;
    /** A person by name; `404 api.person.notFound`. */
    named(name: string): Promise<Person>;
    people(): Promise<(Person & { clips: number; lastHeard: Date | null })[]>;
    heardLately(ms: number): Promise<HeardPhrase[]>;
    update(id: Id, input: PersonUpdate, by: 'jarvis'): Promise<Person>;
    /** Merges a person into another (never into the owner, by voice). */
    merge(id: Id, into: Id, by: 'jarvis'): Promise<Person>;
    /** Ends the hands-free conversation: Jarvis waits for its name again. Returns how many sessions had one. */
    dismiss(): number;
}

/** The most minutes `people__recent` looks back. */
const RECENT_MINUTES_MAX = 180;

/** "14:32:05", in the server's local time. */
const clock = (at: Date) => at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** Who said a phrase, as the model reads it. */
function who(phrase: HeardPhrase): string {
    if (phrase.who === 'owner' || phrase.who === 'unknown') return 'the owner';
    if (phrase.who === 'person') return phrase.name ?? 'Someone known';
    if (phrase.who === 'jarvis') return 'Jarvis (its own voice, heard back)';
    return 'Someone (a voice not known)';
}

/** A model error as the tool's failure: its key, which the model can read. */
function failure(error: unknown): never {
    if (!(error instanceof AppError)) throw error;
    if (error.key === 'api.person.notFound') throw new ToolFailure('There is nobody by that name. people__list lists the people known.');
    if (error.key === 'api.person.mergeSelf') throw new ToolFailure('They are already the same person (one is merged into the other).');
    throw new ToolFailure(`Not done (${error.key}).`);
    throw error;
}

/**
 * 👥 People (docs/hands-free.md, Other people): who Jarvis knows by voice, and who may ask it things. The model names a
 * voice it heard ("that was Maria"), and lets people in or out, when the owner says so. Requests from people the owner let in
 * get read-only tools, so only the owner can change people or grants.
 */
export class PeopleProvider extends BuiltInProvider {
    readonly id = 'people';
    readonly name = 'People';
    readonly icon = '👥';
    readonly description = 'Who Jarvis knows by voice, what they said lately, and who may ask it things.';
    readonly instructions =
        'people__ tools are about the voices Jarvis hears hands-free. Every voice Jarvis doesn\'t know becomes a numbered speaker ("Speaker 3") until {{user}} names them. When {{user}} says who someone is ("that was Maria", "the person speaking is my brother Tom"), name them with people__name: their voice is then recognised by that name. When two are the same person ("Speaker 7 is Zoe too"), people__merge. A voice that doesn\'t matter (the TV, the radio) is people__ignore. "Answer her question", "go ahead, answer him" is people__grant once; "Maria can use you" is people__grant always; "stop listening to Maria" is people__revoke. Resolve "her", "him" and "the person speaking" with people__recent. Only the owner decides who is named or let in: never on someone else\'s word. When {{user}}, talking hands-free, says they aren\'t talking to you ("I\'m not talking to you", "not you", "ignore that", "stop", "stop listening") or is plainly speaking to someone else in the room, call people__dismiss and answer only "Okay.": don\'t answer what they said. Only when it is clear: a question to you is never a dismissal.';
    private readonly backend: () => PeopleBackend;

    /** `backend` is a getter: the person model is made after the tools. */
    constructor(backend: () => PeopleBackend) {
        super();
        this.backend = backend;
    }

    protected makeTools(): Tool[] {
        return [
            defineTool({
                name: 'recent',
                effect: 'read',
                description:
                    'What was said near Jarvis lately, oldest first, and by whom: the owner, a person known by name, or a voice not known. How "her", "him" and "the person speaking" are found.',
                args: z.object({ minutes: z.number().int().min(1).max(RECENT_MINUTES_MAX).optional().describe('How far back. Default 10.') }),
                run: async (args) => {
                    const phrases = await this.backend().heardLately((args.minutes ?? 10) * 60_000);
                    if (!phrases.length) return `Nothing was heard in the last ${args.minutes ?? 10} minutes.`;
                    return phrases.map((phrase) => `[${clock(phrase.at)}] ${who(phrase)}: ${phrase.text}`).join('\n');
                }
            }),
            defineTool({
                name: 'list',
                effect: 'read',
                description: 'The people Jarvis knows by voice: how many clips of their voice, when last heard, and whether they may ask Jarvis things.',
                args: z.object({}),
                run: async () => {
                    const people = await this.backend().people();
                    if (!people.length) return 'Nobody is known by voice yet, other than the owner.';
                    return people
                        .map((person) => {
                            const grant = person.grant ? (person.grant.kind === 'once' ? 'may ask one thing' : 'may ask things') : 'heard only';
                            const about = [person.named ? '' : 'not named yet', person.ignoredAt ? 'ignored' : ''].filter(Boolean).join(', ');
                            return `- ${person.name}${about ? ` (${about})` : ''}: ${person.clips} clips, ${grant}${person.lastHeard ? `, last heard ${clock(person.lastHeard)}` : ''}`;
                        })
                        .join('\n');
                }
            }),
            defineTool({
                name: 'name',
                effect: 'write',
                description:
                    'Names the voice heard last other than the owner\'s (in the last 10 minutes), when the owner says who it is ("that was Maria"): a numbered speaker is renamed, everywhere. Answers with what that voice said, to check it was the right one. When the name is someone else\'s already, it says so: ask the owner whether they are the same person, then people__merge.',
                args: z.object({ name: z.string().trim().min(1).max(PERSON_NAME_MAX).describe('Their name, as the owner said it.') }),
                run: async (args) => {
                    const result = await this.backend().nameRecent(args.name).catch(failure);
                    if (!result) throw new ToolFailure('Nobody other than the owner was heard in the last 10 minutes: nobody was named. They can be named on AI → People.');
                    const said = (phrases: string[]) => phrases.map((text) => `"${text}"`).join(' ');
                    if (result.done === 'taken')
                        throw new ToolFailure(
                            `${result.other.name} is someone else already, and the voice heard last is ${result.speaker.name}. Ask the owner whether they are the same person; if so, people__merge ${result.speaker.name} into ${result.other.name}.`
                        );
                    if (result.done === 'known') return `The voice heard last is already named ${result.person.name}, from what they said: ${said(result.phrases)}. Nothing changed.`;
                    return `Named ${result.person.name}, from what they said: ${said(result.phrases)}`;
                }
            }),
            defineTool({
                name: 'grant',
                effect: 'write',
                description:
                    'Lets a person ask Jarvis things, when the owner says so: once (their next request: "answer her question") or always ("Maria can use you"). Read-only: they can\'t change anything.',
                args: z.object({ name: z.string().trim().min(1).max(PERSON_NAME_MAX), kind: z.enum(GRANT_KINDS) }),
                run: async (args) => {
                    const person = await this.backend().named(args.name).catch(failure);
                    await this.backend().update(person._id, { grant: args.kind }, 'jarvis').catch(failure);
                    return args.kind === 'once' ? `${person.name} may ask one thing now.` : `${person.name} may ask things until the owner says otherwise.`;
                }
            }),
            defineTool({
                name: 'dismiss',
                effect: 'read',
                description:
                    'Ends the hands-free conversation: Jarvis stops taking what the owner says as requests and waits for its name again. For when the owner says they aren\'t talking to Jarvis ("I\'m not talking to you", "not you", "stop listening"), or is plainly talking to someone else. Changes no data.',
                args: z.object({}),
                run: async () => {
                    const ended = this.backend().dismiss();
                    if (!ended) return 'No hands-free conversation was going on: nothing to end. Answer only "Okay."';
                    return 'The conversation is over: Jarvis waits for its name again. Answer only "Okay.", and nothing about what was said.';
                }
            }),
            defineTool({
                name: 'merge',
                effect: 'write',
                description:
                    'Merges two people who are the same person ("Speaker 7 is Zoe too"): the first is shown as the second from then on, everywhere, and their voice clips count for them. Can be undone on AI → People.',
                args: z.object({
                    name: z.string().trim().min(1).max(PERSON_NAME_MAX).describe('The one merged away (often a numbered speaker, "Speaker 7").'),
                    into: z.string().trim().min(1).max(PERSON_NAME_MAX).describe('The one kept.')
                }),
                run: async (args) => {
                    const person = await this.backend().named(args.name).catch(failure);
                    const into = await this.backend().named(args.into).catch(failure);
                    await this.backend().merge(person._id, into._id, 'jarvis').catch(failure);
                    return `${person.name} is ${into.name} now.`;
                }
            }),
            defineTool({
                name: 'ignore',
                effect: 'write',
                description:
                    "Ignores a voice that doesn't matter (the TV, the radio, a stranger): still recognised, so it isn't made a new speaker again, but hidden and not given to you. Can be undone on AI → People.",
                args: z.object({ name: z.string().trim().min(1).max(PERSON_NAME_MAX) }),
                run: async (args) => {
                    const person = await this.backend().named(args.name).catch(failure);
                    await this.backend().update(person._id, { ignored: true }, 'jarvis').catch(failure);
                    return `${person.name} is ignored now.`;
                }
            }),
            defineTool({
                name: 'revoke',
                effect: 'write',
                description: 'Stops letting a person ask Jarvis things ("stop listening to Maria"): they are heard, as context, only.',
                args: z.object({ name: z.string().trim().min(1).max(PERSON_NAME_MAX) }),
                run: async (args) => {
                    const person = await this.backend().named(args.name).catch(failure);
                    await this.backend().update(person._id, { grant: null }, 'jarvis').catch(failure);
                    return `${person.name} is heard only now.`;
                }
            })
        ];
    }
}
