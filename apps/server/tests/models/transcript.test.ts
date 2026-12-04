import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { Database } from '../../src/db/index.ts';
import { MEETING_IDLE_MS, TranscriptModel, localDay, type TranscriptPeople } from '../../src/models/transcript.ts';
import { createLogger } from '../../src/utility/index.ts';
import type { Id, SpeakerTag, TranscriptItem } from '../../src/types/index.ts';

// Transcripts (docs/scribe.md): lines of the day's transcript, off and on the record, names as they are now, a line's
// speaker changed and undone, search and read, and a file's damaged line skipped.

let dir: string;
let db: Database;
let clock: Date;
let told: { transcript: Id | null; item: TranscriptItem | null }[];
/** The people: Zoe (7), Speaker 2 (8) merged into Zoe, Speaker 3 (9) merged into the owner, the TV (10) ignored. */
const people: TranscriptPeople = {
    // Find matches: a recording's "voiceprint" is its number; numbers from 100 sound like Zoe.
    printOf: async (recording) => (recording === 99 ? null : new Float32Array([recording])),
    matchScore: (id, print) => (id === 7 ? (print[0]! >= 100 ? 0.5 + print[0]! / 1000 : 0.1) : null),
    speakerThreshold: () => 0.43,
    whois: (id) => {
        if (id === 11) return { who: 'person', _id: 11, name: 'Speaker 4', ignored: false, named: false };
        if (id === 12) return { who: 'person', _id: 12, name: 'Tom', ignored: false, named: true };
        if (id === 7 || id === 8) return { who: 'person', _id: 7, name: 'Zoe', ignored: false };
        if (id === 9) return { who: 'owner' };
        if (id === 10) return { who: 'person', _id: 10, name: 'TV', ignored: true };
        return null;
    }
};

const owner: SpeakerTag = { who: 'owner', person: null, owner: 0.7, match: null, jarvis: 0.1, short: false };
const person = (id: number, name: string): SpeakerTag => ({ who: 'person', person: { _id: id, name, granted: false, ignored: false }, owner: 0.1, match: 0.8, jarvis: 0.1, short: false });
const other: SpeakerTag = { who: 'other', person: null, owner: 0.2, match: 0.38, jarvis: 0.1, short: false };

function model(): TranscriptModel {
    return new TranscriptModel({ logger: createLogger({ console: false }), db, people, now: () => clock, onChange: (transcript, item) => told.push({ transcript, item }) });
}

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-transcript-'));
    db = new Database(path.join(dir, 'db.json'), createLogger({ console: false }));
    await db.connect();
    clock = new Date(2026, 11, 1, 10, 0);
    told = [];
});

