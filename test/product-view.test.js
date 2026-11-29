// The product view (factory/lib/product-view.js): the repositories of a product, their jobs from the local index and
// the agents running on this machine. Every test uses a temp index and a temp checks lock, never the home folder.
import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { indexJob } from '../factory/lib/index-db.js';
import { clearProductCache, machineActivity, productJobs, productOf } from '../factory/lib/product-view.js';

const temp = (name) => mkdtempSync(join(tmpdir(), `product-view-${name}-`));
const sh = (cwd, ...args) => assert.equal(spawnSync('git', args, { cwd, encoding: 'utf8' }).status, 0);
const checkout = (origin, { factory } = {}) => {
  const dir = temp('co');
  sh(dir, 'init', '-q');
  sh(dir, 'remote', 'add', 'origin', origin);
  if (factory) {
    mkdirSync(join(dir, 'factory'));
    writeFileSync(join(dir, 'factory/config.json'), '{}');
  }
  return dir;
};

function mainRoot({ related = [], local } = {}) {
  const root = temp('main');
  mkdirSync(join(root, 'factory'));
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({
    engine: '0.2.x', repo: 'https://github.com/Acme/Web', ...(related.length ? { related_repos: related } : {}),
  }));
  if (local) writeFileSync(join(root, 'factory/config.local.json'), JSON.stringify(local));
  return root;
}
const entry = (repo, description = `About ${repo}`) => ({ repo, description });
const job = (id, stage, extra = {}) => ({
  id, issue: Number(id.slice(0, 3)), title: `Job ${id}`, stage, round: 1, reviews: {}, started: '2026-01-01T00:00:00.000Z',
  updated: '2026-01-01T00:00:00.000Z', ...extra,
});
const web = { root: '/w/web', config: { repo: 'https://github.com/Acme/Web' } };
const api = { root: '/w/api', config: { repo: 'https://github.com/Acme/Api' } };
const other = { root: '/w/other', config: { repo: 'https://github.com/Else/Other' } };
const put = (ctx, path, j, at) => indexJob(ctx, j, { path, at });
beforeEach(() => clearProductCache());
const indexFile = () => join(temp('idx'), 'index.sqlite');

describe('productOf', () => {
  test('a repository without related repositories is a product of one', () => {
    const product = productOf(mainRoot());
    assert.equal(product.main, 'acme/web');
    assert.deepEqual(product.repositories, [{ repo: 'acme/web', name: 'web', role: 'main', description: null, checkout: 'ok', factory: 'installed' }]);
  });

  test('related repositories: lowercased slug, name, description, checkout state and factory status', () => {
    const withFactory = checkout('https://github.com/Acme/Api.git', { factory: true });
    const without = checkout('git@github.com:acme/Docs.git');
    const wrong = checkout('https://github.com/else/thing.git');
    const root = mainRoot({
      related: [entry('Acme/Api'), entry('acme/docs'), entry('acme/gone'), entry('acme/thing')],
      local: { related_checkouts: { 'acme/api': { path: withFactory }, 'acme/docs': { path: without }, 'acme/thing': { path: wrong } } },
    });
    const { repositories } = productOf(root);
    assert.deepEqual(repositories.map((r) => [r.repo, r.name, r.role, r.checkout, r.factory]), [
      ['acme/web', 'web', 'main', 'ok', 'installed'],
      ['acme/api', 'Api', 'related', 'ok', 'installed'],
      ['acme/docs', 'docs', 'related', 'ok', 'not-installed'],
      ['acme/gone', 'gone', 'related', 'missing', null],
      ['acme/thing', 'thing', 'related', 'mismatch', null],
    ]);
    assert.equal(repositories[1].description, 'About Acme/Api');
    assert.ok(!JSON.stringify(repositories).includes(withFactory), 'no local paths');
  });
});

