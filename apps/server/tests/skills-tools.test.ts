import { afterEach, describe, expect, it } from 'vitest';

import { startTestServer, type TestServer } from './helpers.ts';
import { SkillsProvider } from '../src/tools/index.ts';

// The Skill editor tools (docs/skills.md, Editing skills with Jarvis). The skill rules are tested in skill.test.ts.

let t: TestServer | null = null;

afterEach(async () => {
    await t?.close();
    t = null;
});

async function setup(): Promise<{ t: TestServer; provider: SkillsProvider; events: string[] }> {
    t = await startTestServer();
    const model = t.server.model;
    const events: string[] = [];
    model.event.connect(
        // A change told to System → History (docs/undo.md) isn't the Skills screen's.
        (event) => event.type !== 'change' && events.push(event.type),
        () => {}
    );
    const provider = new SkillsProvider(() => ({
        all: () => model.skill.all(),
        get: (id) => model.skill.get(id),
        create: (input) => model.skill.create(input),
        update: (id, input) => model.skill.update(id, input),
        delete: (id) => model.skill.delete(id),
        toolNames: async () => (await model.tool.list()).providers.flatMap((provider) => provider.tools.map((tool) => tool.name))
    }));
    return { t, provider, events };
}

const tool = (provider: SkillsProvider, name: string, args: Record<string, unknown> = {}) =>
    provider
        .tools()
        .find((item) => item.name === name)!
        .run(args, { signal: new AbortController().signal });

describe('Skill editor tools', () => {
    it('is a built-in provider the tool model offers', async () => {
        const { t } = await setup();
        const providers = (await t.server.model.tool.list()).providers;
        expect(providers.find((provider) => provider.id === 'skills')?.tools.map((item) => item.name)).toEqual([
            'skills__change',
            'skills__create',
            'skills__delete',
            'skills__guide',
            'skills__list',
            'skills__read'
        ]);
    });

    it('gives a guide that lists the tools a skill may need', async () => {
        const { provider } = await setup();
        const guide = (await tool(provider, 'guide')).text;
        expect(guide).toMatch(/ONE line saying WHEN to use it/);
        expect(guide).toMatch(/Tools a skill may list: .*workspace__read/);
    });

    it('creates, lists, reads and changes a skill, telling the open screens each time', async () => {
        const { provider, events } = await setup();
        expect((await tool(provider, 'list')).text).toBe('There are no skills yet.');
        const made = await tool(provider, 'create', {
            name: 'Shopping list',
            icon: '🛒',
            description: 'Use for the shopping list.',
            instructions: 'Read the file first.\nNever add an item twice.',
            tools: ['workspace__read', 'workspace__read', 'workspace__write']
        });
        expect(made.isError).toBeFalsy();
        expect(made.text).toMatch(/^Made the skill "Shopping list" \[id \d+\]\. Instructions: 45 of 20,000 characters\.$/);
        expect(events).toEqual(['skill']);

        expect((await tool(provider, 'list')).text).toMatch(/^1 skills:\n- 🛒 Shopping list \[id \d+\] · Use for the shopping list\. · needs workspace__read, workspace__write$/);
        expect((await tool(provider, 'read', { skill: 'shopping' })).text).toMatch(
            /Tools: workspace__read, workspace__write\nAlways loaded: no\n.*\nInstructions:\nRead the file first\.\nNever add an item twice\.$/
        );

        const changed = await tool(provider, 'change', {
            skill: 'Shopping list',
            edits: [{ find: 'Never add an item twice.', replace: 'Add to the quantity instead of twice.' }],
            append: 'Say what you changed.',
            removeTools: ['workspace__write'],
            addTools: ['clock__now'],
            alwaysLoad: true
        });
        expect(changed.text).toMatch(/^Changed alwaysLoad, instructions, tools\.\n/);
        const saved = (await t!.server.model.skill.list()).skills[0]!;
        expect(saved.instructions).toBe('Read the file first.\nAdd to the quantity instead of twice.\n\nSay what you changed.');
        expect(saved.tools).toEqual(['workspace__read', 'clock__now']);
        expect(saved.alwaysLoad).toBe(true);
        expect(events).toEqual(['skill', 'skill']);
    });

    it('refuses an edit that matches no text, or more than one, and changes nothing', async () => {
        const { provider } = await setup();
        await tool(provider, 'create', { name: 'Notes', instructions: 'one two\none two' });
        expect(await tool(provider, 'change', { skill: 'notes', edits: [{ find: 'three', replace: 'x' }] })).toMatchObject({
            isError: true,
            text: expect.stringMatching(/^Not done, nothing changed: this text isn't in the instructions: "three"/)
        });
        expect(await tool(provider, 'change', { skill: 'notes', edits: [{ find: 'one two', replace: 'x' }] })).toMatchObject({
            isError: true,
            text: expect.stringMatching(/more than once/)
        });
        // Several edits are all or nothing: the first matches, the second doesn't.
        expect(
            (
                await tool(provider, 'change', {
                    skill: 'notes',
                    edits: [
                        { find: 'one two\none', replace: 'a' },
                        { find: 'zzz', replace: 'b' }
                    ]
                })
            ).isError
        ).toBe(true);
        expect((await t!.server.model.skill.list()).skills[0]!.instructions).toBe('one two\none two');
        expect((await tool(provider, 'change', { skill: 'notes', name: 'Notes' })).text).toBe('Changed name.\n' + (await tool(provider, 'read', { skill: 'notes' })).text);
    });

    it('passes on what it can’t do: an unknown tool, a name taken, no such skill, several matches', async () => {
        const { provider } = await setup();
        expect(await tool(provider, 'create', { name: 'A', tools: ['workspace__read', 'nope__nothing'] })).toMatchObject({
            isError: true,
            text: expect.stringMatching(/^Not done: there is no tool nope__nothing\. skills__guide lists/)
        });
        await tool(provider, 'create', { name: 'Meeting notes' });
        await tool(provider, 'create', { name: 'Meeting agenda' });
        expect((await tool(provider, 'create', { name: 'meeting notes' })).text).toBe('Not done: There is a skill by that name already.');
        expect(await tool(provider, 'read', { skill: 'meeting' })).toMatchObject({
            isError: true,
            text: expect.stringMatching(/^Several skills match "meeting": Meeting agenda \[id \d+\], Meeting notes/)
        });
        expect(await tool(provider, 'read', { skill: 'zebra' })).toMatchObject({ isError: true, text: 'There is no skill "zebra". The skills: Meeting agenda, Meeting notes.' });
        expect((await tool(provider, 'read', { skill: 'meeting notes' })).isError).toBeFalsy();
    });

    it('wants a yes to delete', async () => {
        const { provider, events } = await setup();
        await tool(provider, 'create', { name: 'Old' });
        expect((await tool(provider, 'delete', { skill: 'old' })).text).toBe('Deleting "Old" can\'t be undone: ask the user, then call again with confirm true.');
        expect((await t!.server.model.skill.list()).skills).toHaveLength(1);
        expect((await tool(provider, 'delete', { skill: 'old', confirm: true })).text).toBe('Deleted the skill "Old".');
        expect((await t!.server.model.skill.list()).skills).toHaveLength(0);
        expect(events).toEqual(['skill', 'skill']);
    });
});