afterEach(async () => {
    await db.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('a day’s transcript', () => {
    it('every phrase is a line, in order, with who said it; Jarvis’s replies too, once; its own voice heard back is not', async () => {
        const transcripts = model();
        await transcripts.heard({ at: clock, text: 'Jarvis, what time is it?', tag: owner, recording: 1, use: 'request' });
        await transcripts.said('It is ten o’clock.');
        await transcripts.said('It is ten o’clock.');
        await transcripts.heard({ at: clock, text: 'Thanks.', tag: person(8, 'Speaker 2'), recording: 2, use: 'context' });
        await transcripts.heard({ at: clock, text: 'Who knows.', tag: other, recording: null, use: 'context' });
        await transcripts.heard({ at: clock, text: 'It is ten.', tag: { ...owner, who: 'jarvis' }, recording: 3, use: 'context' });
        await transcripts.heard({ at: clock, text: 'Hm.', tag: null, recording: 4, use: 'context' });

        const today = (await transcripts.byDay())!;
        expect(today).toMatchObject({ kind: 'day', date: '2026-12-01', lines: 5, people: [8], names: ['Zoe'] });
        const view = await transcripts.get(today._id);
        expect(view.items.map((item) => (item.type === 'line' ? [item.line, item.speaker.who, item.speaker.name, item.speaker.sure, item.text] : item.type))).toEqual([
            [1, 'owner', null, true, 'Jarvis, what time is it?'],
            [2, 'jarvis', null, true, 'It is ten o’clock.'],
            // Speaker 2 was merged into Zoe: shown as Zoe.
            [3, 'person', 'Zoe', true, 'Thanks.'],
            [4, 'other', null, false, 'Who knows.'],
            // Not told apart: the owner's, a guess.
            [5, 'owner', null, false, 'Hm.']
        ]);
        // Each line was told to the screens as it was added.
        expect(told.filter((item) => item.item !== null)).toHaveLength(5);
    });

    it('a new day starts a new transcript', async () => {
        const transcripts = model();
        await transcripts.heard({ at: clock, text: 'Today.', tag: owner, recording: null, use: 'context' });
        clock = new Date(2026, 11, 2, 0, 5);
        await transcripts.heard({ at: clock, text: 'Tomorrow.', tag: owner, recording: null, use: 'context' });
        const { transcripts: list } = await transcripts.list();
        expect(list.map((item) => [item.date, item.lines])).toEqual([
            ['2026-12-02', 1],
            ['2026-12-01', 1]
        ]);
        expect(localDay(clock)).toBe('2026-12-02');
    });

    it('off the record: nothing is written until back on, or the next day; marks show where', async () => {
        const transcripts = model();
        await transcripts.heard({ at: clock, text: 'Before.', tag: owner, recording: null, use: 'context' });
        expect(await transcripts.setRecord(false)).toMatchObject({ on: false, offUntil: new Date(2026, 11, 2) });
        await transcripts.heard({ at: clock, text: 'Secret.', tag: owner, recording: null, use: 'context' });
        await transcripts.said('A secret answer.');
        await transcripts.setRecord(true);
        await transcripts.heard({ at: clock, text: 'After.', tag: owner, recording: null, use: 'context' });
        const view = await transcripts.get((await transcripts.byDay())!._id);
        expect(view.items.map((item) => (item.type === 'line' ? item.text : item.type === 'mark' ? item.mark : item.type))).toEqual(['Before.', 'off', 'on', 'After.']);

        // Forgotten off: the next day is on the record again.
        await transcripts.setRecord(false);
        clock = new Date(2026, 11, 2, 0, 1);
        expect((await transcripts.record()).on).toBe(true);
        await transcripts.heard({ at: clock, text: 'Next day.', tag: owner, recording: null, use: 'context' });
        expect((await transcripts.byDay())!.lines).toBe(1);
    });

    it('a line given to someone else, and given back: names as they are now, the owner when merged into them', async () => {
        const transcripts = model();
        await transcripts.heard({ at: clock, text: 'Hello.', tag: other, recording: null, use: 'context' });
        const id = (await transcripts.byDay())!._id;
        expect(await transcripts.setSpeaker(id, 1, { who: 'person', person: 7 }, 'user')).toMatchObject({ speaker: { who: 'person', name: 'Zoe', sure: true }, changed: true });
        expect((await transcripts.byDay())!.people).toEqual([7]);
        expect(await transcripts.setSpeaker(id, 1, { who: 'person', person: 9 }, 'user')).toMatchObject({ speaker: { who: 'owner' } });
        expect(await transcripts.setSpeaker(id, 1, { who: 'other', person: null }, 'user')).toMatchObject({ speaker: { who: 'other', sure: false } });
        await expect(transcripts.setSpeaker(id, 2, { who: 'owner', person: null }, 'user')).rejects.toMatchObject({ key: 'api.transcript.lineNotFound' });
        await expect(transcripts.setSpeaker(id, 1, { who: 'person', person: 99 }, 'user')).rejects.toMatchObject({ key: 'api.person.notFound' });
        await expect(transcripts.get(12345)).rejects.toMatchObject({ key: 'api.transcript.notFound' });
    });

    it('renamed, deleted and restored, each kept in its history; an ignored voice is left out of the names', async () => {
        const transcripts = model();
        await transcripts.heard({ at: clock, text: 'News at ten.', tag: person(10, 'TV'), recording: null, use: 'context' });
        const id = (await transcripts.byDay())!._id;
        expect((await transcripts.byDay())!.names).toEqual([]);
        await transcripts.update(id, { title: 'Monday' }, 'user');
        await transcripts.update(id, { deleted: true }, 'user');
        expect(await transcripts.byDay()).toBe(null);
        const restored = await transcripts.update(id, { deleted: false }, 'user');
        expect(restored.history.map((entry) => entry.action)).toEqual(['created', 'renamed', 'deleted', 'restored']);
        expect(restored.title).toBe('Monday');
    });
});

describe('storage', () => {
    it('the list is a file of its own: a new transcript written at once, a line’s count later (or when the database closes); db.json untouched', async () => {
        const transcripts = model();
        const index = path.join(dir, 'transcripts', 'index.json');
        const dbBefore = fs.readFileSync(path.join(dir, 'db.json'), 'utf8');
        await transcripts.heard({ at: clock, text: 'One.', tag: owner, recording: null, use: 'context' });
        await transcripts.heard({ at: clock, text: 'Two.', tag: owner, recording: null, use: 'context' });
        const written = () => (JSON.parse(fs.readFileSync(index, 'utf8')) as { transcripts: { lines: number }[] }).transcripts;
        expect(written()).toMatchObject([{ lines: 0 }]);
        expect(fs.readFileSync(path.join(dir, 'db.json'), 'utf8')).toBe(dbBefore);
        await db.disconnect();
        expect(written()).toMatchObject([{ lines: 2 }]);
        expect(fs.statSync(index).mode & 0o777).toBe(0o600);
        db = new Database(path.join(dir, 'db.json'), createLogger({ console: false }));
        await db.connect();
        expect((await model().byDay())!.lines).toBe(2);
    });
});

describe('search and read', () => {
    it('finds lines with all the words, with the lines around them; by person; reads between times', async () => {
        const transcripts = model();
        const say = async (minute: number, text: string, tag: SpeakerTag) => {
            clock = new Date(2026, 11, 1, 10, minute);
            await transcripts.heard({ at: clock, text, tag, recording: null, use: 'context' });
        };
        await say(0, 'Good morning.', owner);
        await say(1, 'The deadline is Friday.', person(7, 'Zoe'));
        await say(2, 'Friday is fine.', owner);
        await say(3, 'Lunch?', person(7, 'Zoe'));
        const found = await transcripts.search('friday deadline');
        expect(found).toHaveLength(1);
        expect(found[0]!.lines.map((line) => line.text)).toEqual(['Good morning.', 'The deadline is Friday.', 'Friday is fine.']);
        expect((await transcripts.search('friday', { person: 'owner' }))[0]!.lines.map((line) => line.line)).toEqual([2, 3, 4]);
        expect(await transcripts.search('friday', { from: '2026-12-02' })).toEqual([]);

        const id = (await transcripts.byDay('2026-12-01'))!._id;
        const part = await transcripts.read(id, new Date(2026, 11, 1, 10, 1), new Date(2026, 11, 1, 10, 2));
        expect(part.lines.map((line) => line.text)).toEqual(['The deadline is Friday.', 'Friday is fine.']);
        expect((await transcripts.list({ q: 'lunch' })).transcripts).toHaveLength(1);
        expect((await transcripts.list({ q: 'dinner' })).transcripts).toHaveLength(0);
    });

    it('a damaged line of the file is skipped and left as it is; a restart sets the count from the file', async () => {
        const transcripts = model();
        await transcripts.heard({ at: clock, text: 'One.', tag: owner, recording: null, use: 'context' });
        await transcripts.heard({ at: clock, text: 'Two.', tag: owner, recording: null, use: 'context' });
        const today = (await transcripts.byDay())!;
        const file = path.join(dir, 'transcripts', `${today._id}.jsonl`);
        fs.appendFileSync(file, '{"type":"line","line":3,"half');
        expect(fs.statSync(file).mode & 0o777).toBe(0o600);
        await db.assistant.transcript.replaceOne({ ...(await db.assistant.transcript.findOne(today._id))!, lines: 7 });

        // A restart: the database opened again.
        await db.disconnect();
        db = new Database(path.join(dir, 'db.json'), createLogger({ console: false }));
        await db.connect();
        const again = model();
        await again.start();
        expect((await again.byDay())!.lines).toBe(2);
        expect((await again.get(today._id)).items).toHaveLength(2);
        expect(fs.readFileSync(file, 'utf8')).toContain('"half');
        // The next line starts on its own, after the half one.
        await again.heard({ at: clock, text: 'Three.', tag: owner, recording: null, use: 'context' });
        expect((await again.get(today._id)).items.map((item) => (item.type === 'line' ? [item.line, item.text] : null))).toEqual([
            [1, 'One.'],
            [2, 'Two.'],
            [3, 'Three.']
        ]);
    });
});

describe('meetings', () => {
    it('a meeting is a transcript of its own, with a title: lines go to it until it ends; the day marks where it was', async () => {
        const transcripts = model();
        await transcripts.heard({ at: clock, text: 'Before the meeting.', tag: owner, recording: null, use: 'context' });
        const meeting = await transcripts.startMeeting('Budget', 'jarvis');
        expect(meeting).toMatchObject({ kind: 'meeting', title: 'Budget', open: true, date: '2026-12-01' });
        expect(await transcripts.state()).toEqual({ on: true, meeting: true });
        await expect(transcripts.startMeeting('Another', 'user')).rejects.toMatchObject({ key: 'api.transcript.meetingOpen' });
        clock = new Date(2026, 11, 1, 10, 5);
        await transcripts.heard({ at: clock, text: 'The budget is tight.', tag: person(7, 'Zoe'), recording: null, use: 'context' });
        await transcripts.said('Noted.');
        clock = new Date(2026, 11, 1, 10, 30);
        expect(await transcripts.endMeeting('jarvis')).toMatchObject({ open: false, lines: 2, endedAt: clock });
        await expect(transcripts.endMeeting('jarvis')).rejects.toMatchObject({ key: 'api.transcript.noMeeting' });
        await transcripts.heard({ at: clock, text: 'After the meeting.', tag: owner, recording: null, use: 'context' });

        const day = (await transcripts.byDay())!;
        const items = (await transcripts.get(day._id)).items;
        expect(items.map((item) => (item.type === 'line' ? item.text : item.type === 'meeting' ? `meeting ${item.meeting.title}` : item.mark))).toEqual([
            'Before the meeting.',
            'meeting Budget',
            'After the meeting.'
        ]);
        expect((await transcripts.get(meeting._id)).items.map((item) => (item.type === 'line' ? item.text : item.type))).toEqual(['The budget is tight.', 'Noted.']);
        expect((await transcripts.get(meeting._id)).transcript.names).toEqual(['Zoe']);
        expect((await transcripts.list()).record.meeting).toBe(null);
    });

    it('a meeting with nothing said for 30 minutes ends as of its last line; one goes on past midnight', async () => {
        const transcripts = model();
        clock = new Date(2026, 11, 1, 23, 50);
        const meeting = await transcripts.startMeeting('Late', 'user');
        clock = new Date(2026, 11, 2, 0, 10);
        await transcripts.heard({ at: clock, text: 'Still going.', tag: owner, recording: null, use: 'context' });
        expect((await transcripts.get(meeting._id)).items).toHaveLength(1);
        expect(await transcripts.byDay('2026-12-02')).toBe(null);
        clock = new Date(clock.getTime() + MEETING_IDLE_MS - 1000);
        expect(await transcripts.endIdleMeeting()).toBe(false);
        clock = new Date(clock.getTime() + 2000);
        expect(await transcripts.endIdleMeeting()).toBe(true);
        expect(await transcripts.get(meeting._id)).toMatchObject({ transcript: { open: false, endedAt: new Date(2026, 11, 2, 0, 10) } });
    });

    it('the minutes are saved with it; those they replace stay in its history; off the record marks the meeting', async () => {
        const transcripts = model();
        const meeting = await transcripts.startMeeting('Budget', 'user');
        await transcripts.setRecord(false);
        await transcripts.setRecord(true);
        expect((await transcripts.get(meeting._id)).items.map((item) => (item.type === 'mark' ? item.mark : item.type))).toEqual(['off', 'on']);
        await transcripts.endMeeting('user');
        expect(await transcripts.lastMeeting()).toMatchObject({ _id: meeting._id });
        await transcripts.setMinutes(meeting._id, '- Spend less.', 'jarvis');
        const saved = await transcripts.setMinutes(meeting._id, '- Spend much less.', 'jarvis');
        expect(saved.minutes).toMatchObject({ text: '- Spend much less.', by: 'jarvis' });
        expect(saved.history.filter((entry) => entry.action === 'minutes').map((entry) => entry.minutes)).toEqual([null, '- Spend less.']);
    });
});

describe('find matches (docs/scribe.md)', () => {
    it('the lines whose voice is close to the person’s, by whom they are now, best first; a speaker mostly matching is likely them', async () => {
        const transcripts = model();
        const say = async (text: string, tag: SpeakerTag | null, recording: number | null) => {
            clock = new Date(clock.getTime() + 1000);
            await transcripts.heard({ at: clock, text, tag, recording, use: 'context' });
        };
        await say('Unsure, like Zoe.', other, 101);
        await say('Unsure, not Zoe.', other, 2);
        await say('Speaker 4, one.', person(11, 'Speaker 4'), 102);
        await say('Speaker 4, two.', person(11, 'Speaker 4'), 105);
        await say('Speaker 4, three.', person(11, 'Speaker 4'), 103);
        await say('Tom, like Zoe once.', person(12, 'Tom'), 104);
        await say('Tom.', person(12, 'Tom'), 3);
        await say('Tom again.', person(12, 'Tom'), 4);
        await say('Mine, like Zoe.', owner, 106);
        await say('Zoe already.', person(7, 'Zoe'), 107);
        await say('Not recorded.', other, null);
        await say('No voiceprint.', other, 99);

        const found = await transcripts.matches(7, 30);
        expect(found).toMatchObject({ person: 7, name: 'Zoe', threshold: 0.43, looked: 9, more: false });
        expect(found.groups.map((group) => [group.from.who, group.from.name, group.from.named, group.lines.map((line) => line.text), group.total, group.sameVoice])).toEqual([
            ['other', null, false, ['Unsure, like Zoe.'], 3, false],
            ['person', 'Speaker 4', false, ['Speaker 4, two.', 'Speaker 4, three.', 'Speaker 4, one.'], 3, true],
            ['person', 'Tom', true, ['Tom, like Zoe once.'], 3, false]
        ]);
        await expect(transcripts.matches(99, 30)).rejects.toMatchObject({ key: 'api.person.notFound' });
        // Only the last days.
        clock = new Date(2026, 11, 20, 10, 0);
        expect((await transcripts.matches(7, 7)).groups).toEqual([]);
    });

    it('assigning gives the lines to the person, each undoable; a line already theirs is left', async () => {
        const transcripts = model();
        await transcripts.heard({ at: clock, text: 'Who said this?', tag: other, recording: 101, use: 'context' });
        await transcripts.heard({ at: clock, text: 'Zoe did.', tag: person(7, 'Zoe'), recording: 107, use: 'context' });
        const id = (await transcripts.byDay())!._id;
        expect(
            await transcripts.assign(
                7,
                {
                    lines: [
                        { transcript: id, line: 1 },
                        { transcript: id, line: 2 }
                    ]
                },
                'user'
            )
        ).toBe(1);
        const items = (await transcripts.get(id)).items;
        expect(items[0]).toMatchObject({ speaker: { who: 'person', name: 'Zoe', sure: true }, changed: true });
        expect(items[1]).toMatchObject({ changed: false });
        expect((await transcripts.matches(7, 30)).groups).toEqual([]);
    });
});
