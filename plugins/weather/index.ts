import { definePlugin } from '@jarvis/plugin';

import { WeatherSettingsSchema } from './src/types.ts';

// 🌤️ Weather (docs/weather.md), a plugin (docs/plugins.md). This file stays light: the rest is imported when it is on.

export default definePlugin({
    id: 'weather',
    name: 'Weather',
    icon: '🌤️',
    description: 'The weather now and for the coming days, for your home or any place, from Open-Meteo: free, no key; the place’s name and coordinates go to open-meteo.com (docs/weather.md).',
    enabledByDefault: true,
    setup: 'home is where the owner lives, a city with its province or state and country ("Ottawa, Ontario, Canada"), so the right one is found; units is celsius or fahrenheit. No key or account. It works when weather__forecast answers for the home (no place given).',
    settings: WeatherSettingsSchema,
    card: [
        { key: 'home', label: 'plugin.weather.home', hint: 'plugin.weather.homeHint' },
        { key: 'units', label: 'plugin.weather.units', hint: 'plugin.weather.unitsHint' }
    ],
    async create(host) {
        const { WeatherProvider } = await import('./src/provider.ts');
        return { provider: new WeatherProvider({ logger: host.logger, settings: host.settings }) };
    }
});
