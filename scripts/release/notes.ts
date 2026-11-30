/**
 * The release's version and notes, worked out from the commits since the last release, which must use Conventional
 * Commits. Used by scripts/release/release.ts; see docs/deployment.md.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

export const FIRST_RELEASE = '2.0.0';
const HEADER = `# Changelog

Release notes for Jarvis, newest first. \`scripts/release.sh\` writes each section from the commits since the
previous release.
`;
export const GROUPS = ['Breaking changes', 'Features', 'Fixes', 'Other'] as const;
export type Group = (typeof GROUPS)[number];
const TYPE_GROUP: Record<string, Group> = { feat: 'Features', fix: 'Fixes' };

export interface Commit {
    hash: string;
    type: string | null;
    scope: string | null;
    text: string;
    breaking: boolean;
}

/** A commit's subject parsed as a Conventional Commit. `body` is only read for a BREAKING CHANGE footer. */
export function parseCommit(hash: string, subject: string, body = ''): Commit {
    const match = /^(\w+)(?:\(([^)]*)\))?(!)?:\s*(.+)$/.exec(subject);
    return {
        hash: hash.slice(0, 7),
        type: match?.[1] ?? null,
        scope: match?.[2] ?? null,
        text: match?.[4] ?? subject,
        breaking: Boolean(match?.[3]) || /^BREAKING[ -]CHANGE:/m.test(body)
    };
}

/** The commits in <base>..HEAD (all of them when `base` is empty), newest first, without the release commits. */
export function commitsSince(base: string, cwd?: string): Commit[] {
    const out = execFileSync('git', ['log', base ? `${base}..HEAD` : 'HEAD', '--format=%H%x1f%s%x1f%b%x1e'], { encoding: 'utf8', cwd });
    return out
        .split('\x1e')
        .map((record) => record.trim())
        .filter(Boolean)
        .map((record) => {
            const [hash, subject, body = ''] = record.split('\x1f');
            return parseCommit(hash!, subject!, body);
        })
        .filter((commit) => !(commit.type === 'chore' && commit.scope === 'release'));
}

/** The group a commit's note goes under. */
export function groupOf(commit: Commit): Group {
    return commit.breaking ? 'Breaking changes' : (TYPE_GROUP[commit.type ?? ''] ?? 'Other');
}

/** The next version. A feature or a breaking change bumps the middle number, anything else the last one. */
export function nextVersion(current: string, commits: Commit[]): string {
    if (!current) return FIRST_RELEASE;
    if (commits.length === 0) throw new Error('No commits since the last release: nothing to release.');
    const [major, minor, patch] = current.split('.').map(Number) as [number, number, number];
    if (commits.some((c) => c.breaking || c.type === 'feat')) return `${major}.${minor + 1}.0`;
    return `${major}.${minor}.${patch + 1}`;
}

/** The changelog section: `## <title> - <date>`, then the commits by group. */
export function section(title: string, date: string, commits: Commit[]): string {
    const groups = Object.fromEntries(GROUPS.map((group) => [group, [] as Commit[]])) as Record<Group, Commit[]>;
    for (const commit of commits) groups[groupOf(commit)].push(commit);
    const lines = [`## ${title} - ${date}`, ''];
    for (const group of GROUPS) {
        if (groups[group].length === 0) continue;
        lines.push(`### ${group}`, '');
        for (const commit of groups[group]) {
            const prefix = commit.scope ? `**${commit.scope}:** ` : '';
            lines.push(`- ${prefix}${commit.text} (${commit.hash})`);
        }
        lines.push('');
    }
    return lines.join('\n');
}

/** Puts a section above the newest one, or starts the changelog with the header when there is none yet. */
export function insert(changelog: string | null, text: string): string {
    const body = changelog ?? HEADER;
    const at = body.indexOf('\n## ');
    if (at === -1) return `${body.trimEnd()}\n\n${text}`;
    return `${body.slice(0, at + 1)}${text}\n${body.slice(at + 1)}`;
}

/** Puts the section into the changelog file, creating the file when it is missing. */
export function writeChangelog(file: string, text: string): void {
    fs.writeFileSync(file, insert(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null, text));
}