describe('productJobs', () => {
  test('every job not done of every product repository, newest done jobs capped at 30 per repository, others left out', () => {
    const path = indexFile();
    put(web, path, job('001-a', 'build'), 'x');
    put(web, path, job('002-b', 'needs-human'), 'x');
    put(api, path, job('003-c', 'spec'), 'x');
    put(other, path, job('004-d', 'build'), 'x');
    for (let i = 0; i < 35; i += 1) {
      const n = String(100 + i);
      put(web, path, job(`${n}-m`, 'merged', { finished: `2026-02-01T00:${String(i).padStart(2, '0')}:00.000Z`, updated: `2026-02-01T00:${String(i).padStart(2, '0')}:00.000Z` }), 'x');
    }
    put(api, path, job('200-r', 'rejected'), 'x');
    const root = mainRoot({
      related: [entry('acme/api'), entry('acme/nofactory')],
      local: { related_checkouts: { 'acme/api': { path: checkout('https://github.com/Acme/Api.git', { factory: true }) } } },
    });
    const result = productJobs(root, { env: { EMINZO_INDEX_PATH: path } });
    assert.equal(result.schema, 1);
    assert.equal(result.index.available, true);
    assert.equal(typeof result.index.change_counter, 'number');
    assert.deepEqual(result.product.repositories.map((r) => r.repo), ['acme/web', 'acme/api', 'acme/nofactory']);
    const mine = (repo) => result.jobs.filter((j) => j.repository === repo);
    assert.equal(mine('acme/web').filter((j) => j.stage !== 'merged').length, 2);
    const merged = mine('acme/web').filter((j) => j.stage === 'merged');
    assert.equal(merged.length, 30);
    assert.ok(merged.some((j) => j.id === '134-m') && !merged.some((j) => j.id === '104-m'), 'the latest ones');
    assert.deepEqual(mine('acme/api').map((j) => j.id).sort(), ['003-c', '200-r']);
    assert.equal(mine('acme/nofactory').length, 0, 'a repository without rows has no jobs but stays in the product');
    assert.equal(mine('else/other').length, 0);
    assert.equal(result.jobs.length, 2 + 30 + 2);
    const sample = mine('acme/api').find((j) => j.id === '003-c');
    assert.equal(sample.title, 'Job 003-c');
    assert.equal(sample.stage, 'spec');
  });

  test('without an index it says so, still names the repositories and has no jobs', () => {
    const root = mainRoot();
    const result = productJobs(root, { env: { EMINZO_INDEX_PATH: join(temp('none'), 'index.sqlite') } });
    assert.deepEqual(result.index, { available: false, reason: 'missing', change_counter: null });
    assert.deepEqual(result.jobs, []);
    assert.equal(result.product.repositories.length, 1);
  });
});

describe('machineActivity', () => {
  const started = new Date().toISOString();
  const lock = (pid) => JSON.stringify({ pid, repository: 'acme/api', job: '003-c', kind: 'gate', started, secret: 'x' });

  test('agents of every active job on the machine, grouped by repository, plus a free slot', () => {
    const path = indexFile();
    put(web, path, job('001-a', 'build'), 'x');
    put(web, path, job('002-b', 'review', { reviews: { code: 'pending', ux: 'PASS', security: 'pending' } }), 'x');
    put(other, path, job('004-d', 'spec'), 'x');
    put(api, path, job('003-c', 'needs-human'), 'x');
    put(api, path, job('005-e', 'merged'), 'x');
    const file = join(temp('lock'), 'checks.lock');
    const result = machineActivity({ env: { EMINZO_INDEX_PATH: path, EMINZO_CHECKS_LOCK: file } });
    assert.equal(result.schema, 1);
    assert.equal(result.agents_total, 4);
    assert.deepEqual(result.by_repository, [
      { repository: 'acme/web', agents: [{ role: 'builder', job: '001-a' }, { role: 'review-code', job: '002-b' }, { role: 'review-security', job: '002-b' }] },
      { repository: 'else/other', agents: [{ role: 'spec-writer', job: '004-d' }] },
    ]);
    assert.deepEqual(result.checks, { state: 'free' });
    assert.deepEqual(result.index, { available: true });
  });

  test('the checks slot: busy with its holder, stale for a dead holder', () => {
    const file = join(temp('lock'), 'checks.lock');
    const env = { EMINZO_INDEX_PATH: join(temp('none'), 'index.sqlite'), EMINZO_CHECKS_LOCK: file };
    writeFileSync(file, lock(process.pid));
    assert.deepEqual(machineActivity({ env }).checks, { state: 'busy', holder: { repository: 'acme/api', job: '003-c', kind: 'gate', started } });
    writeFileSync(file, lock(2 ** 22 + 777));
    assert.equal(machineActivity({ env }).checks.state, 'stale');
  });

  test('an unavailable index has no agents but the slot is still read', () => {
    const result = machineActivity({ env: { EMINZO_INDEX_PATH: join(temp('none'), 'index.sqlite'), EMINZO_CHECKS_LOCK: 'off' } });
    assert.deepEqual(result.index, { available: false, reason: 'missing' });
    assert.equal(result.agents_total, 0);
    assert.deepEqual(result.by_repository, []);
    assert.equal(result.checks.state, 'free');
  });
});

