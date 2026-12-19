// `eminzo sync --dry-run`: the snapshots the engine would send, read from the index, validated, nothing sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ENGINE_COMMANDS } from '../cli/src/engine.js';
import { listKitFiles } from '../cli/src/installer/kit.js';
import { indexJob, requireSqlite } from '../factory/lib/index-db.js';
import { tempDir } from './helpers/tmp.js';
import { isolatedHomeEnv } from './helpers/temp-home.js';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const bin = join(repoRoot, 'factory/bin/sync');
const cli = join(repoRoot, 'cli/bin/eminzo.js');
const fixtures = join(repoRoot, 'test/fixtures/job-snapshot');
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const tmp = (name) => tempDir(`sync-${name}-`);

const BASE = {
  pr: null, stage: 'build', started: '2026-12-08T21:00:00.000Z', round: 1, max_rounds: 3, history: [], reviews: {}, decision: null,
  finished: null, cost_status: 'pending', cost_usd: null,
};

/** A fake gh that records every call. */
function fakeGh(dir) {
  const bindir = join(dir, 'bin');
  mkdirSync(bindir);
  const log = join(dir, 'gh.log');
  writeFileSync(join(bindir, 'gh'), `#!/bin/sh\necho "$@" >> '${log}'\nexit 1\n`);
  chmodSync(join(bindir, 'gh'), 0o755);
  return { bindir, log };
}

/** An index with good jobs of two repositories and, on request, one of every kind that cannot be sent. */
function world({ withInvalid = true } = {}) {
  const dir = tmp('world');
  const path = join(dir, 'index.sqlite');
  const add = (root, repo, job, { source = null } = {}) => {
    const folder = join(root, 'factory/jobs', job.id);
    if (source) cpSync(source, folder, { recursive: true }); else mkdirSync(folder, { recursive: true });
    assert.equal(indexJob({ root, config: repo ? { repo } : {} }, job, { path }), true);
    return folder;
  };
  const api = join(dir, 'api-checkout');
  const other = join(dir, 'other-checkout');
  const bare = join(dir, 'no-github-checkout');
  const gone = join(dir, 'gone-checkout');
  const apiRepo = 'https://github.com/Acme/Payments-API';
  add(api, apiRepo, json(join(fixtures, 'sources/simple/job.json')), { source: join(fixtures, 'sources/simple') });
  add(other, 'https://github.com/acme/other-repo', { ...BASE, id: '005-other', issue: 5, updated: '2026-12-08T21:10:00.000Z', title: 'SECRET title' });
  add(bare, null, { ...BASE, id: '009-bare', issue: 9, updated: '2026-12-08T21:11:00.000Z' });
  rmSync(add(gone, 'https://github.com/acme/gone-repo', { ...BASE, id: '011-gone', issue: 11, updated: '2026-12-08T21:12:00.000Z' }), { recursive: true });
  if (withInvalid) add(api, apiRepo, { ...BASE, id: '048-weird', issue: 48, stage: 'not-a-stage', updated: '2026-12-08T21:13:00.000Z', title: 'SECRET weird' });
  mkdirSync(join(api, 'factory'), { recursive: true });
  writeFileSync(join(api, 'factory/config.json'), JSON.stringify({ repo: apiRepo }));
  spawnSync('git', ['init', '-q'], { cwd: api });
  return { dir, path, api };
}

function sync(args, { path, cwd, dir = tmp('run'), env = {} }) {
  const gh = fakeGh(dir);
  const res = spawnSync(bin, args, {
    cwd, encoding: 'utf8',
    env: { ...process.env, ...isolatedHomeEnv(), PATH: `${gh.bindir}:${process.env.PATH}`, EMINZO_INDEX_PATH: path, FACTORY_ROOT: cwd ?? '', ...env },
  });
  return { ...res, ghCalled: existsSync(gh.log), dir };
}

