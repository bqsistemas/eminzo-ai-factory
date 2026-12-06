// PR 4.2: `job lessons` is a manual run of the share; `--backfill` writes records for finished local jobs that have none;
// `job metrics` and `job lessons` read the records committed in the repo, deduplicated with the local jobs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { computeMetrics } from '../factory/lib/metrics.js';
import { parseRecord, recordPath } from '../factory/lib/learnings.js';
import { addJob, git, makeWorld, recordText } from './helpers/learnings-fixture.js';

const bin = join(fileURLToPath(new URL('..', import.meta.url)), 'factory/bin/job');
const job = (m, ...args) => spawnSync('sh', [bin, ...args], { encoding: 'utf8', cwd: m.root, env: m.env });
const heads = (w) => git(w.origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').sort();

/** A finished local job with a decision and gate report but no learning.md (an old folder). */
function oldJob(root, id, { stage = 'merged', finished = '2026-11-20T09:00:00Z', decision = 'APPROVE\n\n## Lessons\n- Use the logger.\n' } = {}) {
  const dir = join(root, 'factory/jobs', id);
  mkdirSync(join(dir, 'round-1'), { recursive: true });
  writeFileSync(join(dir, 'job.json'), JSON.stringify({ id, stage, round: 1, issue: 5, ...(finished ? { finished } : {}) }));
  writeFileSync(join(dir, 'decision.md'), decision);
  writeFileSync(join(dir, 'round-1/checks.md'), 'GATE: PASS\n');
}

test('--backfill writes a record for each finished local job without one, then shares them', () => {
  const w = makeWorld();
  const m = w.clone('a');
  oldJob(m.root, '001-old');
  oldJob(m.root, '002-undated', { finished: null });
  oldJob(m.root, '003-running', { stage: 'build' });
  addJob(m.root, { id: '004-has', lessons: ['Keep me.'] });
  mkdirSync(join(m.root, 'factory/jobs/005-empty'), { recursive: true }); // no job.json at all
  mkdirSync(join(m.root, 'factory/jobs/006-broken'), { recursive: true });
  writeFileSync(join(m.root, 'factory/jobs/006-broken/job.json'), '{ nope');
  const before = readFileSync(join(m.root, 'factory/jobs/004-has/learning.md'), 'utf8');
  const res = job(m, 'lessons', '--backfill');
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /backfill: 2 records written/);
  assert.ok(existsSync(join(m.root, 'factory/jobs/001-old/learning.md')));
  assert.ok(!existsSync(join(m.root, 'factory/jobs/003-running/learning.md')));
  assert.equal(readFileSync(join(m.root, 'factory/jobs/004-has/learning.md'), 'utf8'), before, 'an existing record is never rewritten');
  assert.deepEqual(w.tree('factory/learnings'), [
    'factory/learnings/2026-11-20-001-old.md', 'factory/learnings/2026-12-06-004-has.md', 'factory/learnings/undated-002-undated.md',
  ]);
  assert.match(w.show('factory/learnings', 'factory/learnings/2026-11-20-001-old.md'), /## Lessons\n- Use the logger\./);
});

test('job lessons without flags shares the records and keeps no random branch', () => {
  const w = makeWorld();
  const m = w.clone('a');
  addJob(m.root, { id: '001-a', lessons: ['Use the logger.'] });
  addJob(m.root, { id: '002-b', lessons: ['Use the logger.'] });
  const res = job(m, 'lessons', '--last', '5');
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(heads(w), ['factory/learnings', 'main']);
  assert.match(w.show('factory/learnings', 'factory/project.md'), /- Use the logger\./);
  assert.equal(job(m, 'lessons', '--bogus').status, 2);
});

test('--dry-run prints the plan, writes no record and pushes nothing', () => {
  const w = makeWorld();
  const m = w.clone('a');
  oldJob(m.root, '001-old');
  const res = job(m, 'lessons', '--backfill', '--dry-run');
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /would write 1 record/);
  assert.ok(!existsSync(join(m.root, 'factory/jobs/001-old/learning.md')));
  assert.deepEqual(heads(w), ['main']);
});

test('job metrics counts a job once when it is both local and in the repo, and adds the team records', () => {
  const team = recordText({ id: '010-team', rounds: 2, gate: ['round 1: FAIL (lint: exit 1)'], lessons: ['Use the logger.'] });
  const dup = recordText({ id: '011-mine', lessons: ['Use the logger.'] });
  const w = makeWorld({ records: { [recordPath('010-team', '2026-12-06')]: team, [recordPath('011-mine', '2026-12-06')]: dup } });
  const m = w.clone('a');
  oldJob(m.root, '011-mine', { decision: 'APPROVE\n\n## Lessons\n- Use the logger.\n' });
  const res = job(m, 'metrics', '--json');
  assert.equal(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout);
  assert.equal(out.jobs, 2);
  assert.deepEqual(out.gate_pass_round1, { passed: 1, total: 2, rate: 0.5 });
  assert.equal(out.rounds_per_job.median, 1.5);
  assert.deepEqual(out.repeated_lessons, [{ text: 'Use the logger.', count: 2 }]);
});

test('computeMetrics stays pure: the records come in as an argument and a local job wins over its record', () => {
  const w = makeWorld();
  const m = w.clone('a');
  oldJob(m.root, '001-a');
  const records = [parseRecord(recordText({ id: '001-a', rounds: 3 })), parseRecord(recordText({ id: '002-b', rounds: 1, lessons: ['Use the logger.'] }))];
  const out = computeMetrics(m.root, 20, { records });
  assert.equal(out.jobs, 2);
  assert.equal(out.rounds_per_job.median, 1);
  assert.deepEqual(computeMetrics(m.root, 20).jobs, 1);
});

test('job lessons promotes a lesson that one team record and one local decision share', () => {
  const team = recordText({ id: '010-team', lessons: ['Use the logger.'] });
  const w = makeWorld({ records: { [recordPath('010-team', '2026-12-06')]: team } });
  const m = w.clone('a');
  addJob(m.root, { id: '011-mine', lessons: ['use the LOGGER'] });
  const res = job(m, 'lessons');
  assert.equal(res.status, 0, res.stderr);
  assert.match(w.show('factory/learnings', 'factory/project.md'), /- Use the logger\./);
});
