/** Tests for the release's version and notes: node --test scripts/tests/ (part of npm test). */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { groupOf, insert, nextVersion, parseCommit, section } from '../release/notes.ts';

const commit = (subject: string, body = '') => parseCommit('0123456789', subject, body);

describe('release notes', () => {
    it('parses a Conventional Commit', () => {
        assert.deepEqual(commit('feat(auth): Add sign-in'), { hash: '0123456', type: 'feat', scope: 'auth', text: 'Add sign-in', breaking: false });
        assert.equal(commit('fix!: x').breaking, true);
        assert.equal(commit('chore: x', 'BREAKING CHANGE: y').breaking, true);
        assert.equal(commit('Initial commit').type, null);
    });

    it('groups commits', () => {
        assert.equal(groupOf(commit('feat: x')), 'Features');
        assert.equal(groupOf(commit('fix: x')), 'Fixes');
        assert.equal(groupOf(commit('docs: x')), 'Other');
        assert.equal(groupOf(commit('feat!: x')), 'Breaking changes');
    });

    it('works out the next version', () => {
        assert.equal(nextVersion('', []), '2.0.0');
        assert.equal(nextVersion('2.1.4', [commit('fix: x')]), '2.1.5');
        assert.equal(nextVersion('2.1.4', [commit('fix: x'), commit('feat: y')]), '2.2.0');
        assert.equal(nextVersion('2.1.4', [commit('fix!: x')]), '2.2.0');
        assert.throws(() => nextVersion('2.1.4', []), /nothing to release/);
    });

    it('writes a section and puts it above the newest', () => {
        const text = section('v2.1.0', '2026-01-02', [commit('feat(auth): Add x'), commit('fix: Repair y')]);
        assert.match(text, /^## v2\.1\.0 - 2026-01-02\n\n### Features\n\n- \*\*auth:\*\* Add x \(0123456\)\n\n### Fixes\n\n- Repair y/);
        const first = insert(null, text);
        const second = insert(first, section('v2.2.0', '2026-02-01', [commit('fix: z')]));
        assert.ok(second.indexOf('## v2.2.0') < second.indexOf('## v2.1.0'));
    });
});
