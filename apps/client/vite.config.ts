import { execSync } from 'node:child_process';
import fs from 'node:fs';
import vue from '@vitejs/plugin-vue';
import { parse as parseJsonc } from 'jsonc-parser';
import { defineConfig } from 'vite';

/** The API server's TLS files: `.data/system/secrets/tls/server-key.pem` and `server-cert.pem`. */
const tlsPrefix = new URL('../../.data/system/secrets/tls/server', import.meta.url);
const keyUrl = new URL(`${tlsPrefix}-key.pem`);
const certUrl = new URL(`${tlsPrefix}-cert.pem`);
/** Whether the API server runs with TLS (its certificate files exist); otherwise it runs over plain HTTP. */
const hasTls = fs.existsSync(keyUrl) && fs.existsSync(certUrl);
/**
 * The API server's port, from the data folder's `config.jsonc` (`port`, a number or a numeric string), else the server's
 * default, 6080. The dev server takes the next one up, so the two never drift apart.
 */
function serverPort(): number {
    try {
        const config: unknown = parseJsonc(fs.readFileSync(new URL('../../.data/config.jsonc', import.meta.url), 'utf8'), [], { allowTrailingComma: true });
        const port = Number(config && typeof config === 'object' && 'port' in config ? config.port : NaN);
        return Number.isInteger(port) && port > 0 && port < 65535 ? port : 6080;
    } catch {
        return 6080;
    }
}
const apiPort = serverPort();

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
        port: apiPort + 1,
        host: '0.0.0.0',
        strictPort: true,
        // Only the dev server needs them, and only when present: a build runs without the data folder.
        https: command === 'serve' && hasTls ? { key: fs.readFileSync(keyUrl), cert: fs.readFileSync(certUrl) } : undefined,
        proxy: {
            '/api': {
                target: `${hasTls ? 'https' : 'http'}://localhost:${apiPort}`,
                changeOrigin: true,
                secure: false,
                ws: true
            }
        }
    }
}));
