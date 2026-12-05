import fs from 'node:fs';
import path from 'node:path';
import Ajv2020Module from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { describe, expect, it } from 'vitest';

import { validateSurface, type Profile, type Surface } from '../core/index.ts';
import { BAD, GOOD } from './fixtures/surfaces.ts';

// The official schemas check this package's (docs/a2ui.md, Validation): the vendored A2UI 1.0 JSON Schemas, through Ajv
// (2020-12), must accept every surface the zod accepts, and refuse what it refuses for the spec's own reasons; and
// catalog/jarvis.json must be a valid catalog definition. So the package can't drift from A2UI 1.0 without a test failing.

const root = path.join(import.meta.dirname, '..');
const read = (file: string) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')) as Record<string, unknown>;
const SPEC = 'https://a2ui.org/specification/v1_0/';

// Ajv and ajv-formats are CommonJS: their default export is the module, the class on it.
type AjvInstance = { addSchema(schema: object): unknown; getSchema(id: string): ((data: unknown) => boolean) & { errors?: unknown[] | null } };
const Ajv2020 = ((Ajv2020Module as unknown as { default?: unknown }).default ?? Ajv2020Module) as new (options: object) => AjvInstance;
const addFormats = ((addFormatsModule as unknown as { default?: unknown }).default ?? addFormatsModule) as (ajv: AjvInstance) => void;

/** Ajv with the spec's schemas; `catalog` stands in as `catalog.json`, the one the messages refer to. */
function validator(catalog: Record<string, unknown>) {
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    addFormats(ajv);
    ajv.addSchema(read('spec/v1_0/common_types.json'));
    ajv.addSchema({ ...catalog, $id: `${SPEC}catalog.json` });
    ajv.addSchema(read('spec/v1_0/catalog_definition.json'));
    ajv.addSchema(read('spec/v1_0/agent_to_renderer.json'));
    ajv.addSchema(read('spec/v1_0/renderer_to_agent.json'));
    return ajv;
}

const jarvis = read('catalog/jarvis.json');
const basic = read('spec/v1_0/catalogs/basic/v1/catalog.json');

describe('the vendored A2UI 1.0 schemas', () => {
    it('are the files NOTICE names, unchanged in shape', () => {
        for (const file of ['agent_to_renderer', 'renderer_to_agent', 'common_types', 'catalog_definition']) expect(read(`spec/v1_0/${file}.json`).$id).toBe(`${SPEC}${file}.json`);
        expect(basic.catalogId).toBe(`${SPEC}catalogs/basic/catalog.json`);
        const notice = fs.readFileSync(path.join(root, 'NOTICE'), 'utf8');
        expect(notice).toMatch(/commit [0-9a-f]{40}/);
        expect(fs.readFileSync(path.join(root, 'LICENSE-A2UI'), 'utf8')).toContain('Apache License');
    });

    it('accept the basic catalog as a catalog definition (the validator is wired right)', () => {
        const ajv = validator(basic);
        const check = ajv.getSchema(`${SPEC}catalog_definition.json`)!;
        expect(check(basic), JSON.stringify(check.errors?.slice(0, 3))).toBe(true);
    });
});

describe('catalog/jarvis.json', () => {
    it('is a valid catalog definition, protocol 1.0, id jarvis:catalog/1', () => {
        const ajv = validator(jarvis);
        const check = ajv.getSchema(`${SPEC}catalog_definition.json`)!;
        expect(check(jarvis), JSON.stringify(check.errors?.slice(0, 3))).toBe(true);
        expect(jarvis.protocolVersion).toBe('1.0');
        expect(jarvis.catalogId).toBe('jarvis:catalog/1');
    });

    it('copies the basic catalog’s definitions word for word, but Icon’s svgPath and openUrl', () => {
        const ours = jarvis.components as Record<string, unknown>;
        const theirs = basic.components as Record<string, unknown>;
        for (const name of ['Text', 'Row', 'Column', 'List', 'Card', 'Tabs', 'Divider', 'Button', 'TextField', 'CheckBox', 'ChoicePicker', 'Slider', 'DateTimeInput'])
            expect(ours[name]).toEqual(theirs[name]);
        expect(JSON.stringify(ours.Icon)).not.toContain('svgPath');
        const functions = jarvis.functions as Record<string, unknown>;
        expect(functions.openUrl).toBeUndefined();
        for (const name of ['required', 'regex', 'formatString', 'pluralize', 'not']) expect(functions[name]).toEqual((basic.functions as Record<string, unknown>)[name]);
        for (const name of ['Image', 'Video', 'AudioPlayer', 'Modal']) expect(ours[name]).toBeUndefined();
    });
});

describe('fixtures: both validators agree', () => {
    const ajv = validator(jarvis);
    const message = ajv.getSchema(`${SPEC}agent_to_renderer.json`)!;

    for (const fixture of GOOD) {
        it(`accepts ${fixture.name} (${fixture.profile})`, () => {
            expect(validateSurface(fixture.surface as unknown as Surface, { profile: fixture.profile as Profile, collections: fixture.collections })).toEqual([]);
            const ok = message({ version: '1.0', createSurface: fixture.surface });
            expect(ok, JSON.stringify(message.errors?.slice(0, 3))).toBe(true);
        });
    }

    for (const fixture of BAD) {
        it(`refuses ${fixture.name}`, () => {
            const errors = validateSurface(fixture.surface as unknown as Surface, { profile: fixture.profile as Profile, collections: fixture.collections });
            expect(errors.length).toBeGreaterThan(0);
            expect(errors[0]!.message).toMatch(fixture.expect);
            // What the spec itself refuses (a schema matter, not a rule of Jarvis's), Ajv refuses too.
            if (fixture.spec === 'refuses') expect(message({ version: '1.0', createSurface: fixture.surface })).toBe(false);
        });
    }
});

describe('renderer to agent', () => {
    it('an action and a validation error, as the package makes them, pass renderer_to_agent.json', () => {
        const ajv = validator(jarvis);
        const check = ajv.getSchema(`${SPEC}renderer_to_agent.json`)!;
        const action = {
            version: '1.0',
            action: { name: 'submit', surfaceId: 'form_c1', sourceComponentId: 'form_submit', timestamp: '2026-12-05T10:00:00.000Z', context: { a: 1 }, userMessage: 'Log it' }
        };
        expect(check(action), JSON.stringify(check.errors)).toBe(true);
        const error = { version: '1.0', error: { code: 'VALIDATION_FAILED', surfaceId: 'form_c1', path: '/components/1/options', message: 'needs an option' } };
        expect(check(error), JSON.stringify(check.errors)).toBe(true);
        const call = {
            version: '1.0',
            callAgentFunction: { surfaceId: 'view_1', functionCallId: 'c3', callFunction: { '@call': 'deleteRecord', catalogId: 'jarvis:catalog/1', args: { collection: 'user.meal', id: 5 } } }
        };
        expect(check(call), JSON.stringify(check.errors)).toBe(true);
    });
});
