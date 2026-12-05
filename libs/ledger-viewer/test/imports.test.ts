import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The package stands alone (docs/ledger-viewer.md, The package): its parts import only what the table allows, and
// nothing anywhere is Jarvis's, so it could leave with ledger-db for a repository of its own.

const root = path.join(import.meta.dirname, '..');

/** Each import of a part's files: [file, what it imports, a type import only]. */
function importsOf(part: string): [string, string, boolean][] {
    const out: [string, string, boolean][] = [];
    for (const file of fs.readdirSync(path.join(root, part), { recursive: true }) as string[]) {
        if (!/\.(ts|vue)$/.test(file)) continue;
        const text = fs.readFileSync(path.join(root, part, file), 'utf8');
        for (const match of text.matchAll(/^\s*(?:import|export)\s+(type\s+)?(?:[^'";]*?\s+from\s+)?'([^']+)'/gm)) out.push([`${part}/${file}`, match[2], !!match[1]]);
    }
    return out;
}

describe('the package’s imports', () => {
    it('server/: ledger-db, zod, api/, Node’s built-ins; no Vue, no framework', () => {
        expect(importsOf('server').map(([, from]) => from)).toEqual(expect.arrayContaining(['@jarvis/ledger-db', 'zod', 'node:fs', '../api/index.ts']));
        expect(importsOf('client').map(([, from]) => from)).toEqual(expect.arrayContaining(['vue', '../api/index.ts', '../i18n/en.ts']));
        for (const [file, from] of importsOf('server')) expect(from, `${file}: ${from}`).toMatch(/^(node:|zod$|@jarvis\/ledger-db$|\.\/|\.\.\/api\/)/);
    });

    it('api/: nothing but its own files', () => {
        for (const [file, from] of importsOf('api')) expect(from, `${file}: ${from}`).toMatch(/^\.\//);
    });

    it('client/: Vue, api/ and i18n/; the database never, Node never', () => {
        for (const [file, from] of importsOf('client')) expect(from, `${file}: ${from}`).toMatch(/^(vue$|\.\/|\.\.\/api\/|\.\.\/i18n\/)/);
    });

    it('i18n/: nothing', () => {
        expect(importsOf('i18n')).toEqual([]);
    });

    it('depends on ledger-db alone, with zod and vue as peers', () => {
        const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
        expect(Object.keys(pkg.dependencies)).toEqual(['@jarvis/ledger-db']);
        expect(Object.keys(pkg.peerDependencies).sort()).toEqual(['vue', 'zod']);
    });

    it('names nothing of Jarvis', () => {
        for (const part of ['server', 'api', 'client', 'i18n']) {
            for (const [file, from] of importsOf(part)) expect(from, `${file}: ${from}`).not.toMatch(/@jarvis\/(shared|api|client|server|plugin)/);
        }
    });
});
