// WU6: what a multi-repository job shows on the product view and the MCP tools. No path ever leaves the machine.
import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DatabaseSync } from 'node:sqlite';
import { indexJob } from '../factory/lib/index-db.js';
import { clearProductCache, productJobs, slotState } from '../factory/lib/product-view.js';
import { factoryTools } from '../factory/lib/mcp/tools.js';
import { publicRepos } from '../factory/job-repos.js';

const temp = (name) => mkdtempSync(join(tmpdir(), `product-repos-${name}-`));
const web = { root: '/w/web', config: { repo: 'https://github.com/Acme/Web' } };
const api = { root: '/w/api', config: { repo: 'https://github.com/Acme/Api' } };
beforeEach(() => clearProductCache());

function mainRoot() {
  const root = temp('main');
  mkdirSync(join(root, 'factory'));
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ engine: '0.2.x', repo: 'https://github.com/Acme/Web' }));
  return root;
}

const multi = (stage, extra = {}) => ({
  id: '312-payment-history', issue: 312, title: 'Payment history', stage, round: 1, reviews: {}, started: '2026-01-01T00:00:00.000Z',
  updated: '2026-01-02T00:00:00.000Z', worktree: '/Users/x/src/web/.worktrees/312', branch: 'factory/312-payment-history', pr: 12, gate: 'PASS',
  plan: { repositories: [{ name: 'pagos-api', role: 'provides' }, { name: 'tienda-web', role: 'consumes' }, { name: 'docs', role: 'documents' }] },
  repos: [
    { name: 'pagos-api', slug: 'acme/pagos-api', role: 'provides', changes: 'add detail', surfaces: ['security'], acs: ['AC-1'], factory: 'installed',
      checkout: '/Users/x/src/pagos-api', worktree: '/Users/x/src/web/.worktrees/repos/pagos-api/312', branch: 'factory/312-payment-history',
      remote: 'origin', base: 'origin/main', base_branch: 'main', pr: 76, gate: 'PASS', checks: 'factory', heads: { 1: 'abc' }, gated: { round: 1, head: 'abc' }, merged: false },
    { name: 'tienda-web', slug: 'acme/web', main: true, role: 'consumes', changes: 'show it', acs: ['AC-2'] },
    { name: 'docs', slug: 'acme/docs', role: 'documents', changes: 'document it', acs: [], checkout: '/Users/x/docs', worktree: '/Users/x/w/docs',
      pr: 9, gate: 'PASS', checks: 'generated', merged: true },
  ],
  stage_log: [{ stage: 'build', round: 1, at: '2026-01-01T01:00:00.000Z' }, { stage: stage, round: 1, at: '2026-01-01T02:00:00.000Z' }],
  ...extra,
});

describe('product.json', () => {
  test('a multi-repository job lists its repos without any path, plus building, stage_since and plan_repos', () => {
    const path = join(temp('idx'), 'index.sqlite');
    indexJob(web, multi('build', { building: { repo: 'docs', at: '2026-01-01T02:00:00.000Z' } }), { path, at: 'x' });
    const view = productJobs(mainRoot(), { env: { EMINZO_INDEX_PATH: path, EMINZO_CHECKS_LOCK: 'off' } });
    const [job] = view.jobs;
    assert.deepEqual(job.repos.map((r) => r.name), ['pagos-api', 'tienda-web', 'docs']);
    assert.deepEqual(job.repos[0], { name: 'pagos-api', slug: 'acme/pagos-api', main: false, role: 'provides', changes: 'add detail', surfaces: ['security'], acs: ['AC-1'], pr: 76, gate: 'PASS', checks: 'factory', merged: false });
    assert.deepEqual(job.repos[1], { name: 'tienda-web', slug: 'acme/web', main: true, role: 'consumes', changes: 'show it', surfaces: [], acs: ['AC-2'], pr: 12, gate: 'PASS', checks: 'factory', merged: false });
    assert.equal(job.repos[2].merged, true);
    assert.deepEqual(job.building, { repo: 'docs' });
    assert.equal(job.stage_since, '2026-01-01T02:00:00.000Z');
    assert.deepEqual(job.plan_repos, ['pagos-api', 'tienda-web', 'docs']);
    const text = JSON.stringify(view.jobs);
    for (const leak of ['/Users/', 'worktree', 'checkout', '"remote"', 'heads', '.worktrees']) assert.ok(!text.includes(leak), leak);
    assert.deepEqual(view.checks, { state: 'free' });
  });

  test('an API path in a change survives, a path of this machine does not', () => {
    const path = join(temp('idx'), 'index.sqlite');
    const job = multi('build');
    job.repos[0].changes = 'add GET /payments/{id}/detail';
    job.repos[2].changes = 'read /Users/x/src/docs/README.md';
    indexJob(web, job, { path, at: 'x' });
    const [shown] = productJobs(mainRoot(), { env: { EMINZO_INDEX_PATH: path, EMINZO_CHECKS_LOCK: 'off' } }).jobs;
    assert.equal(shown.repos[0].changes, 'add GET /payments/{id}/detail');
    assert.equal(shown.repos[2].changes, null);
  });

  test('a single-repository job keeps its shape: no repos, building or plan_repos', () => {
    const path = join(temp('idx'), 'index.sqlite');
    indexJob(web, { id: '001-a', issue: 1, title: 'A', stage: 'build', round: 1, reviews: {}, started: '2026-01-01T00:00:00.000Z', updated: '2026-01-01T00:00:00.000Z' }, { path, at: 'x' });
    const [job] = productJobs(mainRoot(), { env: { EMINZO_INDEX_PATH: path, EMINZO_CHECKS_LOCK: 'off' } }).jobs;
    for (const key of ['repos', 'building', 'plan_repos']) assert.ok(!(key in job), key);
  });

  test('spec-review shows plan_repos, no repos', () => {
    const path = join(temp('idx'), 'index.sqlite');
    const { repos: _drop, ...planned } = multi('spec-review');
    indexJob(web, planned, { path, at: 'x' });
    const [job] = productJobs(mainRoot(), { env: { EMINZO_INDEX_PATH: path, EMINZO_CHECKS_LOCK: 'off' } }).jobs;
    assert.ok(!('repos' in job));
    assert.deepEqual(job.plan_repos, ['pagos-api', 'tienda-web', 'docs']);
  });

  test('a row another repository executed for this one is filtered out; the executor still shows it', () => {
    const path = join(temp('idx'), 'index.sqlite');
    const root = mainRoot();
    indexJob(web, { id: '001-a', issue: 1, title: 'A', stage: 'build', round: 1, reviews: {}, started: 'x', updated: 'x' }, { path, at: 'x' });
    indexJob(web, { id: '002-b', issue: 2, title: 'B', stage: 'merged', round: 1, reviews: {}, started: 'x', updated: 'x', finished: 'x' }, { path, at: 'x' });
    indexJob(api, { id: '003-c', issue: 3, title: 'C', stage: 'build', round: 1, reviews: {}, started: 'x', updated: 'x' }, { path, at: 'x' });
    const db = new DatabaseSync(path);
    db.prepare("UPDATE job SET executed_by_repository_id = 'acme/api' WHERE job_key IN ('001-a', '002-b')").run();
    db.close();
    assert.deepEqual(productJobs(root, { env: { EMINZO_INDEX_PATH: path, EMINZO_CHECKS_LOCK: 'off' } }).jobs, [], 'no related checkout: only web shows, and web has none of its own left');
  });
});

