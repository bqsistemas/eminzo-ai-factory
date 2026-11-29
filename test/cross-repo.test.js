// Cross-repository tasks (factory/lib/state/cross-repo.js): tasks, parts, inbox, minutes, cost and failures over a fixture index.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { indexJob } from '../factory/lib/index-db.js';
import { crossRepoTask, crossRepoTasks } from '../factory/lib/state/cross-repo.js';
import { NOW, at, crossRepoFixture } from './helpers/cross-repo-fixture.js';

const view = () => {
  const f = crossRepoFixture();
  return { ...f, all: crossRepoTasks(f.root, { env: f.env, now: NOW }) };
};
const find = (all, issue) => all.tasks.find((t) => t.origin.issue === issue);

describe('crossRepoTasks', () => {
  test('lists the tasks of this product only, open ones first, with the shape of the contract', () => {
    const { all } = view();
    assert.equal(all.schema, 1);
    assert.equal(all.product.main, 'acme/web');
    assert.deepEqual(all.index, { available: true });
    assert.deepEqual(all.tasks.map((t) => [t.origin.repo, t.origin.issue, t.status]), [['acme/web', 3, 'open'], ['acme/web', 2, 'open'], ['acme/web', 1, 'open']]);
    assert.ok(all.tasks.every((t) => t.from_this_computer === true));
  });

  test('parts: kind, who runs a hosted one, the pull request (in the repository that changes), waits and cost', () => {
    const task = find(view().all, 1);
    assert.deepEqual(task.parts.map((p) => [p.repository, p.job, p.kind]), [
      ['acme/web', '001-origin', 'main'], ['acme/api', '007-api-part', 'delegated'], ['acme/docs', '002-hosted-docs', 'hosted'],
    ]);
    const [main, delegated, hosted] = task.parts;
    assert.equal(main.pr, undefined);
    assert.equal(delegated.pr, 12);
    assert.equal(delegated.pr_repo, 'acme/api');
    assert.deepEqual(delegated.waits, [{ repo: 'acme/docs', job: '002-hosted-docs', state: 'satisfied', since: delegated.waits[0].since }]);
    assert.equal(hosted.executed_by, 'acme/web');
    assert.equal(hosted.pr_repo, 'acme/docs', 'the hosted pull request lives in the repository it changes');
    assert.deepEqual(hosted.waits.map((w) => [w.repo, w.issue, w.state]), [['acme/api', 7, 'waiting']]);
    assert.deepEqual([main.cost_usd, delegated.cost_usd, hosted.cost_usd], [2, 1.5, 0.5]);
    assert.equal(hosted.cost_status, 'available');
  });

  test('inbox: one entry per thing that waits on a person, each kind', () => {
    const { all } = view();
    const kinds = (issue) => find(all, issue).inbox.map((i) => [i.kind, i.repository, i.job]);
    assert.deepEqual(kinds(1), [['merge', 'acme/api', '007-api-part'], ['merge', 'acme/docs', '002-hosted-docs']]);
    // equal impact: the one that has waited longest comes first (008 parked at minute 90, 003 at 100)
    assert.deepEqual(kinds(2), [['close-part', 'acme/api', '008-api-part'], ['redo-plan', 'acme/web', '003-replan']]);
    assert.deepEqual(kinds(3), [['approve-spec', 'acme/api', '009-api-part'], ['origin-unverified', 'acme/api', '009-api-part'], ['decide', 'acme/docs', '004-docs-part']]);
    const hostedMerge = find(all, 1).inbox[1];
    assert.match(hostedMerge.text, /in acme\/docs/);
    assert.match(hostedMerge.text, /acme\/web built it/);
  });

  test('minutes: effort adds the parts together, elapsed is the union of their time', () => {
    const { all } = view();
    // effort: origin builds 180; api part: spec+build 120 minus 3 waited (5..8 for the hosted job), awaiting-merge 60 wait; hosted: spec 0-30,
    // waits from 10, so 20 minutes waited inside it: 10 work and 150 + 20 wait.
    assert.deepEqual(find(all, 1).minutes.effort, { work: 180 + 117 + 10, wait: 3 + 60 + 150 + 20 });
    // elapsed: the origin job is working the whole 180 minutes, so nobody is "only waiting" at any moment.
    assert.deepEqual(find(all, 1).minutes.elapsed, { work: 180, wait: 0 });
    // 003-replan: spec 0-100 work, needs-human 100-180 wait; 008: spec 0-90 blocked from 10 by a failed wait (work 10, wait 80), needs-human 90-180.
    assert.deepEqual(find(all, 2).minutes.effort, { work: 100 + 10, wait: 80 + 90 + 80 });
    assert.deepEqual(find(all, 2).minutes.elapsed, { work: 100, wait: 80 }, 'work 0-100 by one part; 100-180 only parked parts');
    // 004-mixed builds the whole time: elapsed work 180; the parked parts add effort only. A rejected part takes no time after it ends.
    assert.deepEqual(find(all, 3).minutes.elapsed, { work: 180, wait: 0 });
    assert.equal(find(all, 3).minutes.effort.wait, 180 + 180);
  });

  test('cost by repository, with the hosted note only for a repository built only by hosted jobs', () => {
    const { all } = view();
    assert.deepEqual(find(all, 1).cost_by_repository, [
      { repository: 'acme/web', cost_usd: 2 }, { repository: 'acme/api', cost_usd: 1.5 }, { repository: 'acme/docs', cost_usd: 0.5, note: 'built by a hosted job of acme/web' },
    ]);
    // docs has a delegated part too in task 3: no note, and a part with unknown cost adds nothing.
    assert.deepEqual(find(all, 3).cost_by_repository.find((c) => c.repository === 'acme/docs'), { repository: 'acme/docs', cost_usd: 0 });
  });

  test('failures: counted under the repository where it broke, flagged cross_repo; the origin job itself is not one', () => {
    const { all } = view();
    assert.deepEqual(find(all, 2).failures, [{ repository: 'acme/api', job: '008-api-part', reason: 'a wait failed', cross_repo: true }]);
    assert.deepEqual(find(all, 3).failures, [{ repository: 'acme/docs', job: '005-hosted-gone', reason: 'rejected', cross_repo: true }]);
    assert.deepEqual(find(all, 1).failures, []);
  });

  test('never carries a local path or a note: texts are built here', () => {
    const { all } = view();
    const text = JSON.stringify(all);
    assert.ok(!text.includes('/Users/'), 'no absolute path');
    assert.ok(!text.includes('.worktrees'));
    assert.equal(find(all, 3).origin.title, null, 'a title that holds a path is dropped');
  });

  test('a merged origin job closes its task: status done, no inbox, no time running after the end', () => {
    const f = crossRepoFixture();
    const stage_log = [{ stage: 'build', round: 1, at: at(0) }, { stage: 'merged', round: 1, at: at(60) }];
    const ctx = { root: '/w/web', config: { repo: 'https://github.com/Acme/Web' } };
    indexJob(ctx, { id: '006-done', issue: 6, title: 'Done', stage: 'merged', round: 1, started: at(0), updated: at(60), finished: at(60), delegations: [{ repo: 'acme/api', issue: 5 }], stage_log }, { path: f.path, at: at(0) });
    const task = find(crossRepoTasks(f.root, { env: f.env, now: NOW }), 6);
    assert.equal(task.status, 'done');
    assert.deepEqual(task.inbox, []);
    assert.deepEqual(task.minutes, { elapsed: { work: 60, wait: 0 }, effort: { work: 60, wait: 0 } });
  });

  test('a part still open after its task closed stops counting when the task did (never grows forever)', () => {
    const f = crossRepoFixture();
    const web = { root: '/w/web', config: { repo: 'https://github.com/Acme/Web' } };
    const api = { root: '/w/api', config: { repo: 'https://github.com/Acme/Api' } };
    indexJob(web, { id: '006-done', issue: 6, title: 'Done', stage: 'merged', round: 1, started: at(0), updated: at(60), finished: at(60), delegations: [{ repo: 'acme/api', issue: 5 }],
      stage_log: [{ stage: 'build', round: 1, at: at(0) }, { stage: 'merged', round: 1, at: at(60) }] }, { path: f.path, at: at(0) });
    indexJob(api, { id: '005-late', issue: 5, title: 'Late', stage: 'spec-review', round: 1, started: at(0), updated: at(0), origin: { repo: 'acme/web', issue: 6 },
      stage_log: [{ stage: 'spec-review', round: 1, at: at(0) }] }, { path: f.path, at: at(0) });
    const task = find(crossRepoTasks(f.root, { env: f.env, now: NOW }), 6);
    assert.equal(task.parts.length, 2);
    assert.deepEqual(task.minutes.effort, { work: 60, wait: 60 }, 'the open spec-review counts until the task closed at minute 60, not until now');
    assert.deepEqual(task.minutes.elapsed, { work: 60, wait: 0 });
    const later = find(crossRepoTasks(f.root, { env: f.env, now: NOW + 600 * 60_000 }), 6);
    assert.deepEqual(later.minutes, task.minutes);
  });

  test('only the main repository and related ones with a checkout here contribute: a missing checkout lists no task and no part', () => {
    const f = crossRepoFixture();
    const ghostCtx = { root: '/w/ghost', config: { repo: 'https://github.com/Acme/Ghost' } };
    const web = { root: '/w/web', config: { repo: 'https://github.com/Acme/Web' } };
    indexJob(ghostCtx, { id: '001-g', issue: 1, title: 'G', stage: 'build', round: 1, started: at(0), updated: at(0), delegations: [{ repo: 'acme/api', issue: 20 }] }, { path: f.path, at: at(0) });
    indexJob(ghostCtx, { id: '002-gpart', issue: 2, title: 'P', stage: 'needs-human', round: 1, started: at(0), updated: at(0), origin: { repo: 'acme/web', issue: 2 } }, { path: f.path, at: at(0) });
    const all = crossRepoTasks(f.root, { env: f.env, now: NOW });
    assert.ok(all.tasks.every((t) => t.origin.repo === 'acme/web'), 'the ghost task is not listed');
    assert.equal(crossRepoTask(f.root, { repo: 'acme/ghost', issue: 1 }, { env: f.env, now: NOW }).task, null);
    const two = find(all, 2);
    assert.deepEqual(two.parts.map((p) => p.repository), ['acme/web', 'acme/api'], 'a part of a repository without a checkout is left out');
    assert.equal(two.parts_hidden, 1);
    assert.ok(!JSON.stringify(two).includes('acme/ghost'), 'nothing of it: not in inbox, cost or failures either');
    assert.equal(find(all, 1).parts_hidden, 0);
  });

  test('pr_repo of a hosted part is a valid repository name; a hand-edited one falls back to the repository of the part', () => {
    const f = crossRepoFixture();
    const web = { root: '/w/web', config: { repo: 'https://github.com/Acme/Web' } };
    const put = (job) => indexJob(web, job, { path: f.path, at: at(0) });
    put({ id: '011-bad-hosted', issue: 1, title: 'x', stage: 'build', round: 1, started: at(0), updated: at(0), pr: 9, hosted: { repo: 'not a slug /Users/x', origin_job: '001-origin' } });
    put({ id: '001-origin', issue: 1, title: 'Job 001-origin', stage: 'build', round: 1, started: at(0), updated: at(0), delegations: [{ repo: 'acme/api', issue: 7 }] }); // links it to the task
    const parts = find(crossRepoTasks(f.root, { env: f.env, now: NOW }), 1).parts;
    assert.equal(parts.find((p) => p.job === '011-bad-hosted').pr_repo, 'acme/web');
    assert.equal(parts.find((p) => p.job === '002-hosted-docs').pr_repo, 'acme/docs');
    assert.ok(!JSON.stringify(parts).includes('/Users/x'));
  });

  test('the answer does not change within the same minute, so the dashboard can answer 304', () => {
    const f = crossRepoFixture();
    const a = crossRepoTasks(f.root, { env: f.env, now: NOW + 5_000 });
    const b = crossRepoTasks(f.root, { env: f.env, now: NOW + 55_000 });
    assert.deepEqual(a, b);
    assert.notDeepEqual(a, crossRepoTasks(f.root, { env: f.env, now: NOW + 125_000 }));
  });

  test('without an index it says why instead of throwing', () => {
    const { root } = crossRepoFixture();
    const off = crossRepoTasks(root, { env: { EMINZO_INDEX_PATH: 'off' }, now: NOW });
    assert.deepEqual([off.index, off.tasks], [{ available: false, reason: 'off' }, []]);
    const missing = crossRepoTasks(root, { env: { EMINZO_INDEX_PATH: join(mkdtempSync(join(tmpdir(), 'x-')), 'none.sqlite') }, now: NOW });
    assert.deepEqual(missing.index, { available: false, reason: 'missing' });
    const bad = join(mkdtempSync(join(tmpdir(), 'x-')), 'bad.sqlite');
    writeFileSync(bad, 'not a database');
    assert.equal(crossRepoTasks(root, { env: { EMINZO_INDEX_PATH: bad }, now: NOW }).index.available, false);
    assert.deepEqual(crossRepoTask(root, { repo: 'acme/web', issue: 1 }, { env: { EMINZO_INDEX_PATH: 'off' } }).task, null);
  });

  test('a product with no tasks answers an empty list', () => {
    const root = mkdtempSync(join(tmpdir(), 'cr-empty-'));
    mkdirSync(join(root, 'factory'));
    writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ engine: '0.2.x', repo: 'https://github.com/Zed/Solo' }));
    const { path } = crossRepoFixture();
    const answer = crossRepoTasks(root, { env: { EMINZO_INDEX_PATH: path }, now: NOW });
    assert.deepEqual([answer.index.available, answer.tasks], [true, []]);
  });
});

describe('crossRepoTask', () => {
  test('one task by origin repository (any letter case) and issue; none when this computer has no such task', () => {
    const f = crossRepoFixture();
    const one = crossRepoTask(f.root, { repo: 'Acme/Web', issue: 1 }, { env: f.env, now: NOW });
    assert.equal(one.schema, 1);
    assert.equal(one.task.origin.issue, 1);
    assert.equal(one.task.parts.length, 3);
    assert.equal(crossRepoTask(f.root, { repo: 'acme/web', issue: 77 }, { env: f.env, now: NOW }).task, null);
    assert.equal(crossRepoTask(f.root, { repo: 'else/other', issue: 1 }, { env: f.env, now: NOW }).task, null, 'another product');
  });
});
