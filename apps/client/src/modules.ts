import { ref } from 'vue';
import type { Router } from 'vue-router';

import { onModuleEvent, onScreenEvent } from './alerts.ts';
import { api } from './api/index.ts';

// The modules that are on (docs/modules.md): a module's screen (Assistant → Browser) shows only while it is. Read when
// the app opens and again when the tools change (a module turned on or off in the config file).

/** The ids of the modules running. */
export const modulesOn = ref<ReadonlySet<string>>(new Set());

async function load(): Promise<void> {
    try {
        modulesOn.value = new Set((await api.module.list()).modules);
    } catch {
        // Kept as it was: the next change, or opening the app again, reads it.
    }
}

let stop: (() => void) | null = null;

/**
 * Starts following the modules, and what they tell the screens: a browser `handoff` opens the Browser panel, where you
 * take over. Returns nothing; `stopModules` ends it.
 */
export function startModules(router: Router): void {
    if (stop) return;
    void load();
    const offTool = onScreenEvent('tool', () => void load());
    const offModule = onModuleEvent((module, name) => {
        if (module === 'browser' && name === 'handoff') void router.push({ name: 'assistant-browser' });
    });
    stop = () => {
        offTool();
        offModule();
    };
}

export function stopModules(): void {
    stop?.();
    stop = null;
}
