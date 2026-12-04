// Merging a job of several repositories: `approve>merging` syncs and gates every repository, readies every PR and parks the job at
// awaiting-merge in plan order; `job <id> merges` reads the PRs; `awaiting-merge>merging` lets the factory merge the main PR when its turn
// comes; the issue closes when the last PR merges. Real git, a stateful fake gh, the real engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ID, MAIN, git, ok, refused } from './helpers/repos-job.js';
import { BRANCH, MAIN_SLUG, SPEC_MAIN_FIRST, SPEC_MAIN_MIDDLE, atApprove } from './helpers/repos-merge.js';
import { setup as setupOne, approved, ok as okOne } from './helpers/job-merge-harness.js';

const mergeCalls = (t) => t.calls('merge');
const issueOf = (t) => t.fake.state().repos[MAIN_SLUG].issues.find((i) => i.number === 312);

test('approve>merging syncs every repository, reuses the round gate, readies every PR and parks at the first PR a person merges', () => {
  const t = atApprove();
  assert.equal(ok(t.job(ID, 'to', 'merging')), `${ID} awaiting-merge`);
  const job = t.json();
  assert.equal(job.stage, 'awaiting-merge');
  assert.match(job.note, /waiting for a person to merge api #1 \(1 of 3\)/);
  assert.deepEqual(job.merge_heads, {
    api: git(t.trees.api, 'rev-parse', 'HEAD'), docs: git(t.trees.docs, 'rev-parse', 'HEAD'), [MAIN]: git(t.worktree, 'rev-parse', 'HEAD'),
  });
  assert.equal(t.read('merge-checks.md').split('\n')[0], 'GATE: PASS');
  for (const name of ['api', 'docs', MAIN]) {
    assert.match(t.read(`merge-checks-${name}.md`), /^GATE: PASS/);
    assert.match(t.read(`merge-checks-${name}.md`), /gate is reused/, `${name} reuses the round gate: the sync brought nothing`);
  }
  for (const slug of [MAIN_SLUG, 'acme/api', 'acme/docs']) assert.equal(t.prs(slug)[0].isDraft, false, `${slug} is ready`);
  for (const slug of ['acme/api', 'acme/docs']) {
    const [comment] = t.prs(slug)[0].comments;
    assert.ok(comment.body.startsWith(`<!-- factory:note ${ID} -->`), 'a factory note: rework ignores it');
    assert.match(comment.body, new RegExp(`acme/api#1.*acme/docs#1.*acme/tienda-web#${t.prNumber(MAIN)}`, 's'), 'the order');
  }
  assert.equal(mergeCalls(t).length, 0, 'the main PR waits for its turn');
  assert.equal(job.repos.find((r) => r.name === 'api').merged, false);
});

test('a repository whose sync brought changes runs its gate again; the others reuse theirs; a failed post-sync gate stops the merge', () => {
  const t = atApprove();
  t.base('api', 'other.txt', 'someone else\n');
  assert.equal(ok(t.job(ID, 'to', 'merging')), `${ID} awaiting-merge`);
  assert.match(t.read('merge-checks-api.md'), /Checks exit code: 0/);
  assert.doesNotMatch(t.read('merge-checks-api.md'), /gate is reused/);
  assert.match(t.read('merge-checks-docs.md'), /gate is reused/);
  assert.notEqual(t.json().merge_heads.api, t.json().repos.find((r) => r.name === 'api').heads['1']);
  assert.equal(git(t.trees.api, 'rev-parse', 'HEAD'), t.json().merge_heads.api);

  const f = atApprove();
  f.base('api', 'other.txt', 'someone else\n');
  writeFileSync(join(f.checkout('api'), 'factory/checks.sh'), '#!/bin/sh\necho broke\nexit 3\n');
  assert.equal(ok(f.job(ID, 'to', 'merging')), `${ID} needs-human`);
  const job = f.json();
  assert.match(job.note, /merge stopped at post-sync checks/);
  assert.match(f.read('merge-checks.md'), /^GATE: FAIL/);
  assert.match(f.read('merge-checks-api.md'), /^GATE: FAIL/);
  assert.equal(job.merge_heads, undefined, 'nothing is bound to a failed merge');
});

test('a conflict while syncing a related repository stops the merge and names it', () => {
  const t = atApprove();
  t.base('docs', 'change.txt', 'someone else\n');
  assert.equal(ok(t.job(ID, 'to', 'merging')), `${ID} needs-human`);
  assert.match(t.json().note, /merge stopped at sync of docs with origin\/main/);
  assert.equal(git(t.trees.docs, 'status', '--porcelain'), '', 'the failed merge was aborted');
});

test('`merges` reads every unmerged PR, records what merged and says what happens next; it never changes the stage', () => {
  const t = atApprove();
  ok(t.job(ID, 'to', 'merging'));
  assert.equal(ok(t.job(ID, 'merges')), 'waiting: api #1, docs #1');
  assert.equal(t.json().stage, 'awaiting-merge');

  t.setState('docs', 'MERGED');
  assert.equal(ok(t.job(ID, 'merges')), 'waiting: api #1\nmerged out of order: docs before api');
  const docs = t.json().repos.find((r) => r.name === 'docs');
  assert.equal(docs.merged, true);
  assert.ok(docs.merged_at);

  t.setState('api', 'MERGED');
  t.fake.setState((s) => { s.fail[`pr view ${t.prNumber(MAIN)}`] = 'boom'; });
  assert.match(ok(t.job(ID, 'merges')), /^unknown: /, 'a gh failure records nothing');
  assert.equal(t.json().repos.find((r) => r.name === 'api').merged, false);
  t.fake.setState((s) => { s.fail = {}; });

  assert.equal(ok(t.job(ID, 'merges')), `ready: ${MAIN} #${t.prNumber(MAIN)}`);
  assert.equal(t.json().repos.find((r) => r.name === 'api').merged, true);
  assert.equal(t.json().stage, 'awaiting-merge');

  t.setState(MAIN, 'CLOSED');
  assert.equal(ok(t.job(ID, 'merges')), `closed: ${MAIN} #${t.prNumber(MAIN)}`);
  t.setState(MAIN, 'MERGED');
  assert.equal(ok(t.job(ID, 'merges')), 'merged');
  assert.equal(t.json().stage, 'awaiting-merge');
});

test('`merges`: a related PR closed without merging, and a gh timeout, are reported without recording anything', () => {
  const t = atApprove();
  ok(t.job(ID, 'to', 'merging'));
  t.setState('docs', 'CLOSED');
  assert.equal(ok(t.job(ID, 'merges')), 'closed: docs #1');
  t.setState('docs', 'OPEN');
  t.setState('api', 'MERGED');
  t.fake.setState((s) => { s.hang = true; });
  const out = ok(t.jobWith({ EMINZO_GH_TIMEOUT_MS: '400' }, ID, 'merges'));
  assert.match(out, /^unknown: /);
  assert.equal(t.json().repos.find((r) => r.name === 'api').merged, false, 'nothing recorded on a timeout');
  const wrongStage = atApprove();
  refused(wrongStage.job(ID, 'merges'), /approve, not awaiting-merge/);
});

test('awaiting-merge>merging: refused until every earlier PR is merged and the main branch is where it was approved; then the factory merges the main PR and closes the issue', () => {
  const t = atApprove();
  ok(t.job(ID, 'to', 'merging'));
  refused(t.job(ID, 'to', 'merging'), /api #1/);
  t.setState('api', 'MERGED');
  t.setState('docs', 'MERGED');
  const approvedHead = git(t.worktree, 'rev-parse', 'HEAD');
  writeFileSync(join(t.worktree, 'late.txt'), 'x\n');
  git(t.worktree, 'add', '-A');
  git(t.worktree, 'commit', '-q', '-m', 'late');
  refused(t.job(ID, 'to', 'merging'), /a push happened after the approval/);
  git(t.worktree, 'reset', '-q', '--hard', approvedHead);
  t.base(MAIN, 'other.txt', 'base moved\n');
  assert.equal(ok(t.job(ID, 'to', 'merging')), `${ID} merged`);
  const pushed = git(t.origin, 'rev-parse', BRANCH);
  assert.notEqual(pushed, approvedHead, 'the sync brought a commit');
  assert.deepEqual(mergeCalls(t).map((c) => c.args), [['pr', 'merge', String(t.prNumber(MAIN)), '--merge', '--match-head-commit', pushed]]);
  assert.match(t.read('merge-checks-tienda-web.md'), /Checks exit code: 0/, 'the main gate ran on the new head');
  const job = t.json();
  assert.equal(job.stage, 'merged');
  assert.ok(job.repos_closed.at);
  assert.equal(issueOf(t).state, 'CLOSED');
  assert.equal(issueOf(t).stateReason, 'COMPLETED');
  assert.match(issueOf(t).comments.at(-1).body, new RegExp(`acme/api#1.*acme/docs#1.*acme/tienda-web#${t.prNumber(MAIN)}`, 's'));
  assert.equal(existsSync(t.wt('api')), false, 'the related worktrees go with the job');
});

test('auto_merge off: people merge every PR, the main one included; `to merged` needs all of them and closes the issue', () => {
  const t = atApprove({ autoMerge: false });
  assert.equal(ok(t.job(ID, 'to', 'merging')), `${ID} awaiting-merge`);
  assert.equal(mergeCalls(t).length, 0);
  assert.equal(ok(t.job(ID, 'merges')), `waiting: api #1, docs #1, ${MAIN} #${t.prNumber(MAIN)}`);
  refused(t.job(ID, 'to', 'merged'), /api.*not MERGED/s);
  refused(t.job(ID, 'to', 'merging'), /auto_merge/);
  for (const name of ['api', 'docs', MAIN]) t.setState(name, 'MERGED');
  assert.equal(ok(t.job(ID, 'merges')), 'merged');
  assert.equal(ok(t.job(ID, 'to', 'merged')), `${ID} merged`);
  assert.equal(issueOf(t).state, 'CLOSED');
  assert.equal(t.json().stage, 'merged');
});

test('a main repository that provides merges at its place: the factory merges it at approval and the job waits for the others', () => {
  const t = atApprove({ spec: SPEC_MAIN_FIRST });
  assert.equal(ok(t.job(ID, 'to', 'merging')), `${ID} awaiting-merge`);
  assert.equal(mergeCalls(t).length, 1);
  const job = t.json();
  assert.equal(job.repos.find((r) => r.main).merged, true);
  assert.match(job.note, /waiting for a person to merge api #1 \(2 of 3\)/);
  assert.equal(issueOf(t).state, 'OPEN', 'the issue stays open until the last PR merges');
  assert.equal(ok(t.job(ID, 'merges')), 'waiting: api #1, docs #1');
  t.setState('api', 'MERGED');
  t.setState('docs', 'MERGED');
  assert.equal(ok(t.job(ID, 'merges')), 'merged');
  assert.equal(ok(t.job(ID, 'to', 'merged')), `${ID} merged`);
  assert.equal(issueOf(t).state, 'CLOSED');
});

test('a person merge (## For the human): the factory never merges the main PR, `merges` waits on it and `to merging` refuses', () => {
  const t = atApprove({ spec: SPEC_MAIN_FIRST });
  writeFileSync(join(t.jobDir, 'decision.md'), 'APPROVE\n\nAll repositories read.\n\n## For the human\n- api adds a runtime dependency; accept it.\n');
  assert.equal(ok(t.job(ID, 'to', 'merging')), `${ID} awaiting-merge`);
  assert.equal(mergeCalls(t).length, 0, 'the factory merges nothing');
  const job = t.json();
  assert.deepEqual(job.person_merge, ['api adds a runtime dependency; accept it']);
  assert.equal(job.repos.find((r) => r.main).merged, undefined);
  assert.ok(t.calls('comment').some((c) => /a person merges it: api adds a runtime dependency/.test(c.body ?? '')), 'the main PR is told why');
  assert.equal(ok(t.job(ID, 'merges')), `waiting: ${MAIN} #${t.prNumber(MAIN)}, api #1, docs #1`);
  refused(t.job(ID, 'to', 'merging'), /left to a person/);
  t.setState(MAIN, 'MERGED');
  assert.equal(ok(t.job(ID, 'merges')), 'waiting: api #1, docs #1');
  for (const name of ['api', 'docs']) t.setState(name, 'MERGED');
  assert.equal(ok(t.job(ID, 'merges')), 'merged');
  assert.equal(ok(t.job(ID, 'to', 'merged')), `${ID} merged`);
});

test('the main repository in the middle: the factory merges it at its turn and the job keeps waiting at awaiting-merge for the next one', () => {
  const t = atApprove({ spec: SPEC_MAIN_MIDDLE });
  assert.equal(ok(t.job(ID, 'to', 'merging')), `${ID} awaiting-merge`);
  assert.equal(mergeCalls(t).length, 0, 'api goes first, a person merges it');
  t.setState('api', 'MERGED');
  assert.equal(ok(t.job(ID, 'merges')), `ready: ${MAIN} #${t.prNumber(MAIN)}`);
  assert.equal(ok(t.job(ID, 'to', 'merging')), `${ID} awaiting-merge`, 'not overwritten with merging');
  assert.equal(mergeCalls(t).length, 1);
  const job = t.json();
  assert.equal(job.stage, 'awaiting-merge');
  assert.equal(job.repos.find((r) => r.main).merged, true);
  assert.match(job.note, /waiting for a person to merge docs #1 \(3 of 3\)/);
  assert.equal(issueOf(t).state, 'OPEN');
  t.setState('docs', 'MERGED');
  assert.equal(ok(t.job(ID, 'merges')), 'merged');
  assert.equal(ok(t.job(ID, 'to', 'merged')), `${ID} merged`);
  assert.equal(issueOf(t).state, 'CLOSED');
});

test('a single-repository job at awaiting-merge is told to use `to merged`', async () => {
  const t = setupOne({ autoMerge: false });
  const id = await approved(t);
  okOne(t, await t.job(id, 'to', 'merging'));
  const res = await t.job(id, 'to', 'merging');
  assert.equal(res.status, 1);
  assert.match(res.stderr, /use to merged/);
});
