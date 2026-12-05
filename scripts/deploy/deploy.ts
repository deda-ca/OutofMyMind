/**
 * Deploys the server and the built client to a target in scripts/deploy.jsonc. Run it through scripts/deploy.sh.
 * See docs/deployment.md.
 *
 *   scripts/deploy.sh --list                  # the targets
 *   scripts/deploy.sh uat                     # the working tree's HEAD, which must be clean
 *   scripts/deploy.sh uat v2.1.0              # a release tag, built from that tag's contents
 *   scripts/deploy.sh prod v2.1.0             # a release tag on the main branch
 *   scripts/deploy.sh uat --dirty             # uat only: the working tree as it is, uncommitted changes included (reported as <commit>-dirty)
 *   scripts/deploy.sh uat --skip-tests        # uat only: without the tests
 *
 * A target's tier sets the rules: a prod target always runs every test and deploys a clean release on the main branch.
 * Releases are cut with scripts/release.sh.
 * Steps: check, test (typecheck, then the unit tests), build, stage, upload, install on the host, restart, then wait until /health reports the deployed
 * commit (asked on the host, from loopback: the internet isn't told it). A release deployed to prod is then tagged prod/<release> and the tag pushed.
 */
import { spawnSync, type SpawnSyncOptions } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { loadTargets, type Target } from './config.ts';
import { checkTier, parseOptions, USAGE, UsageError, type Options } from './options.ts';

const SOURCE_REPO = path.resolve(import.meta.dirname, '../..'); // the checkout
const TARGETS_FILE = path.join(SOURCE_REPO, 'scripts/deploy.jsonc');

/** A step that failed: the message is printed in red, exit code 1. */
class Failure extends Error {}

const step = (text: string) => console.log(`\n\x1b[1m== ${text}\x1b[0m`);
const warn = (text: string) => console.log(`\x1b[33m!! ${text}\x1b[0m`);

/** Runs a command with its output shown; fails the deploy if it fails. */
function run(command: string, args: string[], options: SpawnSyncOptions = {}): void {
    const result = spawnSync(command, args, { stdio: 'inherit', ...options });
    if (result.error) throw new Failure(`${command}: ${result.error.message}`);
    if (result.status !== 0) throw new Failure(`${command} ${args[0] ?? ''} failed (exit code ${result.status ?? result.signal}).`);
}

/** Runs a command and returns its output, or null if it fails. */
function output(command: string, args: string[], cwd: string): string | null {
    const result = spawnSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return result.status === 0 ? result.stdout.trim() : null;
}

/** The branch production releases come from: main, or master in a repository that has no main. */
const mainBranch = (repo: string) => (output('git', ['rev-parse', '-q', '--verify', 'refs/heads/main'], repo) !== null ? 'main' : 'master');

const sshArgs = (target: Target) => ['-p', String(target.sshPort), '-o', 'BatchMode=yes'];
const ssh = (target: Target, command: string) => run('ssh', [...sshArgs(target), target.ssh, command]);

function list(): void {
    for (const target of Object.values(loadTargets(TARGETS_FILE))) {
        console.log(`${target.name.padEnd(16)} ${target.tier.padEnd(5)} ${target.url.padEnd(32)} ${target.ssh}:${target.appRoot}${target.description ? `  ${target.description}` : ''}`);
    }
}

/**
 * Jarvis's own packages, not on npm: their source ships next to the server, at these folders of the stage, and is
 * installed from there. A plugin (docs/plugins.md) is one of them.
 */
const LOCAL_PACKAGES: Record<string, { from: string; to: string }> = {
    '@jarvis/shared': { from: 'apps/shared', to: 'shared' },
    '@jarvis/plugin': { from: 'apps/plugin', to: 'plugin' },
    '@jarvis/ledger-db': { from: 'libs/ledger-db', to: 'ledger-db' },
    '@jarvis/ledger-viewer': { from: 'libs/ledger-viewer', to: 'ledger-viewer' },
    '@jarvis/plugin-web': { from: 'plugins/web', to: 'plugins/web' },
    '@jarvis/plugin-browser': { from: 'plugins/browser', to: 'plugins/browser' },
    '@jarvis/plugin-weather': { from: 'plugins/weather', to: 'plugins/weather' },
    '@jarvis/plugin-mail': { from: 'plugins/mail', to: 'plugins/mail' },
    '@jarvis/plugin-calendar': { from: 'plugins/calendar', to: 'plugins/calendar' },
    '@jarvis/plugin-contacts': { from: 'plugins/contacts', to: 'plugins/contacts' },
    '@jarvis/plugin-telegram': { from: 'plugins/telegram', to: 'plugins/telegram' },
    '@jarvis/plugin-basalt': { from: 'plugins/basalt', to: 'plugins/basalt' }
};

/**
 * A staged package.json for the host: production dependencies pinned to the versions installed here, which the tests
 * ran on, and Jarvis's own packages as `file:` links from `folder` (a folder of the stage).
 */
