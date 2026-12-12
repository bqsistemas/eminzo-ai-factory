// The local job index (factory/lib/index-db.js): a derived SQLite file, rebuildable from the job folders.
// Every test uses a temp EMINZO_INDEX_PATH (or an explicit path): none touches the home folder.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

import {
  SCHEMA_VERSION, TABLES, appendStageLog, changeCounter, closeIndex, indexJob, indexPath, indexStatus, jobState, openIndex,
  probeSqlite, rebuildJobs, repositorySlug, roundChecks,
} from '../factory/lib/index-db.js';
import { gateToApprove, INTAKE, ok, setup, toGate } from './helpers/job-harness.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const temp = () => mkdtempSync(join(tmpdir(), 'eminzo-index-'));
const ctx = { root: '/work/web', config: { repo: 'https://github.com/Acme/Web' } };
const slugId = 'acme/web';

/** Reads rows with a plain connection of the test's own, so the module under test is not what checks itself. */
function query(path, sql, ...args) {
  const db = new DatabaseSync(path);
  try { return db.prepare(sql).all(...args).map((r) => ({ ...r })); } finally { db.close(); }
}

const baseJob = (extra = {}) => ({
  id: '007-dark-mode', issue: 7, pr: null, stage: 'intake', round: 0, gate: null, reviews: {}, history: [], intake: null,
  cost_usd: null, started: '2026-01-01T10:00:00.000Z', finished: null, updated: '2026-01-01T10:00:00.000Z', ...extra,
});

describe('index path', () => {
  test('EMINZO_INDEX_PATH wins, "off" disables, the Node test runner disables by default, else ~/.eminzo', () => {
    assert.equal(indexPath({ EMINZO_INDEX_PATH: '/tmp/x.sqlite', NODE_TEST_CONTEXT: 'child-v8' }), '/tmp/x.sqlite');
    assert.equal(indexPath({ EMINZO_INDEX_PATH: 'off', HOME: '/h' }), null);
    assert.equal(indexPath({ NODE_TEST_CONTEXT: 'child-v8', HOME: '/h' }), null);
    assert.equal(indexPath({ HOME: '/h' }), join('/h', '.eminzo', 'index.sqlite'));
  });

  test('with the path off, nothing opens and nothing throws', () => {
    assert.equal(openIndex(null), null);
    assert.equal(indexJob(ctx, baseJob(), { path: null }), false);
    assert.equal(rebuildJobs(ctx, [], { path: null }), null);
    assert.equal(changeCounter(null), null);
  });
});

