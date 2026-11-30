import fs from 'node:fs';

import type { HealthResponse } from '@jarvis/shared';

/** Reads a JSON file relative to the server package's folder, so it doesn't depend on the working directory. Null when it's missing. */
function readJson(relativePath: string): Record<string, unknown> | null {
    const file = new URL(`../../${relativePath}`, import.meta.url);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

/** The server package version (apps/server/package.json). */
export const version = readJson('package.json')!.version as string;

/** What's deployed: the release version, the commit and when it was built. */
export type BuildInfo = Pick<HealthResponse, 'repoVersion' | 'commit' | 'builtAt'>;

/**
 * What's deployed: written to build.json beside package.json by the deploy script. In a checkout there's no build.json,
 * so the repository version comes from the root package.json and the commit is unknown.
 */
export const build = (readJson('build.json') ?? { repoVersion: readJson('../../package.json')?.version ?? null, commit: null, builtAt: null }) as BuildInfo;
