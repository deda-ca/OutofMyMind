# Weather

> **Status: built (2026-12-03).** 🌤️ Weather, a [plugin](plugins.md) (`plugins/weather/`): one tool, tried live against Open-Meteo. Not yet tried in a conversation with the local model.

"What's the weather like?", "do I need an umbrella tomorrow?", "how cold will it be in Montreal on Saturday?": Jarvis looks it up and answers from the forecast.

The forecast comes from **[Open-Meteo](https://open-meteo.com)**: free, with no account or key, so there is nothing to set up. It is the one part of Jarvis that needs the internet for this: **the place's name, and its coordinates, go to open-meteo.com**. Nothing else does (no IP-based location, no account).

## What v1 did, and what changes

v1's `weather` plugin (`plugins/weather/`) was an MCP server with one tool, `get_weather`, on Open-Meteo. It worked, so its design is kept: the geocoding, the "there are many Kingstons" rules, the report the model speaks from.

| v1                                                                         | v2                                                                                                                              |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| An MCP plugin, a Node process of its own.                                  | A plugin: in Jarvis's process, turned on or off on its card, tools with declared effects (`read`, external).                    |
| `WEATHER_HOME` and `WEATHER_UNITS` in the environment, read once at start. | `plugins.weather.home` and `.units` in the settings, read on each call: a saved change applies to the next question.            |
| The home was written into the tool's description when the plugin started.  | It is in the provider's instructions, built for each reply, so it follows the settings.                                         |
| Open-Meteo's answers were cast to their types.                             | They are checked (zod): an answer that changed shape is "couldn't be read", not a crash or a wrong number.                      |
| 1–7 days. The precipitation amount was fetched but not said.               | 1–16 days (Open-Meteo's most), the description saying past a week is less sure. The amount expected is said when there is some. |
| A call kept going when the reply was stopped.                              | The reply's stop aborts the request (with the 10-second timeout).                                                               |

## The tool

Provider `weather`, 🌤️ Weather. **`read` and external**: turning off External on the Tools screen turns it off.

| Tool                | Arguments                                                                                                                                                               | Returns                                                                                                     |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `weather__forecast` | `location?` (a city; "Kingston, Ontario, Canada" works), `region?`, `country?` (name or two-letter code), `days?` (1–16, default 2), `units?` (`celsius`, `fahrenheit`) | The place and its local time; now (temperature, feels like, conditions, humidity, wind); then a line a day. |

Without a `location`, it is the home (`plugins.weather.home`); without either, the tool fails with "Which place?" and the model asks.

```
Kingston, Ontario, Canada (local time 2026-12-03 14:00, America/Toronto)
Now: 0°C, feels like -6°C, light snow, humidity 81%, wind 18 km/h, 0.2 mm of precipitation in the last hour.
Today (2026-12-03): -4 to 1°C, light snow, 80% chance of precipitation, 2.4 mm expected.
Tomorrow (2026-12-04): -2 to 4°C, overcast, 10% chance of precipitation.
```

The provider's instructions, with the home as the settings say now:

> Use weather\_\_forecast for the weather, now or in the coming days; don't guess it. The owner lives in Ottawa, Ontario, Canada: leave the place out for there. Answer what was asked (an umbrella, a coat, the weekend) from the forecast, briefly and with rounded numbers, rather than reading all of it out.

### Finding the place

1. The place is split when it comes in one field: "Kingston, Ontario, Canada" is a location, a region and a country; "Paris, FR" (a two-letter code) a location and a country; "Paris, France" a location and a region, which is also matched against the country.
2. Open-Meteo's geocoder is asked for the name (20 results), with the country code when there is one ("USA", "UK", "England" and a few others people say are turned into codes).
3. The results are narrowed by the country's name and by the region (the province or state, the county, or the country), without case or accents ("Quebec" is "Québec").
4. The first is used. When the question didn't give a region or a country, up to three others of the same name are listed after the forecast, so the model can ask "the one in Ontario?".

Places found are kept while Jarvis runs (100 at most), so the home is looked up once.

### Failures

Each is a failed result in words the model can pass on: no place given and no home; no place of that name; the service unreachable (or no answer in 10 seconds); the service refusing (its `reason`); an answer that couldn't be read. Arguments out of range are refused before anything is sent.

## Settings

**Home** and **Units** are on Weather's card on Assistant → Tools, set there and applied at once (its `card`, [Plugins](plugins.md)); all of them are also on System → Configuration:

```jsonc
"plugins": {
    "weather": {
        "home": "Ottawa, Ontario, Canada", // used when no place is named; empty: Jarvis asks where
        "units": "celsius",                // or "fahrenheit" (°F, mph, inches)
        "enabled": true                    // on by default
    }
}
```

## Pieces

```
plugins/weather/
  index.ts              its definition and settings schema
  src/types.ts          the settings, Place, and Open-Meteo's answers (zod)
  src/open-meteo.ts     OpenMeteo: locate (geocoding, narrowing, the cache) and forecast
  src/report.ts         the forecast as lines for the model; the WMO weather codes
  src/provider.ts       WeatherProvider: weather__forecast and the instructions
  tests/weather.test.ts against a fake Open-Meteo
```

It has no text of its own on the screens (no `i18n/en.ts`), no data in the database and no data folder. It only reads, so there is nothing to undo.

## Later

Not built until it is used:

- **Hourly**: "will it rain at 4?" is answered from the day's chance today. Open-Meteo has hourly values; an `hours` argument would add them.
- **Alerts** (warnings from the national weather services): Open-Meteo has none; it would need another source per country.
- **A notice in the morning** is a [scheduled task](schedules.md) already ("every day at 7: tell me if I need an umbrella"); nothing to add here.
