import { describe, expect, it, vi } from 'vitest';
import { ApiError, type Skill, type ToolListView, type ToolView } from '@jarvis/api';
import { createSkillStore, skillBody, skillDraft, skillScreen, syncEditor, type SkillScreenApi } from '../src/pages/assistant/common/skill.ts';
import { effectAllowed, findTool, goneTools, isOffered, missingTools, pickerProviders, shortcutTools, toolsMode } from '../src/pages/assistant/common/tools.ts';

const skill = (id: number, extra: Partial<Skill> = {}): Skill => ({
    _id: id,
    name: `Skill ${id}`,
    icon: '',
    description: '',
    instructions: '',
    tools: [],
    alwaysLoad: false,
    createdAt: '2026-12-01T12:00:00.000Z',
    updatedAt: '2026-12-01T12:00:00.000Z',
    ...extra
});

const tool = (name: string, extra: Partial<ToolView> = {}): ToolView => {
    const [, short] = name.split('__');
    return {
        name,
        tool: short!,
        description: '',
        effect: 'read',
        external: false,
        declared: { effect: 'read', external: false },
        enabled: true,
        ask: null,
        asksByDefault: false,
        alwaysAsks: false,
        neverRefused: false,
        ...extra
    };
};

const view: ToolListView = {
    effects: { read: true, write: true, destructive: false, external: false },
    issues: [],
    providers: [
        {
            id: 'workspace',
            name: 'Files',
            icon: '📁',
            description: '',
            source: 'builtin',
            from: null,
            status: 'ready',
            error: null,
            enabled: true,
            notices: [],
            actions: [],
            secrets: [],
            settings: [],
            tools: [tool('workspace__read'), tool('workspace__write', { effect: 'write' }), tool('workspace__delete', { effect: 'destructive' })]
        },
        {
            id: 'weather',
            name: 'Weather',
            icon: '🌦️',
            description: '',
            source: 'mcp',
            from: 'mcp/weather',
            status: 'ready',
            error: null,
            enabled: true,
            notices: [],
            actions: [],
            secrets: [],
            settings: [],
            tools: [tool('weather__forecast', { external: true, enabled: false })]
        }
    ]
};

function fakeApi(overrides: Partial<SkillScreenApi> = {}): SkillScreenApi {
    return {
        list: vi.fn(async () => ({ skills: [skill(1, { name: 'Shopping list' })] })),
        create: vi.fn(async () => ({ success: true as const, _id: 2 })),
        update: vi.fn(async () => ({ success: true as const })),
        delete: vi.fn(async () => ({ success: true as const })),
        ...overrides
    };
}

describe('skill drafts', () => {
    it('sends a skill trimmed, its instructions as typed', () => {
        expect(skillDraft()).toEqual({ name: '', icon: '', description: '', instructions: '', tools: [], alwaysLoad: false });
        const draft = {
            ...skillDraft(skill(1, { tools: ['workspace__read'] })),
            name: ' Shopping list ',
            instructions: '  keep spaces '
        };
        expect(skillBody(draft)).toEqual({
            name: 'Shopping list',
            icon: '',
            description: '',
            instructions: '  keep spaces ',
            tools: ['workspace__read'],
            alwaysLoad: false
        });
    });

    it('edits a copy: changing the draft leaves the skill as it was', () => {
        const original = skill(1, { tools: ['workspace__read'] });
        const draft = skillDraft(original);
        draft.tools.push('workspace__write');
        expect(original).toMatchObject({ tools: ['workspace__read'] });
    });
});

describe('skill store', () => {
    it('loads, adds, saves and deletes, reading the list again, and says why one was refused', async () => {
        const api = fakeApi();
        const store = createSkillStore(api);
        await store.load();
        expect(store.state.skills.map((item) => item.name)).toEqual(['Shopping list']);
        expect(await store.save(null, { ...skillDraft(), name: 'Notes' })).toBe('');
        expect(api.create).toHaveBeenCalledWith({ name: 'Notes', icon: '', description: '', instructions: '', tools: [], alwaysLoad: false });
        expect(await store.save(1, skillDraft(skill(1)))).toBe('');
        expect(api.update).toHaveBeenCalledWith(1, expect.objectContaining({ name: 'Skill 1' }));
        expect(await store.remove(1)).toBe('');
        expect(api.list).toHaveBeenCalledTimes(4);

        const refused = createSkillStore(fakeApi({ create: vi.fn(async () => Promise.reject(new ApiError(409, 'api.skill.nameTaken', { params: { name: 'Notes' } }))) }));
        expect(await refused.save(null, { ...skillDraft(), name: 'Notes' })).toBe('There is already a skill named “Notes”.');
    });
});

