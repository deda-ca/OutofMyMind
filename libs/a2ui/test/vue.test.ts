// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

import { buildForm, type A2uiAction, type CallAgentFunctionMessage, type Surface } from '../core/index.ts';
import { A2uiSurface } from '../vue/index.ts';
import { ACCOUNT, MEALS, SLEEP, WEIGHT, WORKOUT } from './fixtures/surfaces.ts';

// The renderer (docs/a2ui.md, The renderer): each component drawn from a surface, inputs writing to the data model,
// buttons making actions and calls, secrets kept out of the data.

let app: App | null = null;

afterEach(() => {
    app?.unmount();
    app = null;
    document.body.innerHTML = '';
});

async function settle(): Promise<void> {
    for (let k = 0; k < 5; k++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        await nextTick();
    }
}

function mount(surface: unknown, props: Record<string, unknown> = {}) {
    const actions: [A2uiAction, Record<string, string>][] = [];
    const calls: CallAgentFunctionMessage[] = [];
    const opened: unknown[] = [];
    const element = document.createElement('div');
    document.body.appendChild(element);
    app = createApp({
        render: () =>
            h(A2uiSurface, {
                surface: surface as Surface,
                ...props,
                onAction: (action: A2uiAction, secrets: Record<string, string>) => actions.push([action, secrets]),
                onCall: (message: CallAgentFunctionMessage) => calls.push(message),
                onOpen: (place: unknown) => opened.push(place)
            })
    });
    app.mount(element);
    return { element, actions, calls, opened };
}

function type(input: Element | null, value: string): void {
    const field = input as HTMLInputElement;
    field.value = value;
    field.dispatchEvent(new Event('input'));
}

function button(element: HTMLElement, text: string): HTMLButtonElement {
    const found = [...element.querySelectorAll('button')].find((item) => item.textContent?.trim() === text);
    if (!found) throw new Error(`No button "${text}"`);
    return found;
}

describe('a form', () => {
    it('draws its inputs with their data, and Submit sends an action with every input’s value', async () => {
        const { element, actions } = mount(WORKOUT);
        await settle();
        const inputs = element.querySelectorAll('input');
        expect((inputs[0] as HTMLInputElement).value).toBe('Bench press');
        expect((inputs[1] as HTMLInputElement).value).toBe('3');
        expect(element.textContent).toContain('Weight (lb)');
        type(inputs[2]!, '135');
        await settle();
        button(element, 'Log it').click();
        expect(actions).toHaveLength(1);
        const [action, secrets] = actions[0]!;
        expect(action).toMatchObject({ name: 'submit', surfaceId: 'form_call_7', sourceComponentId: 'form_submit', userMessage: 'Log it', context: { exercise: 'Bench press', sets: 3, weight: 135 } });
        expect(secrets).toEqual({});
    });

    it('won’t send while a check fails, and shows why; Cancel always goes', async () => {
        const built = buildForm({
            surfaceId: 'f',
            components: [
                {
                    component: 'TextField',
                    label: 'Name',
                    value: { '@path': '/name' },
                    '@checks': [{ condition: { '@call': 'required', args: { value: { '@path': '/name' } } }, message: 'Say a name.' }]
                }
            ]
        });
        const { element, actions } = mount(built.message);
        await settle();
        button(element, 'Submit').click();
        await settle();
        expect(actions).toHaveLength(0);
        expect(element.textContent).toContain('Say a name.');
        button(element, 'Cancel').click();
        expect(actions.map(([action]) => action.name)).toEqual(['cancel']);
    });

    it('draws every input: dates, a slider, a check box, chips, radio buttons; an icon button', async () => {
        const { element, actions } = mount(SLEEP);
        await settle();
        expect(element.querySelector('input[type="datetime-local"]')).not.toBeNull();
        expect(element.querySelector('input[type="time"]')).not.toBeNull();
        expect(element.querySelector('input[type="range"]')).not.toBeNull();
        expect(element.querySelector('input.check')).not.toBeNull();
        expect(element.querySelector('.card')).not.toBeNull();
        expect(element.querySelector('hr')).not.toBeNull();
        expect(element.textContent).toContain('Several stars');
        const icon = element.querySelector('button i.fa-check');
        expect(icon).not.toBeNull();
        (icon!.closest('button') as HTMLButtonElement).click();
        expect(actions[0]![0].context).toEqual({ quality: 3 });
    });

    it('keeps a SecretField’s value out of the data model, and sends it beside the action', async () => {
        const { element, actions } = mount(ACCOUNT);
        await settle();
        type(element.querySelector('input[type="password"]'), 'hunter22-secret');
        await settle();
        button(element, 'Save').click();
        const [action, secrets] = actions[0]!;
        expect(secrets).toEqual({ 'vault.account.password': 'hunter22-secret' });
        expect(JSON.stringify(action)).not.toContain('hunter22');
        expect(element.querySelector('a[target="_blank"]')?.getAttribute('rel')).toBe('noopener noreferrer');
        button(element, 'Cancel').click();
        expect(actions[1]![1]).toEqual({});
    });

    it('read only, shows the answer and presses nothing', async () => {
        const { element, actions } = mount(WORKOUT, { readonly: true, data: { exercise: 'Squat', sets: 5, weight: 225 } });
        await settle();
        expect((element.querySelector('input') as HTMLInputElement).value).toBe('Squat');
        expect(button(element, 'Log it').disabled).toBe(true);
        button(element, 'Log it').click();
        expect(actions).toHaveLength(0);
    });

    it('draws a type it doesn’t know as a muted line', async () => {
        const { element } = mount({
            surfaceId: 's',
            components: [
                { id: 'root', component: 'Column', children: ['x'] },
                { id: 'x', component: 'Hologram' }
            ],
            dataModel: {}
        });
        await settle();
        expect(element.textContent).toContain('This can’t be shown: Hologram.');
    });
});

