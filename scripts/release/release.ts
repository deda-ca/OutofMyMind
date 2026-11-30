/**
 * Cuts a release: works out the next v2.x.y from the commits since the last release, writes its section to
 * docs/changelog.md, bumps every workspace's version, commits and tags. Run it through scripts/release.sh.
 * See docs/deployment.md.
 *
 *   scripts/release.sh             # cut the release (needs a clean tree)
 *   scripts/release.sh --dry-run   # print the version and notes, change nothing
 *
 * Push the commit and tag when ready: git push --follow-tags
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';

import { commitsSince, nextVersion, section, writeChangelog } from './notes.ts';

const REPO = path.resolve(import.meta.dirname, '../..');
const CHANGELOG = path.join(REPO, 'docs/changelog.md');

/** A step that failed: the message is printed in red, exit code 1. */
class Failure extends Error {}

const step = (text: string) => console.log(`\n\x1b[1m== ${text}\x1b[0m`);

/** Runs git and returns its trimmed output, or null if it fails. */
function git(...args: string[]): string | null {
    const result = spawnSync('git', args, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return result.status === 0 ? result.stdout.trim() : null;
}

/** Runs a command with its output hidden; fails the release if it fails. */
function run(command: string, args: string[]): void {
    const result = spawnSync(command, args, { cwd: REPO, stdio: ['ignore', 'ignore', 'inherit'] });
    if (result.status !== 0) throw new Failure(`${command} ${args[0] ?? ''} failed (exit code ${result.status ?? result.signal}).`);
}

function release(dryRun: boolean): void {
    //// 1. Work out the version ////
    step('Version');
    // The last release on this branch, newest first. The first release has none: it is 2.0.0, with every commit.
    const last = git('tag', '--merged', 'HEAD', '--list', 'v2.*', '--sort=-v:refname')?.split('\n')[0] ?? '';
    console.log(last ? `Last release ${last}.` : 'No release yet: the first release, with every commit.');
    const commits = commitsSince(last, REPO);
    const version = nextVersion(last.replace(/^v/, ''), commits);
    const tag = `v${version}`;
    if (git('rev-parse', '-q', '--verify', `refs/tags/${tag}`) !== null) throw new Failure(`${tag} already exists.`);
    const date = new Date().toLocaleDateString('en-CA');
    console.log(`Next release ${tag} (${date}).`);

    //// 2. Notes ////
    step('Notes');
    const notes = section(tag, date, commits);
    console.log(notes);
    if (dryRun) return console.log('\n\x1b[32mDry run: nothing changed.\x1b[0m');

    //// 3. Commit and tag ////
    step(`Commit and tag ${tag}`);
    if (git('status', '--porcelain')) throw new Failure('The working tree has changes: commit or stash them, so the release is only this change.');
    writeChangelog(CHANGELOG, notes);
    run('npm', ['version', version, '--workspaces', '--include-workspace-root', '--no-git-tag-version', '--allow-same-version']);
    run('git', ['add', 'package.json', 'package-lock.json', 'apps/*/package.json', 'docs/changelog.md']);
    run('git', ['commit', '-q', '-m', `chore(release): ${tag}`]);
    run('git', ['tag', '-a', tag, '-m', tag]);
    console.log(`\n\x1b[32mTagged ${tag} at ${git('rev-parse', '--short', 'HEAD')}.\x1b[0m\nPush with: git push --follow-tags`);
}

try {
    const args = process.argv.slice(2);
    if (args.length > 1 || (args[0] !== undefined && args[0] !== '--dry-run')) {
        console.error('Usage: scripts/release.sh [--dry-run]');
        process.exit(2);
    }
    release(args[0] === '--dry-run');
} catch (error) {
    console.error(`\x1b[31m${error instanceof Error ? error.message : String(error)}\x1b[0m`);
    process.exitCode = 1;
}
