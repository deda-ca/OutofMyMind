/**
 * The deploy's command line, and the rules a target's tier sets. See docs/deployment.md.
 */
import type { Tier } from './config.ts';

export const USAGE = `Usage: scripts/deploy.sh <target> [vX.Y.Z] [--dirty] [--skip-tests]
       scripts/deploy.sh --list
The flags are for uat targets only. Targets are in scripts/deploy.jsonc.`;

export interface Options {
    list: boolean;
    target: string;
    /** A release tag, or null for the working tree. */
    release: string | null;
    dirty: boolean;
    skipTests: boolean;
}

/** Usage mistakes: printed with the usage, exit code 2. */
export class UsageError extends Error {}

const RELEASE = /^v2\.\d+\.\d+$/;

export function parseOptions(args: string[]): Options {
    const options: Options = { list: false, target: '', release: null, dirty: false, skipTests: false };
    const positional: string[] = [];
    for (const arg of args) {
        if (arg === '--list') options.list = true;
        else if (arg === '--dirty') options.dirty = true;
        else if (arg === '--skip-tests') options.skipTests = true;
        else if (arg.startsWith('-')) throw new UsageError(`Unknown option ${arg}.`);
        else positional.push(arg);
    }
    if (options.list) {
        if (positional.length || options.dirty || options.skipTests) throw new UsageError('--list takes nothing else.');
        return options;
    }
    if (positional.length < 1 || positional.length > 2) throw new UsageError('Name one target, and optionally a release tag.');
    options.target = positional[0]!;
    options.release = positional[1] ?? null;
    if (options.release !== null && !RELEASE.test(options.release)) throw new UsageError(`A release is a v2.x.y tag, not ${options.release}.`);
    if (options.dirty && options.release !== null) throw new UsageError('--dirty deploys the working tree, not a release tag.');
    return options;
}

/** The tier's rules: production always runs every test and deploys a clean release. Throws a UsageError. */
export function checkTier(options: Options, tier: Tier): void {
    if (tier !== 'prod') return;
    if (options.dirty || options.skipTests) {
        throw new UsageError(`${options.target} is a production target: it always runs every test and deploys a clean release; --dirty and --skip-tests are for uat targets only.`);
    }
    if (options.release === null) throw new UsageError(`${options.target} is a production target: it deploys a release, scripts/deploy.sh ${options.target} v2.x.y.`);
}
