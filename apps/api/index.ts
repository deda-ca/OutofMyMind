import type { HealthResponse } from '@jarvis/shared';

/** Fetches the API server's health. */
export async function getHealth(baseUrl = ''): Promise<HealthResponse> {
    const res = await fetch(`${baseUrl}/api/health`);
    if (!res.ok) throw new Error(`Health check failed: ${res.status}`);
    return (await res.json()) as HealthResponse;
}
