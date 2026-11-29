// What boards B and B2 of the tasks view need from crossRepoTasks: part fields, plan order, capacity, the machine block, loose jobs and
// an impact-ordered inbox with the new `answer` kind. Over the example product of test/helpers/tienda-fixture.js.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { crossRepoTask, crossRepoTasks } from '../factory/lib/state/cross-repo.js';
import { NOW, at, tiendaFixture } from './helpers/tienda-fixture.js';

const answer = (scenario = 'working') => {
  const f = tiendaFixture(scenario);
  return { ...f, all: crossRepoTasks(f.root, { env: f.env, now: NOW }) };
};
const task = (all, issue) => all.tasks.find((t) => t.origin.issue === issue);
const part = (all, issue, job) => task(all, issue).parts.find((p) => p.job === job);

describe('parts for the grid of board B', () => {
  test('they come in plan order: the provider first, then the parts that wait for it', () => {
    const { all } = answer();
    assert.deepEqual(task(all, 312).parts.map((p) => [p.repository, p.step, p.steps]), [['acme/api', 1, 2], ['acme/web', 2, 2], ['acme/docs', 2, 2]]);
    assert.deepEqual(task(all, 318).parts.map((p) => [p.repository, p.step, p.steps]), [['acme/web', 1, 1], ['acme/docs', 1, 1]]);
  });

  test('role: main for the origin part, provides for a repository others wait for, consumes for one that waits, independent otherwise', () => {
    const { all } = answer();
    assert.deepEqual(task(all, 312).parts.map((p) => p.role), ['provides', 'main', 'consumes']);
    assert.deepEqual(task(all, 318).parts.map((p) => p.role), ['main', 'independent']);
  });

  test('issue, hosted flag, round, rounds and the pull request', () => {
    const { all } = answer();
    const api = part(all, 312, '074-payment-detail');
    assert.deepEqual([api.issue, api.hosted, api.round, api.max_rounds], [74, false, 1, 3]);
    const docs = part(all, 312, '312-hosted-docs');
    assert.deepEqual([docs.issue, docs.hosted, docs.executed_by], [null, true, 'acme/web'], 'a hosted part has no issue of its own');
    const main = part(all, 318, '318-origin');
    assert.deepEqual([main.issue, main.pr, main.pr_repo], [318, 319, 'acme/web']);
  });

  test('working and the agents that work: a builder, a reviewer lens; a gate has no agent; a part that waits does not work', () => {
    const { all } = answer();
    const flags = (issue, job) => { const p = part(all, issue, job); return [p.working, p.agents]; };
    assert.deepEqual(flags(312, '074-payment-detail'), [true, ['builder']]);
    assert.deepEqual(flags(318, '318-origin'), [true, ['review-code']]);
    assert.deepEqual(flags(318, '318-hosted-docs'), [true, ['builder']]);
    assert.deepEqual(flags(312, '312-origin'), [false, []], 'it waits for the api part');
    assert.deepEqual(flags(312, '312-hosted-docs'), [false, []]);
    assert.deepEqual(answer().all.loose_jobs.map((p) => [p.job, p.working, p.agents]), [['320-cart', true, []]]);
  });

  test('stage_since is when the part entered its stage; minutes split work from wait; approved says the plan was approved', () => {
    const { all } = answer();
    assert.equal(part(all, 312, '074-payment-detail').stage_since, at(21));
    assert.equal(part(all, 312, '312-origin').approved, true);
    assert.equal(part(all, 312, '074-payment-detail').approved, false);
    const web = part(all, 312, '312-origin');
    assert.ok(web.minutes.wait > 0 && web.minutes.work >= 0, JSON.stringify(web.minutes));
    assert.deepEqual(Object.keys(web.minutes), ['work', 'wait']);
  });

  test('parked_from, reviews and the gate verification travel when the job has them', () => {
    const { all } = answer('waiting');
    const main = part(all, 318, '318-origin');
    assert.equal(main.parked_from, 'review');
    assert.equal(main.stage, 'needs-human');
    assert.equal(part(all, 312, '074-payment-detail').parked_from, undefined);
    const f = tiendaFixture('working');
    f.put({ root: '/w/web', config: { repo: 'https://github.com/Acme/Web' } }, { id: '312-hosted-docs', issue: 312, title: 'x', stage: 'spec', round: 1, started: at(0), updated: at(0), gate_verification: 'none', reviews: { code: 'CHANGES', ui: 'PASS', evil: '<b>' },
      hosted: { repo: 'acme/docs', name: 'docs', origin_job: '312-origin' }, executed_by: 'acme/web', repo_wait: [{ repo: 'acme/api', issue: 74, condition: 'pr_merged', since: at(0), state: 'waiting' }] });
    const hosted = part(crossRepoTasks(f.root, { env: f.env, now: NOW }), 312, '312-hosted-docs');
    assert.equal(hosted.gate_verification, 'none');
    assert.deepEqual(hosted.reviews, { code: 'CHANGES', ui: 'PASS' });
  });

  test('a plan whose waits make a cycle still answers, every part on step 1', () => {
    const f = tiendaFixture('working');
    const web = { root: '/w/web', config: { repo: 'https://github.com/Acme/Web' } };
    const apiCtx = { root: '/w/api', config: { repo: 'https://github.com/Acme/Api' } };
    f.put(apiCtx, { id: '074-payment-detail', issue: 74, title: 'x', stage: 'build', round: 1, started: at(0), updated: at(0), origin: { repo: 'acme/web', issue: 312 },
      repo_wait: [{ repo: 'acme/web', issue: 312, condition: 'pr_merged', since: at(0), state: 'waiting' }] });
    const parts = task(crossRepoTasks(f.root, { env: f.env, now: NOW }), 312).parts;
    assert.ok(parts.every((p) => Number.isInteger(p.step) && p.step >= 1 && p.steps >= 1), JSON.stringify(parts.map((p) => p.step)));
    assert.equal(web.root, '/w/web');
  });
});

