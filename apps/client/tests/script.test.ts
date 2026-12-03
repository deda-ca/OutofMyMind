import { describe, expect, it } from 'vitest';
import type { ScriptRule, ScriptRun, ScriptView } from '@jarvis/api';

import { byText, canUndo, changeCount, durationText, filterRuns, isGoing, limitsText, needsList, needsOk, ruleText, runArgs, runLine, scriptScreen } from '../src/pages/assistant/common/script.ts';

// The Scripts screen's helpers (docs/scripts.md, The Scripts screen).

function run(change: Partial<ScriptRun> = {}): ScriptRun {
    return {
        _id: 1,
        kind: 'script',
        script: 'extract-audio',
        code: null,
        codeHash: 'abc',
        args: ['sandbox/talk.mp4'],
        by: { kind: 'conversation', id: 5 },
        needs: { programs: ['ffmpeg'], network: false, destructive: false, classified: true },
        approval: { how: 'rules', rules: [3] },
        readOutside: false,
        status: 'done',
        exitCode: 0,
        queuedAt: '2026-12-03T10:00:00.000Z',
        startedAt: '2026-12-03T10:00:00.100Z',
        endedAt: '2026-12-03T10:01:48.100Z',
        durationMs: 108_000,
        output: 'Wrote sandbox/talk.mp3\n',
        errors: '',
        changes: { created: ['sandbox/talk.mp3'], changed: [], deleted: [], inPlace: [] },
        undo: { kept: true, undoneAt: null, note: '', files: 3, ms: 2 },
        note: '',
        notificationId: null,
        ...change
    };
}

function script(change: Partial<ScriptView> = {}): ScriptView {
    return {
        name: 'extract-audio',
        path: 'scripts/extract-audio.ts',
        language: 'ts',
        description: 'Extracts the audio of a video.\nNever overwrites.',
        args: [
            { name: 'video', description: 'The video.', optional: false },
            { name: 'format', description: 'mp3 or wav.', optional: true }
        ],
        needs: { programs: ['ffmpeg', 'ffprobe'], network: false, timeoutMs: 1_800_000, memoryMb: 256 },
        missing: { programs: ['ffprobe'], network: false },
        changedSinceAllowed: false,
        problems: [],
        running: null,
        last: null,
        schedules: [],
        bytes: 1200,
        updatedAt: '2026-12-02T10:00:00.000Z',
        ...change
    };
}

describe('script helpers', () => {
    it('says how long a run took', () => {
        expect(durationText(null)).toBe('');
        expect(durationText(400)).toBe('0.4 s');
        expect(durationText(48_000)).toBe('48 s');
        expect(durationText(108_000)).toBe('1 min 48 s');
        expect(durationText(1_800_000)).toBe('30 min');
        expect(durationText(3_900_000)).toBe('1 h 5 min');
    });

    it('says what ran: a script with its arguments, a command’s line, a one-off’s first line of code', () => {
        expect(runLine(run())).toBe('extract-audio sandbox/talk.mp4');
        expect(runLine(run({ kind: 'command', script: '', code: 'du -sh   sandbox/photos', args: [] }))).toBe('du -sh sandbox/photos');
        expect(runLine(run({ kind: 'oneoff', script: '', code: '// count\nconsole.log(1 + 1);\n', args: [] }))).toBe('console.log(1 + 1);');
        expect(runLine(run({ kind: 'command', code: 'x'.repeat(200) }), 10)).toBe(`${'x'.repeat(9)}…`);
    });

    it('knows when Stop and Undo apply', () => {
        expect(isGoing(run({ status: 'running' }))).toBe(true);
        expect(isGoing(run())).toBe(false);
        expect(canUndo(run())).toBe(true);
        expect(canUndo(run({ undo: { kept: false, undoneAt: null, note: 'too many files', files: 0, ms: null } }))).toBe(false);
        expect(canUndo(run({ undo: { kept: true, undoneAt: '2026-12-03T11:00:00.000Z', note: '', files: 3, ms: 2 } }))).toBe(false);
        expect(canUndo(run({ changes: { created: [], changed: [], deleted: [], inPlace: [] } }))).toBe(false);
        expect(canUndo(run({ status: 'running' }))).toBe(false);
        expect(changeCount(run({ changes: { created: ['a'], changed: ['b'], deleted: ['c'], inPlace: ['d'] } }))).toBe(4);
    });

    it('filters the runs by kind, and says who started one', () => {
        const runs = [run({ _id: 1 }), run({ _id: 2, kind: 'command' }), run({ _id: 3, kind: 'oneoff' })];
        expect(filterRuns(runs, null).map((item) => item._id)).toEqual([1, 2, 3]);
        expect(filterRuns(runs, 'command').map((item) => item._id)).toEqual([2]);
        expect(byText(run({ by: { kind: 'screen' } }))).toBe('you, on this screen');
        expect(byText(run({ by: { kind: 'schedule', id: 7 } }))).toBe('schedule 7');
    });

    it('shows a script’s needs, each allowed or not, and asks for an OK only when one isn’t', () => {
        expect(needsList(script()).map((need) => [need.text, need.allowed])).toEqual([
            ['ffmpeg', true],
            ['ffprobe', false]
        ]);
        expect(needsList(script({ needs: { programs: [], network: true, timeoutMs: 60_000, memoryMb: 512 }, missing: { programs: [], network: true } })).map((need) => need.text)).toEqual(['network']);
        expect(limitsText(script())).toBe('30 min · 256 MB');
        expect(needsOk(script())).toBe(true);
        expect(needsOk(script({ missing: { programs: [], network: false } }))).toBe(false);
    });

    it('takes the arguments typed, dropping empty optional ones at the end, and names one needed', () => {
        expect(runArgs(script(), { video: ' sandbox/talk.mp4 ', format: '' })).toEqual({ args: ['sandbox/talk.mp4'], missing: null });
        expect(runArgs(script(), { video: 'a.mp4', format: 'wav' })).toEqual({ args: ['a.mp4', 'wav'], missing: null });
        expect(runArgs(script(), { format: 'wav' })).toEqual({ args: [], missing: 'video' });
    });

    it('says what a rule allows', () => {
        const rule = (change: Partial<ScriptRule>): ScriptRule => ({ _id: 1, kind: 'program', name: 'ffmpeg', network: false, at: '', by: { kind: 'screen' }, lastUsedAt: null, uses: 0, ...change });
        expect(ruleText(rule({}))).toBe('ffmpeg');
        expect(ruleText(rule({ name: 'curl', network: true }))).toBe('curl, with the network');
        expect(ruleText(rule({ kind: 'script', name: 'site-check', network: true }))).toBe('site-check’s network');
    });

    it('tells the bubble the tab, what is on it and what is selected', () => {
        const scripts = scriptScreen('scripts', [script()], [], script(), null);
        expect(scripts.app).toBe('script');
        expect(scripts.title).toBe('Scripts › Scripts › extract-audio');
        expect(scripts.selected).toBeUndefined();
        expect(scripts.view).toContain('Selected script: extract-audio (scripts/extract-audio.ts; the Scripts tools take its name).');
        expect(scripts.view).toContain('- extract-audio: Extracts the audio of a video. (never run)');
        const runs = scriptScreen('runs', [], [run({ _id: 9 })], null, run({ _id: 9 }));
        expect(runs.selected).toEqual([{ kind: 'run', _id: 9, label: 'extract-audio sandbox/talk.mp4' }]);
        expect(runs.view).toContain('- run 9: script "extract-audio sandbox/talk.mp4", done');
        expect(scriptScreen('allowed', [], [], null, null).selected).toBeUndefined();
    });
});
