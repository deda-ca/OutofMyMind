/// <reference types="vite/client" />

declare const __APP_VERSION__: string;
declare const __APP_BUILD__: { commit: string | null; builtAt: string | null; mode: 'production' | 'development' };

declare module '*.vue' {
    import type { DefineComponent } from 'vue';
    const component: DefineComponent<object, object, unknown>;
    export default component;
}
