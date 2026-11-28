// Related repositories phase 6 (part B): the merge of a hosted job. The factory syncs the branch with the related default branch,
// gates it again, marks the pull request ready and parks the job at awaiting-merge: a person merges it in the related repository,
// whatever auto_merge says. Real git (a related checkout with a bare origin), fake gh.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { HID, hostedAt, ok } from './helpers/hosted-job.js';
import { MAIN, refused } from './helpers/delegation-harness.js';
import { git } from './helpers/hosted-checkout.js';
import { pr } from './helpers/fake-gh-repos.js';
import { collectLessons } from '../factory/lib/lessons.js';

const NODE = { 'package.json': JSON.stringify({ name: 'docs', scripts: { test: 'echo hosted suite ran' } }), 'README.md': '# docs\n' };

/** A hosted job at approve: committed, pushed, with its PR open as a draft, an APPROVE decision and the reviewed head recorded. */
function approved({ team = {}, files = NODE, accounts = true } = {}) {
  const h = hostedAt({ stage: 'approve', files, team, accounts, repos: { 'acme/docs': { labels: ['factory'], issues: [], prs: [pr(4, { headRefName: `factory/${HID}`, baseRefName: 'main' })] } } });
  h.commit();
  h.push();
  h.write('decision.md', 'APPROVE\nAll good.\n');
  h.patch((j) => { j.pr = 4; j.gate = 'PASS'; j.round_heads = { 1: git(h.wt, 'rev-parse', 'HEAD') }; });
  return h;
}

/** Moves the related default branch ahead with a commit of someone else, through a second clone of the bare origin. */
function moveBaseAhead(h) {
  const other = join(mkdtempSync(join(tmpdir(), 'factory-other-')), 'clone');
  git(tmpdir(), 'clone', '-q', h.docs.bare, other);
  writeFileSync(join(other, 'news.md'), 'news\n');
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '-m', 'news');
  git(other, 'push', '-q', 'origin', 'main');
}

const mergeCalls = (h) => h.prCalls().filter((c) => c.args[1] === 'merge');

describe('hosted job: the merge never merges', () => {
  for (const [label, team] of [['auto_merge absent', {}], ['auto_merge true', { auto_merge: true }]]) {
    test(`${label}: syncs, gates, readies the PR and parks at awaiting-merge without calling pr merge`, () => {
      const h = approved({ team });
      moveBaseAhead(h);
      const said = h.t.mainIssue().comments.length;
      assert.equal(ok(h.job('to', 'merging')), `${HID} awaiting-merge`);
      const job = h.hjob();
      assert.equal(job.stage, 'awaiting-merge');
      assert.match(job.note, /PR #4.*acme\/docs/);
      assert.equal(mergeCalls(h).length, 0, 'pr merge is never called');
      const created = h.prs()[0];
      assert.equal(created.state, 'OPEN');
      assert.equal(created.isDraft, false, 'pr ready');
      assert.equal(created.comments.length, 1, 'the awaiting-merge comment is on the related PR');
      assert.match(created.comments[0].body, /acme\/docs/);
      assert.match(created.comments[0].body, /#4/);
      assert.equal(h.t.mainIssue().comments.length, said, 'nothing is said on the origin issue');
      // the sync: the related default branch is merged into the branch and pushed
      assert.equal(git(h.docs.bare, 'show', `factory/${HID}:news.md`), 'news');
      assert.match(h.read('merge-checks.md'), /^GATE: PASS/);
      assert.match(h.read('merge-checks.md'), /hosted suite ran/);
      assert.ok(existsSync(h.wt), 'the worktree stays until the PR is merged');
      for (const c of h.prCalls()) { assert.equal(c.repo, 'acme/docs'); assert.equal(c.token, 'tok-docs'); }
    });
  }

  test('a repository with no detected stack still parks at awaiting-merge, saying there was no automatic verification', () => {
    const h = approved({ files: { 'README.md': '# docs\n' } });
    ok(h.job('to', 'merging'));
    assert.equal(h.hjob().stage, 'awaiting-merge');
    assert.match(h.read('merge-checks.md'), /Verification: none/);
  });

  test('a conflict with the related default branch parks in needs-human, never merging', () => {
    const h = approved();
    // both sides change the README: the merge conflicts
    h.commit({ 'README.md': '# mine\n' }, 'mine');
    h.push();
    h.patch((j) => { j.round_heads = { 1: git(h.wt, 'rev-parse', 'HEAD') }; });
    const other = join(mkdtempSync(join(tmpdir(), 'factory-other-')), 'clone');
    git(tmpdir(), 'clone', '-q', h.docs.bare, other);
    writeFileSync(join(other, 'README.md'), '# theirs\n');
    git(other, 'add', '-A');
    git(other, 'commit', '-q', '-m', 'theirs');
    git(other, 'push', '-q', 'origin', 'main');
    assert.equal(ok(h.job('to', 'merging')), `${HID} needs-human`);
    assert.match(h.hjob().note, /merge stopped at sync with origin\/main/);
    assert.equal(mergeCalls(h).length, 0);
  });

  test('a failing post-sync gate parks in needs-human without asking whether the base of this repository is broken', () => {
    const h = approved({ files: { 'package.json': JSON.stringify({ name: 'docs', scripts: { test: 'node -e "process.exit(3)"' } }), 'README.md': '# docs\n' } });
    assert.equal(ok(h.job('to', 'merging')), `${HID} needs-human`);
    assert.match(h.hjob().note, /the gate failed after syncing; see merge-checks\.md/);
    assert.equal(h.t.fake.calls().filter((c) => c.args[0] === 'issue' && c.args[1] === 'create').length, 0, 'no fix issue for main');
  });

  test('awaiting-merge finishes only when the PR is merged in the related repository, and removes the worktree', () => {
    const h = approved();
    ok(h.job('to', 'merging'));
    refused(h.job('to', 'merged'), /PR #4 is OPEN, not MERGED/);
    h.t.fake.setState((s) => { const p = s.repos['acme/docs'].prs[0]; p.state = 'MERGED'; p.mergedAt = new Date().toISOString(); });
    assert.equal(ok(h.job('to', 'merged')), `${HID} merged`);
    assert.equal(existsSync(h.wt), false);
  });

  test('a refused approve>merging for a moved head reads the head in the hosted worktree', () => {
    const h = approved();
    h.commit({ 'late.md': 'x\n' }, 'late');
    refused(h.job('to', 'merging'), /is not the head reviewed in round 1/);
    assert.equal(h.hjob().stage, 'approve');
  });

  test('the origin issue of the main repository is not touched by the merge', () => {
    const h = approved();
    ok(h.job('to', 'merging'));
    assert.equal(h.t.fake.calls().some((c) => c.repo === MAIN && c.args[0] === 'pr'), false);
  });
});

describe('lessons', () => {
  test('the lessons of a hosted job describe another repository and are not collected for this one', () => {
    const h = approved();
    h.write('decision.md', 'APPROVE\nAll good.\n\n## Lessons\n- Always run the docs linter\n');
    assert.deepEqual(collectLessons(h.t.root), []);
    h.patch((j) => { delete j.hosted; });
    assert.equal(collectLessons(h.t.root).length, 1, 'the same job without `hosted` would be collected');
  });
});
