import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { moveConfigFileSettings, readConfigFile } from '../src/config.ts';

// Settings that moved (docs/config.md, Settings that moved): read once from the old place and moved to the new one.

const dirs: string[] = [];
function configFile(text: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-moves-'));
    dirs.push(dir);
    const file = path.join(dir, 'config.jsonc');
    fs.writeFileSync(file, text);
    return file;
}

afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const OLD = `{
    // The owner's notifications.
    "notification": {
        "channels": {
            "screen": { "enabled": true },
            "telegram": { "botToken": "\${BOT}", "chatId": "123" }
        },
        "repeat": { "every": "5min" }
    }
}
`;

describe('notification.channels.telegram → modules.telegram', () => {
    it('is moved in the file once, the token still a reference, on as it was, the rest and its comments untouched', () => {
        const file = configFile(OLD);
        expect(moveConfigFileSettings(file)).toEqual(['notification.channels.telegram → modules.telegram']);
        const text = fs.readFileSync(file, 'utf8');
        expect(text).toContain("// The owner's notifications.");
        expect(text).toContain('${BOT}');
        expect(readConfigFile(file, { BOT: 'x:y' })).toEqual({
            notification: { channels: { screen: { enabled: true } }, repeat: { every: '5min' } },
            modules: { telegram: { enabled: true, botToken: 'x:y', chatId: '123' } }
        });
        // Once: nothing is left to move.
        expect(moveConfigFileSettings(file)).toEqual([]);
        expect(fs.readFileSync(file, 'utf8')).toBe(text);
    });

    it('keeps enabled: false, and the new place when both are there', () => {
        const off = configFile('{ "notification": { "channels": { "telegram": { "enabled": false, "botToken": "a", "chatId": 1 } } } }');
        moveConfigFileSettings(off);
        expect(readConfigFile(off, {}).modules).toEqual({ telegram: { enabled: false, botToken: 'a', chatId: 1 } });
        const both = configFile('{ "notification": { "channels": { "telegram": { "botToken": "old" } } }, "modules": { "telegram": { "botToken": "new" } } }');
        moveConfigFileSettings(both);
        expect(readConfigFile(both, {})).toEqual({ notification: { channels: {} }, modules: { telegram: { botToken: 'new' } } });
    });

    it('is read from the old place when the file still has it', () => {
        const file = configFile(OLD);
        expect(readConfigFile(file, { BOT: 'x:y' }).modules).toEqual({ telegram: { enabled: true, botToken: 'x:y', chatId: '123' } });
    });
});
