import z from 'zod';

import { AppError } from '../utility/index.ts';
import { SKILL_TEXT_MAX, type Id, type Skill, type SkillCreate, type SkillUpdate } from '../types/index.ts';
import { BuiltInProvider, ToolFailure, defineTool, type Tool } from './tool.ts';

/** What the Skill editor tools need: the skill model's methods, and the names of every tool there is now. */
export interface SkillBackend {
    all(): Promise<Skill[]>;
    get(id: Id): Promise<Skill>;
    create(input: SkillCreate): Promise<Id>;
    update(id: Id, input: SkillUpdate): Promise<void>;
    delete(id: Id): Promise<void>;
    /** Every tool's full name (`workspace__write`), for what a skill may need. */
    toolNames(): Promise<string[]>;
}

/** How to write a skill: what `skills__guide` answers (docs/skills.md, Editing skills with Jarvis). */
export const SKILL_GUIDE = `A skill tells the model HOW to do one task: the rules to follow, the templates to fill, the tools it needs. It runs nothing itself.

Fields:
- name: short and unique ("Shopping list", "Meeting notes"). The model loads the skill by it.
- icon: one emoji.
- description: ONE line saying WHEN to use it, starting with "Use for…" or "Use when…". The model sees only this line to decide whether to load the skill, so name the trigger, not the contents.
- instructions: Markdown, up to ${SKILL_TEXT_MAX.toLocaleString('en-US')} characters. The model reads them whole when it loads the skill.
- tools: only the tools the task needs, by full name (workspace__read). A skill never adds tools: it works with the ones its agent has.
- alwaysLoad: off, nearly always. On puts the whole text in every request: only for a very short skill used all the time.

Writing the instructions (small local models read them, so be short and concrete):
1. One line on the goal.
2. Where things are kept (the file, the list) and what to read before changing it.
3. Numbered steps, or short rules, in the order they happen. One instruction per line, in the imperative ("Read the file first.").
4. The edge cases that went wrong before: duplicates, missing items, what to ask the user.
5. What to tell the user when done.
6. Templates last, each under its name in a fenced block, with more backticks on the fence than any run inside the text:

Template "shopping.md":
\`\`\`\`
# Shopping

## Produce
\`\`\`\`

{{user}} and {{date}} work in the text. Don't repeat what the model already knows how to do; say only what is particular to this task.

Working with the user: ask what task it is for, when it should apply, which tools it needs and whether there is a format to follow; show a draft; then create it. Ask only what you can't infer.`;

/**
 * 🧩 Skill editor (docs/skills.md, Editing skills with Jarvis): list, read, create, change and delete skills from a
 * conversation, and a guide to how a skill is written. The model passes what was said; a change is saved at once and the
 * open screens reload.
 */
export class SkillsProvider extends BuiltInProvider {
    readonly id = 'skills';
    readonly name = 'Skill editor';
    readonly icon = '🧩';
    readonly description = 'Write and edit skills: list, read, create, change and delete them, and a guide to how a skill is written.';
    readonly instructions =
        'skills__ tools write and edit {{user}}\'s skills (to follow a skill, use skill__load). To write one: skills__guide first, then ask what it is for and when it applies, show a draft, and create it once {{user}} is happy. To change one: skills__read it, then change only what was asked, with edits rather than rewriting all of its instructions. When a skill is open or selected on screen, "this skill" means it. Never delete one without a yes.';
    private readonly backend: () => SkillBackend;

    /** `backend` is a getter: the skill model is made after the tools. */
    constructor(backend: () => SkillBackend) {
        super();
        this.backend = backend;
    }

