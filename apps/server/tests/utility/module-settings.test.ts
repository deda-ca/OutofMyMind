import { describe, expect, it } from 'vitest';

import { setModuleEnabled } from '../../src/utility/module-settings.ts';

describe('setModuleEnabled', () => {
    it('sets modules.<id>.enabled, making the sections when missing, and keeps the comments and the other settings', () => {
        const text = '{\n    // The owner.\n    "auth": { "user": { "email": "a@b.c" } },\n    "modules": {\n        // Mine.\n        "mail": { "triage": true }\n    }\n}\n';
        const on = setModuleEnabled(text, 'mail', true)!;
        expect(on).toContain('// The owner.');
        expect(on).toContain('// Mine.');
        expect(on).toMatch(/"mail": \{\s*"triage": true,\s*"enabled": true\s*\}/);
        const off = setModuleEnabled(on, 'telegram', false)!;
        expect(off).toMatch(/"telegram": \{\s*"enabled": false\s*\}/);
        expect(setModuleEnabled('{}', 'web', false)).toMatch(/"modules": \{\s*"web": \{\s*"enabled": false\s*\}\s*\}/);
    });

    it('leaves the text as it is when it already says so', () => {
        const text = '{ "modules": { "web": { "enabled": false } } }';
        expect(setModuleEnabled(text, 'web', false)).toBe(text);
    });

    it('refuses a text that isn’t settings', () => {
        expect(setModuleEnabled('{ "modules": ', 'web', true)).toBeNull();
        expect(setModuleEnabled('[]', 'web', true)).toBeNull();
        expect(setModuleEnabled('{ "modules": [] }', 'web', true)).toBeNull();
        expect(setModuleEnabled('{ "modules": { "web": true } }', 'web', true)).toBeNull();
    });
});
