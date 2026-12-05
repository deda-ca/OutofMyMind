import z from 'zod';

import { PluginProvider, ToolFailure, defineTool, type PluginLogger, type Tool } from '@jarvis/plugin';

import { DAYS_MAX, OpenMeteo, WeatherError } from './open-meteo.ts';
import { describe } from './report.ts';
import { UNITS, type WeatherSettings } from './types.ts';

/** What the Weather tool needs. */
export interface WeatherBackend {
    logger: PluginLogger;
    /** `plugins.weather` as the config file says now (read again when it is saved). */
    settings: () => WeatherSettings;
    /** Its own Open-Meteo (tests). */
    weather?: OpenMeteo;
}

/** 🌤️ Weather (docs/weather.md): the weather now and the coming days for any place, from Open-Meteo. Leaves the machine. */
export class WeatherProvider extends PluginProvider {
    readonly id = 'weather';
    readonly name = 'Weather';
    readonly icon = '🌤️';
    readonly description = 'The weather now and for the coming days, for your home or any place, from Open-Meteo (free, no key). The place’s name and coordinates go to open-meteo.com.';
    private readonly backend: WeatherBackend;
    private readonly weather: OpenMeteo;

    constructor(backend: WeatherBackend) {
        super();
        this.backend = backend;
        this.weather = backend.weather ?? new OpenMeteo();
    }

    /** For the model, with the home as the settings say now. */
    get instructions(): string {
        const home = this.backend.settings().home;
        return (
            'Use weather__forecast for the weather, now or in the coming days; don’t guess it. ' +
            (home ? `{{user}} lives in ${home}: leave the place out for there. ` : 'No home is set: ask {{user}} where when they don’t say. ') +
            'Answer what was asked (an umbrella, a coat, the weekend) from the forecast, briefly and with rounded numbers, rather than reading all of it out.'
        );
    }

    protected makeTools(): Tool[] {
        return [
            defineTool({
                name: 'forecast',
                effect: 'read',
                external: true,
                description:
                    'The weather now (temperature, feels like, conditions, humidity, wind) and day by day from today (low and high, conditions, chance and amount of precipitation) for a place. ' +
                    'Give the city or town with its province or state and country when known, so the right one is found (there are many Kingstons). Leave the place out for the user’s home.',
                args: z.object({
                    location: z.string().trim().max(200).optional().describe('City or town, e.g. "Kingston"; "Kingston, Ontario, Canada" works too. Leave it out for the user’s home.'),
                    region: z.string().trim().max(100).optional().describe('Province, state or region, e.g. "Ontario".'),
                    country: z.string().trim().max(100).optional().describe('Country name or two-letter code, e.g. "Canada" or "CA".'),
                    days: z
                        .int()
                        .min(1)
                        .max(DAYS_MAX)
                        .optional()
                        .describe(`Days of forecast from today (1–${DAYS_MAX}, default 2: today and tomorrow). For a day ahead, enough days to reach it; past a week it is less sure.`),
                    units: z.enum(UNITS).optional().describe('Only when the user asks for the other units; the default is theirs.')
                }),
                run: async ({ location, region, country, days = 2, units }, { signal }) => {
                    const settings = this.backend.settings();
                    const query = location ? { location, region, country } : settings.home ? { location: settings.home } : null;
                    if (!query) throw new ToolFailure('Which place? None was given and no home is set (plugins.weather.home). Ask the user.');
                    try {
                        const started = Date.now();
                        const { place, others } = await this.weather.locate(query, signal);
                        const forecast = await this.weather.forecast(place, days, units ?? settings.units, signal);
                        this.backend.logger.debug({ place: place.name, days, ms: Date.now() - started }, 'Weather.');
                        return describe(place, forecast, others);
                    } catch (error) {
                        if (error instanceof WeatherError) {
                            this.backend.logger.debug({ reason: error.message }, 'No weather.');
                            throw new ToolFailure(error.message);
                        }
                        throw error;
                    }
                }
            })
        ];
    }
}
