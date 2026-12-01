import { onBeforeUnmount, onMounted, ref } from 'vue';
import type { MonitorView } from '@jarvis/api';
import { api } from '../../../api/index.ts';
import { errorMessage } from '../../../api/errors.ts';

/** How often the machine is read. The server reuses a reading under a second old. */
export const MONITOR_POLL_MS = 2000;

/**
 * The machine now (`GET /system/monitor`), refreshed while the page is open. Pauses while the tab is hidden and reads
 * again the moment it is shown. Never has two reads in flight. A failed read keeps the last figures and sets `error`.
 */
export function useMonitor(intervalMs = MONITOR_POLL_MS) {
    const view = ref<MonitorView | null>(null);
    const error = ref('');
    let timer: ReturnType<typeof setInterval> | null = null;
    let reading = false;

    async function read() {
        if (reading || document.hidden) return;
        reading = true;
        try {
            view.value = await api.monitor.get();
            error.value = '';
        } catch (e) {
            error.value = errorMessage(e);
        } finally {
            reading = false;
        }
    }

    onMounted(() => {
        void read();
        timer = setInterval(read, intervalMs);
        document.addEventListener('visibilitychange', read);
    });
    onBeforeUnmount(() => {
        if (timer) clearInterval(timer);
        document.removeEventListener('visibilitychange', read);
    });

    return { view, error };
}
