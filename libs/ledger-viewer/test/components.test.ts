// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, h, nextTick, ref, type App, type Component } from 'vue';

import { httpSource, type CollectionsView, type ViewerSource } from '../api/index.ts';
import ChangeList from '../client/ChangeList.vue';
import ChangeView from '../client/ChangeView.vue';
import CollectionList from '../client/CollectionList.vue';
import HealthView from '../client/HealthView.vue';
import JsonTree from '../client/JsonTree.vue';
import LedgerViewer from '../client/LedgerViewer.vue';
import RecordTable from '../client/RecordTable.vue';
import RecordView from '../client/RecordView.vue';
import SchemaView from '../client/SchemaView.vue';
import type { ViewerLocation } from '../client/location.ts';
import { createViewer, viewerHandler } from '../server/index.ts';
import { jarvisMask, sample, SECRETS, type Sample } from './helpers.ts';

// The components (docs/ledger-viewer.md, Order of work, step 5), each on httpSource over a stub: the handler, called
// in-process, its requests recorded.

let app: App | null = null;

afterEach(() => {
    app?.unmount();
    app = null;
    document.body.innerHTML = '';
});

async function settle(): Promise<void> {
    for (let k = 0; k < 10; k++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        await nextTick();
    }
}

async function setup(): Promise<{ s: Sample; source: ViewerSource; asked: string[]; view: CollectionsView }> {
    const s = await sample(undefined, 12, { bytes: false });
    const handle = viewerHandler(createViewer({ db: s.db, mask: jarvisMask, meta: { columns: ['by', 'action'], filters: ['by'] } }));
    const asked: string[] = [];
    const source = httpSource(async (path, query) => {
        asked.push(`${path}?${new URLSearchParams(query)}`);
        const answer = await handle({ method: 'GET', path, query });
        if (answer.status !== 200) throw new Error((answer.body as { error: string }).error);
        return answer.body;
    });
    return { s, source, asked, view: await source.collections() };
}

/** Mounts a component with a location kept as a v-model; returns the element and the location. */
function mount(component: Component, props: Record<string, unknown>, start: ViewerLocation = { view: 'overview' }) {
    const location = ref<ViewerLocation>(start);
    const element = document.createElement('div');
    document.body.appendChild(element);
    app = createApp({ render: () => h(component, { ...props, modelValue: location.value, 'onUpdate:modelValue': (next: ViewerLocation) => (location.value = next) }) });
    app.mount(element);
    return { element, location };
}

