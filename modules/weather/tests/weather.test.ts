import { describe, expect, it } from 'vitest';

import weatherModule from '../index.ts';
import { OpenMeteo, normalise } from '../src/open-meteo.ts';
import { WeatherProvider } from '../src/provider.ts';
import { WeatherSettingsSchema, type Forecast, type WeatherSettings } from '../src/types.ts';
import { memoryStore, quietLogger } from './helpers.ts';

const KINGSTONS = [
    { name: 'Kingston', latitude: 17.997, longitude: -76.793, country: 'Jamaica', country_code: 'JM', admin1: 'Kingston' },
    { name: 'Kingston', latitude: 44.23, longitude: -76.48, country: 'Canada', country_code: 'CA', admin1: 'Ontario', admin2: 'Frontenac County' },
    { name: 'Kingston', latitude: 41.93, longitude: -74, country: 'United States', country_code: 'US', admin1: 'New York' }
];

const FORECAST: Forecast = {
    timezone: 'America/Toronto',
    current_units: { temperature_2m: '°C', wind_speed_10m: 'km/h', precipitation: 'mm' },
    current: { time: '2026-12-03T14:00', temperature_2m: -0.4, apparent_temperature: -5.6, relative_humidity_2m: 81, weather_code: 71, wind_speed_10m: 18.4, precipitation: 0.2 },
    daily: {
        time: ['2026-12-03', '2026-12-04', '2026-12-05'],
        temperature_2m_max: [1.2, 3.6, null],
        temperature_2m_min: [-4.1, -2.5, null],
        weather_code: [71, 3, null],
        precipitation_probability_max: [80, 10, null],
        precipitation_sum: [2.4, 0, null]
    }
};