describe('a view', () => {
    it('draws a figure, a table grouped by day with each day’s total, and a row’s delete as a call with its id', async () => {
        const { element, calls } = mount(MEALS, { timeZone: 'UTC' });
        await settle();
        expect(element.textContent).toContain('1,021');
        const groups = [...element.querySelectorAll('tbody tr.bg-1')].map((row) =>
            [...row.children]
                .map((cell) => cell.textContent?.trim())
                .filter(Boolean)
                .join(' ')
        );
        expect(groups).toEqual(['Fri 4 Dec 408', 'Thu 3 Dec 610']);
        const deletes = element.querySelectorAll('button[aria-label="Delete"]');
        expect(deletes).toHaveLength(3);
        (deletes[2] as HTMLButtonElement).click();
        expect(calls[0]!.callAgentFunction).toMatchObject({
            surfaceId: 'view_12',
            callFunction: { '@call': 'deleteRecord', catalogId: 'jarvis:catalog/1', args: { collection: 'user.meal', id: 2190 } }
        });
    });

    it('sends addRecord with the draft resolved, once its check passes', async () => {
        const { element, calls } = mount(MEALS);
        await settle();
        expect(button(element, 'Add').disabled).toBe(true);
        type(element.querySelector('input'), 'Apple');
        await settle();
        button(element, 'Lunch').click();
        await settle();
        button(element, 'Add').click();
        expect(calls[0]!.callAgentFunction.callFunction.args).toEqual({ collection: 'user.meal', record: { food: 'Apple', amount: '', calories: null, meal: ['Lunch'] }, clear: '/draft' });
    });

    it('shows tabs, a template’s items, and a chart: drawn by the host, or a small table without', async () => {
        const drawn: string[] = [];
        const { element } = mount(WEIGHT, { timeZone: 'UTC', drawDiagram: async (source: string) => (drawn.push(source), { svg: '<svg data-chart="yes"></svg>' }) });
        await settle();
        expect(drawn[0]).toBe('xychart-beta\n    title "Weight"\n    x-axis ["1 Dec", "3 Dec"]\n    y-axis "lb"\n    line [182, 181.4]');
        expect(element.querySelector('svg[data-chart="yes"]')).not.toBeNull();
        const tabs = element.querySelectorAll('[role="tab"]');
        expect([...tabs].map((tab) => tab.textContent?.trim())).toEqual(['Chart', 'Log']);
        (tabs[1] as HTMLButtonElement).click();
        await settle();
        expect(element.textContent).toContain('1 Dec: 182 lb');
        expect(element.textContent).toContain('-0.6');
        app?.unmount();
        const plain = mount(WEIGHT, { timeZone: 'UTC' });
        await settle();
        expect(plain.element.querySelector('figure table')?.textContent).toContain('181.4');
    });
});
