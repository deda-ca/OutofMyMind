/// <reference types="vite/client" />

/** The repository version from the root package.json, injected by Vite. */
declare const __APP_VERSION__: string | undefined;
/** The build, injected by Vite. */
declare const __APP_BUILD__: { commit?: string | null; builtAt?: string | null; mode?: 'production' | 'development' } | undefined;

declare module '*.vue' {
    import type { DefineComponent } from 'vue';
    const component: DefineComponent<object, object, unknown>;
    export default component;
}
