import { describe, expect, it, vi } from 'vitest';
import { ApiError, type Skill, type ToolListView, type ToolView } from '@jarvis/api';
import { createSkillStore, skillBody, skillDraft, type SkillScreenApi } from '../src/pages/assistant/common/skill.ts';
import { effectAllowed, findTool, goneTools, isOffered, missingTools, shortcutTools, toolsMode } from '../src/pages/assistant/common/tools.ts';

const skill = (id: number, extra: Partial<Skill> = {}): Skill => ({
    _id: id,
    name: `Skill ${id}`,
    icon: '',
    description: '',
    instructions: '',
    templates: [],
    tools: [],
    alwaysLoad: false,
    createdAt: '2026-12-01T12:00:00.000Z',
    updatedAt: '2026-12-01T12:00:00.000Z',
    ...extra
});

const tool = (name: string, extra: Partial<ToolView> = {}): ToolView => {
    const [, short] = name.split('__');
    return { name, tool: short!, description: '', effect: 'read', external: false, declared: { effect: 'read', external: false }, enabled: true, ...extra };
};

const view: ToolListView = {
    effects: { read: true, write: true, destructive: false, external: false },
    issues: [],
    providers: [
        {
            id: 'files',
            name: 'Files',
            icon: '📁',
            description: '',
            source: 'builtin',
            from: null,
            status: 'ready',
            error: null,
            enabled: true,
            tools: [tool('files__read'), tool('files__write', { effect: 'write' }), tool('files__delete', { effect: 'destructive' })]
        },
        {
            id: 'weather',
            name: 'Weather',
            icon: '🌦️',
            description: '',
            source: 'plugin',
            from: 'plugins/weather',
            status: 'ready',
            error: null,
            enabled: true,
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
    it('sends a skill trimmed, dropping empty templates and naming one that has text but no name', () => {
        expect(skillDraft()).toEqual({ name: '', icon: '', description: '', instructions: '', templates: [], tools: [], alwaysLoad: false });
        const draft = {
            ...skillDraft(skill(1, { tools: ['files__read'] })),
            name: ' Shopping list ',
            instructions: '  keep spaces ',
            templates: [
                { name: ' list.md ', content: '# List' },
                { name: '', content: '   ' },
                { name: '', content: 'No name' }
            ]
        };
        expect(skillBody(draft)).toEqual({
            name: 'Shopping list',
            icon: '',
            description: '',
            instructions: '  keep spaces ',
            templates: [
                { name: 'list.md', content: '# List' },
                { name: 'template-2', content: 'No name' }
            ],
            tools: ['files__read'],
            alwaysLoad: false
        });
    });

    it('edits a copy: changing the draft leaves the skill as it was', () => {
        const original = skill(1, { templates: [{ name: 'a', content: 'b' }], tools: ['files__read'] });
        const draft = skillDraft(original);
        draft.templates[0]!.content = 'changed';
        draft.tools.push('files__write');
        expect(original).toMatchObject({ templates: [{ name: 'a', content: 'b' }], tools: ['files__read'] });
    });
});

describe('skill store', () => {
    it('loads, adds, saves and deletes, reading the list again, and says why one was refused', async () => {
        const api = fakeApi();
        const store = createSkillStore(api);
        await store.load();
        expect(store.state.skills.map((item) => item.name)).toEqual(['Shopping list']);
        expect(await store.save(null, { ...skillDraft(), name: 'Notes' })).toBe('');
        expect(api.create).toHaveBeenCalledWith({ name: 'Notes', icon: '', description: '', instructions: '', templates: [], tools: [], alwaysLoad: false });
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
        expect(isOffered(tool('files__read'), view.effects)).toBe(true);
        expect(isOffered(tool('files__read', { enabled: false }), view.effects)).toBe(false);
        expect(effectAllowed({ effect: 'destructive', external: false }, view.effects)).toBe(false);
        expect(effectAllowed({ effect: 'read', external: true }, view.effects)).toBe(false);
        expect(effectAllowed({ effect: 'read', external: true }, { ...view.effects, external: true })).toBe(true);
    });

    it('gives the shortcuts, the tools a skill lacks, and the ones that are gone', () => {
        expect(shortcutTools(view, 'read')).toEqual(['files__read', 'weather__forecast']);
        expect(shortcutTools(view, 'all')).toEqual(['files__read', 'files__write', 'files__delete', 'weather__forecast']);
        expect(toolsMode(view, [])).toBe('none');
        expect(toolsMode(view, shortcutTools(view, 'all'))).toBe('all');
        expect(toolsMode(view, [...shortcutTools(view, 'all'), 'mail__send'])).toBe('all');
        expect(toolsMode(view, ['files__read'])).toBe('only');
        expect(toolsMode(null, ['files__read'])).toBe('only');
        expect(missingTools(['files__read', 'files__write'], ['files__read'])).toEqual(['files__write']);
        expect(goneTools(view, ['files__read', 'mail__send'])).toEqual(['mail__send']);
        expect(goneTools(null, ['mail__send'])).toEqual([]);
        expect(findTool(view, 'weather__forecast')?.provider.name).toBe('Weather');
    });
});