describe('schema', () => {
  test('the nine tables exist, with WAL and foreign keys on', () => {
    const path = join(temp(), 'nested', 'index.sqlite');
    const handle = openIndex(path);
    try {
      const names = handle.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name != 'sqlite_sequence' ORDER BY name").all().map((r) => r.name);
      assert.deepEqual(names, [...TABLES].sort());
      assert.equal(TABLES.length, 9);
      assert.equal(handle.db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
      assert.equal(handle.db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
      assert.equal(handle.db.prepare('PRAGMA busy_timeout').get().timeout, 5000);
    } finally { closeIndex(handle); }
    assert.deepEqual(indexStatus(path), { path, schemaVersion: SCHEMA_VERSION, changeCounter: 0, jobs: 0 });
  });

  test('a different schema version drops everything and recreates the tables', () => {
    const path = join(temp(), 'index.sqlite');
    assert.equal(indexJob(ctx, baseJob(), { path }), true);
    const raw = new DatabaseSync(path);
    raw.exec("UPDATE meta SET value = '0' WHERE key = 'schema_version'");
    raw.close();
    assert.deepEqual(indexStatus(path), { path, schemaVersion: SCHEMA_VERSION, changeCounter: 0, jobs: 0 });
  });

  test('a foreign table in the file survives a recreate; only this module tables are dropped', () => {
    const path = join(temp(), 'index.sqlite');
    const raw = new DatabaseSync(path);
    raw.exec("CREATE TABLE notes (id INTEGER); INSERT INTO notes VALUES (42); CREATE TABLE product (legacy TEXT)");
    raw.close();
    assert.deepEqual(indexStatus(path), { path, schemaVersion: SCHEMA_VERSION, changeCounter: 0, jobs: 0 });
    assert.deepEqual(query(path, 'SELECT id FROM notes'), [{ id: 42 }]);
    assert.deepEqual(query(path, "SELECT name FROM pragma_table_info('product') ORDER BY cid").map((r) => r.name), ['id', 'name', 'main_repository_id', 'created_at']);
  });

  test('a NEWER schema_version is left untouched and the index is unavailable, not dropped', () => {
    const path = join(temp(), 'index.sqlite');
    assert.equal(indexJob(ctx, baseJob(), { path }), true);
    const raw = new DatabaseSync(path);
    raw.exec(`UPDATE meta SET value = '${SCHEMA_VERSION + 1}' WHERE key = 'schema_version'`);
    raw.close();
    const write = process.stderr.write;
    process.stderr.write = () => true;
    try {
      assert.equal(indexJob(ctx, baseJob({ stage: 'spec' }), { path }), false);
      assert.equal(indexStatus(path), null);
      assert.equal(openIndex(path), null);
    } finally { process.stderr.write = write; }
    assert.deepEqual(query(path, 'SELECT value FROM meta WHERE key = \'schema_version\''), [{ value: String(SCHEMA_VERSION + 1) }]);
    assert.deepEqual(query(path, 'SELECT stage FROM job'), [{ stage: 'intake' }], 'rows untouched');
  });

  test('a read error while checking the version makes the index unavailable instead of dropping it', () => {
    const path = join(temp(), 'index.sqlite');
    indexJob(ctx, baseJob(), { path });
    const raw = new DatabaseSync(path);
    raw.exec('DROP TABLE meta; CREATE VIEW meta AS SELECT nope FROM missing_table');
    raw.close();
    const write = process.stderr.write;
    process.stderr.write = () => true;
    try { assert.equal(openIndex(path), null); } finally { process.stderr.write = write; }
    assert.equal(query(path, 'SELECT COUNT(*) AS n FROM job')[0].n, 1, 'nothing was dropped');
  });

  test('constraints: role, status and state only take their allowed values', () => {
    const path = join(temp(), 'index.sqlite');
    const handle = openIndex(path);
    try {
      assert.throws(() => handle.db.exec("INSERT INTO repository (id, slug, role) VALUES ('a', 'a', 'boss')"));
      handle.db.exec("INSERT INTO repository (id, slug, role) VALUES ('a', 'a', 'main')");
      assert.throws(() => handle.db.exec("INSERT INTO job (id, repository_id, job_key, state) VALUES ('a:1', 'a', '1', 'paused')"));
      assert.throws(() => handle.db.exec("INSERT INTO job (id, repository_id, job_key, state) VALUES ('a:1', 'nope', '1', 'active')"), 'foreign key');
    } finally { closeIndex(handle); }
  });
});

describe('schema v2: title and data', () => {
  test('the schema is version 2 and a job row keeps its title and the whole job as JSON', () => {
    assert.equal(SCHEMA_VERSION, 2);
    const path = join(temp(), 'index.sqlite');
    const job = baseJob({ title: 'Dark mode', stage: 'build' });
    indexJob(ctx, job, { path });
    const [row] = query(path, 'SELECT title, data FROM job');
    assert.equal(row.title, 'Dark mode');
    assert.deepEqual(JSON.parse(row.data), job);
  });

  test('an older file is recreated and the current repository is rebuilt from its job folders at once', () => {
    const path = join(temp(), 'index.sqlite');
    indexJob(ctx, baseJob(), { path });
    const raw = new DatabaseSync(path);
    raw.exec("UPDATE meta SET value = '1' WHERE key = 'schema_version'");
    raw.close();
    let asked = 0;
    const currentJobs = () => { asked += 1; return [{ job: baseJob(), sourceMtime: 1 }, { job: baseJob({ id: '008-new', issue: 8 }), sourceMtime: 2 }]; };
    assert.equal(indexJob(ctx, baseJob({ stage: 'spec' }), { path, currentJobs }), true);
    assert.equal(asked, 1);
    assert.deepEqual(query(path, 'SELECT job_key, stage FROM job ORDER BY job_key').map((r) => ({ ...r })), [
      { job_key: '007-dark-mode', stage: 'spec' }, { job_key: '008-new', stage: 'intake' },
    ]);
    asked = 0;
    indexJob(ctx, baseJob({ stage: 'build' }), { path, currentJobs });
    assert.equal(asked, 0, 'only a recreate rebuilds');
  });
});

describe('refill after a recreate that fails', () => {
  test('the current job is still written, a needs_refill marker stays and a later save retries it', () => {
    const path = join(temp(), 'index.sqlite');
    indexJob(ctx, baseJob(), { path });
    const raw = new DatabaseSync(path);
    raw.exec("UPDATE meta SET value = '1' WHERE key = 'schema_version'");
    raw.close();
    let fail = true;
    const currentJobs = () => { if (fail) throw new Error('corrupt job.json'); return [{ job: baseJob({ id: '008-new', issue: 8 }), sourceMtime: 2 }]; };
    assert.equal(indexJob(ctx, baseJob({ stage: 'spec' }), { path, currentJobs }), true);
    assert.deepEqual(query(path, 'SELECT job_key FROM job').map((r) => r.job_key), ['007-dark-mode']);
    assert.deepEqual(query(path, "SELECT key FROM meta WHERE key LIKE 'needs_refill%'").map((r) => r.key), [`needs_refill:${slugId}`]);
    fail = false;
    indexJob(ctx, baseJob({ stage: 'build' }), { path, currentJobs });
    assert.deepEqual(query(path, 'SELECT job_key FROM job ORDER BY job_key').map((r) => r.job_key), ['007-dark-mode', '008-new']);
    assert.deepEqual(query(path, "SELECT key FROM meta WHERE key LIKE 'needs_refill%'"), [], 'cleared once it worked');
  });

  test('the retry is bounded per process', () => {
    const path = join(temp(), 'index.sqlite');
    indexJob(ctx, baseJob(), { path });
    const raw = new DatabaseSync(path);
    raw.exec("UPDATE meta SET value = '1' WHERE key = 'schema_version'");
    raw.close();
    let calls = 0;
    const currentJobs = () => { calls += 1; throw new Error('still broken'); };
    for (let i = 0; i < 8; i += 1) indexJob(ctx, baseJob({ round: i }), { path, currentJobs });
    assert.ok(calls >= 1 && calls <= 3, `${calls} attempts`);
  });
});

describe('writing', () => {
  test('a job row, its repository and its product; every write bumps the change counter', () => {
    const path = join(temp(), 'index.sqlite');
    assert.equal(indexJob(ctx, baseJob(), { path, sourceMtime: 1234.5 }), true);
    assert.equal(changeCounter(path), 1);
    assert.equal(indexJob(ctx, baseJob({ stage: 'spec', updated: '2026-01-01T11:00:00.000Z', cost_usd: 1.25, pr: 31, intake: { risk: 'low' } }), { path }), true);
    assert.equal(changeCounter(path), 2);

    assert.deepEqual(query(path, 'SELECT id, name, main_repository_id FROM product'), [{ id: slugId, name: 'web', main_repository_id: slugId }]);
    const [repo] = query(path, 'SELECT * FROM repository');
    assert.equal(repo.id, slugId);
    assert.equal(repo.slug, slugId);
    assert.equal(repo.role, 'main');
    assert.equal(repo.has_factory, 1);
    assert.equal(repo.local_path, '/work/web');
    const [job] = query(path, 'SELECT * FROM job');
    assert.deepEqual({ ...job }, {
      id: `${slugId}:007-dark-mode`, repository_id: slugId, cross_repo_task_id: null, executed_by_repository_id: slugId, job_key: '007-dark-mode',
      issue_number: 7, pr_number: 31, stage: 'spec', state: 'active', risk: 'low', round: 0, cost_usd: 1.25, started_at: '2026-01-01T10:00:00.000Z',
      updated_at: '2026-01-01T11:00:00.000Z', finished_at: null, source_mtime: null, title: null,
      data: JSON.stringify(baseJob({ stage: 'spec', updated: '2026-01-01T11:00:00.000Z', cost_usd: 1.25, pr: 31, intake: { risk: 'low' } })),
    });
    for (const table of ['cross_repo_task', 'job_wait', 'agent_run']) assert.deepEqual(query(path, `SELECT * FROM ${table}`), [], `${table} stays empty in phase 0`);
  });

  test('the repository id is the lowercased owner/name of config.repo, else the folder name plus a hash of its path', () => {
    assert.equal(repositorySlug({ repo: 'https://github.com/Acme/Web.git' }, '/x/y'), 'acme/web');
    const a = repositorySlug({}, '/x/My-Repo');
    assert.match(a, /^my-repo-[0-9a-f]{8}$/);
    assert.equal(a, repositorySlug({}, '/x/My-Repo'), 'stable');
    assert.notEqual(a, repositorySlug({}, '/y/My-Repo'), 'two checkouts with the same folder name differ');
  });

  test('state: done for merged and rejected, waiting for the parked stages or a held base, else active', () => {
    for (const stage of ['merged', 'rejected']) assert.equal(jobState({ stage }), 'done', stage);
    for (const stage of ['needs-info', 'spec-review', 'awaiting-merge', 'needs-human']) assert.equal(jobState({ stage }), 'waiting', stage);
    assert.equal(jobState({ stage: 'gate', base_wait: { since: 'x' } }), 'waiting');
    for (const stage of ['intake', 'spec', 'build', 'gate', 'review', 'approve', 'merging']) assert.equal(jobState({ stage }), 'active', stage);
  });

  test('stage_event rows come from stage_log, each closed by the next entry', () => {
    const path = join(temp(), 'index.sqlite');
    const job = baseJob({ stage: 'build', round: 1, stage_log: [
      { stage: 'intake', round: 0, at: 'T1' }, { stage: 'spec', round: 0, at: 'T2' }, { stage: 'build', round: 1, at: 'T3' },
    ] });
    indexJob(ctx, job, { path });
    indexJob(ctx, job, { path }); // idempotent: rows are replaced, not doubled
    const events = query(path, 'SELECT stage, round, entered_at, left_at FROM stage_event ORDER BY id').map((r) => ({ ...r }));
    assert.deepEqual(events, [
      { stage: 'intake', round: 0, entered_at: 'T1', left_at: 'T2' },
      { stage: 'spec', round: 0, entered_at: 'T2', left_at: 'T3' },
      { stage: 'build', round: 1, entered_at: 'T3', left_at: null },
    ]);
  });

  test('a job without a stage_log is seeded from started and its current stage', () => {
    const path = join(temp(), 'index.sqlite');
    indexJob(ctx, baseJob({ stage: 'review', round: 2 }), { path });
    assert.deepEqual(query(path, 'SELECT stage, round, entered_at, left_at FROM stage_event').map((r) => ({ ...r })),
      [{ stage: 'review', round: 2, entered_at: '2026-01-01T10:00:00.000Z', left_at: null }]);
  });

  test('round_check rows: the gate and every lens of each round, from history and the current round', () => {
    const job = baseJob({
      stage: 'review', round: 2, gate: 'PASS', reviews: { code: 'pending', security: 'PASS' },
      history: [{ gate: 'PASS', reviews: { code: 'CHANGES', security: 'PASS' }, carried: { ui: { round: 1, verdict: 'PASS' } } }],
    });
    assert.deepEqual(roundChecks(job), [
      { round: 1, kind: 'gate', result: 'PASS' }, { round: 1, kind: 'review:code', result: 'CHANGES' }, { round: 1, kind: 'review:security', result: 'PASS' },
      { round: 2, kind: 'gate', result: 'PASS' }, { round: 2, kind: 'review:code', result: 'pending' }, { round: 2, kind: 'review:security', result: 'PASS' },
    ]);
    const path = join(temp(), 'index.sqlite');
    indexJob(ctx, job, { path });
    assert.equal(query(path, 'SELECT COUNT(*) AS n FROM round_check')[0].n, 6);
    assert.equal(query(path, "SELECT result FROM round_check WHERE round = 1 AND kind = 'review:code'")[0].result, 'CHANGES');
  });

  test('deleting a job cascades to its child rows', () => {
    const path = join(temp(), 'index.sqlite');
    indexJob(ctx, baseJob({ stage: 'review', round: 1, gate: 'PASS', reviews: { code: 'PASS' } }), { path });
    const handle = openIndex(path);
    try { handle.db.exec('DELETE FROM job'); } finally { closeIndex(handle); }
    assert.equal(query(path, 'SELECT COUNT(*) AS n FROM stage_event')[0].n + query(path, 'SELECT COUNT(*) AS n FROM round_check')[0].n, 0);
  });

  test('rebuildJobs replaces this repository rows with exactly the given jobs', () => {
    const path = join(temp(), 'index.sqlite');
    indexJob(ctx, baseJob({ id: '001-gone', issue: 1 }), { path });
    indexJob(ctx, baseJob(), { path });
    const before = changeCounter(path);
    assert.equal(rebuildJobs(ctx, [{ job: baseJob(), sourceMtime: 5 }, { job: baseJob({ id: '008-new', issue: 8 }), sourceMtime: 6 }], { path }), 2);
    assert.deepEqual(query(path, 'SELECT job_key FROM job ORDER BY job_key').map((r) => r.job_key), ['007-dark-mode', '008-new']);
    assert.equal(changeCounter(path), before + 1);
  });

  test('a rebuild keeps what later phases hang on a job that still exists (waits, task link) and drops only vanished jobs', () => {
    const path = join(temp(), 'index.sqlite');
    indexJob(ctx, baseJob(), { path });
    indexJob(ctx, baseJob({ id: '001-gone', issue: 1 }), { path });
    const raw = new DatabaseSync(path);
    raw.exec('PRAGMA foreign_keys = ON');
    raw.exec(`INSERT INTO cross_repo_task (id, product_id, title) VALUES (1, '${slugId}', 't');
      UPDATE job SET cross_repo_task_id = 1 WHERE job_key = '007-dark-mode';
      INSERT INTO job_wait (job_id, waits_for_issue) VALUES ('${slugId}:007-dark-mode', 9), ('${slugId}:001-gone', 9);
      INSERT INTO agent_run (job_id, role) VALUES ('${slugId}:007-dark-mode', 'builder')`);
    raw.close();
    assert.equal(rebuildJobs(ctx, [{ job: baseJob(), sourceMtime: 1 }], { path }), 1);
    assert.deepEqual(query(path, 'SELECT job_id FROM job_wait'), [{ job_id: `${slugId}:007-dark-mode` }]);
    assert.equal(query(path, 'SELECT COUNT(*) AS n FROM agent_run')[0].n, 1);
    assert.deepEqual(query(path, 'SELECT job_key, cross_repo_task_id FROM job'), [{ job_key: '007-dark-mode', cross_repo_task_id: 1 }]);
  });
});

describe('stage log', () => {
  const at = '2026-02-01T00:00:00.000Z';
  test('a new job logs its first stage at started', () => {
    const job = baseJob();
    appendStageLog(job, null, at);
    assert.deepEqual(job.stage_log, [{ stage: 'intake', round: 0, at: job.started }]);
  });
  test('a change appends once; saving again in the same stage appends nothing', () => {
    const job = baseJob();
    appendStageLog(job, null, at);
    job.stage = 'spec';
    appendStageLog(job, 'intake', at);
    appendStageLog(job, 'spec', at);
    assert.deepEqual(job.stage_log.map((e) => e.stage), ['intake', 'spec']);
    assert.equal(job.stage_log[1].at, at);
  });
  test('a legacy job (no log) that changes stage is seeded with its previous stage from started', () => {
    const job = baseJob({ stage: 'gate', round: 1 });
    appendStageLog(job, 'build', at);
    assert.deepEqual(job.stage_log, [{ stage: 'build', round: null, at: job.started }, { stage: 'gate', round: 1, at }]);
  });
});

describe('stage log robustness', () => {
  test('a hand-edited stage_log with null or non-object entries never throws', () => {
    for (const bad of [[null], [1, 'x'], [{ stage: 'intake' }, null], 'nope', { a: 1 }, [{ round: 1 }]]) {
      const job = baseJob({ stage: 'spec', stage_log: bad });
      assert.doesNotThrow(() => appendStageLog(job, 'intake', '2026-02-01T00:00:00.000Z'));
      assert.ok(job.stage_log.every((e) => e && typeof e.stage === 'string'));
      assert.equal(job.stage_log.at(-1).stage, 'spec');
    }
  });
});

describe('failures never throw', () => {
  test('an unusable path warns once on stderr and returns a failure value', () => {
    const dir = temp();
    const file = join(dir, 'a-file');
    writeFileSync(file, 'x');
    const lines = [];
    const write = process.stderr.write;
    process.stderr.write = (chunk) => { lines.push(String(chunk)); return true; };
    try {
      assert.equal(indexJob(ctx, baseJob(), { path: join(file, 'index.sqlite') }), false); // its parent is a file
      assert.equal(rebuildJobs(ctx, [], { path: join(file, 'index.sqlite') }), null);
      assert.equal(changeCounter(join(file, 'index.sqlite')), null);
    } finally { process.stderr.write = write; }
    assert.equal(lines.length, 3);
    for (const l of lines) assert.match(l, /^index: .+\n$/);
  });

  test('a job that makes the write fail is reported, not thrown', () => {
    const path = join(temp(), 'index.sqlite');
    const lines = [];
    const write = process.stderr.write;
    process.stderr.write = (chunk) => { lines.push(String(chunk)); return true; };
    try { assert.equal(indexJob(ctx, { id: { toString() { throw new Error('boom'); } } }, { path }), false); } finally { process.stderr.write = write; }
    assert.equal(lines.length, 1);
  });
});

test('probeSqlite says node:sqlite loads on this Node', () => {
  assert.deepEqual(probeSqlite(), { ok: true });
});

test('loading node:sqlite prints no ExperimentalWarning', async () => {
  const { spawnSync } = await import('node:child_process');
  const res = spawnSync(process.execPath, ['--input-type=module', '-e',
    "import { probeSqlite } from './factory/lib/index-db.js'; console.log(JSON.stringify(probeSqlite()));"],
  { cwd: new URL('..', import.meta.url), encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: '' } });
  assert.equal(res.stdout.trim(), '{"ok":true}');
  assert.equal(res.stderr, '');
});

describe('through factory/bin/job', { concurrency: true }, () => {
  const withIndex = (t) => {
    const path = join(t.dir, 'index.sqlite');
    t.env.EMINZO_INDEX_PATH = path;
    return path;
  };
  const jobRows = (path) => query(path, 'SELECT job_key, stage, state, round FROM job').map((r) => ({ ...r }));

  test('saving a job writes its row; each stage change adds a stage_event and closes the previous one', async () => {
    const t = setup();
    const path = withIndex(t);
    t.issue(7);
    const id = ok(t, await t.job('new', '7'));
    assert.deepEqual(jobRows(path), [{ job_key: id, stage: 'intake', state: 'active', round: 0 }]);
    assert.equal(changeCounter(path), 1);

    await toGate(t, id);
    const saved = t.json(id);
    assert.deepEqual(saved.stage_log.map((e) => e.stage), ['intake', 'spec', 'build', 'gate']);
    const events = query(path, 'SELECT stage, entered_at, left_at FROM stage_event ORDER BY id').map((r) => ({ ...r }));
    assert.deepEqual(events.map((e) => e.stage), ['intake', 'spec', 'build', 'gate']);
    events.slice(0, -1).forEach((e, i) => assert.equal(e.left_at, events[i + 1].entered_at));
    assert.equal(events.at(-1).left_at, null);
    assert.deepEqual(jobRows(path), [{ job_key: id, stage: 'gate', state: 'active', round: 1 }]);
    assert.ok(changeCounter(path) >= 4);
  });

  test('round checks and the waiting state follow the job; a rebuild after deleting the file gives the same rows', async () => {
    const t = setup();
    const path = withIndex(t);
    t.issue(7);
    const id = ok(t, await t.job('new', '7'));
    await toGate(t, id);
    await gateToApprove(t, id);
    const checks = () => query(path, 'SELECT round, kind, result FROM round_check ORDER BY kind').map((r) => ({ ...r }));
    assert.ok(checks().some((c) => c.kind === 'gate' && c.result === 'PASS'));
    assert.ok(checks().some((c) => c.kind.startsWith('review:') && c.result === 'PASS'));

    const snapshot = () => ({
      job: query(path, 'SELECT id, issue_number, stage, state, risk, round, started_at, finished_at FROM job').map((r) => ({ ...r })),
      events: query(path, 'SELECT stage, round, entered_at, left_at FROM stage_event ORDER BY id').map((r) => ({ ...r })),
      checks: checks(),
    });
    const before = snapshot();
    for (const suffix of ['', '-wal', '-shm']) await import('node:fs').then(({ rmSync }) => rmSync(path + suffix, { force: true }));
    const res = await t.job('index', 'rebuild');
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout.trim(), 'indexed 1 job');
    assert.deepEqual(snapshot(), before);
    assert.match((await t.job('index', 'status')).stdout, /^path .*index\.sqlite\nschema 2\nchange_counter 1\njobs 1\n$/);
  });

  test('a job saved before stage_log existed gets it on its next save and the index follows', async () => {
    const t = setup();
    const path = withIndex(t);
    t.issue(7);
    const id = ok(t, await t.job('new', '7'));
    const legacy = t.json(id);
    delete legacy.stage_log;
    t.write(id, 'job.json', `${JSON.stringify(legacy)}\n`);
    t.write(id, 'intake.md', INTAKE('ACCEPT'));
    ok(t, await t.job(id, 'to', 'spec'));
    const saved = t.json(id);
    assert.deepEqual(saved.stage_log.map((e) => [e.stage, e.at === saved.started]), [['intake', true], ['spec', false]]);
    assert.deepEqual(query(path, 'SELECT stage FROM stage_event ORDER BY id').map((r) => r.stage), ['intake', 'spec']);
  });

  test('an unwritable index path never stops or changes the job', async () => {
    const t = setup();
    writeFileSync(join(t.dir, 'blocker'), 'x');
    t.env.EMINZO_INDEX_PATH = join(t.dir, 'blocker', 'index.sqlite');
    t.issue(7);
    const res = await t.job('new', '7');
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /^index: /m);
    assert.equal(t.json(res.stdout.trim()).stage, 'intake');
    const rebuild = await t.job('index', 'rebuild');
    assert.equal(rebuild.status, 1);
  });

  test('EMINZO_INDEX_PATH=off writes nothing', async () => {
    const t = setup();
    t.env.EMINZO_INDEX_PATH = 'off';
    t.issue(7);
    const res = await t.job('new', '7');
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stderr, '');
    assert.equal(changeCounter(null), null);
    assert.match((await t.job('index', 'status')).stdout, /^index: off/);
  });

  test('without EMINZO_INDEX_PATH the test runner keeps the index off', async () => {
    const t = setup();
    mkdirSync(join(t.dir, 'home'));
    t.env.HOME = join(t.dir, 'home');
    t.issue(7);
    assert.equal((await t.job('new', '7')).status, 0);
    assert.deepEqual((await import('node:fs')).readdirSync(join(t.dir, 'home')), []);
  });
});

