// job.snapshot v1: the pinned contract and its fixtures, the snapshot built from the index (allowlist) and what never leaves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { indexJob, requireSqlite, stageLogOf } from '../factory/lib/index-db.js';
import { blockersOf, buildSnapshot, eventId, validateSnapshot } from '../factory/lib/job-snapshot.js';
import { readSnapshots } from '../factory/lib/sync.js';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const fixtures = join(repoRoot, 'test/fixtures/job-snapshot');
const tmp = (name) => mkdtempSync(join(tmpdir(), `job-snapshot-${name}-`));
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));

/** An index at `path` holding `job` of the repository `slug`, whose folder is `root/factory/jobs/<id>` (copied from `source` when given). */
function index({ root, path, slug, job, source }) {
  if (source) cpSync(source, join(root, 'factory/jobs', job.id), { recursive: true });
  else mkdirSync(join(root, 'factory/jobs', job.id), { recursive: true });
  assert.equal(indexJob({ root, config: { repo: `https://github.com/${slug}` } }, job, { path }), true);
}

test('AC-1: the 8 valid fixtures come out equal from their source jobs, through the index', () => {
  const names = readdirSync(join(fixtures, 'valid')).map((f) => f.replace('.json', '')).sort();
  assert.equal(names.length, 8);
  for (const name of names) {
    const fixture = json(join(fixtures, 'valid', `${name}.json`));
    const slug = fixture.event_id.match(/^github\.com\/([^#]+)#/)[1];
    const root = tmp(name);
    const path = join(root, 'index.sqlite');
    const source = join(fixtures, 'sources', name);
    const job = json(join(source, 'job.json'));
    index({ root, path, slug, job, source });
    const res = readSnapshots({ path });
    assert.equal(res.available, true, name);
    assert.deepEqual(res.skipped, [], name);
    assert.equal(res.snapshots.length, 1, name);
    const [{ key, snapshot, errors }] = res.snapshots;
    assert.deepEqual(errors, [], name);
    assert.equal(key, `${slug}#${fixture.job.issue}`);
    // The fixture of an old job has no stage_log at all; the engine seeds one (AC-4), so it is left out of the comparison.
    if (name === 'without-merged-at') delete snapshot.job.stage_log;
    assert.deepEqual(snapshot, fixture, name);
  }
});

test('AC-1: each of the 14 pinned files has the sha256 its source record names', () => {
  const record = json(join(repoRoot, 'factory/lib/contracts/job-snapshot-v1.source.json'));
  assert.equal(record.repo, 'bqsistemas/eminzo-ai-dashboard');
  assert.equal(record.commit, 'eaaa2c54af196261354fd214b49264659971b944');
  assert.equal(record.files.length, 14);
  for (const { from, to, sha256 } of record.files) {
    assert.match(from, /^packages\/schema\//);
    assert.equal(createHash('sha256').update(readFileSync(join(repoRoot, to))).digest('hex'), sha256, to);
  }
});

const EXCLUDED = ['title', 'note', 'lane_reason', 'rework', 'worktree', 'port', 'checkout', 'branch', 'product', 'product_id', 'reasons', 'command', 'reason'];

function walkKeys(value, found = new Set()) {
  if (Array.isArray(value)) value.forEach((v) => walkKeys(v, found));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { found.add(k); walkKeys(v, found); }
  return found;
}

test('AC-3: no excluded key and no sentinel text or local path appears in the snapshot, nested or not', () => {
  const root = tmp('sentinel');
  const path = join(root, 'index.sqlite');
  const base = json(join(fixtures, 'sources/multi-repo/job.json'));
  const job = {
    ...base,
    title: 'SENTINEL-title', note: 'SENTINEL-note', lane_reason: 'SENTINEL-lane', rework: 'SENTINEL-rework', worktree: '/SENTINEL/worktree',
    port: 4242, checkout: '/SENTINEL/checkout', branch: 'SENTINEL-branch', product: 'SENTINEL-product', hostname: 'SENTINEL-host',
    repository: { product_id: 'SENTINEL-product-id' },
    person_merge: ['SENTINEL-person-1', 'SENTINEL-person-2'],
    approval_inconclusive: [{ reasons: ['SENTINEL-inconclusive'], at: '2026-12-08T22:00:00.000Z' }],
    base_check: { result: 'FAIL', reason: 'SENTINEL-base-check' },
    base_wait: { since: '2026-12-08T21:50:00.000Z', fix_issue: 9, command: 'SENTINEL-command' },
    repos: base.repos.map((r) => ({ ...r, branch: 'SENTINEL-b', worktree: '/SENTINEL/w', checkout: '/SENTINEL/c', slug: r.slug, note: 'SENTINEL-entry-note' })),
  };
  index({ root, path, slug: 'acme/payments-web', job, source: join(fixtures, 'sources/multi-repo') });
  const db = new (requireSqlite().DatabaseSync)(path);
  db.prepare("UPDATE job SET title = 'SENTINEL-column-title'").run();
  db.close();

  const res = readSnapshots({ path });
  assert.equal(res.snapshots.length, 1);
  const [{ snapshot, errors }] = res.snapshots;
  assert.deepEqual(errors, []);
  assert.equal(snapshot.job.person_merge, true);
  assert.equal(typeof snapshot.job.person_merge, 'boolean');
  const keys = walkKeys(snapshot);
  for (const key of [...EXCLUDED, 'hostname', 'repository', 'approval_inconclusive', 'base_check', 'slug']) assert.ok(!keys.has(key), `key ${key} must not be in the snapshot`);
  const text = JSON.stringify(snapshot);
  assert.ok(!text.includes('SENTINEL'), 'no sentinel text');
  assert.ok(!text.includes(root), 'no local path');
  assert.ok(!text.includes('/SENTINEL'), 'no path');
});

test('AC-3: the index is read with named columns: no query mentions title or *', () => {
  const root = tmp('queries');
  const path = join(root, 'index.sqlite');
  index({ root, path, slug: 'acme/payments-api', job: json(join(fixtures, 'sources/simple/job.json')), source: join(fixtures, 'sources/simple') });
  const sql = [];
  const real = requireSqlite();
  const loadSqlite = () => ({
    DatabaseSync: class extends real.DatabaseSync {
      prepare(text) { sql.push(text); return super.prepare(text); }
      exec(text) { sql.push(text); return super.exec(text); }
    },
  });
  const res = readSnapshots({ path, loadSqlite });
  assert.equal(res.snapshots.length, 1);
  assert.ok(sql.some((q) => /job\.data/.test(q) && /repository\.local_path/.test(q)), 'the job query was seen');
  for (const q of sql) assert.ok(!/title/i.test(q) && !q.includes('*'), q);
});

test('AC-3: the sources of sync, job-snapshot and json-schema import no network or process module and call no fetch or hostname', () => {
  for (const file of ['sync.js', 'job-snapshot.js', 'json-schema.js']) {
    const text = readFileSync(join(repoRoot, 'factory/lib', file), 'utf8');
    assert.ok(!/from 'node:(http|https|http2|net|tls|dgram|dns|child_process)'/.test(text), `${file} imports a network or process module`);
    assert.ok(!/\bfetch\s*\(/.test(text), `${file} calls fetch`);
    assert.ok(!/hostname\s*\(/.test(text), `${file} asks for the hostname`);
    assert.ok(!/require\(/.test(text), `${file} requires`);
  }
});

const BASE = {
  issue: 47, pr: null, stage: 'build', started: '2026-12-08T21:00:00.000Z', round: 1, max_rounds: 3, history: [], reviews: {}, decision: null, finished: null,
};

test('AC-4: a job without stage_log, with pending or unavailable cost, or an old one without merged_at still gives a valid snapshot', () => {
  const root = tmp('shapes');
  const path = join(root, 'index.sqlite');
  const jobs = [
    { ...BASE, id: '047-no-log', updated: '2026-12-08T21:10:00.000Z', cost_status: 'pending', cost_usd: null, provider: 'claude' },
    { ...BASE, id: '047-pending', updated: '2026-12-08T21:20:00.000Z', cost_status: 'pending', cost_usd: null, stage_log: [{ stage: 'build', round: 1, at: '2026-12-08T21:00:00.000Z' }] },
    { ...BASE, id: '047-codex', updated: '2026-12-08T21:30:00.000Z', provider: 'codex', cost_status: 'unavailable', cost_usd: null, stage_log: [{ stage: 'build', round: 1, at: '2026-12-08T21:00:00.000Z' }] },
    { ...BASE, id: '047-old', stage: 'merged', updated: '2026-12-08T21:40:00.000Z', finished: '2026-12-08T21:40:00.000Z', cost_status: 'unavailable', stage_log: [{ stage: 'merged', round: 1, at: '2026-12-08T21:40:00.000Z' }] },
  ];
  for (const job of jobs) index({ root, path, slug: 'Acme/Payments-API', job });
  const res = readSnapshots({ path });
  assert.equal(res.snapshots.length, 4);
  assert.deepEqual(res.skipped, []);
  const byId = Object.fromEntries(res.snapshots.map(({ snapshot }) => [snapshot.event_id, snapshot]));
  for (const { snapshot, errors, key } of res.snapshots) {
    assert.deepEqual(errors, []);
    assert.deepEqual(validateSnapshot(snapshot), []);
    assert.equal(key, 'acme/payments-api#47');
  }
  for (const job of jobs) assert.ok(byId[`github.com/acme/payments-api#47@${job.updated}`], job.id);
  const [first, second, third, fourth] = jobs.map((j) => byId[`github.com/acme/payments-api#47@${j.updated}`].job);
  assert.deepEqual(first.stage_log, stageLogOf(jobs[0]));
  assert.deepEqual(first.stage_log, [{ stage: 'build', round: 1, at: '2026-12-08T21:00:00.000Z' }]);
  assert.equal(first.cost_usd, null);
  assert.equal(second.cost_usd, null);
  assert.equal(third.cost_usd, null);
  assert.ok(!('cost_usd' in fourth), 'an unknown cost is not written as 0');
  assert.ok(!('merged_at' in fourth), 'an old job has no merged_at');
  assert.equal(third.provider, 'codex');
});

test('AC-4: eventId lowercases the repository, keeps updated and is null when a part is missing', () => {
  assert.equal(eventId({ repo: 'Acme/Payments-API', issue: 47, updated: '2026-12-08T22:26:35.503Z' }), 'github.com/acme/payments-api#47@2026-12-08T22:26:35.503Z');
  for (const bad of [{ repo: 'x', issue: 1, updated: 'u' }, { repo: 'a/b', issue: 0, updated: 'u' }, { repo: 'a/b', issue: 1.5, updated: 'u' }, { repo: 'a/b', issue: 1 }, {}]) assert.equal(eventId(bad), null);
});

test('blockersOf counts the [blocker] lines of each review of each round and is null for an unreadable folder', () => {
  const folder = join(fixtures, 'sources/rejected');
  assert.deepEqual(blockersOf(folder), { 2: { code: 3, security: 0 } });
  assert.equal(blockersOf(join(tmp('none'), 'missing')), null);
});

test('buildSnapshot refuses a job it cannot place, with a message that holds no job data', () => {
  assert.throws(() => buildSnapshot({ issue: 1, updated: 'u' }, { repo: 'not a repo SECRET', blockers: {} }), (e) => !/SECRET/.test(e.message));
  assert.throws(() => buildSnapshot({ issue: 'x' }, { repo: 'a/b', blockers: {} }), /issue/);
  assert.throws(() => buildSnapshot(null, { repo: 'a/b' }), /not an object/);
});
