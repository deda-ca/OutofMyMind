import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CalculatorProvider, ClockProvider, FilesProvider, evaluate, formatNumber, moveNotesFolder, type ToolProvider } from '../../src/tools/index.ts';

// The built-in tools (docs/tools.md, Built-in tools), called as the model would: arguments as an object, unchecked.

const signal = new AbortController().signal;

/** Runs a provider's tool by name. */
async function run(provider: ToolProvider, tool: string, args: Record<string, unknown>) {
    const found = provider.tools().find((item) => item.name === tool);
    if (!found) throw new Error(`No tool ${tool}`);
    const outcome = await found.run(args, { signal });
    return { text: outcome.text, isError: outcome.isError ?? false };
}

describe('Calculator', () => {
    it('works out expressions with the usual precedence', () => {
        expect(evaluate('1 + 2 * 3')).toBe(7);
        expect(evaluate('(1 + 2) * 3')).toBe(9);
        expect(evaluate('2 ^ 3 ^ 2')).toBe(512);
        expect(evaluate('-2 ^ 2')).toBe(-4);
        expect(evaluate('10 % 4')).toBe(2);
        expect(evaluate('0.15 * 80')).toBeCloseTo(12);
        expect(evaluate('sqrt(16) + abs(-3) + round(2.345, 2)')).toBeCloseTo(9.35);
        expect(evaluate('max(1, 5, 3) - min(4, 2)')).toBe(3);
        expect(evaluate('2 × 3 ÷ 4')).toBe(1.5);
        expect(evaluate('2 ** 10')).toBe(1024);
        expect(evaluate('1_000 * 1e3')).toBe(1_000_000);
        expect(evaluate('pi')).toBeCloseTo(Math.PI);
        expect(evaluate('-(-3)')).toBe(3);
    });

    it('refuses what it cannot work out, saying where', () => {
        expect(() => evaluate('1 / 0')).toThrow(/Division by zero/);
        expect(() => evaluate('2 +')).toThrow(/ends too soon/);
        expect(() => evaluate('(1 + 2')).toThrow(/not closed/);
        expect(() => evaluate('foo(2)')).toThrow(/not a function/);
        expect(() => evaluate('sqrt(1, 2)')).toThrow(/takes 1 argument/);
        expect(() => evaluate('1 2')).toThrow(/Unexpected "2"/);
        expect(() => evaluate('process.exit()')).toThrow();
        expect(() => evaluate('sqrt(-1)')).toThrow(/no finite answer/);
    });

    it('formats results for the model', () => {
        expect(formatNumber(12)).toBe('12');
        expect(formatNumber(0.1 + 0.2)).toBe('0.3');
        expect(formatNumber(1 / 3)).toBe('0.333333333333');
    });

    it('is a tool, and its failures are results', async () => {
        const provider = new CalculatorProvider();
        expect(await run(provider, 'calculate', { expression: '1200 * 0.15' })).toEqual({ text: '1200 * 0.15 = 180', isError: false });
        expect(await run(provider, 'calculate', { expression: '1/0' })).toMatchObject({ isError: true, text: expect.stringContaining('Division by zero') });
        expect(await run(provider, 'calculate', {})).toMatchObject({ isError: true, text: expect.stringContaining('expression') });
        // The JSON schema the model sees.
        expect(provider.tools()[0]!.parameters).toMatchObject({ type: 'object', properties: { expression: { type: 'string' } }, required: ['expression'] });
        expect(provider.tools()[0]!.parameters).not.toHaveProperty('$schema');
    });
});

describe('Clock', () => {
    const provider = new ClockProvider(() => new Date('2026-12-01T15:04:05Z'));

    it('tells the time here or in a time zone', async () => {
        expect((await run(provider, 'now', { timeZone: 'Asia/Tokyo' })).text).toMatch(/Wednesday,? 2 December 2026.*00:04:05.*\(Asia\/Tokyo\)/);
        expect((await run(provider, 'now', {})).isError).toBe(false);
        expect(await run(provider, 'now', { timeZone: 'Mars/Olympus' })).toMatchObject({ isError: true, text: expect.stringContaining('not a time zone') });
    });

    it('counts the days between dates', async () => {
        expect((await run(provider, 'days_between', { from: '2026-12-01', to: '2026-12-25' })).text).toBe('24 days from 2026-12-01 (Tuesday) to 2026-12-25 (Friday).');
        expect((await run(provider, 'days_between', { from: '2026-03-02', to: '2026-03-01' })).text).toMatch(/^-1 day /);
        expect(await run(provider, 'days_between', { from: '2026-02-30', to: '2026-03-01' })).toMatchObject({ isError: true, text: expect.stringContaining('not a day') });
        expect(await run(provider, 'days_between', { from: 'tomorrow', to: '2026-03-01' })).toMatchObject({ isError: true });
    });
});

