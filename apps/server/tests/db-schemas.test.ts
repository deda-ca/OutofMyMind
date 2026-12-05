import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import z from 'zod';

import { COLLECTIONS } from '../src/db/collections.ts';

/**
 * Each collection's schema as the file stores it (JSON Schema), at its version, kept in `tests/schemas/<name>.<version>.json`
 * (docs/ledger-db.md, Where the schemas live). A schema whose shape changed without its version raised fails here, so
 * records written before can't be read wrongly. Raise the version (and add a migration unless the change is a field with
 * a default), then write the new snapshot: `UPDATE_SCHEMAS=1 npx vitest run tests/db-schemas.test.ts`.
 */
const DIR = path.join(import.meta.dirname, 'schemas');

describe('the collections’ schemas', () => {
    // A collection of bytes (a file's content) has no schema to keep.
    for (const collection of COLLECTIONS.filter((declaration) => declaration.schema)) {
        const version = collection.version ?? 1;
        it(`${collection.name} is the shape its version ${version} says`, () => {
            const json = z.toJSONSchema(collection.schema!, { io: 'input', unrepresentable: 'any' });
            const file = path.join(DIR, `${collection.name}.${version}.json`);
            const text = `${JSON.stringify(json, null, 4)}\n`;
            if (process.env.UPDATE_SCHEMAS === '1' && !fs.existsSync(file)) {
                fs.mkdirSync(DIR, { recursive: true });
                fs.writeFileSync(file, text);
            }
            expect(fs.existsSync(file), `${collection.name} has no snapshot at version ${version}: raise its version with a migration, then write one with UPDATE_SCHEMAS=1`).toBe(true);
            expect(text, `${collection.name} changed shape at version ${version}: raise its version and add a migration`).toBe(fs.readFileSync(file, 'utf8'));
        });
    }
});
