/** Release version from the root package.json, injected by Vite. */
export const appVersion: string = typeof __APP_VERSION__ === 'string' && __APP_VERSION__ !== '' ? __APP_VERSION__ : '2.0.0';

/**
 * The build, injected by Vite: the short git commit; the build time (on the dev server, when the commit was made);
 * and whether it's a production build or the dev server.
 */
export interface AppBuild {
    commit: string | null;
    builtAt: string | null;
    mode: 'production' | 'development';
}

const injected = typeof __APP_BUILD__ === 'object' && __APP_BUILD__ != null ? __APP_BUILD__ : {};

export const appBuild: AppBuild = { commit: injected.commit ?? null, builtAt: injected.builtAt ?? null, mode: injected.mode ?? 'development' };
