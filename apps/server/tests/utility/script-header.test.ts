import { describe, expect, it } from 'vitest';
import { parseHeader } from '../../src/utility/script-header.ts';

// A script's header (docs/scripts.md, The header), read as text.

const limits = { timeoutMs: 60_000, timeoutMaxMs: 3_600_000, memoryMb: 512, memoryMaxMb: 4096 };

describe('parseHeader', () => {
    it('reads the description, the arguments and the needs', () => {
        const header = parseHeader(
            `/**
 * Extracts the audio of a video into an audio file beside it (talk.mp4 → talk.mp3),
 * never overwriting.
 *
 * @arg video     The video, as its path in the files folder:
 *                sandbox/videos/talk.mp4.
 * @arg [format]  mp3 (default), m4a, wav or flac.
 * @programs ffmpeg ffprobe
 * @timeout 30m
 * @memory 256
 */
import fs from 'node:fs';
`,
            limits
        );
        expect(header.problems).toEqual([]);
        expect(header.description).toBe('Extracts the audio of a video into an audio file beside it (talk.mp4 → talk.mp3),\nnever overwriting.');
        expect(header.args).toEqual([
            { name: 'video', description: 'The video, as its path in the files folder: sandbox/videos/talk.mp4.', optional: false },
            { name: 'format', description: 'mp3 (default), m4a, wav or flac.', optional: true }
        ]);
        expect(header.needs).toEqual({ programs: ['ffmpeg', 'ffprobe'], network: false, timeoutMs: 1_800_000, memoryMb: 256 });
    });

    it('defaults when it says nothing, and @network', () => {
        const header = parseHeader('#!/usr/bin/env node\n/* Checks the site.\n@network */\nawait fetch("https://example.com");\n', limits);
        expect(header.problems).toEqual([]);
        expect(header.needs).toEqual({ programs: [], network: true, timeoutMs: 60_000, memoryMb: 512 });
    });

    it('lists its problems', () => {
        const problems = (text: string) => parseHeader(text, limits).problems;
        expect(problems('console.log(1);')).toEqual([expect.stringMatching(/no header/)]);
        expect(problems('/** @network */')).toEqual([expect.stringMatching(/no description/)]);
        expect(problems('/** Hi.\n@writes sandbox */')).toEqual([expect.stringMatching(/@writes isn’t a header line/)]);
        expect(problems('/** Hi.\n@programs /usr/bin/ffmpeg */')).toEqual([expect.stringMatching(/name a program, not its path \(ffmpeg\)/)]);
        expect(problems('/** Hi.\n@programs sudo */')).toEqual([expect.stringMatching(/never run as root/)]);
        expect(problems('/** Hi.\n@timeout soon */')).toEqual([expect.stringMatching(/write a duration/)]);
        expect(problems('/** Hi.\n@timeout 2h */')).toEqual([expect.stringMatching(/at most 60 minutes/)]);
        expect(problems('/** Hi.\n@memory 9000 */')).toEqual([expect.stringMatching(/at most 4096/)]);
        expect(problems('/** Hi.\n@arg [a] x\n@arg b y */')).toEqual([expect.stringMatching(/can’t come after an optional/)]);
        expect(problems('/** Hi.\n@arg [a x */')).toEqual([expect.stringMatching(/give a name/)]);
    });
});
