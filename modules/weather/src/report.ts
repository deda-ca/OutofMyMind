import { placeName } from './open-meteo.ts';
import type { Forecast, Place } from './types.ts';

// The forecast as the model reads it: a few short lines to answer from, in the place's own time.

/** The weather now and day by day, with other places of the name when the question didn't say which. */
export function describe(place: Place, forecast: Forecast, others: Place[] = []): string {
    const now = forecast.current;
    const units = forecast.current_units;
    const degrees = units.temperature_2m;
    const lines = [
        `${placeName(place)} (local time ${now.time.replace('T', ' ')}, ${forecast.timezone})`,
        `Now: ${round(now.temperature_2m)}${degrees}, feels like ${round(now.apparent_temperature)}${degrees}, ${condition(now.weather_code)}, humidity ${now.relative_humidity_2m}%, wind ${round(now.wind_speed_10m)} ${units.wind_speed_10m}` +
            (now.precipitation > 0 ? `, ${now.precipitation} ${units.precipitation} of precipitation in the last hour` : '') +
            '.'
    ];
    const daily = forecast.daily;
    daily.time.forEach((date, index) => {
        const label = index === 0 ? 'Today' : index === 1 ? 'Tomorrow' : weekday(date);
        const low = daily.temperature_2m_min[index];
        const high = daily.temperature_2m_max[index];
        const code = daily.weather_code[index];
        const chance = daily.precipitation_probability_max[index];
        const amount = daily.precipitation_sum[index];
        const parts = [
            low != null && high != null ? `${round(low)} to ${round(high)}${degrees}` : null,
            code != null ? condition(code) : null,
            chance != null ? `${chance}% chance of precipitation` : null,
            amount ? `${amount} ${units.precipitation} expected` : null
        ].filter(Boolean);
        lines.push(`${label} (${date}): ${parts.length > 0 ? parts.join(', ') : 'no forecast'}.`);
    });
    if (others.length > 0) lines.push(`(Other places of that name: ${others.map(placeName).join('; ')}. If one of those was meant, ask again with its region or country.)`);
    return lines.join('\n');
}

/** WMO weather codes, as Open-Meteo documents them. */
const CONDITIONS: Record<number, string> = {
    0: 'clear sky',
    1: 'mainly clear',
    2: 'partly cloudy',
    3: 'overcast',
    45: 'fog',
    48: 'freezing fog',
    51: 'light drizzle',
    53: 'drizzle',
    55: 'heavy drizzle',
    56: 'light freezing drizzle',
    57: 'freezing drizzle',
    61: 'light rain',
    63: 'rain',
    65: 'heavy rain',
    66: 'light freezing rain',
    67: 'freezing rain',
    71: 'light snow',
    73: 'snow',
    75: 'heavy snow',
    77: 'snow grains',
    80: 'light rain showers',
    81: 'rain showers',
    82: 'violent rain showers',
    85: 'light snow showers',
    86: 'heavy snow showers',
    95: 'thunderstorm',
    96: 'thunderstorm with light hail',
    99: 'thunderstorm with heavy hail'
};

export function condition(code: number): string {
    return CONDITIONS[code] ?? `weather code ${code}`;
}

function round(value: number): number {
    // Not -0: "-0°C" reads oddly.
    return Math.round(value) || 0;
}

function weekday(date: string): string {
    return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'long', timeZone: 'UTC' });
}
