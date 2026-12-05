import { PluginProvider, type Tool } from '@jarvis/plugin';

/**
 * 🪨 Basalt on the Tools screen: no tools. Its engines are on AI → Engines; the plugin brings their kind
 * (docs/engine-plugins.md), and its card's switch is whether they may be used.
 */
export class BasaltProvider extends PluginProvider {
    readonly id = 'basalt';
    readonly name = 'Basalt';
    readonly icon = '🪨';
    readonly description = 'Basalt engines, on AI → Engines. Turned off, they are kept but not started, and their models can’t be chosen.';
    readonly instructions = '';

    protected makeTools(): Tool[] {
        return [];
    }
}