describe('the MCP tools', () => {
  test('product_jobs and machine_activity read the index and the slot of the env they are given', async () => {
    const { factoryTools } = await import('../factory/lib/mcp/tools.js');
    const path = indexFile();
    put(web, path, job('001-a', 'build'), 'x');
    put(api, path, job('003-c', 'spec'), 'x');
    const root = mainRoot({ related: [entry('acme/api')], local: { related_checkouts: { 'acme/api': { path: checkout('https://github.com/Acme/Api.git', { factory: true }) } } } });
    const tools = factoryTools({ root, env: { EMINZO_INDEX_PATH: path, EMINZO_CHECKS_LOCK: 'off' } });
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    const jobs = byName.product_jobs.run({});
    assert.equal(jobs.source, 'local');
    assert.deepEqual(jobs.jobs.map((j) => `${j.repository}:${j.id}`), ['acme/web:001-a', 'acme/api:003-c']);
    assert.match(jobs.summary, /2 jobs across 2 repositories/);
    const activity = byName.machine_activity.run({});
    assert.equal(activity.agents_total, 2);
    assert.match(activity.summary, /2 agents/);
    for (const name of ['product_jobs', 'machine_activity']) {
      assert.equal(byName[name].annotations.readOnlyHint, true);
      assert.equal(byName[name].annotations.openWorldHint, false);
    }
  });
});

describe('review fixes', () => {
  const apiCheckout = () => checkout('https://github.com/Acme/Api.git', { factory: true });

  test('a job is projected through an allow-list: no worktree, no local path, anywhere in the output', () => {
    const path = indexFile();
    const root = mainRoot({ related: [entry('acme/api')], local: { related_checkouts: { 'acme/api': { path: apiCheckout() } } } });
    const rich = job('001-a', 'review', {
      branch: 'factory/001-a', worktree: join(root, '.worktrees', '001-a'), pr: 5, note: `see ${root}/factory/jobs/001-a/spec.md`,
      reviews: { code: 'pending', ux: 'PASS' }, gate: 'PASS', intake: { decision: 'ACCEPT', risk: 'low', body: `${root}/x`, surfaces: [root] },
      history: [{ gate: 'FAIL', reviews: { code: 'CHANGES' }, carried: { ui: { round: 1, verdict: 'PASS' } }, log: `${root}/log` }],
      cost_usd: 1.5, cost_status: 'available', provider: 'claude', lane: 'normal', pr_body: 'long body', engine_version: '1', port: 4000,
      cost_by_agent: { by_role: { builder: 1 }, file: `${root}/t.jsonl` },
    });
    put(web, path, rich, 'x');
    const view = productJobs(root, { env: { EMINZO_INDEX_PATH: path } });
    const text = JSON.stringify(view);
    assert.ok(!text.includes(root), 'the temp root never appears');
    assert.ok(!text.includes('/.worktrees/'));
    const [shown] = view.jobs;
    assert.equal(shown.worktree, undefined);
    assert.equal(shown.pr_body, undefined);
    assert.equal(shown.port, undefined);
    for (const key of ['id', 'title', 'stage', 'round', 'pr', 'branch', 'cost_usd', 'provider', 'lane', 'gate']) assert.notEqual(shown[key], undefined, key);
    assert.deepEqual(shown.reviews, { code: 'pending', ux: 'PASS' });
    assert.equal(shown.intake.decision, 'ACCEPT');
    assert.equal(shown.history[0].carried.ui.verdict, 'PASS');
    assert.equal(shown.repository, 'acme/web');
  });

  test('the product membership is cached per root for 15 s, then read again', () => {
    const root = mainRoot({ related: [entry('acme/api')] });
    const first = productOf(root, { now: () => 1000 });
    writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ engine: '0.2.x', repo: 'https://github.com/Acme/Web' }));
    assert.deepEqual(productOf(root, { now: () => 1000 + 14_000 }), first, 'cached');
    assert.equal(productOf(root, { now: () => 1000 + 16_000 }).repositories.length, 1, 'read again after the ttl');
  });

  test('only the main repository and related repositories with an ok checkout contribute jobs', () => {
    const path = indexFile();
    put(web, path, job('001-a', 'build'), 'x');
    put(api, path, job('003-c', 'spec'), 'x');
    const root = mainRoot({ related: [entry('acme/api')] }); // no checkout: another factory's jobs must not be pulled in
    const view = productJobs(root, { env: { EMINZO_INDEX_PATH: path } });
    assert.deepEqual(view.jobs.map((j) => j.repository), ['acme/web']);
    assert.deepEqual(view.product.repositories.map((r) => [r.repo, r.checkout]), [['acme/web', 'ok'], ['acme/api', 'missing']]);
  });

  test('a symlinked root of a repository without a github url gets the slug of its real path', async () => {
    const { repositorySlug } = await import('../factory/lib/index-db.js');
    const real = temp('real');
    const link = join(temp('links'), 'link');
    symlinkSync(real, link);
    assert.equal(repositorySlug({}, link), repositorySlug({}, real));
  });

  test('holder strings that are not slug or job-id shaped are not returned', () => {
    const file = join(temp('lock'), 'checks.lock');
    writeFileSync(file, JSON.stringify({ pid: process.pid, repository: '/Users/me/secret repo', job: '../../etc/passwd', kind: 'gate; rm', started: new Date().toISOString() }));
    const { checks } = machineActivity({ env: { EMINZO_INDEX_PATH: join(temp('none'), 'i.sqlite'), EMINZO_CHECKS_LOCK: file } });
    assert.equal(checks.state, 'busy');
    assert.deepEqual(checks.holder, { repository: null, job: null, kind: null, started: checks.holder.started });
  });
});