describe('eminzo doctor: node:sqlite', () => {
  const run = async (probe) => {
    const { checks } = await import('../cli/src/doctor.js');
    const home = temp();
    return checks({ version: '0.0.0', home, env: { ...process.env, HOME: home }, cwd: home, probe }).results.find((r) => r.id === 'sqlite');
  };
  test('ok when node:sqlite loads', async () => {
    const check = await run();
    assert.equal(check.level, 'ok');
  });
  test('a failure is a FAIL that says what to do', async () => {
    const check = await run(() => ({ ok: false, error: 'No such built-in module: node:sqlite' }));
    assert.equal(check.level, 'fail');
    assert.match(check.detail, /No such built-in module/);
    assert.match(check.detail, /Node\.js 22\.13 or newer/);
  });
});

test('an index row an older engine wrote with related keeps working: related is never read, kept or sent again', async () => {
  const { recordRemoteStates, recordShared, repoStatesFor } = await import('../factory/lib/index-db.js');
  const path = join(temp(), 'index.sqlite');
  const ws = '11111111-1111-4111-8111-111111111111';
  assert.equal(recordShared(ws, 'acme/web', { state: 'registered', at: '2026-12-01T00:00:00.000Z' }, path), true);
  const old = new DatabaseSync(path);
  try { old.prepare('UPDATE sync_repository SET related = ? WHERE repo = ?').run('["acme/site"]', 'acme/web'); } finally { old.close(); }

  assert.deepEqual(repoStatesFor(ws, path).get('acme/web'), { switch: null, state: 'registered', shared_at: '2026-12-01T00:00:00.000Z', read_at: null });
  assert.equal(recordShared(ws, 'acme/web', { state: 'pending', at: '2026-12-02T00:00:00.000Z' }, path), true);
  assert.equal(recordRemoteStates(ws, { repositories: [{ host: 'github.com', owner: 'acme', name: 'web' }] }, '2026-12-03T00:00:00.000Z', path), true);
  assert.equal(repoStatesFor(ws, path).get('acme/web').state, 'registered');
});
