import fs from 'node:fs';
import zlib from 'node:zlib';

/** One file to put in a zip: the name inside it (forward slashes), the file it's read from (or its contents), and its time. */
export interface ZipEntry {
    name: string;
    source: string | Buffer;
    mtime: Date;
}

/** The most entries a zip without ZIP64 can hold, and the most bytes. Past them, writing fails. */
const MAX_ENTRIES = 0xffff;
const MAX_BYTES = 0xffffffff;

/** The MS-DOS time and date of a Date, in local time (the zip format's). */
function dosTime(date: Date): { time: number; date: number } {
    const year = Math.max(1980, date.getFullYear());
    return {
        time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
        date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
    };
}

/**
 * Writes a zip file with the given entries, each deflated. No dependency: the format is written here, and the CRC-32
 * is Node's. Each file is read whole, so memory use is about the largest file. Throws when the zip would pass the
 * limits of the format (65,535 entries, 4 GB). With `skipMissing`, a source that no longer exists is left out instead
 * of failing the zip. Returns the number of entries written.
 */
export function writeZip(file: string, entries: readonly ZipEntry[], options: { skipMissing?: boolean } = {}): number {
    if (entries.length > MAX_ENTRIES) throw new Error(`A zip holds at most ${MAX_ENTRIES} files; this one has ${entries.length}.`);
    const fd = fs.openSync(file, 'w', 0o600);
    try {
        let offset = 0;
        const central: Buffer[] = [];
        const write = (buffer: Buffer) => {
            fs.writeSync(fd, buffer);
            offset += buffer.length;
            if (offset > MAX_BYTES) throw new Error('The zip is over 4 GB, the limit of the format.');
        };

        let count = 0;
        for (const entry of entries) {
            let data: Buffer;
            try {
                data = typeof entry.source === 'string' ? fs.readFileSync(entry.source) : entry.source;
            } catch (error) {
                if (options.skipMissing && (error as NodeJS.ErrnoException).code === 'ENOENT') continue;
                throw error;
            }
            count++;
            const packed = zlib.deflateRawSync(data);
            const crc = zlib.crc32(data);
            const name = Buffer.from(entry.name, 'utf8');
            const { time, date } = dosTime(entry.mtime);
            // Flag 0x0800: the name is UTF-8.
            const flags = 0x0800;
            const method = 8;

            const local = Buffer.alloc(30);
            local.writeUInt32LE(0x04034b50, 0);
            local.writeUInt16LE(20, 4);
            local.writeUInt16LE(flags, 6);
            local.writeUInt16LE(method, 8);
            local.writeUInt16LE(time, 10);
            local.writeUInt16LE(date, 12);
            local.writeUInt32LE(crc, 14);
            local.writeUInt32LE(packed.length, 18);
            local.writeUInt32LE(data.length, 22);
            local.writeUInt16LE(name.length, 26);
            local.writeUInt16LE(0, 28);

            const at = offset;
            write(local);
            write(name);
            write(packed);

            const header = Buffer.alloc(46);
            header.writeUInt32LE(0x02014b50, 0);
            header.writeUInt16LE(20, 4); // made by
            header.writeUInt16LE(20, 6); // needed
            header.writeUInt16LE(flags, 8);
            header.writeUInt16LE(method, 10);
            header.writeUInt16LE(time, 12);
            header.writeUInt16LE(date, 14);
            header.writeUInt32LE(crc, 16);
            header.writeUInt32LE(packed.length, 20);
            header.writeUInt32LE(data.length, 24);
            header.writeUInt16LE(name.length, 28);
            header.writeUInt16LE(0, 30); // extra
            header.writeUInt16LE(0, 32); // comment
            header.writeUInt16LE(0, 34); // disk
            header.writeUInt16LE(0, 36); // internal attributes
            header.writeUInt32LE((0o100600 << 16) >>> 0, 38); // external: a regular file, mode 600
            header.writeUInt32LE(at, 42);
            central.push(header, name);
        }

        const start = offset;
        for (const part of central) write(part);
        const end = Buffer.alloc(22);
        end.writeUInt32LE(0x06054b50, 0);
        end.writeUInt16LE(0, 4);
        end.writeUInt16LE(0, 6);
        end.writeUInt16LE(count, 8);
        end.writeUInt16LE(count, 10);
        end.writeUInt32LE(offset - start, 12);
        end.writeUInt32LE(start, 16);
        end.writeUInt16LE(0, 20);
        write(end);
        return count;
    } finally {
        fs.closeSync(fd);
    }
}