describe('tools', () => {
    it('tells which tools are offered: on, with their effect on, and external only when external is on', () => {
        expect(isOffered(tool('workspace__read'), view.effects)).toBe(true);
        expect(isOffered(tool('workspace__read', { enabled: false }), view.effects)).toBe(false);
        expect(effectAllowed({ effect: 'destructive', external: false }, view.effects)).toBe(false);
        expect(effectAllowed({ effect: 'read', external: true }, view.effects)).toBe(false);
        expect(effectAllowed({ effect: 'read', external: true }, { ...view.effects, external: true })).toBe(true);
    });

    it('gives the shortcuts, the tools a skill lacks, and the ones that are gone', () => {
        expect(shortcutTools(view, 'read')).toEqual(['workspace__read', 'weather__forecast']);
        expect(shortcutTools(view, 'all')).toEqual(['workspace__read', 'workspace__write', 'workspace__delete', 'weather__forecast']);
        expect(toolsMode(view, [])).toBe('none');
        expect(toolsMode(view, shortcutTools(view, 'all'))).toBe('all');
        expect(toolsMode(view, [...shortcutTools(view, 'all'), 'mail__send'])).toBe('all');
        expect(toolsMode(view, ['workspace__read'])).toBe('only');
        expect(toolsMode(null, ['workspace__read'])).toBe('only');
        expect(missingTools(['workspace__read', 'workspace__write'], ['workspace__read'])).toEqual(['workspace__write']);
        expect(goneTools(view, ['workspace__read', 'mail__send'])).toEqual(['mail__send']);
        expect(goneTools(null, ['mail__send'])).toEqual([]);
        expect(findTool(view, 'weather__forecast')?.provider.name).toBe('Weather');
    });
});

describe('the tool picker', () => {
    it('leaves out a plugin that is off: it has no tools until it is turned on', () => {
        const off = { ...view.providers[1]!, id: 'mail', name: 'Mail', source: 'plugin' as const, from: null, status: 'off' as const, enabled: false, tools: [] };
        const failed = { ...off, id: 'telegram', status: 'failed' as const, enabled: true, error: 'no token' };
        const withPlugins: ToolListView = { ...view, providers: [...view.providers, off, failed] };
        expect(pickerProviders(withPlugins).map((provider) => provider.id)).toEqual(['workspace', 'weather', 'telegram']);
        expect(pickerProviders(null)).toEqual([]);
    });
});

describe('the Skills screen for Jarvis', () => {
    const shopping = skill(7, { name: 'Shopping list', icon: '🛒', description: 'Use for the shopping list.', tools: ['workspace__read'], alwaysLoad: true });
    const notes = skill(8, { name: 'Notes' });

    it('lists the skills with their ids, and says which is selected', () => {
        const screen = skillScreen([shopping, notes], notes, null);
        expect(screen).toMatchObject({ app: 'skill', title: 'Skills', selected: [{ kind: 'skill', _id: 8, label: 'Notes' }] });
        expect(screen.view).toBe('Skills: 2.\n- 🛒 Shopping list (skill 7): Use for the shopping list. · needs workspace__read · always loaded\n- Notes (skill 8)');
    });

    it('names the skill open in the editor, and gives a draft that is not saved', () => {
        const clean = skillScreen([shopping], null, { skill: shopping, draft: skillDraft(shopping), changed: false });
        expect(clean.title).toBe('Skills › Shopping list');
        expect(clean.selected).toEqual([{ kind: 'skill', _id: 7, label: 'Shopping list' }]);
        expect(clean.view).toMatch(/^Open in the editor: Shopping list \(skill 7\)\.\n\nSkills: 1\./);

        const edited = skillScreen([shopping], null, { skill: shopping, draft: { ...skillDraft(shopping), instructions: 'Read first.' }, changed: true });
        expect(edited.view).toMatch(
            /^Open in the editor: Shopping list \(skill 7\)\.\nThe form holds changes not saved yet \(skills__read gives the saved skill\):\nName: Shopping list\n.*\nInstructions:\nRead first\.\n\nSkills: 1\./s
        );

        const fresh = skillScreen([], notes, { skill: null, draft: { ...skillDraft(), name: 'Meeting notes' }, changed: true });
        expect(fresh.title).toBe('Skills › New skill');
        expect(fresh.selected).toEqual([]);
        expect(fresh.view).toMatch(/^A new skill is open in the editor, not saved yet\.\nWhat the form holds now:\nName: Meeting notes\n/);
    });
});

describe('following the list while the dialog is open', () => {
    const open = skill(1, { name: 'Open' });

    it('keeps what is as it was, and drops a skill that is gone', () => {
        expect(syncEditor(open, [1], [open], false)).toEqual({ kind: 'keep' });
        expect(syncEditor(open, [1], [skill(2)], true)).toEqual({ kind: 'gone' });
    });

    it('shows a skill changed meanwhile, or flags it when the form has changes of its own', () => {
        const later = skill(1, { name: 'Open', instructions: 'New.', updatedAt: '2026-12-01T13:00:00.000Z' });
        expect(syncEditor(open, [1], [later], false)).toEqual({ kind: 'reload', skill: later });
        expect(syncEditor(open, [1], [later], true)).toEqual({ kind: 'outdated', skill: later });
    });

    it('moves a new skill’s dialog to the skill that was added, only when it is one', () => {
        const made = skill(5);
        expect(syncEditor(null, [1], [open, made], true)).toEqual({ kind: 'saved', skill: made });
        expect(syncEditor(null, [1], [open], true)).toEqual({ kind: 'keep' });
        expect(syncEditor(null, [1], [open, made, skill(6)], true)).toEqual({ kind: 'keep' });
    });
});
