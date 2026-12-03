import type { ModuleDefinition } from '@jarvis/module';
import browser from '@jarvis/module-browser';
import weather from '@jarvis/module-weather';
import web from '@jarvis/module-web';

// The modules this Jarvis has (docs/modules.md), in the order the Tools screen shows them. A module is a workspace in
// `modules/`; add it to the server's dependencies and here. Only its light definition is imported: the rest when it is on.

export const MODULES: readonly ModuleDefinition[] = [web as unknown as ModuleDefinition, browser as unknown as ModuleDefinition, weather as unknown as ModuleDefinition];

/** The modules' ids: their config sections, and provider ids no plugin can take. */
export const MODULE_IDS: readonly string[] = MODULES.map((module) => module.id);
