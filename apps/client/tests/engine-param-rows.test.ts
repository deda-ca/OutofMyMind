// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, nextTick, reactive, type App } from 'vue';
import type { LlamaParam } from '@jarvis/api';
import EngineParamRows from '../src/pages/ai/EngineParamRows.vue';
import { modelsText } from '../src/pages/ai/common/models-text.ts';

// The settings rows of the models dialog (docs/engines.md, llama.cpp models; docs/engine-plugins.md): headers, the On/Off button, and
// moving rows by dragging the handle or with the arrow keys. jsdom has no drag and drop, so the events are made by hand.

let app: App | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
    app?.unmount();
    host?.remove();
    app = host = null;
});

const setting = (key: string, value = '', enabled = true): LlamaParam => ({ key, value, enabled });
const header = (name: string): LlamaParam => ({ key: '', value: name, enabled: true, header: true });

function mount(initial: LlamaParam[]): { params: LlamaParam[]; root: HTMLElement } {
    const params = reactive(initial);
    host = document.createElement('div');
    document.body.append(host);
    app = createApp(EngineParamRows, { params, issues: {}, prefix: 'global', text: modelsText('llamacpp') });
    app.mount(host);
    return { params, root: host };
}

/** A drag event, with the part of `dataTransfer` the component uses. */
function dragEvent(type: string): Event {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { effectAllowed: '', dropEffect: '', setData() {}, setDragImage() {} } });
    return event;
}

const rows = (root: HTMLElement) => [...root.querySelectorAll('tbody tr')] as HTMLElement[];
const order = (params: LlamaParam[]) => params.map((param) => (param.header ? `# ${param.value}` : param.key));

describe('EngineParamRows', () => {
    it('shows a setting with its argument, value and an On button, and a header with just its name', () => {
        const { root } = mount([header('GPU'), setting('ctx-size', '8192')]);
        const [headerRow, settingRow] = rows(root);
        expect(headerRow!.querySelectorAll('input[type="text"]')).toHaveLength(1);
        expect((headerRow!.querySelector('input[type="text"]') as HTMLInputElement).value).toBe('GPU');
        expect(headerRow!.querySelector('.llama-toggle')).toBeNull();
        const inputs = settingRow!.querySelectorAll('input[type="text"]') as NodeListOf<HTMLInputElement>;
        expect([inputs[0]!.value, inputs[1]!.value]).toEqual(['ctx-size', '8192']);
        expect(settingRow!.querySelector('.llama-toggle')?.textContent?.trim()).toBe('On');
        // The handle comes first, and the delete button last.
        expect(settingRow!.firstElementChild!.querySelector('.llama-handle')).not.toBeNull();
        expect(settingRow!.lastElementChild!.querySelector('button')?.getAttribute('aria-label')).toBe('Remove this setting');
    });

    it('turns a setting on and off with its button, keeping it in the list', async () => {
        const { params, root } = mount([setting('temp', '0.6')]);
        const button = root.querySelector('.llama-toggle') as HTMLButtonElement;
        expect(button.getAttribute('aria-pressed')).toBe('true');
        button.click();
        await nextTick();
        expect(params[0]!.enabled).toBe(false);
        expect(button.textContent?.trim()).toBe('Off');
        expect(button.getAttribute('aria-pressed')).toBe('false');
        button.click();
        await nextTick();
        expect(params[0]!.enabled).toBe(true);
        expect(params).toHaveLength(1);
    });

    it('fades the whole row of a setting that is off, and never a header or a setting that is on', async () => {
        const { params, root } = mount([header('G'), setting('a'), setting('b', '1', false)]);
        const faded = () => rows(root).map((row) => row.classList.contains('llama-off'));
        expect(faded()).toEqual([false, false, true]);
        (rows(root)[1]!.querySelector('.llama-toggle') as HTMLButtonElement).click();
        await nextTick();
        expect(faded()).toEqual([false, true, true]);
        (rows(root)[2]!.querySelector('.llama-toggle') as HTMLButtonElement).click();
        await nextTick();
        expect(faded()).toEqual([false, true, false]);
        // Faded is not disabled: its fields stay editable.
        expect((rows(root)[1]!.querySelector('input[type="text"]') as HTMLInputElement).disabled).toBe(false);
        expect(params[1]!.enabled).toBe(false);
    });

    it('adds a header and a setting at the end', async () => {
        const { params, root } = mount([setting('a')]);
        const [addSetting, addHeader] = [...root.querySelectorAll('.d-flex > button')] as HTMLButtonElement[];
        addHeader!.click();
        addSetting!.click();
        await nextTick();
        expect(params).toEqual([setting('a'), header(''), setting('')]);
    });

    it('moves a row to where its handle is dropped, down and up', async () => {
        const { params, root } = mount([setting('a'), setting('b'), header('H'), setting('c')]);
        const drag = async (from: number, to: number) => {
            const list = rows(root);
            list[from]!.querySelector('.llama-handle')!.dispatchEvent(dragEvent('dragstart'));
            const over = dragEvent('dragover');
            list[to]!.dispatchEvent(over);
            expect(over.defaultPrevented).toBe(true);
            await nextTick();
            // The line shows below the target when moving down, above when moving up.
            expect(list[to]!.classList.contains(from < to ? 'llama-drop-below' : 'llama-drop-above')).toBe(true);
            list[to]!.dispatchEvent(dragEvent('drop'));
            await nextTick();
        };
        await drag(0, 2);
        expect(order(params)).toEqual(['b', '# H', 'a', 'c']);
        await drag(3, 0);
        expect(order(params)).toEqual(['c', 'b', '# H', 'a']);
        expect(rows(root).some((row) => row.className.includes('llama-drop') || row.className.includes('llama-dragging'))).toBe(false);
    });

    it('keeps each row with its own inputs when rows move', async () => {
        const { params, root } = mount([setting('a', '1'), setting('b', '2')]);
        const first = rows(root)[0]!;
        first.querySelector('.llama-handle')!.dispatchEvent(dragEvent('dragstart'));
        rows(root)[1]!.dispatchEvent(dragEvent('dragover'));
        rows(root)[1]!.dispatchEvent(dragEvent('drop'));
        await nextTick();
        expect(order(params)).toEqual(['b', 'a']);
        // The element that held "a" is now the second row.
        expect(rows(root)[1]).toBe(first);
    });

    it('ignores a drop that is not one of its own rows being dragged', async () => {
        const { params, root } = mount([setting('a'), setting('b')]);
        const over = dragEvent('dragover');
        rows(root)[1]!.dispatchEvent(over);
        expect(over.defaultPrevented).toBe(false);
        rows(root)[1]!.dispatchEvent(dragEvent('drop'));
        await nextTick();
        expect(order(params)).toEqual(['a', 'b']);
    });

    it('moves a row with the arrow keys, and not past either end', async () => {
        const { params, root } = mount([setting('a'), setting('b'), setting('c')]);
        const key = async (index: number, name: string) => {
            rows(root)
                [index]!.querySelector('.llama-handle')!
                .dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
            await nextTick();
        };
        await key(0, 'ArrowDown');
        expect(order(params)).toEqual(['b', 'a', 'c']);
        await key(2, 'ArrowUp');
        expect(order(params)).toEqual(['b', 'c', 'a']);
        await key(0, 'ArrowUp');
        await key(2, 'ArrowDown');
        expect(order(params)).toEqual(['b', 'c', 'a']);
    });
});
