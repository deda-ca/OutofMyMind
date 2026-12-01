import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import type { Gpu } from '../types/index.ts';

// Reads the graphics cards. NVIDIA through `nvidia-smi`; AMD straight from the amdgpu driver's files in sysfs, which needs
// no ROCm tools (`rocm-smi`, `amd-smi`) installed. A machine without a card or driver reads as no cards, never an error.

const NVIDIA_QUERY = 'index,name,memory.used,memory.total,temperature.gpu,utilization.gpu,power.draw,pcie.link.gen.current,pcie.link.width.current';

/** A number from text, or null for nothing, `[N/A]`, `N/A` and anything else that isn't one. */
export function parseNumber(text: string | undefined): number | null {
    if (text === undefined) return null;
    const value = Number.parseFloat(text.trim());
    return Number.isFinite(value) ? value : null;
}

/** `nvidia-smi --query-gpu=… --format=csv,noheader,nounits` output → cards. A row that doesn't parse is left out. */
export function parseNvidia(stdout: string): Gpu[] {
    const gpus: Gpu[] = [];
    for (const line of stdout.split('\n')) {
        if (!line.trim()) continue;
        const [index, name, used, total, temperature, utilization, power, gen, width] = line.split(',').map((cell) => cell.trim());
        const parsedIndex = parseNumber(index);
        const memoryTotalMb = parseNumber(total);
        if (parsedIndex === null || !name || memoryTotalMb === null) continue;
        gpus.push({
            id: `nvidia:${parsedIndex}`,
            vendor: 'nvidia',
            index: parsedIndex,
            name,
            memoryUsedMb: parseNumber(used) ?? 0,
            memoryTotalMb,
            temperatureC: parseNumber(temperature),
            utilizationPct: parseNumber(utilization),
            powerDrawW: parseNumber(power),
            pcieGen: parseNumber(gen),
            pcieWidth: parseNumber(width)
        });
    }
    return gpus;
}

/** The NVIDIA cards, or none when `nvidia-smi` is missing, fails or takes longer than 5 seconds. */
export function queryNvidia(): Promise<Gpu[]> {
    return new Promise((resolve) => {
        execFile('nvidia-smi', [`--query-gpu=${NVIDIA_QUERY}`, '--format=csv,noheader,nounits'], { timeout: 5000 }, (error, stdout) => resolve(error ? [] : parseNvidia(stdout)));
    });
}

/** PCI vendor id of AMD. */
const AMD_VENDOR = '0x1002';

/** A link speed as sysfs words it (`16.0 GT/s PCIe`) → the PCIe generation, or null for a speed we don't know. */
export function pcieGeneration(speed: string): number | null {
    const gigaTransfers = parseNumber(speed);
    const generations: Record<number, number> = { 2.5: 1, 5: 2, 8: 3, 16: 4, 32: 5, 64: 6 };
    return gigaTransfers === null ? null : (generations[gigaTransfers] ?? null);
}

/** `lspci -mm` output for one device → its device name (`Navi 48 [Radeon RX 9070/9070 XT]`), or null. */
export function parseLspciName(output: string): string | null {
    // 0a:00.0 "VGA compatible controller" "Advanced Micro Devices, Inc. [AMD/ATI]" "Navi 48 [Radeon RX 9070/9070 XT]" -rc1 ...
    const fields = [...output.matchAll(/"([^"]*)"/g)].map((match) => match[1]!);
    return fields[2]?.trim() || null;
}

/** Reads one sysfs file; null when it isn't there or can't be read (a card without that sensor). */
async function readText(file: string): Promise<string | null> {
    try {
        return (await fs.promises.readFile(file, 'utf8')).trim();
    } catch {
        return null;
    }
}

/** The file's number, or null. */
async function readNumber(file: string): Promise<number | null> {
    const text = await readText(file);
    return text === null ? null : parseNumber(text);
}

