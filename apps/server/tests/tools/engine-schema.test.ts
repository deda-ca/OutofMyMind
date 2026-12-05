import { describe, expect, it } from 'vitest';
import z from 'zod';

import { engineSchema } from '../../src/tools/toolset.ts';

/** Whether a JSON schema holds a `false` schema anywhere llama.cpp would read one. */
function hasFalseItems(schema: unknown): boolean {
    if (Array.isArray(schema)) return schema.some(hasFalseItems);
    if (!schema || typeof schema !== 'object') return false;
    return Object.entries(schema).some(([key, value]) => (key === 'items' && value === false) || hasFalseItems(value));
}

describe('tool schemas as engines take them', () => {
    it('writes a tuple as prefixItems with maxItems, not items: false', () => {
        const raw = z.toJSONSchema(z.object({ sort: z.tuple([z.string(), z.enum(['asc', 'desc'])]).optional() }), { io: 'input' });
        expect(hasFalseItems(raw)).toBe(true);
        const safe = engineSchema(raw) as { properties: { sort: Record<string, unknown> } };
        expect(hasFalseItems(safe)).toBe(false);
        expect(safe.properties.sort.prefixItems).toHaveLength(2);
        expect(safe.properties.sort.maxItems).toBe(2);
        expect(hasFalseItems(raw)).toBe(true); // the tool's own schema is left as it was
    });

    it('leaves additionalProperties: false alone', () => {
        const safe = engineSchema({ type: 'object', additionalProperties: false, properties: {} }) as Record<string, unknown>;
        expect(safe.additionalProperties).toBe(false);
    });
});