describe('components', () => {
    it('CollectionList: the list and the table, and choosing one', async () => {
        const { view } = await setup();
        const { element, location } = mount(CollectionList, { view });
        expect(element.textContent).toContain('system.collection');
        expect(element.textContent).toContain('app.item');
        expect(element.querySelectorAll('.fa-lock').length).toBeGreaterThan(0);
        const item = [...element.querySelectorAll('button')].find((button) => button.textContent?.includes('app.item'))!;
        item.click();
        await nextTick();
        expect(location.value).toEqual({ view: 'records', collection: 'app.item' });
        const changes = [...element.querySelectorAll('button')].find((button) => button.textContent?.includes('system.change'))!;
        changes.click();
        await nextTick();
        expect(location.value).toEqual({ view: 'changes' });
        app!.unmount();
        const table = mount(CollectionList, { view, mode: 'table' });
        expect(table.element.querySelector('table')).not.toBeNull();
        expect(table.element.textContent).toContain('listId → app.list');
    });

    it('RecordTable: rows from the headers, a page by cursor, a click opens one, previews off until switched on', async () => {
        const { s, source, asked, view } = await setup();
        localStorage.removeItem('ledgerViewer.previews');
        const { element, location } = mount(RecordTable, { source, view }, { view: 'records', collection: 'app.item', order: 'asc' });
        await settle();
        expect(asked.at(-1)).toBe('/collections/app.item/records?order=asc');
        const rows = element.querySelectorAll('tbody tr');
        expect(rows).toHaveLength(11);
        expect(element.textContent).not.toContain('Item 0');
        (rows[0] as HTMLElement).click();
        await nextTick();
        expect(location.value.id).toBe(s.ids.items[0]);
        const toggle = element.querySelector<HTMLInputElement>('input[role="switch"]')!;
        toggle.checked = true;
        toggle.dispatchEvent(new Event('change'));
        await settle();
        expect(asked.at(-1)).toBe('/collections/app.item/records?order=asc&previews=1');
        expect(element.textContent).toContain('Item 0, changed');
        expect(localStorage.getItem('ledgerViewer.previews')).toBe('1');
    });

    it('RecordTable: a filter, and a masked one refused with the host’s words', async () => {
        const { source, view } = await setup();
        const { element } = mount(
            RecordTable,
            { source, view, describe: (error: unknown) => `Refused: ${(error as Error).message}` },
            {
                view: 'records',
                collection: 'auth.user',
                filter: { kind: 'contains', text: 'scrypt' }
            }
        );
        await settle();
        expect(element.querySelector('.alert')?.textContent).toBe('Refused: masked');
    });

    it('RecordView: the value as a tree, masked values as such, its versions and a compare', async () => {
        const { s, source, view } = await setup();
        const { element } = mount(RecordView, { source, view }, { view: 'records', collection: 'settings.section', id: s.ids.settings });
        await settle();
        // Folded below two levels: every fold opened.
        for (let round = 0; round < 5; round++) {
            for (const button of element.querySelectorAll<HTMLElement>('button[aria-expanded="false"]')) button.click();
            await nextTick();
        }
        const text = element.textContent ?? '';
        expect(text).toContain('npx');
        expect(text).toContain('TOKEN');
        expect(text).toContain('masked');
        for (const secret of SECRETS) expect(text).not.toContain(secret);
        app!.unmount();
        const item = mount(RecordView, { source, view }, { view: 'records', collection: 'app.item', id: s.ids.items[0] });
        await settle();
        expect(item.element.textContent).toContain('Item 0, changed');
        const versionsTab = [...item.element.querySelectorAll('.nav-link')].find((tab) => tab.textContent?.includes('Versions')) as HTMLElement;
        versionsTab.click();
        await settle();
        expect(item.element.textContent).toContain('jarvis');
        item.element.querySelector('form')!.dispatchEvent(new Event('submit'));
        await settle();
        expect(item.element.textContent).toContain('text');
        expect(item.element.textContent).toContain('+ "Item 0, changed"');
    });

    it('RecordView: a purged record is its purge only', async () => {
        const { s, source, view } = await setup();
        const { element } = mount(RecordView, { source, view }, { view: 'records', collection: 'app.thing', id: s.ids.purged });
        await settle();
        expect(element.textContent).toMatch(/Purged in change \d+/);
        expect(element.textContent).not.toContain('forget me');
    });

    it('ChangeList and ChangeView: the host’s columns, marks, a change’s records, the host’s links', async () => {
        const { s, source, view } = await setup();
        const link = (target: { meta: string; value: unknown } | { change: number }) =>
            'change' in target ? `/history/${target.change}` : target.meta === 'conversationId' ? `/conversation/${target.value}` : null;
        const list = mount(ChangeList, { source, view, link }, { view: 'changes' });
        await settle();
        expect(list.element.textContent).toContain('owner');
        expect(list.element.textContent).toContain('purge');
        (list.element.querySelector('tbody tr') as HTMLElement).click();
        await nextTick();
        expect(list.location.value.change).toBeDefined();
        app!.unmount();
        const [byJarvis] = await s.db.listChanges({ test: (meta) => meta?.by === 'jarvis' });
        const change = mount(ChangeView, { source, view, link }, { view: 'changes', change: byJarvis.id });
        await settle();
        expect(change.element.textContent).toContain('inserted');
        expect(change.element.querySelector(`a[href="/history/${byJarvis.id}"]`)).not.toBeNull();
        expect(change.element.querySelector('a[href="/conversation/7"]')).not.toBeNull();
    });

    it('SchemaView and HealthView', async () => {
        const { source, view } = await setup();
        const schema = mount(SchemaView, { source, view }, { view: 'schema', collection: 'app.note' });
        await settle();
        expect(schema.element.textContent).toContain('Schema of app.note');
        expect(schema.element.textContent).toContain('history');
        app!.unmount();
        const health = mount(HealthView, { source, view });
        await settle();
        expect(health.element.textContent).toContain('No damage found');
        expect(health.element.textContent).toContain('Check is not available here.');
    });

    it('JsonTree: folded below two levels; a fold opens', async () => {
        const element = document.createElement('div');
        document.body.appendChild(element);
        app = createApp({ render: () => h(JsonTree, { value: { a: { b: { c: 'deep' } }, when: { $date: '2026-12-04T14:03:11.000Z' } } }) });
        app.mount(element);
        await nextTick();
        expect(element.textContent).not.toContain('deep');
        expect(element.querySelector('[title="2026-12-04T14:03:11.000Z"]')).not.toBeNull();
        const closed = [...element.querySelectorAll('button')].find((button) => button.getAttribute('aria-expanded') === 'false')!;
        closed.click();
        await nextTick();
        expect(element.textContent).toContain('deep');
    });

    it('LedgerViewer: all of it, kept in the hash', async () => {
        const { source } = await setup();
        window.location.hash = '#view=records&c=app.list';
        const element = document.createElement('div');
        document.body.appendChild(element);
        app = createApp({ render: () => h(LedgerViewer, { source }) });
        app.mount(element);
        await settle();
        expect(element.textContent).toContain('Collections');
        expect(element.querySelectorAll('tbody tr').length).toBeGreaterThan(0);
        const health = [...element.querySelectorAll('.nav-link')].find((tab) => tab.textContent?.includes('Health')) as HTMLElement;
        health.click();
        await settle();
        expect(window.location.hash).toBe('#view=health');
        expect(element.textContent).toContain('File size');
    });
});