/** A fetch answering as Open-Meteo would, keeping the addresses asked for. */
function fakeFetch(answer: (url: URL) => { status?: number; body: unknown } | Error = defaultAnswer) {
    const asked: URL[] = [];
    const fetchImpl = (async (input: string | URL | Request) => {
        const url = new URL(String(input));
        asked.push(url);
        const reply = answer(url);
        if (reply instanceof Error) throw reply;
        return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    return { fetchImpl, asked };
}

function defaultAnswer(url: URL): { body: unknown } {
    if (url.hostname.startsWith('geocoding')) {
        const code = url.searchParams.get('countryCode');
        const name = url.searchParams.get('name');
        return { body: { results: KINGSTONS.filter((item) => item.name === name && (!code || item.country_code === code)) } };
    }
    return { body: FORECAST };
}

function provider(settings: Partial<WeatherSettings> = {}, answer?: Parameters<typeof fakeFetch>[0]) {
    const fake = fakeFetch(answer);
    const weather = new WeatherProvider({ logger: quietLogger(), settings: () => WeatherSettingsSchema.parse(settings), weather: new OpenMeteo(fake.fetchImpl) });
    const tool = weather.tools()[0]!;
    const run = (args: Record<string, unknown>) => tool.run(args, { signal: new AbortController().signal });
    return { weather, run, asked: fake.asked };
}

describe('the Weather module', () => {
    it('is on by default, and its settings are valid when the section is empty', () => {
        expect(weatherModule.id).toBe('weather');
        expect(weatherModule.enabledByDefault).toBe(true);
        expect(weatherModule.settings.parse({})).toEqual({ home: '', units: 'celsius' });
        expect(() => weatherModule.settings.parse({ units: 'kelvin' })).toThrow();
    });

    it('starts with its host: one read tool that leaves the machine', async () => {
        const instance = await weatherModule.create({
            logger: quietLogger(),
            settings: () => WeatherSettingsSchema.parse({}),
            store: memoryStore(),
            ask: async () => '',
            model: async () => null,
            dataDir: '/nowhere',
            notify: async () => undefined,
            changed: () => undefined,
            publish: () => undefined,
            vault: { accounts: async () => [], locked: () => false, password: async () => '', token: async () => '' },
            secrets: { get: async () => null, set: async () => undefined },
            events: { on: () => () => undefined }
        });
        expect(instance.provider.id).toBe('weather');
        expect(instance.provider.source).toBe('module');
        expect(instance.provider.tools().map((tool) => [tool.name, tool.effect, tool.external])).toEqual([['forecast', 'read', true]]);
    });
});

describe('normalise', () => {
    it('splits a place written in one field', () => {
        expect(normalise({ location: 'Kingston, Ontario, Canada' })).toEqual({ location: 'Kingston', region: 'Ontario', country: 'Canada' });
        expect(normalise({ location: 'Paris, FR' })).toEqual({ location: 'Paris', country: 'FR' });
        expect(normalise({ location: 'Paris, France' })).toEqual({ location: 'Paris', region: 'France' });
        expect(normalise({ location: 'Kingston', region: ' Ontario ' })).toEqual({ location: 'Kingston', region: 'Ontario' });
        expect(() => normalise({ location: ' , ' })).toThrow('Which place?');
    });
});

describe('weather__forecast', () => {
    it('reports the weather now and day by day, in the place’s own time', async () => {
        const { run, asked } = provider();
        const outcome = await run({ location: 'Kingston', region: 'Ontario', days: 3 });
        expect(outcome.isError).toBeUndefined();
        expect(outcome.text).toBe(
            [
                'Kingston, Ontario, Canada (local time 2026-12-03 14:00, America/Toronto)',
                'Now: 0°C, feels like -6°C, light snow, humidity 81%, wind 18 km/h, 0.2 mm of precipitation in the last hour.',
                'Today (2026-12-03): -4 to 1°C, light snow, 80% chance of precipitation, 2.4 mm expected.',
                'Tomorrow (2026-12-04): -2 to 4°C, overcast, 10% chance of precipitation.',
                'Saturday (2026-12-05): no forecast.'
            ].join('\n')
        );
        const forecast = asked[1]!.searchParams;
        expect([forecast.get('latitude'), forecast.get('longitude'), forecast.get('forecast_days'), forecast.get('temperature_unit'), forecast.get('wind_speed_unit')]).toEqual([
            '44.23',
            '-76.48',
            '3',
            'celsius',
            'kmh'
        ]);
    });

    it('names the other places of the name when the question didn’t say which', async () => {
        const { run } = provider();
        const outcome = await run({ location: 'Kingston' });
        expect(outcome.text).toMatch(/^Kingston, Jamaica \(/);
        expect(outcome.text).toContain('(Other places of that name: Kingston, Ontario, Canada; Kingston, New York, United States.');
    });

    it('asks the geocoder by country code, a name people say included', async () => {
        const { run, asked } = provider();
        const outcome = await run({ location: 'Kingston', country: 'USA' });
        expect(asked[0]!.searchParams.get('countryCode')).toBe('US');
        expect(outcome.text).toMatch(/^Kingston, New York, United States \(/);
        expect(outcome.text).not.toContain('Other places');
    });

    it('uses the home when no place is given, in the units of the settings unless asked for the others', async () => {
        const { run, asked } = provider({ home: 'Kingston, Ontario, Canada', units: 'fahrenheit' });
        await run({});
        expect(asked[0]!.searchParams.get('name')).toBe('Kingston');
        expect(asked[1]!.searchParams.get('temperature_unit')).toBe('fahrenheit');
        expect(asked[1]!.searchParams.get('precipitation_unit')).toBe('inch');
        expect(asked[1]!.searchParams.get('forecast_days')).toBe('2');
        await run({ units: 'celsius' });
        // The place is looked up once.
        expect(asked.map((url) => url.hostname)).toEqual(['geocoding-api.open-meteo.com', 'api.open-meteo.com', 'api.open-meteo.com']);
        expect(asked[2]!.searchParams.get('temperature_unit')).toBe('celsius');
    });

    it('says the home in its instructions, read as the settings are now', () => {
        expect(provider({ home: 'Ottawa, Ontario, Canada' }).weather.instructions).toContain('{{user}} lives in Ottawa, Ontario, Canada');
        expect(provider().weather.instructions).toContain('No home is set');
    });

    it('fails in words the model can use', async () => {
        expect(await provider().run({})).toEqual({ text: expect.stringContaining('no home is set'), isError: true });
        expect(await provider().run({ location: 'Atlantis' })).toEqual({ text: expect.stringContaining('No place called "Atlantis"'), isError: true });
        expect(await provider().run({ location: 'Kingston', region: 'Yukon' })).toEqual({ text: expect.stringContaining('"Kingston, Yukon"'), isError: true });
        expect(await provider().run({ location: 'Kingston', days: 30 })).toMatchObject({ text: expect.stringContaining('The arguments were refused'), isError: true });

        const down = provider({}, () => new TypeError('fetch failed'));
        expect(await down.run({ location: 'Kingston' })).toEqual({ text: 'The weather service couldn’t be reached (fetch failed).', isError: true });
        const refusing = provider({}, (url) => (url.hostname.startsWith('geocoding') ? defaultAnswer(url) : { status: 400, body: { error: true, reason: 'Latitude must be in range' } }));
        expect(await refusing.run({ location: 'Kingston' })).toEqual({ text: 'The weather service refused: Latitude must be in range.', isError: true });
        const garbled = provider({}, (url) => (url.hostname.startsWith('geocoding') ? defaultAnswer(url) : { body: { timezone: 'UTC' } }));
        expect(await garbled.run({ location: 'Kingston' })).toEqual({ text: 'The weather service’s answer couldn’t be read.', isError: true });
    });

    it('stops when the reply is stopped', async () => {
        const fake = fakeFetch(() => new DOMException('stopped', 'AbortError'));
        const weather = new WeatherProvider({ logger: quietLogger(), settings: () => WeatherSettingsSchema.parse({}), weather: new OpenMeteo(fake.fetchImpl) });
        const stop = new AbortController();
        stop.abort();
        await expect(weather.tools()[0]!.run({ location: 'Kingston' }, { signal: stop.signal })).rejects.toThrow('stopped');
    });
});