function pinDependencies(stage: string, repo: string, folder = '.', scripts?: Record<string, string>): void {
    const file = path.join(stage, folder, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
    const installed = (name: string): string => {
        for (const dir of [path.join(repo, 'apps/server/node_modules'), path.join(repo, 'node_modules')]) {
            const manifest = path.join(dir, name, 'package.json');
            if (fs.existsSync(manifest)) return JSON.parse(fs.readFileSync(manifest, 'utf8')).version;
        }
        throw new Failure(`${name} is not installed: run npm install.`);
    };
    const pinned = (name: string) => {
        const local = LOCAL_PACKAGES[name];
        return local ? `file:${path.posix.relative(folder, local.to) || '.'}` : installed(name);
    };
    pkg.dependencies = Object.fromEntries(Object.keys(pkg.dependencies ?? {}).map((name) => [name, pinned(name)]));
    delete pkg.devDependencies;
    if (scripts) pkg.scripts = scripts;
    else delete pkg.scripts;
    fs.writeFileSync(file, `${JSON.stringify(pkg, null, 4)}\n`);
}

/**
 * What /health answers on the host itself: asked over SSH with curl at the target's localUrl, so the server sees a
 * loopback address and tells the commit, which it tells no one else not signed in (docs/auth.md). `-k`: the server's
 * own certificate may be self-signed. Null when it doesn't answer.
 */
function health(target: Target): { commit?: unknown } | null {
    const command = `curl -fsSk --max-time 10 '${target.localUrl}/api/v1/health'`;
    const result = spawnSync('ssh', [...sshArgs(target), target.ssh, command], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000 });
    if (result.status !== 0) return null;
    try {
        return JSON.parse(result.stdout) as { commit?: unknown };
    } catch {
        return null;
    }
}

