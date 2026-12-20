// `job <id> check`: the engine's close check of a worker stage. The output must exist, start with the stage's token, be fresh
// (written after the job entered the stage and round) and, for intake and spec, the source must be untouched.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { INTAKE, git, ok, setup, toGate } from './helpers/job-harness.js';
import { enteredAt, outputProblems, sourceProblems } from '../factory/lib/stage-check.js';

async function jobAt(stage = 'intake') {
  const t = setup();
  t.issue(7, { title: 'Cart' });
  const id = ok(t, await t.job('new', '7'));
  if (stage !== 'intake') {
    t.write(id, 'intake.md', INTAKE('ACCEPT'));
    ok(t, await t.job(id, 'to', 'spec'));
  }
  if (stage === 'build') {
    t.write(id, 'spec.md', '# Spec: Cart\n\n## Acceptance criteria\n- AC-1: it works.\n');
    ok(t, await t.job(id, 'to', 'build'));
  }
  return { t, id };
}
const past = (t, id, name, ms) => {
  const when = new Date(Date.now() - ms);
  utimesSync(join(t.root, 'factory/jobs', id, name), when, when);
};

describe('job <id> check', () => {
  test('intake: passes with a fresh output whose first line is the token', async () => {
    const { t, id } = await jobAt('intake');
    t.write(id, 'intake.md', INTAKE('ACCEPT'));
    const res = await t.job(id, 'check');
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout.trim(), 'ok intake: ACCEPT');
  });

  test('intake: a missing output is refused and names the file', async () => {
    const { t, id } = await jobAt('intake');
    const res = await t.job(id, 'check');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /^refused: .*intake\.md is missing/m);
  });

  test('intake: a wrong first line is refused', async () => {
    const { t, id } = await jobAt('intake');
    t.write(id, 'intake.md', 'MAYBE\n');
    const res = await t.job(id, 'check');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /first line of intake\.md is "MAYBE"/);
  });

  test('a stale output left from before the stage is refused', async () => {
    const { t, id } = await jobAt('intake');
    t.write(id, 'intake.md', INTAKE('ACCEPT'));
    past(t, id, 'intake.md', 3600_000);
    const res = await t.job(id, 'check');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /intake\.md is older than the intake stage/);
  });

  test('spec: passes, then a source change in the worktree is refused (uncommitted and committed)', async () => {
    const { t, id } = await jobAt('spec');
    t.write(id, 'spec.md', '# Spec: Cart\n');
    const first = await t.job(id, 'check');
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.stdout.trim(), 'ok spec: # Spec: Cart');

    const worktree = t.json(id).worktree;
    writeFileSync(join(worktree, 'app.txt'), 'edited\n');
    const dirty = await t.job(id, 'check');
    assert.equal(dirty.status, 1);
    assert.match(dirty.stderr, /source changed before build.*uncommitted/);

    git(worktree, 'commit', '-q', '-am', 'sneaky');
    const committed = await t.job(id, 'check');
    assert.equal(committed.status, 1);
    assert.match(committed.stderr, /source changed before build.*1 commit beyond its base/);
  });

  test('spec without a usable worktree cannot be verified and is refused; intake before acceptance has none and passes', async () => {
    const { t, id } = await jobAt('spec');
    t.write(id, 'spec.md', '# Spec: Cart\n');
    rmSync(t.json(id).worktree, { recursive: true, force: true });
    git(t.root, 'worktree', 'prune');
    const res = await t.job(id, 'check');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /cannot verify the source: no worktree/);
  });

  test('a git failure while checking the source is refused, never skipped', async () => {
    const { t, id } = await jobAt('spec');
    t.write(id, 'spec.md', '# Spec: Cart\n');
    const config = JSON.parse(readFileSync(join(t.root, 'factory/config.json'), 'utf8'));
    writeFileSync(join(t.root, 'factory/config.json'), JSON.stringify({ ...config, base: 'origin/gone' }));
    const res = await t.job(id, 'check');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /could not tell whether the source changed/);
  });

  test('a job whose stage entry time is unknown is refused: freshness cannot be verified', async () => {
    const { t, id } = await jobAt('intake');
    t.write(id, 'intake.md', INTAKE('ACCEPT'));
    t.write(id, 'job.json', JSON.stringify({ ...t.json(id), stage_log: [{ stage: 'intake', round: 0, at: 'yesterday-ish' }] }));
    const res = await t.job(id, 'check');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /cannot verify freshness/);
  });

  test('round 2: the stage log has a new build entry and a build.md left from round 1 is stale', async () => {
    const { t, id } = await jobAt('intake');
    await toGate(t, id);
    t.write(id, 'round-1/checks.md', 'GATE: PASS\n');
    ok(t, await t.job(id, 'to', 'review'));
    t.write(id, 'round-1/review-code.md', 'VERDICT: CHANGES\n- [blocker] app.txt:1 wrong\n');
    for (const lens of Object.keys(t.json(id).reviews)) if (lens !== 'code') t.write(id, `round-1/review-${lens}.md`, 'VERDICT: PASS\n');
    ok(t, await t.job(id, 'to', 'build'));
    const job = t.json(id);
    assert.equal(job.round, 2);
    const entry = job.stage_log.at(-1);
    assert.deepEqual({ stage: entry.stage, round: entry.round }, { stage: 'build', round: 2 });
    t.write(id, 'build.md', 'STATUS: READY\n\n# Build\n');
    past(t, id, 'build.md', 3600_000); // what round 1 left behind
    const stale = await t.job(id, 'check');
    assert.equal(stale.status, 1);
    assert.match(stale.stderr, /build\.md is older than the build stage/);
    t.write(id, 'build.md', 'STATUS: READY\n\n# Build\n');
    assert.equal((await t.job(id, 'check')).status, 0);
  });

  test('every problem is listed at once', async () => {
    const { t, id } = await jobAt('spec');
    t.write(id, 'spec.md', 'not a spec\n');
    writeFileSync(join(t.json(id).worktree, 'new.txt'), 'x\n');
    const res = await t.job(id, 'check');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /first line of spec\.md[\s\S]*source changed before build/);
  });

  test('build: a fresh build.md passes and the worktree is free to change', async () => {
    const { t, id } = await jobAt('build');
    t.write(id, 'build.md', 'STATUS: READY\n\n# Build\n');
    writeFileSync(join(t.json(id).worktree, 'app.txt'), 'built\n');
    const res = await t.job(id, 'check');
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout.trim(), 'ok build: STATUS: READY');
  });

  test('a stage the worker does not own is refused', async () => {
    const { t, id } = await jobAt('intake');
    t.write(id, 'job.json', JSON.stringify({ ...t.json(id), stage: 'gate' }));
    const res = await t.job(id, 'check');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /^refused: .*gate/m);
  });

  test('check writes nothing', async () => {
    const { t, id } = await jobAt('intake');
    t.write(id, 'intake.md', INTAKE('ACCEPT'));
    const before = t.raw(id);
    await t.job(id, 'check');
    assert.equal(t.raw(id), before);
  });
});

