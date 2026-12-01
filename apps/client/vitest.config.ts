import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vitest/config';

// The plugin lets a test mount a .vue component (with `// @vitest-environment jsdom` at the top of the test).
export default defineConfig({
    plugins: [vue()],
    test: {
        include: ['tests/**/*.test.ts']
    }
});
