import { execSync } from 'node:child_process';
import fs from 'node:fs';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

/** The API server's TLS files: `<JW_DATA_DIR>/tls/server-key.pem` and `server-cert.pem`. */
const tlsPrefix = new URL('../../.data/tls/server', import.meta.url);
/** The repository version. Semantic-release updates the root package.json. */
const appVersion = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version as string;

/** The short git commit being built, or null outside a git checkout. */
function gitCommit(): string | null {
    try {
        return (
            execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
                .toString()
                .trim() || null
        );
    } catch {
        return null;
    }
}

/** When the checked-out commit was made (ISO), or null outside a git checkout: the dev server's "release" time. */
function gitCommitDate(): string | null {
    try {
        return (
            execSync('git log -1 --format=%cI', { stdio: ['ignore', 'pipe', 'ignore'] })
                .toString()
                .trim() || null
        );
    } catch {
        return null;
    }
}

export default defineConfig(({ command }) => ({
    plugins: [vue()],
    define: {
        __APP_VERSION__: JSON.stringify(appVersion),
        // The build label: the commit; when it was built (the dev server: when the commit was made); and the mode.
        __APP_BUILD__: JSON.stringify({
            commit: gitCommit(),
            builtAt: command === 'build' ? new Date().toISOString() : gitCommitDate(),
            mode: command === 'build' ? 'production' : 'development'
        })
    },
    server: {
        port: 6081,
        host: '0.0.0.0',
        strictPort: true,
        allowedHosts: ['dev.justwash.ca'],
        // Only the dev server needs them: a build runs without the data folder.
        https:
            command === 'serve'
                ? {
                      key: fs.readFileSync(new URL(`${tlsPrefix}-key.pem`)),
                      cert: fs.readFileSync(new URL(`${tlsPrefix}-cert.pem`))
                  }
                : undefined,
        proxy: {
            '/api': {
                target: 'https://localhost:6080',
                changeOrigin: true,
                secure: false,
                ws: true
            }
        }
    }
}));
