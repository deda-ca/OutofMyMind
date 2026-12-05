// The Weather plugin's text (docs/plugins.md, Its text): the client puts it under `plugin.weather`. English only, as the rest.

export default {
    home: 'Home',
    homeHint: 'Used when you don’t name a place: a city with its province or state and country, so the right one is found. Empty: Jarvis asks where.',
    units: 'Units',
    unitsHint: 'celsius: °C, km/h, mm. fahrenheit: °F, mph, inches. You can still ask for the other.'
} as const;
