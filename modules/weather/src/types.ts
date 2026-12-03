import z from 'zod';

// 🌤️ Weather (docs/weather.md): its settings, `modules.weather` in the config file, and what Open-Meteo gives back.

/** The units a forecast is given in: metric (°C, km/h, mm) or US (°F, mph, inches). */
export const UNITS = ['celsius', 'fahrenheit'] as const;

export type Units = (typeof UNITS)[number];

/** `modules.weather` in the config file. Read on each use: a saved file applies to the next question. */
export const WeatherSettingsSchema = z
    .object({
        home: z.string().trim().max(200).default('').meta({
            kind: 'text',
            description: 'Where you live, used when no place is named: a city with its province or state and country, so the right one is found. Empty: Jarvis asks where.',
            example: 'Ottawa, Ontario, Canada'
        }),
        units: z.enum(UNITS).default('celsius').meta({
            kind: 'text',
            description: 'celsius (°C, km/h, mm) or fahrenheit (°F, mph, inches), unless you ask for the other.',
            example: 'celsius'
        })
    })
    .strict();

export type WeatherSettings = z.infer<typeof WeatherSettingsSchema>;

/** A place found by the geocoder. */
export interface Place {
    name: string;
    /** Province, state or region. */
    region?: string;
    country?: string;
    latitude: number;
    longitude: number;
}

/** A place as the model asks for it. */
export interface PlaceQuery {
    /** A city or town ("Kingston"), or the whole of it ("Kingston, Ontario, Canada"). */
    location: string;
    /** Province, state or region ("Ontario"). */
    region?: string;
    /** Country name or two-letter code ("Canada", "CA"). */
    country?: string;
}

/** Open-Meteo's geocoding answer: what is read of it. */
export const GeocodingSchema = z.object({
    results: z
        .array(
            z.object({
                name: z.string(),
                latitude: z.number(),
                longitude: z.number(),
                country: z.string().optional(),
                country_code: z.string().optional(),
                admin1: z.string().optional(),
                admin2: z.string().optional()
            })
        )
        .optional()
});

/** A daily value that may be missing for a day. */
const Daily = z.array(z.number().nullable());

/** Open-Meteo's forecast answer: what is read of it. */
export const ForecastSchema = z.object({
    timezone: z.string(),
    current_units: z.object({ temperature_2m: z.string(), wind_speed_10m: z.string(), precipitation: z.string() }),
    current: z.object({
        time: z.string(),
        temperature_2m: z.number(),
        apparent_temperature: z.number(),
        relative_humidity_2m: z.number(),
        weather_code: z.number(),
        wind_speed_10m: z.number(),
        precipitation: z.number()
    }),
    daily: z.object({
        time: z.array(z.string()),
        temperature_2m_max: Daily,
        temperature_2m_min: Daily,
        weather_code: Daily,
        precipitation_probability_max: Daily,
        precipitation_sum: Daily
    })
});

export type Forecast = z.infer<typeof ForecastSchema>;