/** A card's marketing name, asked once per PCI slot: its own `product_name`, else `lspci`, else the device id. */
const names = new Map<string, Promise<string>>();
function cardName(device: string, slot: string | null): Promise<string> {
    const key = slot ?? device;
    let name = names.get(key);
    if (!name) {
        name = (async () => {
            const product = await readText(path.join(device, 'product_name'));
            if (product) return product;
            if (slot) {
                const fromLspci = await new Promise<string | null>((resolve) => {
                    execFile('lspci', ['-s', slot, '-mm'], { timeout: 3000 }, (error, stdout) => resolve(error ? null : parseLspciName(stdout)));
                });
                if (fromLspci) return fromLspci;
            }
            const id = await readText(path.join(device, 'device'));
            return id ? `AMD GPU (${id})` : 'AMD GPU';
        })();
        names.set(key, name);
    }
    return name;
}

/** The AMD cards the amdgpu driver reports under `root` (`/sys/class/drm`; tests point it at a fake). */
export async function queryAmd(root = '/sys/class/drm'): Promise<Gpu[]> {
    let entries: string[];
    try {
        entries = await fs.promises.readdir(root);
    } catch {
        return [];
    }
    // `card0`, `card1`…; the `card0-DP-1` entries are its connectors.
    const cards = entries.filter((entry) => /^card\d+$/.test(entry)).sort((a, b) => Number(a.slice(4)) - Number(b.slice(4)));
    const gpus: Gpu[] = [];
    for (const card of cards) {
        const device = path.join(root, card, 'device');
        if ((await readText(path.join(device, 'vendor'))) !== AMD_VENDOR) continue;
        // Without the driver's memory counters this is not a card amdgpu manages (or the driver isn't loaded).
        const total = await readNumber(path.join(device, 'mem_info_vram_total'));
        if (total === null) continue;
        const used = await readNumber(path.join(device, 'mem_info_vram_used'));
        const utilization = await readNumber(path.join(device, 'gpu_busy_percent'));
        const hwmon = await findHwmon(device);
        const temperature = hwmon ? await readNumber(path.join(hwmon, 'temp1_input')) : null;
        // Watts as microwatts: the average where the card gives one, else the instant reading.
        const power = hwmon ? ((await readNumber(path.join(hwmon, 'power1_average'))) ?? (await readNumber(path.join(hwmon, 'power1_input')))) : null;
        const speed = await readText(path.join(device, 'current_link_speed'));
        const width = await readNumber(path.join(device, 'current_link_width'));
        const uevent = await readText(path.join(device, 'uevent'));
        const slot = uevent?.match(/^PCI_SLOT_NAME=(.+)$/m)?.[1] ?? null;
        const index = gpus.length;
        gpus.push({
            id: `amd:${index}`,
            vendor: 'amd',
            index,
            name: await cardName(device, slot),
            memoryUsedMb: (used ?? 0) / 1024 ** 2,
            memoryTotalMb: total / 1024 ** 2,
            temperatureC: temperature === null ? null : temperature / 1000,
            utilizationPct: utilization,
            powerDrawW: power === null ? null : power / 1_000_000,
            pcieGen: speed === null ? null : pcieGeneration(speed),
            pcieWidth: width
        });
    }
    return gpus;
}

/** The card's `hwmon` folder (its sensors), or null. */
async function findHwmon(device: string): Promise<string | null> {
    try {
        const [first] = (await fs.promises.readdir(path.join(device, 'hwmon'))).filter((entry) => entry.startsWith('hwmon')).sort();
        return first ? path.join(device, 'hwmon', first) : null;
    } catch {
        return null;
    }
}

/** Every graphics card the host reports, NVIDIA first. */
export async function queryGpus(): Promise<Gpu[]> {
    const [nvidia, amd] = await Promise.all([queryNvidia(), queryAmd()]);
    return [...nvidia, ...amd];
}
