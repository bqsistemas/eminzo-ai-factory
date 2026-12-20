// `job <id> check`: the engine's close check of a worker stage. The output must exist, start with the stage's token, be fresh
// (written after the job entered the stage and round) and, for intake and spec, the source must be untouched.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { INTAKE, git, ok, refused, setup, toGate } from './helpers/job-harness.js';
import { enteredAt, outputProblems } from '../factory/lib/stage-check.js';
import { snapshotOf, sourceProblems } from '../factory/lib/source-state.js';
import { tempDir } from './helpers/tmp.js';
import { commitInWorktree, setup as xsSetup, xsToBuild, xsToGate } from './helpers/lane-xs-harness.js';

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
    assert.match(dirty.stderr, /source changed during spec: app\.txt/);

    git(worktree, 'commit', '-q', '-am', 'sneaky');
    const committed = await t.job(id, 'check');
    assert.equal(committed.status, 1);
    assert.match(committed.stderr, /source changed during spec: .* \(a new commit\)/);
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

  test('no snapshot, a snapshot of another stage or round, or a git failure is refused: the source cannot be verified', async () => {
    const { t, id } = await jobAt('spec');
    t.write(id, 'spec.md', '# Spec: Cart\n');
    const job = t.json(id);
    for (const [name, change] of [
      ['no snapshot', (j) => { delete j.stage_source; }],
      ['another stage', (j) => { j.stage_source.stage = 'intake'; }],
      ['another round', (j) => { j.stage_source.round = 9; }],
      ['a checkout git cannot read', (j) => { j.stage_source.checkouts[0].path = join(t.root, 'not-a-repo'); }],
    ]) {
      const edited = structuredClone(job);
      change(edited);
      t.write(id, 'job.json', JSON.stringify(edited));
      const res = await t.job(id, 'check');
      assert.equal(res.status, 1, name);
      assert.match(res.stderr, /cannot verify the source/, name);
    }
  });

  test('an xs job promoted to spec passes with the xs round commits in its worktree, and refuses a change made during spec', async () => {
    const t = xsSetup();
    const id = await xsToBuild(t);
    commitInWorktree(t, id, { 'app.txt': 'xs round\n' });
    await xsToGate(t, id);
    t.write(id, 'round-1/checks.md', 'GATE: PASS\n');
    ok(t, await t.job(id, 'to', 'review'));
    t.write(id, 'round-1/review-code.md', 'VERDICT: CHANGES\n\n- [blocker] x.js:1 wrong\n');
    ok(t, await t.job(id, 'promote'));
    t.write(id, 'spec.md', '# Spec: Rename cost\n');
    const clean = await t.job(id, 'check');
    assert.equal(clean.status, 0, clean.stderr);
    const worktree = t.json(id).worktree;
    writeFileSync(join(worktree, 'app.txt'), 'changed during spec\n');
    assert.match((await t.job(id, 'check')).stderr, /source changed during spec: app\.txt/);
    git(worktree, 'checkout', '-q', 'app.txt');
    writeFileSync(join(worktree, 'untracked.js'), 'x\n');
    assert.match((await t.job(id, 'check')).stderr, /source changed during spec: untracked\.js/);
    rmSync(join(worktree, 'untracked.js'));
    commitInWorktree(t, id, { 'y.js': 'a commit during spec\n' });
    assert.match((await t.job(id, 'check')).stderr, /\(a new commit\)/);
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
    assert.match(res.stderr, /first line of spec\.md[\s\S]*source changed during spec: new\.txt/);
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

describe('transitions run the same check, whatever the runtime', () => {
  test('intake: a stale output or a missing file refuse every way out and change nothing', async () => {
    const { t, id } = await jobAt('intake');
    await refused(t, id, 'to', 'spec'); // no intake.md yet
    t.write(id, 'intake.md', INTAKE('ACCEPT'));
    past(t, id, 'intake.md', 3600_000);
    for (const to of ['spec', 'build', 'needs-info', 'rejected']) await refused(t, id, 'to', to);
    t.write(id, 'intake.md', INTAKE('ACCEPT'));
    assert.equal(t.json(id).stage, 'intake');
  });

  test('spec: a source change refuses spec>build and spec>spec-review before any side effect', async () => {
    const { t, id } = await jobAt('spec');
    t.write(id, 'spec.md', '# Spec: Cart\n\n## Acceptance criteria\n- AC-1: it works.\n');
    writeFileSync(join(t.json(id).worktree, 'app.txt'), 'edited during spec\n');
    await refused(t, id, 'to', 'build');
    await refused(t, id, 'to', 'spec-review');
  });

  test('a stage that follows the PR or a human is not held by the worker check', async () => {
    const { t, id } = await jobAt('build');
    assert.equal((await t.job(id, 'to', 'needs-human', '--note', 'stuck')).status, 0);
  });
});

describe('job <id> rebaseline', () => {
  test('a spec job without a snapshot is refused with the way out; rebaseline takes it again and records it', async () => {
    const { t, id } = await jobAt('spec');
    t.write(id, 'spec.md', '# Spec: Cart\n');
    const job = t.json(id);
    delete job.stage_source;
    t.write(id, 'job.json', JSON.stringify(job));
    const res = await t.job(id, 'check');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /cannot verify the source[^;]*; a person can run: .*job.* rebaseline/);
    ok(t, await t.job(id, 'rebaseline'));
    assert.equal((await t.job(id, 'check')).status, 0);
    const after = t.json(id);
    assert.equal(after.rebaselines.length, 1);
    assert.deepEqual(Object.keys(after.rebaselines[0]), ['stage', 'round', 'at']);
    assert.equal(after.rebaselines[0].stage, 'spec');
    // the snapshot is of the worktree as it is now: a later change is seen again
    writeFileSync(join(after.worktree, 'app.txt'), 'changed after the rebaseline\n');
    assert.match((await t.job(id, 'check')).stderr, /source changed during spec: app\.txt/);
  });

  test('a snapshot that stored a git error is fixed by rebaseline; build has no snapshot to take', async () => {
    const { t, id } = await jobAt('spec');
    t.write(id, 'spec.md', '# Spec: Cart\n');
    const job = t.json(id);
    job.stage_source.checkouts = [{ path: job.worktree, error: 'git status failed in x' }];
    t.write(id, 'job.json', JSON.stringify(job));
    assert.match((await t.job(id, 'check')).stderr, /git status failed in x.*rebaseline/);
    ok(t, await t.job(id, 'rebaseline'));
    assert.equal((await t.job(id, 'check')).status, 0);
    const build = await jobAt('build');
    await refused(build.t, build.id, 'rebaseline');
  });

  test('build keeps no source snapshot: the main checkout is not compared, the sandbox isolates it', async () => {
    const { t, id } = await jobAt('build');
    assert.equal(t.json(id).stage_source, undefined);
    t.write(id, 'build.md', 'STATUS: READY\n\n# Build\n');
    writeFileSync(join(t.root, 'app.txt'), 'a person works in main\n');
    assert.equal((await t.job(id, 'check')).status, 0);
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
  test('editing a file that was already dirty when the stage began is seen', () => {
    const dir = tempDir('source-state-');
    git(dir, 'init', '-q', '-b', 'main');
    writeFileSync(join(dir, 'a.txt'), 'v1\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'init');
    writeFileSync(join(dir, 'a.txt'), 'dirty\n');
    const snapshot = snapshotOf('spec', 1, new Date().toISOString(), [{ path: dir }]);
    assert.deepEqual(sourceProblems(snapshot, 'spec', 1), []);
    writeFileSync(join(dir, 'a.txt'), 'dirty, then more\n');
    assert.match(sourceProblems(snapshot, 'spec', 1)[0], /source changed during spec: a\.txt/);
  });
  test('sourceProblems needs a snapshot of this stage and round', () => {
    assert.match(sourceProblems(undefined, 'spec', 1)[0], /cannot verify the source/);
    assert.match(sourceProblems({ stage: 'spec', round: 1, checkouts: [] }, 'spec', 1)[0], /no checkout/);
    assert.match(sourceProblems({ stage: 'spec', round: 2, checkouts: [{ path: '/x', head: 'a', hash: 'b' }] }, 'spec', 1)[0], /no snapshot/);
  });
});
