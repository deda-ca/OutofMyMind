/** Tests for the deploy's targets file and command line: node --test scripts/tests/ (part of npm test). */
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

import { loadTargets, parseTargets } from '../deploy/config.ts';
import { checkTier, parseOptions, UsageError } from '../deploy/options.ts';

const minimal = { tier: 'uat', ssh: 'me@host', appRoot: 'jarvis/uat', url: 'https://uat.example.com/', restart: 'pm2 restart jarvis-{env}' };
const parse = (targets: unknown) => parseTargets(JSON.stringify(targets), 'deploy.jsonc');

describe('targets', () => {
    it('fills in the defaults, the app folder and the placeholders', () => {
        const { uat } = parse({ uat: minimal });
        assert.deepEqual(uat, {
            name: 'uat',
            tier: 'uat',
            ssh: 'me@host',
            sshPort: 22,
            appRoot: 'jarvis/uat',
            appDir: 'jarvis/uat/app',
            url: 'https://uat.example.com',
            localUrl: 'https://127.0.0.1:6080',
            nodeSetup: 'true',
            restart: 'pm2 restart jarvis-uat',
            healthTimeout: 60,
            dataDir: 'jarvis/uat/data'
        });
    });

    it('fills {app} in nodeSetup and restart', () => {
        const { prod } = parse({
            prod: { ...minimal, tier: 'prod', appRoot: 'nodeapps/prod', nodeSetup: 'source nodevenv/{app}/24/bin/activate', restart: 'cloudlinux-selector restart --app-root {app}' }
        });
        assert.equal(prod!.nodeSetup, 'source nodevenv/nodeapps/prod/24/bin/activate');
        assert.equal(prod!.restart, 'cloudlinux-selector restart --app-root nodeapps/prod');
    });

    it('reads comments and trailing commas', () => {
        const text = `// targets\n{ "uat": { "tier": "uat", "ssh": "me@host", "appRoot": "a", "url": "http://localhost:6100", "restart": "true", }, }`;
        assert.equal(parseTargets(text, 'deploy.jsonc').uat!.url, 'http://localhost:6100');
    });

    it('lists every problem', () => {
        assert.throws(
            () => parse({ uat: { ...minimal, tier: 'staging', sshPort: 0, extra: 1 }, 'Bad Name': minimal }),
            (error: Error) => ['uat.tier', 'uat.sshPort', 'uat: Unrecognized key', 'Bad Name'].every((part) => error.message.includes(part))
        );
    });

    it('requires ssh, appRoot, url and restart', () => {
        for (const key of ['ssh', 'appRoot', 'url', 'restart']) {
            const { [key]: _, ...rest } = minimal as Record<string, string>;
            assert.throws(() => parse({ uat: rest }), new RegExp(`uat\\.${key}`));
        }
    });

    it('refuses a single quote in appRoot or dataDir, and a url that isn’t http(s)', () => {
        assert.throws(() => parse({ uat: { ...minimal, appRoot: "it's" } }), /appRoot can't contain a single quote/);
        assert.throws(() => parse({ uat: { ...minimal, dataDir: "it's" } }), /dataDir can't contain a single quote/);
        assert.throws(() => parse({ uat: { ...minimal, url: 'ftp://host' } }), /uat\.url/);
    });

    it('refuses an empty file and invalid JSONC', () => {
        assert.throws(() => parse({}), /no targets/);
        assert.throws(() => parseTargets('{ "uat": ', 'deploy.jsonc'), /isn't valid JSONC/);
    });

    it('reads the example file', () => {
        const targets = loadTargets(path.join(import.meta.dirname, '../deploy.example.jsonc'));
        assert.deepEqual(Object.keys(targets), ['uat', 'prod', 'uat-cpanel']);
        assert.equal(targets.prod!.restart, 'sudo systemctl restart jarvis-prod');
    });
});

describe('command line', () => {
    it('reads a target, a release and the flags', () => {
        assert.deepEqual(parseOptions(['uat', 'v2.2.0']), { list: false, target: 'uat', release: 'v2.2.0', dirty: false, skipTests: false });
        assert.equal(parseOptions(['uat', '--dirty']).dirty, true);
        assert.equal(parseOptions(['--list']).list, true);
    });

    it('refuses bad usage', () => {
        for (const args of [[], ['a', 'v2.1.0', 'b'], ['uat', 'v3.0.0'], ['uat', 'v2.1.0', '--dirty'], ['uat', '--force'], ['--list', 'uat']]) {
            assert.throws(() => parseOptions(args), UsageError, args.join(' '));
        }
    });

    it('a prod target needs a release and every test', () => {
        assert.throws(() => checkTier(parseOptions(['prod']), 'prod'), /deploys a release/);
        for (const flag of ['--skip-tests']) assert.throws(() => checkTier(parseOptions(['prod', 'v2.1.0', flag]), 'prod'), UsageError);
        assert.throws(() => checkTier(parseOptions(['prod', '--dirty']), 'prod'), UsageError);
        assert.doesNotThrow(() => checkTier(parseOptions(['prod', 'v2.1.0']), 'prod'));
    });

    it('a uat target takes any of them', () => {
        assert.doesNotThrow(() => checkTier(parseOptions(['uat', '--dirty', '--skip-tests']), 'uat'));
        assert.doesNotThrow(() => checkTier(parseOptions(['uat']), 'uat'));
    });
});
