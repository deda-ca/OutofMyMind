import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { compareSnapshot, dropSnapshot, snapshotBytes, takeSnapshot, undoSnapshot } from '../../src/utility/run-snapshot.ts';

// The undo snapshot (docs/scripts.md, Undo and history), on a real folder.

let root: string;
let files: string;
let sandbox: string;
let snap: string;

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'snapshot-test-'));
    files = path.join(root, 'files');
    sandbox = path.join(files, 'sandbox');
    snap = path.join(root, 'script', 'undo', '1');
    fs.mkdirSync(path.join(sandbox, 'old'), { recursive: true });
    fs.writeFileSync(path.join(sandbox, 'keep.txt'), 'keep\n');
    fs.writeFileSync(path.join(sandbox, 'old', 'a.tmp'), 'a\n');
    fs.writeFileSync(path.join(sandbox, 'replace.txt'), 'before\n');
    fs.writeFileSync(path.join(sandbox, 'inplace.txt'), 'before\n');
});

afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
});

/** What a run does: creates, deletes, replaces (a new file renamed over) and changes in place. */
function run(): void {
    fs.writeFileSync(path.join(sandbox, 'new.mp3'), 'made\n');
    fs.rmSync(path.join(sandbox, 'old', 'a.tmp'));
    fs.writeFileSync(path.join(sandbox, 'replace.txt.tmp'), 'after\n');
    fs.renameSync(path.join(sandbox, 'replace.txt.tmp'), path.join(sandbox, 'replace.txt'));
    fs.appendFileSync(path.join(sandbox, 'inplace.txt'), 'more\n');
}

describe('the undo snapshot', () => {
    it('finds what a run created, replaced, deleted and changed in place, and undoes what it can', async () => {
        const taken = await takeSnapshot(files, [sandbox], snap);
        expect(taken).toMatchObject({ taken: true, files: 4, note: '' });
        expect(taken.ms).toBeGreaterThanOrEqual(0);
        run();
        const changes = await compareSnapshot(files, [sandbox], snap);
        expect(changes).toEqual({ created: ['sandbox/new.mp3'], changed: ['sandbox/replace.txt'], deleted: ['sandbox/old/a.tmp'], inPlace: ['sandbox/inplace.txt'] });
        expect(await snapshotBytes(snap)).toBe('a\n'.length + 'before\n'.length);

        const undone = await undoSnapshot(files, snap, changes);
        expect(undone).toEqual({ restored: ['sandbox/old/a.tmp', 'sandbox/replace.txt'], deleted: ['sandbox/new.mp3'], skipped: [], cannot: ['sandbox/inplace.txt'] });
        expect(fs.readFileSync(path.join(sandbox, 'old', 'a.tmp'), 'utf8')).toBe('a\n');
        expect(fs.readFileSync(path.join(sandbox, 'replace.txt'), 'utf8')).toBe('before\n');
        expect(fs.existsSync(path.join(sandbox, 'new.mp3'))).toBe(false);
        expect(fs.readFileSync(path.join(sandbox, 'keep.txt'), 'utf8')).toBe('keep\n');
    });

    it('leaves alone what changed since the run, and names it', async () => {
        await takeSnapshot(files, [sandbox], snap);
        run();
        const changes = await compareSnapshot(files, [sandbox], snap);
        fs.writeFileSync(path.join(sandbox, 'new.mp3'), 'yours now\n');
        fs.writeFileSync(path.join(sandbox, 'old', 'a.tmp'), 'made again\n');
        const undone = await undoSnapshot(files, snap, changes);
        expect(undone.skipped.sort()).toEqual(['sandbox/new.mp3', 'sandbox/old/a.tmp']);
        expect(undone.restored).toEqual(['sandbox/replace.txt']);
        expect(fs.readFileSync(path.join(sandbox, 'new.mp3'), 'utf8')).toBe('yours now\n');
    });

    it('isn’t taken past its most files, and is dropped whole', async () => {
        const taken = await takeSnapshot(files, [sandbox], snap, 2);
        expect(taken).toMatchObject({ taken: false, note: 'no undo (too many files)' });
        await takeSnapshot(files, [sandbox], snap);
        await dropSnapshot(snap);
        expect(fs.existsSync(snap)).toBe(false);
        expect(fs.readFileSync(path.join(sandbox, 'keep.txt'), 'utf8')).toBe('keep\n');
    });
});
