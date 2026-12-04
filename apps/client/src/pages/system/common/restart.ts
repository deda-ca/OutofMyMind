import { computed, ref } from 'vue';
import type { RestartStarted } from '@jarvis/api';
import { api } from '../../../api/index.ts';
import { errorMessage } from '../../../api/errors.ts';
import { t } from '../../../i18n/index.ts';

// "Restart server" (docs/restart.md), on the Maintenance and Configuration pages: ask the server to restart, then wait
// for /health to report another start time.

/** How long the page waits for the new server before it gives up. */
export const RESTART_TIMEOUT_MS = 60_000;
/** How often it asks /health meanwhile. */
const POLL_MS = 1000;

/**
 * Waits until `/health` reports a start time other than `previous`: the new server is answering. A failed call (the
 * server is down between the two) is just another try. Resolves false after `timeoutMs`.
 */
export async function waitForRestart(
    health: () => Promise<{ startedAt?: string }>,
    previous: string,
    options: { timeoutMs?: number; pollMs?: number; now?: () => number; sleep?: (ms: number) => Promise<void> } = {}
): Promise<boolean> {
    const { timeoutMs = RESTART_TIMEOUT_MS, pollMs = POLL_MS, now = Date.now, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = options;
    const deadline = now() + timeoutMs;
    while (now() < deadline) {
        await sleep(pollMs);
        try {
            // No start time: the answer to someone not signed in (the token was refused), so not a sign of the restart.
            const { startedAt } = await health();
            if (startedAt != null && startedAt !== previous) return true;
        } catch {
            // Down for the moment: try again.
        }
    }
    return false;
}

/** The restart's state, for the page: what to show, and whether the button is busy. */
export type RestartStatus = { kind: 'idle' } | { kind: 'restarting' } | { kind: 'done' } | { kind: 'failed'; message: string };

/** The Restart server button's state and action. `onRestarted` runs once the new server answers (e.g. to reload the page's data). */
export function useRestart(onRestarted?: () => void | Promise<void>) {
    const status = ref<RestartStatus>({ kind: 'idle' });
    const busy = computed(() => status.value.kind === 'restarting');

    async function restart(): Promise<void> {
        if (busy.value || !window.confirm(t('system.restart.confirm'))) return;
        status.value = { kind: 'restarting' };
        let started: RestartStarted;
        try {
            started = await api.maintenance.restart();
        } catch (error) {
            status.value = { kind: 'failed', message: errorMessage(error) };
            return;
        }
        if (await waitForRestart(() => api.health(), started.startedAt)) {
            status.value = { kind: 'done' };
            await onRestarted?.();
        } else {
            status.value = { kind: 'failed', message: t('system.restart.timeout', { seconds: RESTART_TIMEOUT_MS / 1000 }) };
        }
    }

    return { status, busy, restart, dismiss: () => (status.value = { kind: 'idle' }) };
}
