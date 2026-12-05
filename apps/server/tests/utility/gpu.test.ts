import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { parseLspciName, parseNumber, parseNvidia, pcieGeneration, queryAmd } from '../../src/utility/gpu.ts';

// The graphics card readers. AMD is read from files, so it is tested against a fake /sys/class/drm.

describe('parseNumber', () => {
    it('reads numbers and treats the rest as none', () => {
        expect(parseNumber(' 12.5 ')).toBe(12.5);
        expect(parseNumber('[N/A]')).toBeNull();
        expect(parseNumber('N/A')).toBeNull();
        expect(parseNumber('')).toBeNull();
        expect(parseNumber(undefined)).toBeNull();
    });
});

describe('parseNvidia', () => {
    it('reads one row per card', () => {
        const gpus = parseNvidia('0, NVIDIA GeForce RTX 5070 Ti, 1234, 16303, 55, 78, 245.50, 4, 16\n1, NVIDIA GeForce RTX 3050, 512, 6144, 42, 12, 89.00, 3, 8\n');
        expect(gpus).toHaveLength(2);
        expect(gpus[0]).toEqual({
            id: 'nvidia:0',
            vendor: 'nvidia',
            index: 0,
            name: 'NVIDIA GeForce RTX 5070 Ti',
            memoryUsedMb: 1234,
            memoryTotalMb: 16303,
            temperatureC: 55,
            utilizationPct: 78,
            powerDrawW: 245.5,
            pcieGen: 4,
            pcieWidth: 16
        });
        expect(gpus[1]!.id).toBe('nvidia:1');
    });

    it('reads [N/A] as none, not NaN', () => {
        const [gpu] = parseNvidia('0, NVIDIA GPU, 100, 8192, [N/A], [N/A], [N/A], [N/A], [N/A]');
        expect(gpu).toMatchObject({ temperatureC: null, utilizationPct: null, powerDrawW: null, pcieGen: null, pcieWidth: null, memoryUsedMb: 100 });
    });

    it('leaves out blank and broken rows', () => {
        expect(parseNvidia('\n\nnot a row\n0, NVIDIA GPU, 10, 2048, 30, 40, 50.0, 4, 16\n')).toHaveLength(1);
        expect(parseNvidia('')).toEqual([]);
    });
});

describe('pcieGeneration', () => {
    it('maps the link speed to the generation', () => {
        expect(pcieGeneration('2.5 GT/s PCIe')).toBe(1);
        expect(pcieGeneration('8.0 GT/s PCIe')).toBe(3);
        expect(pcieGeneration('16.0 GT/s PCIe')).toBe(4);
        expect(pcieGeneration('32.0 GT/s PCIe')).toBe(5);
        expect(pcieGeneration('Unknown')).toBeNull();
        expect(pcieGeneration('12.0 GT/s PCIe')).toBeNull();
    });
});

describe('parseLspciName', () => {
    it('takes the device name', () => {
        expect(parseLspciName('0a:00.0 "VGA compatible controller" "Advanced Micro Devices, Inc. [AMD/ATI]" "Navi 48 [Radeon RX 9070/9070 XT]" -rc1 "Sapphire" "Device e475"\n')).toBe(
            'Navi 48 [Radeon RX 9070/9070 XT]'
        );
        expect(parseLspciName('')).toBeNull();
    });
});

describe('queryAmd', () => {
    let root: string;
    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-drm-'));
    });
    afterEach(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    /** Writes a card's files under `root/<card>/device`. */
    function card(name: string, files: Record<string, string>) {
        for (const [file, content] of Object.entries(files)) {
            const target = path.join(root, name, 'device', file);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, content);
        }
    }

    const MIB = 1024 ** 2;

    it('reads an amdgpu card', async () => {
        card('card1', {
            vendor: '0x1002\n',
            product_name: 'AMD Radeon RX 7900 XTX\n',
            mem_info_vram_total: String(24560 * MIB),
            mem_info_vram_used: String(2048 * MIB),
            gpu_busy_percent: '37\n',
            current_link_speed: '16.0 GT/s PCIe\n',
            current_link_width: '16\n',
            'hwmon/hwmon3/temp1_input': '61000\n',
            'hwmon/hwmon3/power1_average': '98500000\n'
        });
        expect(await queryAmd(root)).toEqual([
            {
                id: 'amd:0',
                vendor: 'amd',
                index: 0,
                name: 'AMD Radeon RX 7900 XTX',
                memoryUsedMb: 2048,
                memoryTotalMb: 24560,
                temperatureC: 61,
                utilizationPct: 37,
                powerDrawW: 98.5,
                pcieGen: 4,
                pcieWidth: 16
            }
        ]);
    });

    it('falls back to the instant power reading, and none for a missing sensor', async () => {
        card('card0', { vendor: '0x1002\n', product_name: 'AMD GPU', mem_info_vram_total: String(8192 * MIB), 'hwmon/hwmon1/power1_input': '45000000\n' });
        const [gpu] = await queryAmd(root);
        expect(gpu).toMatchObject({ powerDrawW: 45, temperatureC: null, utilizationPct: null, pcieGen: null, pcieWidth: null, memoryUsedMb: 0 });
    });

    it('numbers the cards in order, and skips other vendors, connectors and cards without the driver', async () => {
        card('card0', { vendor: '0x10de\n', mem_info_vram_total: String(MIB) });
        card('card2', { vendor: '0x1002\n', product_name: 'Second', mem_info_vram_total: String(MIB) });
        card('card10', { vendor: '0x1002\n', product_name: 'Third', mem_info_vram_total: String(MIB) });
        card('card1', { vendor: '0x1002\n', product_name: 'First', mem_info_vram_total: String(MIB) });
        card('card3', { vendor: '0x1002\n', product_name: 'No driver counters' });
        card('card1-DP-1', { vendor: '0x1002\n', product_name: 'Connector', mem_info_vram_total: String(MIB) });
        expect((await queryAmd(root)).map((gpu) => [gpu.id, gpu.name])).toEqual([
            ['amd:0', 'First'],
            ['amd:1', 'Second'],
            ['amd:2', 'Third']
        ]);
    });

    it('is empty where there is no drm folder', async () => {
        expect(await queryAmd(path.join(root, 'missing'))).toEqual([]);
    });
});