    protected makeTools(): Tool[] {
        return [
            defineTool({
                name: 'guide',
                effect: 'read',
                description:
                    'How a skill is written: its fields, how to word the description, how to lay out the instructions and templates, and every tool a skill may list. Read it before writing a new skill.',
                args: z.object({}),
                run: async () => `${SKILL_GUIDE}\n\nTools a skill may list: ${(await this.backend().toolNames()).join(', ') || 'none'}.`
            }),
            defineTool({
                name: 'list',
                effect: 'read',
                description: 'Every skill, one a line: its id, name, what it is for and the tools it needs.',
                args: z.object({}),
                run: async () => {
                    const skills = (await this.backend().all()).sort((a, b) => a.name.localeCompare(b.name));
                    if (!skills.length) return 'There are no skills yet.';
                    return `${skills.length} skills:\n${skills.map((skill) => `- ${this.line(skill)}`).join('\n')}`;
                }
            }),
            defineTool({
                name: 'read',
                effect: 'read',
                description: 'One skill in full: its fields and its instructions, found by its id or name.',
                args: z.object({ skill: z.string().max(200).describe('Its id, or its name or words of it.') }),
                run: async (args) => this.full(await this.one(args.skill))
            }),
            defineTool({
                name: 'create',
                effect: 'write',
                description: 'Makes a new skill. Read skills__guide first. Answers with its id and size.',
                args: z.object({
                    name: z.string().max(60).describe('Short and unique.'),
                    icon: z.string().max(16).optional().describe('One emoji.'),
                    description: z.string().max(300).optional().describe('One line: when to use it ("Use for the shopping list").'),
                    instructions: z.string().max(SKILL_TEXT_MAX).optional().describe('Markdown: the rules, then any templates, each under its name in a fenced block.'),
                    tools: z.array(z.string().max(120)).max(100).optional().describe('The tools it needs, by full name (workspace__read).'),
                    alwaysLoad: z.boolean().optional().describe('Put it whole in every request. Almost never.')
                }),
                run: async (args) => {
                    const name = args.name.trim();
                    if (!name) throw new ToolFailure('Not done: a skill needs a name.');
                    const tools = await this.checkTools(args.tools ?? []);
                    const id = await this.backend()
                        .create({
                            name,
                            ...(args.icon !== undefined ? { icon: args.icon.trim() } : {}),
                            ...(args.description !== undefined ? { description: args.description.trim() } : {}),
                            ...(args.instructions !== undefined ? { instructions: args.instructions } : {}),
                            tools,
                            ...(args.alwaysLoad !== undefined ? { alwaysLoad: args.alwaysLoad } : {})
                        })
                        .catch(failure);
                    return `Made the skill "${name}" [id ${id}]. ${this.size(args.instructions ?? '')}`;
                }
            }),
            defineTool({
                name: 'change',
                effect: 'write',
                description:
                    'Changes a skill, found by its id or name. Only what is given changes. To change the instructions, prefer `edits` (replace a passage) or `append` over `instructions` (replaces all of it). Answers with what it is now.',
                args: z.object({
                    skill: z.string().max(200).describe('Its id, or its name or words of it.'),
                    name: z.string().max(60).optional(),
                    icon: z.string().max(16).optional(),
                    description: z.string().max(300).optional(),
                    instructions: z.string().max(SKILL_TEXT_MAX).optional().describe('Replaces ALL the instructions. For a small change use edits.'),
                    edits: z
                        .array(
                            z.object({
                                find: z.string().min(1).max(SKILL_TEXT_MAX).describe('Exact text in the instructions, once.'),
                                replace: z.string().max(SKILL_TEXT_MAX).describe('What it becomes ("" removes it).')
                            })
                        )
                        .max(50)
                        .optional()
                        .describe('Replacements in the instructions, in order. Each `find` must match exactly once, or nothing changes.'),
                    append: z.string().max(SKILL_TEXT_MAX).optional().describe('Text added at the end of the instructions, after a blank line.'),
                    tools: z.array(z.string().max(120)).max(100).optional().describe('Replaces the tools it needs.'),
                    addTools: z.array(z.string().max(120)).max(100).optional(),
                    removeTools: z.array(z.string().max(120)).max(100).optional(),
                    alwaysLoad: z.boolean().optional()
                }),
                run: async (args) => {
                    const skill = await this.one(args.skill);
                    const change: SkillUpdate = {};
                    if (args.name !== undefined) change.name = args.name.trim();
                    if (args.icon !== undefined) change.icon = args.icon.trim();
                    if (args.description !== undefined) change.description = args.description.trim();
                    if (args.alwaysLoad !== undefined) change.alwaysLoad = args.alwaysLoad;
                    let instructions = args.instructions ?? skill.instructions;
                    for (const edit of args.edits ?? []) instructions = replaceOnce(instructions, edit.find, edit.replace);
                    if (args.append) instructions = [instructions.trimEnd(), args.append.trim()].filter(Boolean).join('\n\n');
                    if (instructions !== skill.instructions) {
                        if (instructions.length > SKILL_TEXT_MAX)
                            throw new ToolFailure(
                                `Not done: the instructions would be ${instructions.length.toLocaleString('en-US')} characters; the most is ${SKILL_TEXT_MAX.toLocaleString('en-US')}.`
                            );
                        change.instructions = instructions;
                    }
                    if (args.tools || args.addTools || args.removeTools) {
                        const removed = new Set(args.removeTools ?? []);
                        const wanted = [...(args.tools ?? skill.tools), ...(args.addTools ?? [])].filter((name) => !removed.has(name));
                        const kept = new Set(skill.tools);
                        // A tool it already lists is left as it is, even if it is gone now: only new ones are checked.
                        await this.checkTools(wanted.filter((name) => !kept.has(name)));
                        change.tools = [...new Set(wanted)];
                    }
                    if (!Object.keys(change).length) return `Nothing to change: "${skill.name}" is as asked already.`;
                    await this.backend().update(skill._id, change).catch(failure);
                    return `Changed ${Object.keys(change).join(', ')}.\n${this.full(await this.backend().get(skill._id))}`;
                }
            }),
            defineTool({
                name: 'delete',
                effect: 'destructive',
                description: 'Deletes a skill for good. Ask the user first; without confirm true it only says what would be deleted.',
                args: z.object({ skill: z.string().max(200).describe('Its id, or its name.'), confirm: z.boolean().optional().describe('true once the user has said yes.') }),
                run: async (args) => {
                    const skill = await this.one(args.skill);
                    if (!args.confirm) return `Deleting "${skill.name}" can't be undone: ask the user, then call again with confirm true.`;
                    await this.backend().delete(skill._id).catch(failure);
                    return `Deleted the skill "${skill.name}".`;
                }
            })
        ];
    }

