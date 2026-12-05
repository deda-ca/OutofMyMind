import { describe, expect, it } from 'vitest';
import { COMPONENT_NAMES, validateSurface } from '@jarvis/a2ui';

import { A2UI_EXAMPLES } from '../src/pages/system/a2ui-examples.ts';

// System → A2UI's examples (docs/a2ui.md, What to try): each valid in its profile, and every component of the catalog drawn by one.

describe('the A2UI examples', () => {
    it('are each valid in their profile', () => {
        for (const example of A2UI_EXAMPLES)
            expect(validateSurface(example.surface.createSurface, { profile: example.profile, ...(example.collections ? { collections: example.collections } : {}) }), example.key).toEqual([]);
    });

    it('use every component of Jarvis’s catalog', () => {
        const used = new Set(A2UI_EXAMPLES.flatMap((example) => example.surface.createSurface.components.map((component) => component.component)));
        expect(COMPONENT_NAMES.filter((name) => !used.has(name))).toEqual([]);
    });
});
