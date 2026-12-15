// job.snapshot v1: the pinned contract and its fixtures, the snapshot built from the index (allowlist) and what never leaves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { indexJob, requireSqlite, stageLogOf } from '../factory/lib/index-db.js';
import { blockersOf, buildSnapshot, eventId, validateSnapshot } from '../factory/lib/job-snapshot.js';
import { readSnapshots } from '../factory/lib/sync.js';
import { tempDir } from './helpers/tmp.js';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const fixtures = join(repoRoot, 'test/fixtures/job-snapshot');
const tmp = (name) => tempDir(`job-snapshot-${name}-`);
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));

/** An index at `path` holding `job` of the repository `slug`, whose folder is `root/factory/jobs/<id>` (copied from `source` when given). */
function index({ root, path, slug, job, source }) {
  if (source) cpSync(source, join(root, 'factory/jobs', job.id), { recursive: true });
  else mkdirSync(join(root, 'factory/jobs', job.id), { recursive: true });
  assert.equal(indexJob({ root, config: { repo: `https://github.com/${slug}` } }, job, { path }), true);
}

test('AC-1: the 10 valid fixtures come out equal from their source jobs, through the index', () => {
  const names = readdirSync(join(fixtures, 'valid')).map((f) => f.replace('.json', '')).sort();
  assert.equal(names.length, 10);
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

test('AC-1: each of the 18 pinned files has the sha256 its source record names', () => {
  const record = json(join(repoRoot, 'factory/lib/contracts/job-snapshot-v1.source.json'));
  assert.equal(record.repo, 'bqsistemas/eminzo-ai-dashboard');
  assert.equal(record.commit, 'a3bbe4a55c9813e283c82c096902ba7483382e8e');
  assert.equal(record.files.length, 18);
  for (const { from, to, sha256 } of record.files) {
    assert.match(from, /^packages\/schema\//);
    assert.equal(createHash('sha256').update(readFileSync(join(repoRoot, to))).digest('hex'), sha256, to);
  }
});

test('AC-1: every file under valid/ and invalid/ is pinned in the source record, and the record names nothing else', () => {
  const record = json(join(repoRoot, 'factory/lib/contracts/job-snapshot-v1.source.json'));
  const pinned = record.files.map((f) => f.to).filter((to) => /job-snapshot\/(valid|invalid)\//.test(to)).sort();
  const onDisk = ['valid', 'invalid'].flatMap((kind) => readdirSync(join(fixtures, kind)).map((f) => `test/fixtures/job-snapshot/${kind}/${f}`)).sort();
  assert.deepEqual(pinned, onDisk);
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

// The gate and test numbers: built from job.json (a local file that can be old, hand-edited or damaged), never trusted.
const SLUG = 'acme/payments-api';
const run = (over = {}) => ({ round: 1, attempt: 1, where: 'gate', result: 'PASS', span_ms: 61800, load: 0.64, flaky: false, timed_out: false, ran_at: '2026-12-08T21:44:30.100Z', ...over });
const COUNTS = { files_added: 2, files_changed: 3, lines_added: 148 };
const jobWith = (extra) => ({ ...json(join(fixtures, 'sources/simple/job.json')), ...extra });
const build = (extra) => {
  const event = buildSnapshot(jobWith(extra), { repo: SLUG, blockers: {} });
  assert.deepEqual(validateSnapshot(event), [], 'the event validates against the vendored contract');
  return event;
};
const simpleGolden = () => json(join(fixtures, 'valid/simple.json'));

test('buildSnapshot sends well-formed gate_runs and tests, validated against the vendored schema', () => {
  const runs = [run(), run({ attempt: 2, where: 'merge', result: 'FAIL', load: null, flaky: true, timed_out: true, ran_at: '2026-12-08T22:00:00.000Z' })];
  const { job } = build({ gate_runs: runs, tests: { ...COUNTS, repos: { main: COUNTS } } });
  assert.deepEqual(job.gate_runs, runs);
  assert.deepEqual(job.tests, COUNTS, 'exactly three keys: tests.repos never goes up at job level');
});

test('buildSnapshot produces the same event as before for a job without gate_runs or tests', () => {
  const source = json(join(fixtures, 'sources/simple/job.json'));
  assert.deepEqual(buildSnapshot(source, { repo: SLUG, blockers: {} }), simpleGolden());
  for (const extra of [{ gate_runs: [], tests: null }, { gate_runs: 'x', tests: 'y' }, { gate_runs: [null, 5, 'z', {}], tests: [] }]) {
    assert.deepEqual(build(extra), simpleGolden(), JSON.stringify(extra));
  }
});

test('buildSnapshot drops every kind of malformed gate run and keeps the rest', () => {
  const good = run({ attempt: 7 });
  const { load: _load, ...noLoad } = run();
  const bad = [
    noLoad, run({ round: '1' }), run({ where: 'base' }), run({ result: 'pass' }), run({ span_ms: 1.5 }), run({ span_ms: -1 }), run({ span_ms: 2147483648 }),
    run({ load: 10001 }), run({ load: NaN }), run({ load: Infinity }), run({ load: '1' }), run({ ran_at: '2026-12-08T21:44:30Z' }), run({ ran_at: '2026-02-30T00:00:00.000Z' }), run({ ran_at: 5 }),
    run({ flaky: 'no' }), run({ timed_out: 0 }), run({ attempt: 0 }), run({ attempt: 10001 }), run({ round: 101 }), run({ round: -1 }), null, 'x', [], 7,
  ];
  const { job } = build({ gate_runs: [...bad, good] });
  assert.deepEqual(job.gate_runs, [good]);
  assert.ok(!('gate_runs' in build({ gate_runs: bad }).job), 'nothing well-formed left: no field');
  const edges = [run({ round: 0, attempt: 10000, span_ms: 0, load: 10000 }), run({ span_ms: 2147483647, load: 0 })];
  assert.deepEqual(build({ gate_runs: edges }).job.gate_runs, edges, 'the bounds themselves are fine');
});

test('buildSnapshot strips an extra key of a gate run and keeps the entry', () => {
  const { job } = build({ gate_runs: [{ ...run(), host: 'SENTINEL-host', path: '/SENTINEL/path' }] });
  assert.deepEqual(job.gate_runs, [run()]);
  assert.ok(!JSON.stringify(job).includes('SENTINEL'));
});

test('buildSnapshot keeps the newest 30 well-formed gate runs', () => {
  const runs = Array.from({ length: 35 }, (_, i) => run({ attempt: i + 1 }));
  const { job } = build({ gate_runs: runs });
  assert.equal(job.gate_runs.length, 30);
  assert.deepEqual(job.gate_runs.map((r) => r.attempt), runs.slice(5).map((r) => r.attempt));
  const mixed = [...runs.slice(0, 10), null, ...runs.slice(10)];
  assert.equal(build({ gate_runs: mixed }).job.gate_runs.at(-1).attempt, 35);
});

test('buildSnapshot leaves tests out unless the three counts are integers within the bounds', () => {
  for (const tests of [null, 'x', [], {}, { ...COUNTS, files_added: -1 }, { ...COUNTS, lines_added: 1.5 }, { ...COUNTS, files_changed: '3' }, { ...COUNTS, lines_added: 2147483648 },
    { files_added: 1, files_changed: 1 }, { ...COUNTS, files_added: NaN }]) {
    assert.ok(!('tests' in build({ tests }).job), JSON.stringify(tests));
  }
  assert.deepEqual(build({ tests: { files_added: 0, files_changed: 0, lines_added: 2147483647, other: 1 } }).job.tests, { files_added: 0, files_changed: 0, lines_added: 2147483647 });
});

test('buildSnapshot puts repos[].tests on the entry of each repository, by its name (main when it has none), and none on one without counts', () => {
  const base = json(join(fixtures, 'sources/multi-repo/job.json'));
  const api = { files_added: 3, files_changed: 1, lines_added: 12000 };
  const web = { files_added: 2, files_changed: 3, lines_added: 13300 };
  const make = (tests, repos = base.repos) => buildSnapshot({ ...base, repos, tests }, { repo: 'acme/payments-web', blockers: {} });
  const ok = (event) => assert.deepEqual(validateSnapshot(event), []);

  const both = make({ files_added: 5, files_changed: 4, lines_added: 25300, repos: { api, web } });
  ok(both);
  assert.deepEqual(both.job.repos.map((r) => r.tests), [api, web]);
  assert.deepEqual(both.job.tests, { files_added: 5, files_changed: 4, lines_added: 25300 });

  const onlyApi = make({ ...api, repos: { api: { ...api, extra: 1 }, web: { ...web, lines_added: -1 }, ghost: web } });
  ok(onlyApi);
  assert.deepEqual(onlyApi.job.repos.map((r) => 'tests' in r), [true, false]);
  assert.ok(!JSON.stringify(onlyApi).includes('ghost') && !JSON.stringify(onlyApi.job.repos[0].tests).includes('extra'));

  const unnamedMain = make({ ...web, repos: { api, main: web } }, base.repos.map((r) => (r.main ? { ...r, name: undefined } : r)));
  ok(unnamedMain);
  assert.deepEqual(unnamedMain.job.repos.map((r) => r.tests), [api, web], 'a main entry with no name uses the key main, as jobTestCounts writes it');

  for (const repos of [undefined, null, 'x', [], { constructor: web, toString: web }]) {
    const none = make({ ...web, repos });
    ok(none);
    assert.ok(none.job.repos.every((r) => !('tests' in r)), JSON.stringify(repos));
  }
});

test('buildSnapshot matches a repository really named __proto__ or constructor through an own key, without polluting anything', () => {
  const base = json(join(fixtures, 'sources/multi-repo/job.json'));
  const counts = { files_added: 1, files_changed: 2, lines_added: 3 };
  const other = { files_added: 4, files_changed: 5, lines_added: 6 };
  for (const name of ['__proto__', 'constructor']) {
    const repos = base.repos.map((r) => (r.main ? r : { ...r, name }));
    const tests = JSON.parse(`{"files_added":5,"files_changed":7,"lines_added":9,"repos":{"${name}":${JSON.stringify(counts)},"web":${JSON.stringify(other)}}}`);
    const event = buildSnapshot({ ...base, repos, tests }, { repo: 'acme/payments-web', blockers: {} });
    assert.deepEqual(validateSnapshot(event), [], name);
    assert.deepEqual(event.job.repos.map((r) => r.tests), [counts, other], name);
    assert.equal({}.files_added, undefined, 'Object.prototype is untouched');
    assert.equal(Object.getPrototypeOf(event.job.repos[0].tests), Object.prototype);
  }
});

test('buildSnapshot output for a job with gate runs and tests carries the same numbers as the contract example', () => {
  const example = json(join(fixtures, 'valid/with-gate-metrics.json')).job;
  const event = build({ ...json(join(fixtures, 'sources/with-gate-metrics/job.json')) });
  assert.deepEqual(event.job.gate_runs, example.gate_runs);
  assert.deepEqual(event.job.tests, example.tests);
});