describe('cross-repository chips', () => {
  const shown = (extra, stage = 'spec') => {
    const path = indexFile();
    const root = mainRoot({ related: [entry('acme/api')] });
    put(web, path, job('001-a', stage, extra), 'x');
    return { root, jobOf: productJobs(root, { env: { EMINZO_INDEX_PATH: path } }).jobs[0] };
  };

  test('repo_wait keeps repository, issue or job, state and since; invalid entries and a 21st are dropped', () => {
    const waits = [
      { repo: 'Acme/Api', issue: 7, condition: 'pr_merged', since: '2026-01-02T00:00:00.000Z', state: 'waiting', reason: 'secret reason' },
      { repo: 'acme/docs', job: '002-hosted-docs', state: 'satisfied', since: '2026-01-02T00:00:00.000Z' },
      { repo: 'acme/bad', issue: -1, state: 'waiting' }, { repo: '/etc/passwd', issue: 1, state: 'waiting' }, { repo: 'acme/x', issue: 1, state: 'exploded' }, null,
      ...Array.from({ length: 25 }, (_, i) => ({ repo: 'acme/many', issue: i + 1, state: 'waiting', since: 'x' })),
    ];
    const { jobOf } = shown({ repo_wait: waits });
    assert.deepEqual(jobOf.repo_wait.slice(0, 2), [
      { repo: 'acme/api', issue: 7, state: 'waiting', since: '2026-01-02T00:00:00.000Z' },
      { repo: 'acme/docs', job: '002-hosted-docs', state: 'satisfied', since: '2026-01-02T00:00:00.000Z' },
    ]);
    assert.equal(jobOf.repo_wait.length, 20);
    assert.ok(!JSON.stringify(jobOf).includes('secret reason'));
  });

  test('origin, origin_unverified (boolean only), needs_human_options, spec_approved and gate_verification', () => {
    const { jobOf } = shown({
      origin: { repo: 'Acme/Web', issue: 4, token: 'ghp_secret' }, origin_unverified: 'the marker is not on /Users/x/issue',
      needs_human_options: ['origin-replans', '/Users/x/evil', 'REDO', 42], spec_approval: { by: 'ana', at: 'x', sha256: 'abc' }, gate_verification: 'none',
    }, 'needs-human');
    assert.deepEqual(jobOf.origin, { repo: 'acme/web', issue: 4 });
    assert.equal(jobOf.origin_unverified, true);
    assert.deepEqual(jobOf.needs_human_options, ['origin-replans']);
    assert.equal(jobOf.spec_approved, true);
    assert.equal(jobOf.gate_verification, 'none');
    const text = JSON.stringify(jobOf);
    for (const leak of ['ghp_secret', '/Users/', 'abc', 'ana']) assert.ok(!text.includes(leak), leak);
  });

  test('a plain job has no chips and is not approved; a malformed origin or gate_verification is dropped', () => {
    const { jobOf } = shown({ origin: { repo: 'nope', issue: 1 }, gate_verification: 'whatever' });
    assert.equal(jobOf.origin, undefined);
    assert.equal(jobOf.origin_unverified, undefined);
    assert.equal(jobOf.repo_wait, undefined);
    assert.equal(jobOf.needs_human_options, undefined);
    assert.equal(jobOf.gate_verification, undefined);
    assert.equal(jobOf.spec_approved, false);
  });
});