describe('stage-check helpers', () => {
  const entered = Date.parse('2026-12-19T10:00:00Z');
  test('enteredAt takes the last entry of the current stage and round', () => {
    const job = { stage: 'build', round: 2, stage_log: [
      { stage: 'build', round: 1, at: '2026-12-19T08:00:00Z' }, { stage: 'gate', round: 1, at: '2026-12-19T09:00:00Z' },
      { stage: 'build', round: 2, at: '2026-12-19T10:00:00Z' }] };
    assert.equal(enteredAt(job), entered);
    assert.equal(enteredAt({ stage: 'intake', round: 0, started: 'bad' }), null);
  });
  test('outputProblems: skew of two seconds is allowed, more is stale', () => {
    const base = { line: 'ACCEPT', entered };
    assert.deepEqual(outputProblems('intake', { ...base, mtimeMs: entered - 1500 }), []);
    assert.match(outputProblems('intake', { ...base, mtimeMs: entered - 5000 })[0], /older than the intake stage/);
    assert.match(outputProblems('intake', { line: 'ACCEPT', mtimeMs: 0, entered: null })[0], /cannot verify freshness/);
    assert.match(outputProblems('intake', { line: 'ACCEPT', mtimeMs: NaN, entered })[0], /cannot verify freshness/);
    assert.deepEqual(outputProblems('intake', { line: null }), ['intake.md is missing']);
  });
  test('sourceProblems only applies to the read-only stages', () => {
    assert.deepEqual(sourceProblems('build', { dirty: true, ahead: 3 }), []);
    assert.equal(sourceProblems('spec', { dirty: true, ahead: 2 }).length, 2);
    assert.deepEqual(sourceProblems('intake', { dirty: false, ahead: 0 }), []);
    assert.match(sourceProblems('spec', { dirty: false, ahead: NaN })[0], /cannot verify/);
  });
});
