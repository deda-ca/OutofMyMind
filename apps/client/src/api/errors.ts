import { ApiError } from '@jarvis/api';
import { has, t } from '../i18n/index.ts';

/** The error's `params` when they're placeholder values (`{ name: 'Weekend' }`), so `{name}` in the message is filled in. */
function placeholderValues(params: unknown): Record<string, string | number> | undefined {
    if (params == null || typeof params !== 'object' || Array.isArray(params)) return undefined;
    const entries = Object.entries(params).filter((entry): entry is [string, string | number] => typeof entry[1] === 'string' || typeof entry[1] === 'number');
    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** A sentence for an error thrown by an API request, in the active language, with the server's values filled in. */
export function errorMessage(error: unknown): string {
    if (error instanceof ApiError && has(error.key)) return t(error.key, placeholderValues(error.params));
    return t('api.error.unknown');
}
