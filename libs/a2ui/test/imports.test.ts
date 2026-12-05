import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The package stands alone (docs/a2ui.md, The renderer): its parts import only what the table allows, and nothing
// anywhere is Jarvis's (it never imports from apps/ or plugins/), so it could leave for a repository of its own.

const root = path.join(import.meta.dirname, '..');

/** Each import of a part's files: [file, what it imports]. */
function importsOf(part: string): [string, string][] {
    const out: [string, string][] = [];
    for (const file of fs.readdirSync(path.join(root, part), { recursive: true }) as string[]) {
        if (!/\.(ts|vue)$/.test(file)) continue;
        const text = fs.readFileSync(path.join(root, part, file), 'utf8');
        for (const match of text.matchAll(/^\s*(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\s+from\s+)?'([^']+)'/gm)) out.push([`${part}/${file}`, match[1]!]);
        for (const match of text.matchAll(/import\(\s*'([^']+)'\s*\)/g)) out.push([`${part}/${file}`, match[1]!]);
    }
    return out;
}

describe('the package’s imports', () => {
    it('core/: zod and its own files; no Vue, no Node', () => {
        expect(importsOf('core').map(([, from]) => from)).toEqual(expect.arrayContaining(['zod', './types.ts']));
        for (const [file, from] of importsOf('core')) expect(from, `${file}: ${from}`).toMatch(/^(zod$|\.\/)/);
    });

    it('vue/: Vue, core/ and i18n/; Node never, no other framework', () => {
        expect(importsOf('vue').map(([, from]) => from)).toEqual(expect.arrayContaining(['vue']));
        for (const [file, from] of importsOf('vue')) {
            if (from === 'vue') continue;
            expect(from, `${file}: ${from}`).toMatch(/^\./);
            const target = path.relative(root, path.resolve(root, path.dirname(file), from));
            expect(target, `${file}: ${from}`).toMatch(/^(vue|core|i18n)\//);
        }
    });

    it('i18n/: nothing', () => {
        expect(importsOf('i18n')).toEqual([]);
    });

    it('depends on nothing, with zod and vue as peers', () => {
        const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
        expect(pkg.dependencies ?? {}).toEqual({});
        expect(Object.keys(pkg.peerDependencies).sort()).toEqual(['vue', 'zod']);
    });

    it('names nothing of Jarvis, and never reaches into apps/ or plugins/', () => {
        for (const part of ['core', 'vue', 'i18n', 'test']) {
            for (const [file, from] of importsOf(part)) {
                expect(from, `${file}: ${from}`).not.toMatch(/@jarvis\//);
                expect(from, `${file}: ${from}`).not.toMatch(/(^|\/)(apps|plugins)\//);
            }
        }
    });
});
