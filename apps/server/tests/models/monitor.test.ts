import { describe, expect, it, vi } from 'vitest';

import { MonitorModel } from '../../src/models/monitor.ts';
import { createLogger } from '../../src/utility/index.ts';
import type { Gpu } from '../../src/types/index.ts';

const GPU: Gpu = { id: 'amd:0', vendor: 'amd', index: 0, name: 'Test', memoryUsedMb: 1, memoryTotalMb: 2, temperatureC: null, utilizationPct: null, powerDrawW: null, pcieGen: null, pcieWidth: null };

function model(gpus: () => Promise<Gpu[]>) {
    return new MonitorModel({ logger: createLogger({ console: false }), diskPath: process.cwd(), gpus });
}

describe('MonitorModel', () => {
    it('returns the machine and the cards', async () => {
        const view = await model(async () => [GPU]).get();
        expect(view.gpus).toEqual([GPU]);
        expect(view.system.cpu.coreCount).toBeGreaterThan(0);
    });

    it('reuses a reading under a second old, then reads again', async () => {
        vi.useFakeTimers();
        try {
            const read = vi.fn(async () => [GPU]);
            const monitor = model(read);
            await Promise.all([monitor.get(), monitor.get()]);
            await monitor.get();
            expect(read).toHaveBeenCalledTimes(1);
            vi.advanceTimersByTime(1000);
            await monitor.get();
            expect(read).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not keep a failed reading', async () => {
        const read = vi.fn<() => Promise<Gpu[]>>().mockRejectedValueOnce(new Error('boom')).mockResolvedValue([GPU]);
        const monitor = model(read);
        await expect(monitor.get()).rejects.toThrow('boom');
        await expect(monitor.get()).resolves.toMatchObject({ gpus: [GPU] });
    });
});