    // ------------------------------------------------------------------ words

    private line(skill: Skill): string {
        const parts = [`${skill.icon ? `${skill.icon} ` : ''}${skill.name} [id ${skill._id}]`];
        if (skill.description) parts.push(skill.description);
        parts.push(skill.tools.length ? `needs ${skill.tools.join(', ')}` : 'needs no tools');
        if (skill.alwaysLoad) parts.push('always loaded');
        return parts.join(' · ');
    }

    private size(instructions: string): string {
        return `Instructions: ${instructions.length.toLocaleString('en-US')} of ${SKILL_TEXT_MAX.toLocaleString('en-US')} characters.`;
    }

    private full(skill: Skill): string {
        return [
            `${skill.icon ? `${skill.icon} ` : ''}${skill.name} [id ${skill._id}]`,
            `Description: ${skill.description || '(none)'}`,
            `Tools: ${skill.tools.join(', ') || '(none)'}`,
            `Always loaded: ${skill.alwaysLoad ? 'yes' : 'no'}`,
            this.size(skill.instructions),
            'Instructions:',
            skill.instructions || '(empty)'
        ].join('\n');
    }

    // ------------------------------------------------------------------ finding

    /** The one skill a query means (an id, or a name or words of one); a failure the model can act on otherwise. */
    private async one(query: string): Promise<Skill> {
        const skills = (await this.backend().all()).sort((a, b) => a.name.localeCompare(b.name));
        const text = query.trim().toLowerCase();
        const byId = /^\d+$/.test(text) ? skills.find((skill) => String(skill._id) === text) : undefined;
        if (byId) return byId;
        const exact = skills.filter((skill) => skill.name.toLowerCase() === text);
        const found = exact.length ? exact : skills.filter((skill) => skill.name.toLowerCase().includes(text));
        if (found.length === 1) return found[0]!;
        if (found.length > 1) throw new ToolFailure(`Several skills match "${query}": ${found.map((skill) => `${skill.name} [id ${skill._id}]`).join(', ')}. Ask the user which, or use the id.`);
        throw new ToolFailure(`There is no skill "${query}". The skills: ${skills.map((skill) => skill.name).join(', ') || 'none yet'}.`);
    }

    /** The tools, each once; a failure naming the ones there aren't. */
    private async checkTools(names: readonly string[]): Promise<string[]> {
        const known = new Set(await this.backend().toolNames());
        const unknown = [...new Set(names)].filter((name) => !known.has(name));
        if (unknown.length) throw new ToolFailure(`Not done: there is no tool ${unknown.join(', ')}. skills__guide lists the tools a skill may need.`);
        return [...new Set(names)];
    }
}

/** `text` with `find` replaced, which must be in it exactly once; a failure the model can act on otherwise. */
function replaceOnce(text: string, find: string, replacement: string): string {
    const at = text.indexOf(find);
    if (at < 0) throw new ToolFailure(`Not done, nothing changed: this text isn't in the instructions: "${find.slice(0, 80)}". skills__read shows them as they are.`);
    if (text.indexOf(find, at + 1) >= 0) throw new ToolFailure(`Not done, nothing changed: this text is in the instructions more than once: "${find.slice(0, 80)}". Use more of the surrounding text.`);
    return text.slice(0, at) + replacement + text.slice(at + find.length);
}

/** The model's errors in words; anything else is a real failure. */
function failure(error: unknown): never {
    if (error instanceof AppError) {
        const words: Record<string, string> = {
            'api.skill.notFound': 'That skill no longer exists.',
            'api.skill.nameTaken': 'There is a skill by that name already.'
        };
        if (words[error.key]) throw new ToolFailure(`Not done: ${words[error.key]}`);
    }
    throw error;
}
