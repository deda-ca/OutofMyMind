import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeZip, type ZipEntry } from '../../src/utility/zip.ts';

// The zip writer is checked with the system's unzip: it reads the archive back, checks each file's CRC, and returns
// the contents.

let tmp: string;

beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-test-'));
});

afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
});

/** A source file with the given content, in the temp folder. */
function source(name: string, content: string | Buffer): string {
    const file = path.join(tmp, 'src', name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return file;
}

/** unzip -t: throws when the archive is damaged or a CRC doesn't match. */
function test(zip: string): string {
    return execFileSync('unzip', ['-tq', zip], { encoding: 'utf8' });
}

/** The names in the archive, in order. */
function names(zip: string): string[] {
    return execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).split('\n').filter(Boolean);
}

/** One file's bytes out of the archive. */
function read(zip: string, name: string): Buffer {
    return execFileSync('unzip', ['-p', zip, name], { maxBuffer: 1 << 30 });
}

const mtime = new Date(2026, 10, 19, 3, 30, 4);

describe('writeZip', () => {
    it('test_zip_entries_readBackWithTheSameNamesAndBytes', () => {
        const zip = path.join(tmp, 'out.zip');
        const text = source('config.jsonc', '{ "port": 6080 }\n');
        const binary = source('tls/server-key.pem', Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 37) % 256)));
        writeZip(zip, [
            { name: 'config.jsonc', source: text, mtime },
            { name: 'tls/server-key.pem', source: binary, mtime }
        ]);
        expect(test(zip)).toContain('No errors');
        expect(names(zip)).toEqual(['config.jsonc', 'tls/server-key.pem']);
        expect(read(zip, 'config.jsonc').toString()).toBe('{ "port": 6080 }\n');
        expect(read(zip, 'tls/server-key.pem').equals(fs.readFileSync(binary))).toBe(true);
    });

    it('test_zip_bufferSource_isWrittenAsTheContents', () => {
        const zip = path.join(tmp, 'out.zip');
        writeZip(zip, [{ name: 'manifest.json', source: Buffer.from('{"a":1}\n'), mtime }]);
        expect(test(zip)).toContain('No errors');
        expect(read(zip, 'manifest.json').toString()).toBe('{"a":1}\n');
    });

    it('test_zip_emptyFile_andNoEntries', () => {
        const empty = source('empty.txt', '');
        const zip = path.join(tmp, 'one.zip');
        writeZip(zip, [{ name: 'empty.txt', source: empty, mtime }]);
        expect(test(zip)).toContain('No errors');
        expect(read(zip, 'empty.txt').length).toBe(0);

        // Just the end-of-directory record: 22 bytes (unzip itself calls such an archive empty).
        const none = path.join(tmp, 'none.zip');
        writeZip(none, []);
        expect(fs.statSync(none).size).toBe(22);
    });

    it('test_zip_unicodeAndNestedNames', () => {
        const zip = path.join(tmp, 'names.zip');
        const file = source('a.txt', 'x');
        writeZip(zip, [{ name: 'controllers/firmware/vé-1.2.bin', source: file, mtime }]);
        expect(names(zip)).toEqual(['controllers/firmware/vé-1.2.bin']);
    });

    it('test_zip_compressible_isSmallerThanTheSource', () => {
        const big = source('big.json', 'a'.repeat(200_000));
        const zip = path.join(tmp, 'small.zip');
        writeZip(zip, [{ name: 'big.json', source: big, mtime }]);
        expect(fs.statSync(zip).size).toBeLessThan(10_000);
        expect(read(zip, 'big.json').length).toBe(200_000);
    });

    it('test_zip_manyEntries_allReadBack', () => {
        const entries: ZipEntry[] = Array.from({ length: 300 }, (_, i) => ({ name: `f/${i}.txt`, source: source(`n${i}.txt`, `file ${i}`), mtime }));
        const zip = path.join(tmp, 'many.zip');
        writeZip(zip, entries);
        expect(names(zip)).toHaveLength(300);
        expect(read(zip, 'f/299.txt').toString()).toBe('file 299');
        expect(test(zip)).toContain('No errors');
    });

    it('test_zip_fileMode_isPrivate', () => {
        const zip = path.join(tmp, 'mode.zip');
        writeZip(zip, [{ name: 'a.txt', source: source('a.txt', 'a'), mtime }]);
        expect(fs.statSync(zip).mode & 0o777).toBe(0o600);
    });

    it('test_zip_missingSource_throws', () => {
        const zip = path.join(tmp, 'bad.zip');
        expect(() => writeZip(zip, [{ name: 'gone.txt', source: path.join(tmp, 'nope.txt'), mtime }])).toThrow(/ENOENT/);
    });

    it('test_zip_skipMissing_leavesTheGoneFileOut_andCountsTheRest', () => {
        const zip = path.join(tmp, 'skip.zip');
        const kept = source('kept.txt', 'kept');
        const written = writeZip(
            zip,
            [
                { name: 'gone.txt', source: path.join(tmp, 'nope.txt'), mtime },
                { name: 'kept.txt', source: kept, mtime }
            ],
            { skipMissing: true }
        );
        expect(written).toBe(1);
        expect(names(zip)).toEqual(['kept.txt']);
        expect(test(zip)).toContain('No errors');
    });

    it('test_zip_skipMissing_otherErrorsStillThrow', () => {
        const zip = path.join(tmp, 'dir.zip');
        // A folder as the source: EISDIR, not a missing file.
        fs.mkdirSync(path.join(tmp, 'a-folder'));
        expect(() => writeZip(zip, [{ name: 'x', source: path.join(tmp, 'a-folder'), mtime }], { skipMissing: true })).toThrow(/EISDIR/);
    });

    it('test_zip_tooManyEntries_throwsBeforeWriting', () => {
        const file = source('a.txt', 'a');
        const many = Array.from({ length: 0x10000 }, () => ({ name: 'a.txt', source: file, mtime }));
        const zip = path.join(tmp, 'too-many.zip');
        expect(() => writeZip(zip, many)).toThrow(/at most 65535/);
        expect(fs.existsSync(zip)).toBe(false);
    });
});