describe('capacity, machine and loose jobs of board B', () => {
  test('capacity: the limit of each repository with a factory, the jobs that hold a slot, and how many of them are hosted', () => {
    const { all } = answer();
    assert.deepEqual(all.capacity, [
      { repo: 'acme/web', limit: 3, active: 3, hosted: 1 },
      { repo: 'acme/api', limit: 3, active: 1, hosted: 0 },
    ]);
  });

  test('capacity does not count parked jobs or jobs that wait for another repository', () => {
    const { all } = answer('waiting');
    assert.deepEqual(all.capacity, [{ repo: 'acme/web', limit: 3, active: 0, hosted: 0 }, { repo: 'acme/api', limit: 3, active: 0, hosted: 0 }]);
  });

  test('machine: the agents by the repository that runs them (a hosted one counts for its executor), the total and the checks slot', () => {
    const { all } = answer();
    assert.equal(all.machine.agents_total, 3);
    assert.deepEqual(all.machine.by_repository.map((g) => [g.repository, g.agents.map((a) => a.role)]), [['acme/api', ['builder']], ['acme/web', ['builder', 'review-code']]]);
    const hostedAgent = all.machine.by_repository.find((g) => g.repository === 'acme/web').agents.find((a) => a.role === 'builder');
    assert.equal(hostedAgent.hosted, 'acme/docs');
    assert.deepEqual(all.machine.checks, { state: 'free' });
    assert.deepEqual(answer('waiting').all.machine.agents_total, 0);
  });

  test('loose jobs: the open jobs of the product that belong to no cross-repo task, in the shape of a part with no step', () => {
    const { all } = answer();
    assert.equal(all.loose_jobs.length, 1);
    const [job] = all.loose_jobs;
    assert.deepEqual([job.repository, job.job, job.issue, job.stage, job.kind, job.step, job.role], ['acme/web', '320-cart', 320, 'gate', 'loose', null, null]);
    assert.equal(job.cost_usd, 0.29);
    assert.deepEqual(answer('waiting').all.loose_jobs, []);
  });

  test('as_of is the minute the answer was computed for, so the view can say "31 min" without a clock of its own', () => {
    const { root, env } = tiendaFixture();
    const a = crossRepoTasks(root, { env, now: NOW + 5_000 });
    assert.equal(a.as_of, new Date(NOW).toISOString());
    assert.equal(crossRepoTasks(root, { env, now: NOW + 55_000 }).as_of, a.as_of);
  });

  test('without an index the blocks are missing, never zero', () => {
    const { root } = tiendaFixture();
    const off = crossRepoTasks(root, { env: { EMINZO_INDEX_PATH: join(mkdtempSync(join(tmpdir(), 'x-')), 'none.sqlite') }, now: NOW });
    assert.equal(off.index.available, false);
    for (const key of ['capacity', 'machine', 'loose_jobs']) assert.equal(Object.hasOwn(off, key), false, key);
  });

  test('one task alone carries no machine block; none of it holds a path', () => {
    const { root, env, all } = answer();
    const one = crossRepoTask(root, { repo: 'acme/web', issue: 312 }, { env, now: NOW });
    assert.equal(one.task.parts.length, 3);
    assert.equal(Object.hasOwn(one, 'machine'), false);
    assert.ok(!/\/Users\/|\/tmp\/|\.worktrees|\/var\//.test(JSON.stringify(all)), 'no local path');
  });
});

describe('the inbox of board B2', () => {
  const items = (all) => all.tasks.flatMap((t) => t.inbox.map((i) => [t.origin.issue, i.kind, i.repository, i.job, i.unblocks]));

  test('a question for a person is an answer; every item says since when and what it unblocks', () => {
    const { all } = answer('waiting');
    assert.deepEqual(task(all, 318).inbox.map((i) => [i.kind, i.repository]).sort(), [['answer', 'acme/api'], ['decide', 'acme/web'], ['merge', 'acme/docs']]);
    assert.ok(all.tasks.every((t) => t.inbox.every((i) => typeof i.since === 'string' && Number.isInteger(i.unblocks))));
    assert.deepEqual(task(all, 312).inbox.map((i) => [i.kind, i.repository, i.unblocks, i.since]), [['merge', 'acme/api', 2, at(60)]]);
  });

  test('inside a task the item that unblocks more parts comes first, then the oldest', () => {
    const { all } = answer('waiting');
    const order = task(all, 318).inbox.map((i) => i.since);
    assert.deepEqual(order, [...order].sort(), 'oldest first among items that unblock nothing');
    assert.ok(items(all).length === 4);
  });
});

describe('the role of a part does not change when a wait ends', () => {
  test('the provider stays "provides" and the consumers "consumes" after the wait is satisfied', () => {
    const f = tiendaFixture();
    const satisfied = { repo: 'acme/api', issue: 74, condition: 'pr_merged', since: at(0), state: 'satisfied' };
    const web = { root: '/w/Web', config: { repo: 'https://github.com/Acme/Web' } };
    const api = { root: '/w/Api', config: { repo: 'https://github.com/Acme/Api' } };
    const job = (id, issue, stage, extra) => ({ id, issue, title: id, stage, round: 1, max_rounds: 3, reviews: {}, started: at(0), updated: at(0), cost_status: 'available', cost_usd: 0, ...extra });
    f.put(web, job('312-origin', 312, 'build', { delegations: [{ repo: 'acme/api', issue: 74 }], spec_approval: { by: 'x' }, repo_wait: [satisfied] }));
    f.put(api, job('074-payment-detail', 74, 'merged', { origin: { repo: 'acme/web', issue: 312 }, pr: 76 }));
    f.put(web, job('312-hosted-docs', 312, 'build', { hosted: { repo: 'acme/docs', name: 'docs', origin_job: '312-origin' }, executed_by: 'acme/web', repo_wait: [satisfied] }));
    const all = crossRepoTasks(f.root, { env: f.env, now: NOW });
    const one = task(all, 312).parts.find((p) => p.job === '312-origin');
    assert.equal(part(all, 312, '074-payment-detail').role, 'provides');
    assert.equal(one.role, 'main');
    assert.equal(part(all, 312, '312-hosted-docs').role, 'consumes');
  });
});

describe('loose jobs', () => {
  test('when there are more than 50, the newest are the ones shown', () => {
    const f = tiendaFixture();
    const web = { root: '/w/Web', config: { repo: 'https://github.com/Acme/Web' } };
    for (let n = 400; n < 460; n += 1) {
      f.put(web, { id: `${n}-loose`, issue: n, title: `Loose ${n}`, stage: 'gate', round: 1, max_rounds: 3, reviews: {}, started: at(0), updated: at(0), cost_status: 'available', cost_usd: 0 });
    }
    const all = crossRepoTasks(f.root, { env: f.env, now: NOW });
    assert.equal(all.loose_jobs.length, 50);
    assert.ok(all.loose_jobs.some((p) => p.job === '459-loose'), 'the newest is in');
    assert.ok(!all.loose_jobs.some((p) => p.job === '320-cart'), 'the oldest is out');
  });
});
