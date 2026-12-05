// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import { buildForm, type A2uiAction } from '@jarvis/a2ui';

vi.mock('../src/components/mermaid-diagrams.ts', () => ({ drawing: async () => ({ error: 'not here' }) }));

import ToolForm from '../src/pages/assistant/ToolForm.vue';
import A2uiPage from '../src/pages/system/A2uiPage.vue';

// A form under a call (docs/a2ui.md): live, answerable late as a message (Send, no Cancel), or as it was answered; and
// System → A2UI drawing every example.

let app: App | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
    app?.unmount();
    host?.remove();
    app = host = null;
});

const surface = buildForm(
    {
        surfaceId: 'form_c1',
        components: [
            { component: 'TextField', label: 'Exercise', value: { '@path': '/exercise' } },
            { component: 'TextField', label: 'Sets', variant: 'number', value: { '@path': '/sets' } }
        ],
        data: { exercise: 'Bench press', sets: 3 },
        submit: 'Log it'
    },
    'form'
).message;

function mount(props: Record<string, unknown>) {
    const answers: A2uiAction[] = [];
    host = document.createElement('div');
    document.body.append(host);
    const all = { ...props, onAnswer: (action: A2uiAction) => void answers.push(action) } as unknown as InstanceType<typeof ToolForm>['$props'];
    app = createApp({ render: () => h(ToolForm, all) });
    app.mount(host);
    return { root: host, answers };
}

const buttons = (root: HTMLElement) => [...root.querySelectorAll('button')].map((button) => button.textContent?.trim());

describe('ToolForm', () => {
    it('answers a live form with every input’s value', async () => {
        const { root, answers } = mount({ form: { title: 'Log a workout', surface }, mode: 'live' });
        expect(buttons(root)).toEqual(['Log it', 'Cancel']);
        const sets = root.querySelectorAll('input')[1] as HTMLInputElement;
        sets.value = '5';
        sets.dispatchEvent(new Event('input'));
        await nextTick();
        (root.querySelectorAll('button')[0] as HTMLButtonElement).click();
        await nextTick();
        expect(answers).toHaveLength(1);
        expect(answers[0]).toMatchObject({ name: 'submit', surfaceId: 'form_c1', sourceComponentId: 'form_submit', userMessage: 'Log it', context: { exercise: 'Bench press', sets: 5 } });
    });

    it('offers Send and no Cancel for a form that expired', () => {
        const { root } = mount({ form: { title: 'Log a workout', surface, outcome: 'expired' }, mode: 'late' });
        expect(buttons(root)).toEqual(['Send']);
        expect(root.textContent).toContain('it is sent as your next message');
    });

    it('shows an answered form as it was answered, read-only', () => {
        const answer = { name: 'submit', surfaceId: 'form_c1', sourceComponentId: 'form_submit', timestamp: '', context: { exercise: 'Squat', sets: 4 } };
        const { root } = mount({ form: { title: 'Log a workout', surface, answer, outcome: 'answered' }, mode: 'done' });
        const inputs = [...root.querySelectorAll('input')] as HTMLInputElement[];
        expect(inputs.map((input) => input.value)).toEqual(['Squat', '4']);
        expect(inputs.every((input) => input.readOnly || input.disabled)).toBe(true);
        expect(root.textContent).toContain('Answered');
    });
});

describe('System → A2UI', () => {
    it('draws every example, and lists what a button would send', async () => {
        host = document.createElement('div');
        document.body.append(host);
        app = createApp({ render: () => h(A2uiPage) });
        app.component('PageHeader', { render: () => null });
        app.mount(host);
        await nextTick();
        expect(host.querySelectorAll('.card').length).toBeGreaterThanOrEqual(6);
        expect(host.textContent).not.toContain('can’t be shown');
        const remove = host.querySelector('button[aria-label="Delete"]') as HTMLButtonElement;
        remove.click();
        await nextTick();
        expect(host.textContent).toContain('Would call deleteRecord on demo_meals');
    });
});