describe('Files', () => {
    let dir: string;
    let files: FilesProvider;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-files-'));
        files = new FilesProvider(path.join(dir, 'files'));
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('says what each tool does: reading, writing, deleting, nothing external', () => {
        expect(files.tools().map((tool) => [tool.name, tool.effect, tool.external])).toEqual([
            ['list', 'read', false],
            ['read', 'read', false],
            ['search', 'read', false],
            ['write', 'write', false],
            ['append', 'write', false],
            ['delete', 'destructive', false]
        ]);
    });

    it('writes, appends on a new line, reads, lists, searches and deletes', async () => {
        expect((await run(files, 'list', {})).text).toBe('There are no files yet.');
        expect((await run(files, 'write', { path: 'shopping', content: '# Shopping\n- milk' })).text).toBe('Created shopping.md (2 lines).');
        // The model left no newline at the end; the next line still starts on its own.
        fs.writeFileSync(path.join(dir, 'files/shopping.md'), '# Shopping\n- milk');
        expect((await run(files, 'append', { path: 'shopping.md', content: '- eggs' })).text).toBe('Added 1 line to shopping.md.');
        expect(fs.readFileSync(path.join(dir, 'files/shopping.md'), 'utf8')).toBe('# Shopping\n- milk\n- eggs\n');
        expect((await run(files, 'read', { path: 'shopping' })).text).toBe('shopping.md:\n# Shopping\n- milk\n- eggs\n');

        await run(files, 'append', { path: 'recipes/soup', content: 'Leek and potato: 2 leeks, 3 potatoes.' });
        // Any text file, not only Markdown.
        await run(files, 'write', { path: 'budget.csv', content: 'item,cost\nmilk,2' });
        expect((await run(files, 'list', {})).text).toMatch(/^3 files:\n- budget\.csv .*\n- recipes\/soup\.md .*\n- shopping\.md /);
        expect((await run(files, 'list', { folder: 'recipes' })).text).toMatch(/^1 file:\n- recipes\/soup\.md/);
        expect((await run(files, 'search', { query: 'EGGS' })).text).toBe('shopping.md:3: - eggs');
        expect((await run(files, 'search', { query: 'soup' })).text).toBe('recipes/soup.md: (the name matches)');
        expect((await run(files, 'search', { query: 'bread' })).text).toBe('No file has "bread".');
        expect((await run(files, 'write', { path: 'shopping', content: '' })).text).toBe('Replaced shopping.md (1 lines).');

        expect((await run(files, 'delete', { path: 'budget.csv' })).text).toBe('Deleted budget.csv.');
        expect(fs.existsSync(path.join(dir, 'files/budget.csv'))).toBe(false);
        expect(await run(files, 'delete', { path: 'budget.csv' })).toMatchObject({ isError: true, text: expect.stringContaining('There is no file') });
        expect(await run(files, 'delete', { path: 'recipes/' })).toMatchObject({ isError: true });
        expect(fs.existsSync(path.join(dir, 'files/recipes/soup.md'))).toBe(true);
    });

    it('never leaves the files folder', async () => {
        fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'secret.md'), 'secret');
        fs.symlinkSync(dir, path.join(dir, 'files/out'));
        for (const bad of ['../secret', '/etc/passwd', 'a/../../secret', 'out/secret', '.hidden', 'a/.git/config']) {
            const read = await run(files, 'read', { path: bad });
            expect(read.isError, bad).toBe(true);
            expect(read.text).not.toContain('secret\n');
            expect((await run(files, 'write', { path: bad, content: 'x' })).isError, bad).toBe(true);
            expect((await run(files, 'delete', { path: bad })).isError, bad).toBe(true);
        }
        expect(fs.readFileSync(path.join(dir, 'secret.md'), 'utf8')).toBe('secret');
        // The link isn't followed when listing either.
        expect((await run(files, 'list', {})).text).toBe('There are no files yet.');
    });

    it('says when a file is missing, too big, or not text', async () => {
        expect(await run(files, 'read', { path: 'nope' })).toMatchObject({ isError: true, text: expect.stringContaining('There is no file "nope.md"') });
        expect(await run(files, 'write', { path: 'big', content: 'x'.repeat(300 * 1024) })).toMatchObject({ isError: true });
        fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'files/photo.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x10]));
        expect(await run(files, 'read', { path: 'photo.jpg' })).toMatchObject({ isError: true, text: 'photo.jpg is not a text file.' });
        expect(await run(files, 'append', { path: 'photo.jpg', content: 'x' })).toMatchObject({ isError: true });
    });

    it('takes over the notes folder of the first version, once', async () => {
        fs.mkdirSync(path.join(dir, 'notes'));
        fs.writeFileSync(path.join(dir, 'notes/todo.md'), '- one');
        expect(await moveNotesFolder(path.join(dir, 'notes'), path.join(dir, 'files'))).toBe(true);
        expect((await run(files, 'read', { path: 'todo' })).text).toBe('todo.md:\n- one');
        // There is a files folder now: a notes folder made since is left alone.
        fs.mkdirSync(path.join(dir, 'notes'));
        expect(await moveNotesFolder(path.join(dir, 'notes'), path.join(dir, 'files'))).toBe(false);
    });
});
