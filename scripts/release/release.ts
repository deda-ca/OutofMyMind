/**
 * Cuts a release: works out the next v2.x.y from the commits since the last release, writes its section to
 * docs/changelog.md, bumps every workspace's version, commits and tags, then builds the Android app into .data when the
 * Android SDK and the release key are there. Run it through scripts/release.sh.
 * See docs/deployment.md.
 *
 *   scripts/release.sh             # cut the release (needs a clean tree)
 *   scripts/release.sh --dry-run   # print the version and notes, change nothing
 *
 * Push the commit and tag when ready: git push --follow-tags
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

import { commitsSince, nextVersion, section, writeChangelog } from './notes.ts';

const REPO = path.resolve(import.meta.dirname, '../..');
const CHANGELOG = path.join(REPO, 'docs/changelog.md');
/** The data folder the APK goes into: the one `npm run dev` and the owner's Jarvis use. */
const DATA_DIR = path.join(REPO, '.data');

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
    if (dryRun) {
        androidApp(true);
        return console.log('\n\x1b[32mDry run: nothing changed.\x1b[0m');
    }

    //// 3. Commit and tag ////
    step(`Commit and tag ${tag}`);
    if (git('status', '--porcelain')) throw new Failure('The working tree has changes: commit or stash them, so the release is only this change.');
    writeChangelog(CHANGELOG, notes);
    run('npm', ['version', version, '--workspaces', '--include-workspace-root', '--no-git-tag-version', '--allow-same-version']);
    // The tree was clean above, so every tracked change is the release's: each workspace's package.json (apps, libs,
    // plugins), the lock file and the changelog.
    run('git', ['add', '--update']);
    run('git', ['commit', '-q', '-m', `chore(release): ${tag}`]);
    run('git', ['tag', '-a', tag, '-m', tag]);
    console.log(`\n\x1b[32mTagged ${tag} at ${git('rev-parse', '--short', 'HEAD')}.\x1b[0m`);

    //// 4. The Android app ////
    androidApp(false);
    console.log('\nPush with: git push --follow-tags');
}

/**
 * Optional: builds Jarvis for Android at the new version, signed, into the data folder, where the server serves it
 * (scripts/build-android.sh; docs/android.md). Skipped with a note without the Android SDK or the release key. The
 * release is already tagged, so a failed build doesn't undo it: the command to run again is printed.
 */
function androidApp(dryRun: boolean): void {
    step('Android app');
    const sdk = process.env.ANDROID_HOME || '/usr/lib/android-sdk';
    const key = path.join(DATA_DIR, 'system/secrets/android-release.jks');
    if (!existsSync(path.join(sdk, 'platforms'))) return console.log(`Skipped: no Android SDK at ${sdk} (docs/android.md, One-time setup).`);
    if (!existsSync(key)) return console.log(`Skipped: no release key at ${key}.`);
    if (dryRun) return console.log(`Would build it into ${path.join(DATA_DIR, 'system/android')}.`);
    const result = spawnSync(path.join(REPO, 'scripts/build-android.sh'), [DATA_DIR], { cwd: REPO, stdio: 'inherit' });
    if (result.status !== 0) console.log(`\x1b[33mThe Android app wasn't built; the release stands. Again with: scripts/build-android.sh .data\x1b[0m`);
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