test('AC-6: --dry-run prints a valid snapshot per good job, reports the rest without values, and never calls gh', () => {
  const w = world();
  const res = sync(['--dry-run'], { path: w.path, cwd: w.api });
  assert.equal(res.status, 1, res.stderr);
  const out = JSON.parse(res.stdout);
  assert.deepEqual(out.map((e) => e.event_id), [
    'github.com/acme/other-repo#5@2026-12-08T21:10:00.000Z',
    'github.com/acme/payments-api#47@2026-12-08T22:26:35.503Z',
  ]);
  assert.match(res.stderr, /^skipped acme\/gone-repo#11: the job folder cannot be read$/m);
  assert.match(res.stderr, /^skipped no-github-checkout-[0-9a-f]{8}#9: the repository is not a GitHub owner\/name$/m);
  assert.match(res.stderr, /^invalid acme\/payments-api#48: \/job\/stage \(enum\)/m);
  assert.match(res.stderr, /2 to send, 1 invalid, 2 skipped/);
  assert.ok(!res.stderr.includes('SECRET') && !res.stderr.includes('not-a-stage'), 'no value or title');
  assert.ok(!res.stderr.includes(w.dir) && !res.stdout.includes(w.dir), 'no local path');
  assert.equal(res.ghCalled, false, 'gh was never called');
});

test('AC-6: without the invalid job the exit is 0 (skipped jobs do not change it)', () => {
  const w = world({ withInvalid: false });
  const res = sync(['--dry-run'], { path: w.path, cwd: w.api });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(JSON.parse(res.stdout).length, 2);
  assert.match(res.stderr, /2 to send, 0 invalid, 2 skipped/);
});

test('AC-6: --job takes owner/name#issue (any case), #issue or issue, and prints only that key', () => {
  const w = world({ withInvalid: false });
  for (const ref of ['acme/payments-api#47', 'ACME/Payments-API#47', '#47', '47']) {
    const res = sync(['--dry-run', '--job', ref], { path: w.path, cwd: w.api });
    assert.equal(res.status, 0, `${ref}: ${res.stderr}`);
    assert.deepEqual(JSON.parse(res.stdout).map((e) => e.job.issue), [47], ref);
    assert.ok(!/^skipped /m.test(res.stderr), ref);
    assert.equal(res.ghCalled, false);
  }
  const other = sync(['--dry-run', '--job', 'acme/other-repo#5'], { path: w.path, cwd: w.api });
  assert.deepEqual(JSON.parse(other.stdout).map((e) => e.job.repo.name), ['other-repo']);
});

test('AC-6: two jobs of one key are both shown, told apart by updated', () => {
  const w = world({ withInvalid: false });
  const folder = join(w.api, 'factory/jobs/047-again');
  mkdirSync(folder, { recursive: true });
  indexJob({ root: w.api, config: { repo: 'https://github.com/Acme/Payments-API' } }, { ...BASE, id: '047-again', issue: 47, updated: '2026-12-09T08:00:00.000Z' }, { path: w.path });
  const res = sync(['--dry-run', '--job', '47'], { path: w.path, cwd: w.api });
  assert.deepEqual(JSON.parse(res.stdout).map((e) => e.event_id.split('@')[1]), ['2026-12-08T22:26:35.503Z', '2026-12-09T08:00:00.000Z']);
});

test('--dry-run shows gate_runs and tests of a job that has them, drops a damaged entry and a bad count, and still validates', () => {
  const w = world({ withInvalid: false });
  const gate = { round: 1, attempt: 1, where: 'gate', result: 'PASS', span_ms: 61800, load: 0.64, flaky: false, timed_out: false, ran_at: '2026-12-08T21:44:30.100Z' };
  const tests = { files_added: 2, files_changed: 3, lines_added: 148 };
  const job = { ...BASE, id: '060-metrics', issue: 60, updated: '2026-12-09T09:00:00.000Z', gate_runs: [gate, { ...gate, span_ms: -5 }, { ...gate, attempt: 2, host: 'SENTINEL-host' }], tests: { ...tests, repos: { main: tests } } };
  mkdirSync(join(w.api, 'factory/jobs', job.id), { recursive: true });
  indexJob({ root: w.api, config: { repo: 'https://github.com/Acme/Payments-API' } }, job, { path: w.path });
  const res = sync(['--dry-run', '--job', '60'], { path: w.path, cwd: w.api });
  assert.equal(res.status, 0, res.stderr);
  const [event] = JSON.parse(res.stdout);
  assert.deepEqual(event.job.gate_runs, [gate, { ...gate, attempt: 2 }]);
  assert.deepEqual(event.job.tests, tests);
  assert.ok(!res.stdout.includes('SENTINEL'));
  const plain = sync(['--dry-run', '--job', '47'], { path: w.path, cwd: w.api });
  const [simple] = JSON.parse(plain.stdout);
  assert.ok(!('gate_runs' in simple.job) && !('tests' in simple.job), 'a job without them is shown as before');
});

test('AC-7: wrong use exits 2 with empty stdout and prints the usage', () => {
  const w = world({ withInvalid: false });
  for (const args of [['--job', '47'], ['--dry-run', '--wat'], ['--dry-run', '--job'], ['--dry-run', '--job', '--job', '4'], ['--dry-run', '--job', '4', '--job', '5'],
    ['--dry-run', '--job', '047-simple'], ['--dry-run', '--job', '0'], ['--dry-run', '--job=4'], ['--dry-run', '--job', 'a/b/c#4']]) {
    const res = sync(args, { path: w.path, cwd: w.api });
    assert.equal(res.status, 2, `${args.join(' ')}: ${res.stderr}`);
    assert.equal(res.stdout, '', args.join(' '));
    assert.match(res.stderr, /sync \[login \[--json\] \[--url <address>\] \| forget <address> \[--json\] \| status \| --dry-run \[--job <ref>\]\]/, args.join(' '));
    assert.equal(res.ghCalled, false);
  }
});

test('AC-7: an index that is off, missing or of another schema version exits 1 and says why', () => {
  const dir = tmp('unavailable');
  const off = sync(['--dry-run'], { path: 'off', cwd: dir });
  assert.equal(off.status, 1);
  assert.match(off.stderr, /not available \(off\)/);
  const missing = sync(['--dry-run'], { path: join(dir, 'nope.sqlite'), cwd: dir });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /not available \(missing\)/);
  const old = join(dir, 'old.sqlite');
  const db = new (requireSqlite().DatabaseSync)(old);
  db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT); INSERT INTO meta VALUES ('schema_version', '1')");
  db.close();
  const schema = sync(['--dry-run'], { path: old, cwd: dir });
  assert.equal(schema.status, 1);
  assert.match(schema.stderr, /not available \(schema\)/);
  assert.equal(schema.stdout, '');
});

test('AC-7: --job without a match exits 1 and says so', () => {
  const w = world({ withInvalid: false });
  const res = sync(['--dry-run', '--job', 'acme/payments-api#999'], { path: w.path, cwd: w.api });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /no job of acme\/payments-api#999/);
  assert.equal(res.stdout, '');
});

test('AC-7: sync is an engine command, eminzo help lists it and the contract travels with the kit', () => {
  assert.ok(ENGINE_COMMANDS.includes('sync'));
  const help = spawnSync('node', [cli, 'help'], { encoding: 'utf8' });
  assert.match(help.stdout, /eminzo sync --dry-run \[--job <ref>\]/);
  const files = listKitFiles(repoRoot);
  assert.ok(files.includes('factory/lib/contracts/job-snapshot-v1.schema.json'));
  assert.ok(files.includes('factory/bin/sync'));
});
