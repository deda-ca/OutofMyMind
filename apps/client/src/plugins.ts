import { ref } from 'vue';
import type { Router } from 'vue-router';

import { onPluginEvent, onScreenEvent } from './alerts.ts';
import { api } from './api/index.ts';

// The plugins that are on (docs/plugins.md): a plugin's screen (Assistant → Browser) shows only while it is. Read when
// the app opens and again when the tools change (a plugin turned on or off in the config file).

/** The ids of the plugins running. */
export const pluginsOn = ref<ReadonlySet<string>>(new Set());

async function load(): Promise<void> {
    try {
        pluginsOn.value = new Set((await api.plugin.list()).plugins);
    } catch {
        // Kept as it was: the next change, or opening the app again, reads it.
    }
}

let stop: (() => void) | null = null;

/**
 * Starts following the plugins, and what they tell the screens: a browser `handoff` opens the Browser panel, where you
 * take over. Returns nothing; `stopPlugins` ends it.
 */
export function startPlugins(router: Router): void {
    if (stop) return;
    void load();
    const offTool = onScreenEvent('tool', () => void load());
    const offPlugin = onPluginEvent((plugin, name) => {
        if (plugin === 'browser' && name === 'handoff') void router.push({ name: 'assistant-browser' });
    });
    stop = () => {
        offTool();
        offPlugin();
    };
}

export function stopPlugins(): void {
    stop?.();
    stop = null;
}
