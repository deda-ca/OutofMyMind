import type z from 'zod';

import { ForecastSchema, GeocodingSchema, type Forecast, type Place, type PlaceQuery, type Units } from './types.ts';

// Open-Meteo (https://open-meteo.com): free, no account or key. A place's name is looked up with its geocoding API, then
// the forecast is fetched for its coordinates. Only the name and the coordinates leave this machine.

const GEOCODING_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const TIMEOUT_MS = 10_000;
/** Places looked up, kept while Jarvis runs (places don't move). */
const PLACES_MAX = 100;
/** The most days Open-Meteo forecasts. */
export const DAYS_MAX = 16;

/** Country names people say that the geocoder's names don't match. */
const COUNTRY_ALIASES: Record<string, string> = {
    usa: 'US',
    'united states': 'US',
    'united states of america': 'US',
    america: 'US',
    uk: 'GB',
    britain: 'GB',
    'great britain': 'GB',
    'united kingdom': 'GB',
    england: 'GB',
    scotland: 'GB',
    wales: 'GB'
};

/** Why the weather couldn't be had, in words for the model. */
export class WeatherError extends Error {}

/** A place found, and others of the same name when the question didn't say which. */
export interface Located {
    place: Place;
    others: Place[];
}

export class OpenMeteo {
    private readonly fetch: typeof fetch;
    private readonly places = new Map<string, Located>();

    /** `fetchImpl` is for tests. */
    constructor(fetchImpl: typeof fetch = (input, init) => fetch(input, init)) {
        this.fetch = fetchImpl;
    }

    /** Finds the place. Throws `WeatherError` when there is none of that name. */
    public async locate(query: PlaceQuery, signal?: AbortSignal): Promise<Located> {
        const wanted = normalise(query);
        const key = JSON.stringify(wanted).toLowerCase();
        const cached = this.places.get(key);
        if (cached) return cached;

        const params = new URLSearchParams({ name: wanted.location, count: '20', language: 'en', format: 'json' });
        const code = wanted.country ? countryCode(wanted.country) : undefined;
        if (code) params.set('countryCode', code);
        const data = await this.get(`${GEOCODING_URL}?${params}`, GeocodingSchema, signal);
        let found = (data.results ?? []).map((item) => ({
            place: { name: item.name, region: item.admin1, country: item.country, latitude: item.latitude, longitude: item.longitude } satisfies Place,
            admin2: item.admin2
        }));
        if (wanted.country && !code) found = found.filter(({ place }) => matches(place.country, wanted.country!));
        // A region may be a county, or a country: "Paris, France" comes as a location and a region.
        if (wanted.region) found = found.filter(({ place, admin2 }) => matches(place.region, wanted.region!) || matches(admin2, wanted.region!) || matches(place.country, wanted.region!));
        if (found.length === 0) {
            const where = [wanted.location, wanted.region, wanted.country].filter(Boolean).join(', ');
            throw new WeatherError(`No place called "${where}" was found. Check the spelling, or give the province or state and the country.`);
        }
        const [first, ...rest] = found.map(({ place }) => withoutEmpty(place));
        // Others of the name only when the question didn't narrow it down.
        const located: Located = { place: first!, others: wanted.region || wanted.country ? [] : rest.slice(0, 3) };
        this.places.set(key, located);
        while (this.places.size > PLACES_MAX) this.places.delete(this.places.keys().next().value!);
        return located;
    }

    /** The weather now and for `days` days from today, in the place's own time. */
    public async forecast(place: Place, days: number, units: Units, signal?: AbortSignal): Promise<Forecast> {
        const params = new URLSearchParams({
            latitude: String(place.latitude),
            longitude: String(place.longitude),
            current: 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,precipitation',
            daily: 'temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max,precipitation_sum',
            timezone: 'auto',
            forecast_days: String(days),
            temperature_unit: units,
            wind_speed_unit: units === 'fahrenheit' ? 'mph' : 'kmh',
            precipitation_unit: units === 'fahrenheit' ? 'inch' : 'mm'
        });
        return this.get(`${FORECAST_URL}?${params}`, ForecastSchema, signal);
    }

    /** GETs JSON and checks it. Throws `WeatherError`, or the abort when `signal` was aborted. */
    private async get<Schema extends z.ZodType>(url: string, schema: Schema, signal?: AbortSignal): Promise<z.infer<Schema>> {
        const timeout = AbortSignal.timeout(TIMEOUT_MS);
        let response: Response;
        try {
            response = await this.fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, headers: { accept: 'application/json' } });
        } catch (error) {
            if (signal?.aborted) throw error;
            throw new WeatherError(`The weather service couldn’t be reached (${timeout.aborted ? 'no answer in 10 seconds' : (error as Error).message}).`);
        }
        const body: unknown = await response.json().catch(() => undefined);
        if (!response.ok) {
            const reason = (body as { reason?: unknown } | undefined)?.reason;
            throw new WeatherError(`The weather service refused: ${typeof reason === 'string' ? reason : `HTTP ${response.status}`}.`);
        }
        const parsed = schema.safeParse(body);
        if (!parsed.success) throw new WeatherError('The weather service’s answer couldn’t be read.');
        return parsed.data;
    }
}

/** "Kingston, Ontario, Canada" in the one field, split into location, region and country. */
export function normalise(query: PlaceQuery): PlaceQuery {
    const parts = query.location
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
    const location = parts[0];
    if (!location) throw new WeatherError('Which place? Give a city or town.');
    let region = query.region?.trim() || undefined;
    let country = query.country?.trim() || undefined;
    if (parts.length >= 3) {
        region ??= parts[1];
        country ??= parts[2];
    } else if (parts.length === 2) {
        // "Paris, FR" (a code) is a country; "Kingston, Ontario" or "Paris, France" is matched as a region or a country.
        if (!country && countryCode(parts[1]!)) country = parts[1];
        else region ??= parts[1];
    }
    return { location, ...(region ? { region } : {}), ...(country ? { country } : {}) };
}

/** The place's name with its region (when it isn't the same) and country: "Kingston, Ontario, Canada". */
export function placeName(place: Place): string {
    return [place.name, place.region !== place.name ? place.region : undefined, place.country].filter(Boolean).join(', ');
}

/** A two-letter country code when the text is one (or a name people say for one); otherwise undefined, matched by name. */
function countryCode(country: string): string | undefined {
    const text = country.trim();
    if (/^[A-Za-z]{2}$/.test(text)) return text.toUpperCase();
    return COUNTRY_ALIASES[text.toLowerCase().replaceAll('.', '')];
}

function matches(value: string | undefined, wanted: string): boolean {
    if (!value) return false;
    const a = fold(value);
    const b = fold(wanted);
    return a === b || a.startsWith(b) || b.startsWith(a);
}

/** Without case or accents: "Québec" is "quebec". */
function fold(text: string): string {
    return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

function withoutEmpty(place: Place): Place {
    return Object.fromEntries(Object.entries(place).filter(([, value]) => value !== undefined)) as unknown as Place;
}