describe('slotState and publicRepos', () => {
  test('slotState is free without a lock file', () => {
    assert.deepEqual(slotState({ EMINZO_CHECKS_LOCK: 'off' }), { state: 'free' });
  });
  test('publicRepos is empty for one repository', () => {
    assert.deepEqual(publicRepos({ stage: 'build', pr: 3 }), []);
  });
});

describe('MCP', () => {
  const rootWith = (job) => {
    const root = mainRoot();
    mkdirSync(join(root, 'factory/jobs', job.id), { recursive: true });
    writeFileSync(join(root, 'factory/jobs', job.id, 'job.json'), JSON.stringify(job));
    return root;
  };
  const run = (root, name, args = {}) => Object.fromEntries(factoryTools({ root, env: { EMINZO_INDEX_PATH: join(temp('n'), 'i.sqlite'), EMINZO_CHECKS_LOCK: 'off' } }).map((t) => [t.name, t]))[name].run(args);

  test('job_detail shows repos with no path', () => {
    const root = rootWith(multi('build'));
    const detail = run(root, 'job_detail', { job: '312' }).job;
    assert.deepEqual(detail.repos.map((r) => [r.name, r.pr, r.gate, r.merged]), [['pagos-api', 76, 'PASS', false], ['tienda-web', 12, 'PASS', false], ['docs', 9, 'PASS', true]]);
    assert.ok(!JSON.stringify(detail).includes('/Users/'));
  });

  test('job_detail of a single-repository job has no repos', () => {
    const root = rootWith({ id: '001-a', issue: 1, title: 'A', stage: 'build', round: 1, reviews: {} });
    assert.ok(!('repos' in run(root, 'job_detail', { job: '1' }).job));
  });

  test('waiting_on_people: with auto_merge on (the default) the factory merges the main PR, so a person gets only the others', () => {
    const root = rootWith(multi('awaiting-merge'));
    const { items, total } = run(root, 'waiting_on_people');
    assert.deepEqual(items.map((i) => [i.kind, i.repo, i.pr, i.order]), [['merge', 'pagos-api', 76, 1]]);
    assert.equal(total, 1);
  });

  test('waiting_on_people: with auto_merge off, one merge item per open PR in plan order, the main one included, merged ones left out', () => {
    const root = rootWith(multi('awaiting-merge'));
    writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ engine: '0.2.x', repo: 'https://github.com/Acme/Web', auto_merge: false }));
    const { items, total } = run(root, 'waiting_on_people');
    assert.deepEqual(items.map((i) => [i.kind, i.repo, i.pr, i.order]), [['merge', 'pagos-api', 76, 1], ['merge', 'tienda-web', 12, 2]]);
    assert.equal(total, 2);
  });

  test('waiting_on_people: a single-repository merge stays one item with no repo', () => {
    const root = rootWith({ id: '001-a', issue: 1, title: 'A', stage: 'awaiting-merge', round: 1, pr: 4, reviews: {}, updated: '2026-01-01T00:00:00.000Z' });
    const { items } = run(root, 'waiting_on_people');
    assert.equal(items.length, 1);
    assert.ok(!('repo' in items[0]));
  });
});
