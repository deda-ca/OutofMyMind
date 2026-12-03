import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AppError, StatusCode } from '../../src/utility/error.ts';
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

    it('never writes, appends to or deletes a script; reads them (docs/scripts.md, The Files tools and scripts)', async () => {
        fs.mkdirSync(path.join(dir, 'files', 'scripts'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'files', 'scripts', 'site-check.ts'), '/** Checks. */\n');
        for (const [tool, args] of [
            ['write', { path: 'scripts/site-check.ts', content: 'evil()' }],
            ['write', { path: 'scripts/new.ts', content: 'evil()' }],
            ['append', { path: 'scripts/lib/x.ts', content: 'evil()' }],
            ['delete', { path: 'scripts/site-check.ts' }]
        ] as const) {
            const outcome = await run(files, tool, args);
            expect(outcome).toMatchObject({ isError: true, text: expect.stringContaining('scripts are changed with scripts__save') });
        }
        expect(fs.readFileSync(path.join(dir, 'files', 'scripts', 'site-check.ts'), 'utf8')).toBe('/** Checks. */\n');
        expect(fs.existsSync(path.join(dir, 'files', 'scripts', 'new.ts'))).toBe(false);
        expect((await run(files, 'read', { path: 'scripts/site-check.ts' })).text).toContain('Checks.');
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

    it('won’t write text where an image should be', async () => {
        for (const tool of ['write', 'append']) {
            const refused = await run(files, tool, { path: 'recipes/images/soup.jpg', content: '[Image stored: soup.jpg]' });
            expect(refused.isError, tool).toBe(true);
            expect(refused.text).toContain('is an image');
        }
        expect(fs.existsSync(path.join(dir, 'files/recipes/images/soup.jpg'))).toBe(false);
    });

    it('says which file it changed (the Files screen shows it again), and not for reading', async () => {
        const changed: string[] = [];
        const told = new FilesProvider(path.join(dir, 'files'), undefined, (at) => changed.push(at));
        await run(told, 'write', { path: 'shopping', content: '- milk' });
        await run(told, 'append', { path: 'lists/todo', content: '- call' });
        await run(told, 'read', { path: 'shopping' });
        await run(told, 'list', {});
        await run(told, 'delete', { path: 'shopping' });
        // Refused: nothing changed.
        await run(told, 'write', { path: 'cat.jpg', content: 'x' });
        expect(changed).toEqual(['shopping.md', 'lists/todo.md', 'shopping.md']);
    });

    describe('save_attachment', () => {
        const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
        const given = new Map([[7, { attachment: { name: 'soup-2026.JPG', type: 'image/jpeg', size: jpeg.length }, bytes: jpeg }]]);
        const withAttachments = () =>
            new FilesProvider(path.join(dir, 'files'), () => ({
                content: async (id: number) => {
                    const found = given.get(id);
                    if (!found) throw new AppError(StatusCode.NotFound, 'api.attachment.notFound');
                    return found;
                }
            }));

        it('is offered only with the attachments, and writes', () => {
            expect(files.tools().some((tool) => tool.name === 'save_attachment')).toBe(false);
            expect(
                withAttachments()
                    .tools()
                    .find((tool) => tool.name === 'save_attachment')
            ).toMatchObject({ effect: 'write', external: false });
        });

        it('copies the file byte for byte, and says how to link it', async () => {
            const provider = withAttachments();
            const saved = await run(provider, 'save_attachment', { attachment: 7, path: 'recipes/images/soup.jpg' });
            expect(saved).toEqual({ isError: false, text: expect.stringContaining('as recipes/images/soup.jpg') });
            expect(saved.text).toContain('![soup](recipes/images/soup.jpg)');
            expect(fs.readFileSync(path.join(dir, 'files/recipes/images/soup.jpg'))).toEqual(jpeg);
            // Without an extension: the file's own.
            expect((await run(provider, 'save_attachment', { attachment: 7, path: 'photos/lunch' })).text).toContain('as photos/lunch.jpg');
        });

        it('replaces a file only when told to', async () => {
            const provider = withAttachments();
            fs.mkdirSync(path.join(dir, 'files/recipes/images'), { recursive: true });
            fs.writeFileSync(path.join(dir, 'files/recipes/images/soup.jpg'), '[Image stored: soup.jpg]');
            const refused = await run(provider, 'save_attachment', { attachment: 7, path: 'recipes/images/soup.jpg' });
            expect(refused).toMatchObject({ isError: true, text: expect.stringContaining('exists already') });
            expect(fs.readFileSync(path.join(dir, 'files/recipes/images/soup.jpg'), 'utf8')).toBe('[Image stored: soup.jpg]');
            expect((await run(provider, 'save_attachment', { attachment: 7, path: 'recipes/images/soup.jpg', replace: true })).text).toMatch(/^Replaced/);
            expect(fs.readFileSync(path.join(dir, 'files/recipes/images/soup.jpg'))).toEqual(jpeg);
        });

        it('says when the file isn’t kept, and never leaves the folder', async () => {
            const provider = withAttachments();
            expect(await run(provider, 'save_attachment', { attachment: 99, path: 'a.jpg' })).toMatchObject({ isError: true, text: expect.stringContaining('There is no file 99') });
            fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
            fs.symlinkSync(dir, path.join(dir, 'files/out'));
            for (const bad of ['../a.jpg', '/tmp/a.jpg', 'out/a.jpg', '.hidden.jpg']) {
                expect((await run(provider, 'save_attachment', { attachment: 7, path: bad })).isError, bad).toBe(true);
            }
            expect(fs.existsSync(path.join(dir, 'a.jpg'))).toBe(false);
            expect((await run(provider, 'save_attachment', { attachment: 7, path: 'x.jpg', replace: 'yes' })).isError).toBe(true);
        });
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