async function deploy(options: Options, temp: string[]): Promise<void> {
    const targets = loadTargets(TARGETS_FILE);
    const target = targets[options.target];
    if (!target) throw new UsageError(`No target ${options.target} in ${TARGETS_FILE}. Targets: ${Object.keys(targets).join(', ')}.`);
    checkTier(options, target.tier);
    const { release } = options;
    let repo = SOURCE_REPO;

    //// 1. Check ////
    step(`Check (${target.name}: ${target.tier}, ${target.url})`);
    let commit: string;
    if (release !== null) {
        if (output('git', ['rev-parse', '-q', '--verify', `refs/tags/${release}`], repo) === null) throw new Failure(`No tag ${release}: cut it with scripts/release.sh.`);
        commit = output('git', ['rev-parse', '--short', `${release}^{commit}`], repo)!;
        console.log(`Release ${release}`);
    } else {
        commit = output('git', ['rev-parse', '--short', 'HEAD'], repo)!;
        if (output('git', ['status', '--porcelain'], repo)) {
            if (!options.dirty) throw new Failure('The working tree has changes: commit or stash them, so the deployed code is a known commit (or deploy them anyway to a uat target with --dirty).');
            // The code is HEAD plus uncommitted changes: say so, in /health.
            warn(`--dirty: deploying uncommitted changes on top of ${commit}.`);
            commit = `${commit}-dirty`;
        }
    }
    if (target.tier === 'prod') {
        const main = mainBranch(repo);
        if (spawnSync('git', ['merge-base', '--is-ancestor', commit, main], { cwd: repo }).status !== 0) throw new Failure(`Production deploys a release that is on ${main}.`);
    }
    console.log(`Commit ${commit}`);
    if (spawnSync('ssh', [...sshArgs(target), target.ssh, 'true'], { stdio: 'inherit' }).status !== 0) throw new Failure(`Can't reach ${target.ssh} over SSH (a key is required).`);

    //// 2. Test ////
    step('Test');
    if (release !== null) {
        // Build what the release contains, not the working tree: unpack it into a clean folder and install there.
        repo = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-deploy-'));
        temp.push(repo);
        run('sh', ['-c', `git archive '${release}' | tar -x -C '${repo}'`], { cwd: SOURCE_REPO });
        run('npm', ['ci', '--no-audit', '--no-fund'], { cwd: repo });
    }
    if (options.skipTests) warn('--skip-tests: NO tests are run for this deploy.');
    else {
        run('npm', ['run', 'typecheck'], { cwd: repo });
        run('npm', ['test'], { cwd: repo });
    }

    //// 3. Build ////
    step('Build the client');
    run('npm', ['run', 'build', '--workspace', 'apps/client'], { cwd: repo });

    //// 4. Stage ////
    step('Stage');
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-stage-'));
    temp.push(stage);
    const copy = (from: string, to: string) => fs.cpSync(path.join(repo, from), path.join(stage, to), { recursive: true });
    for (const item of ['app.js', 'package.json', 'src', 'models']) copy(`apps/server/${item}`, item);
    copy('apps/client/dist', 'client');
    // Jarvis's own packages: their package.json, entry and source (a plugin's text too), not their tests. The ledger
    // viewer's server part is `server/` and `api/`, with its default mask; its client is built into the client.
    for (const { from, to } of Object.values(LOCAL_PACKAGES)) {
        for (const item of ['package.json', 'index.ts', 'src', 'i18n', 'server', 'api', 'mask.default.json']) if (fs.existsSync(path.join(repo, from, item))) copy(`${from}/${item}`, `${to}/${item}`);
        pinDependencies(stage, repo, to);
    }
    pinDependencies(stage, repo, '.', { start: 'node app.js' });
    run('npm', ['install', '--package-lock-only', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: stage });
    // What /health reports (apps/server/src/router.ts).
    const repoVersion = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).version;
    const builtAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    fs.writeFileSync(path.join(stage, 'build.json'), `${JSON.stringify({ repoVersion, commit, builtAt })}\n`);

    //// 5. Upload ////
    step(`Upload to ${target.ssh}:${target.appDir}`);
    ssh(target, `mkdir -p '${target.appDir}' '${target.dataDir}'`);
    // node_modules is the host's own install (on cPanel, a link to the Node environment); tmp/ holds restart.txt; .htaccess is the host's.
    run('rsync', [
        '-az',
        '--delete',
        '--exclude',
        'node_modules',
        '--exclude',
        'tmp/',
        '--exclude',
        '.htaccess',
        '-e',
        `ssh ${sshArgs(target).join(' ')}`,
        `${stage}/`,
        `${target.ssh}:${target.appDir}/`
    ]);

    //// 6. Install ////
    step('Install dependencies on the host');
    ssh(target, `set -e; ${target.nodeSetup}; cd '${target.appDir}'; npm install --omit=dev --no-audit --no-fund --loglevel=error`);

    //// 7. Restart ////
    // Run in the app root, so a relative tmp/restart.txt is the one the host watches.
    step(`Restart in ${target.appRoot}: ${target.restart}`);
    ssh(target, `cd '${target.appRoot}' && ${target.restart}`);

    //// 8. Check ////
    step(`Wait for ${target.localUrl}/api/v1/health on ${target.ssh} to report ${commit}`);
    const deadline = Date.now() + target.healthTimeout * 1000;
    while (health(target)?.commit !== commit) {
        if (Date.now() >= deadline) {
            console.error(`Not running ${commit} after ${target.healthTimeout}s. The last log lines:`);
            spawnSync(
                'ssh',
                [...sshArgs(target), target.ssh, `tail -n 40 $(ls -t '${target.dataDir}'/system/logs/*.log 2>/dev/null | head -1) 2>/dev/null; tail -n 20 '${target.appDir}'/stderr.log 2>/dev/null`],
                { stdio: 'inherit' }
            );
            throw new Failure(`The deploy to ${target.name} didn't come up.`);
        }
        await sleep(2000);
    }
    console.log(`\n\x1b[32mDeployed ${commit} to ${target.name} (${target.url}).\x1b[0m`);

    //// 9. Mark the release as in production ////
    if (target.tier === 'prod' && release !== null) markProd(release);
}

/** Tags a release deployed to production as prod/<release> and pushes the tag. The deploy is done, so this only warns. */
function markProd(release: string): void {
    const tag = `prod/${release}`;
    step(`Tag ${tag}`);
    if (output('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}`], SOURCE_REPO) !== null) {
        console.log(`${tag} already exists (a redeploy).`);
        return;
    }
    const tagged = spawnSync('git', ['tag', '-a', tag, `${release}^{commit}`, '-m', `${release} deployed to production ${new Date().toISOString()}`], { cwd: SOURCE_REPO, stdio: 'inherit' });
    if (tagged.status !== 0) return warn(`Couldn't create ${tag}. Tag it by hand: git tag -a ${tag} ${release}^{commit} -m ${tag}`);
    const pushed = spawnSync('git', ['push', 'origin', `refs/tags/${tag}`], { cwd: SOURCE_REPO, stdio: 'inherit' });
    if (pushed.status !== 0) warn(`Couldn't push ${tag}. Push it by hand: git push origin ${tag}`);
}

async function main(): Promise<number> {
    const temp: string[] = [];
    const cleanup = () => temp.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
    process.on('SIGINT', () => {
        cleanup();
        process.exit(130);
    });
    try {
        const options = parseOptions(process.argv.slice(2));
        if (options.list) list();
        else await deploy(options, temp);
        return 0;
    } catch (error) {
        if (error instanceof UsageError) {
            console.error(`${error.message}\n${USAGE}`);
            return 2;
        }
        console.error(`\x1b[31m${error instanceof Error ? error.message : String(error)}\x1b[0m`);
        return 1;
    } finally {
        cleanup();
    }
}

process.exitCode = await main();
