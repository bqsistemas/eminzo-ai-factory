// Worker-first PR 4: every worker start is an execution attempt, and a stage output only closes the stage when it carries the
// current attempt (`<!-- attempt: N -->` as the last line). Recovery (a lost session, a human park, a model escalation) starts
// a new attempt: the earlier attempt's late write is refused. Jobs without `attempt` keep the mtime rule.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { INTAKE, ok, repo, setup } from './helpers/job-harness.js';
import { attemptMarker, outputProblems, stripAttemptMarker } from '../factory/lib/stage-check.js';
import { SESSIONS_KEPT } from '../factory/lib/worker-session.js';

const SPEC = '# Spec: Cart\n\n## Acceptance criteria\n- AC-1: it works.\n';
const BUILD = 'STATUS: READY\n\n## Spec deviations\nNone\n';
// The marker binds the attempt, the stage and the round of the job when the prompt was printed.
const mark = (t, id, n, stage) => `\n<!-- attempt: ${n}/${stage}/${t.json(id).round ?? 0} -->\n`;
const legacy = (t, id) => { const { attempt, ...rest } = t.json(id); t.write(id, 'job.json', JSON.stringify(rest)); };
const started = (t, id, reason) => t.job(id, 'worker', 'started', reason);
const attemptLine = (out) => out.split('\n').find((l) => l.startsWith('Attempt: '));

async function jobAt(stage = 'intake', t = setup(), n = 7) {
  t.issue(n, { title: `Cart ${n}` });
  const id = ok(t, await t.job('new', String(n)));
  cpSync(join(repo, 'factory/roles'), join(t.root, 'factory/roles'), { recursive: true });
  // A new job is bound to attempt 0: its outputs carry that marker until a worker starts.
  if (stage !== 'intake') {
    t.write(id, 'intake.md', INTAKE('ACCEPT') + mark(t, id, 0, 'intake'));
    ok(t, await t.job(id, 'to', 'spec'));
  }
  if (stage === 'build') {
    t.write(id, 'spec.md', SPEC + mark(t, id, 0, 'spec'));
    ok(t, await t.job(id, 'to', 'build'));
  }
  return { t, id };
}
const OUT = { intake: ['intake.md', () => INTAKE('ACCEPT')], spec: ['spec.md', () => SPEC], build: ['build.md', () => BUILD] };
const writeOut = (t, id, stage, n) => t.write(id, OUT[stage][0], OUT[stage][1]() + (n === undefined ? '' : mark(t, id, n, stage)), { raw: n === undefined });

describe('attemptMarker', () => {
  test('reads the number of the last non-empty line only', () => {
    assert.equal(attemptMarker('x\n<!-- attempt: 3/spec/1 -->\n\n'), '3/spec/1');
    assert.equal(attemptMarker('<!-- attempt: 3/spec/1 -->\nmore\n'), null);
    assert.equal(attemptMarker('x\n'), null);
    assert.equal(attemptMarker(null), null);
  });
  test('outputProblems: legacy (no attempt) ignores the marker, an attempt demands it', () => {
    const base = { line: 'ACCEPT', mtimeMs: 10_000, entered: 10_000 };
    assert.deepEqual(outputProblems('intake', { ...base, attempt: undefined, marker: null }), []);
    assert.match(outputProblems('intake', { ...base, attempt: '2/intake/0', marker: null })[0], /attempt/);
    assert.match(outputProblems('intake', { ...base, attempt: '2/intake/0', marker: '1/intake/0' })[0], /attempt 1\/\w+\/\d.*attempt 2\//);
    assert.deepEqual(outputProblems('intake', { ...base, attempt: '2/intake/0', marker: '2/intake/0' }), []);
  });
});

describe('execution attempt', () => {
  test('worker started records the attempt; the next one increments it per job', async () => {
    const { t, id } = await jobAt('intake');
    ok(t, await started(t, id, 'first'));
    const a1 = t.json(id).attempt;
    assert.deepEqual([a1.n, a1.stage, a1.round, a1.reason], [1, 'intake', t.json(id).round ?? null, 'first']);
    ok(t, await started(t, id, 'lost-session'));
    assert.equal(t.json(id).attempt.n, 2);
    assert.equal(t.json(id).attempt.reason, 'lost-session');
  });

  test('the prompt carries the Attempt line after the header, Stage and Resume lines; a legacy job has none', async () => {
    const { t, id } = await jobAt('intake');
    assert.equal(attemptLine(ok(t, await t.job(id, 'prompt'))), 'Attempt: 0/intake/0 (end the output file with <!-- attempt: 0/intake/0 -->)');
    legacy(t, id);
    assert.equal(attemptLine(ok(t, await t.job(id, 'prompt'))), undefined);
    t.write(id, 'job.json', JSON.stringify({ ...t.json(id), attempt: { n: 0 } }));
    ok(t, await started(t, id, 'first'));
    const lines = ok(t, await t.job(id, 'prompt', '--resume')).split('\n');
    assert.match(lines[0], /^Job folder: /);
    assert.match(lines[1], /^Branch: /);
    const at = lines.findIndex((l) => l === 'Stage: intake');
    assert.match(lines[at + 1], /^Resume: /);
    assert.equal(lines[at + 2], 'Attempt: 1/intake/0 (end the output file with <!-- attempt: 1/intake/0 -->)');
    assert.equal(attemptLine(ok(t, await t.job(id, 'prompt'))), 'Attempt: 1/intake/0 (end the output file with <!-- attempt: 1/intake/0 -->)');
  });

  for (const stage of ['intake', 'spec', 'build']) {
    test(`${stage}: check refuses a missing or stale marker and accepts the current one`, async () => {
      const { t, id } = await jobAt(stage);
      ok(t, await started(t, id, 'first'));
      writeOut(t, id, stage); // no marker
      let res = await t.job(id, 'check');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /attempt/);
      ok(t, await started(t, id, 'lost-session')); // the first worker is gone: attempt 2
      writeOut(t, id, stage, 1); // a late write of the lost one
      res = await t.job(id, 'check');
      assert.equal(res.status, 1);
      assert.match(res.stderr, /attempt 1\/\w+\/\d.*attempt 2\//);
      writeOut(t, id, stage, 2);
      assert.match(ok(t, await t.job(id, 'check')), new RegExp(`^ok ${stage}`));
    });
  }

  test('a transition out of the stage refuses a stale attempt before any side effect', async () => {
    const { t, id } = await jobAt('intake');
    ok(t, await started(t, id, 'first'));
    ok(t, await started(t, id, 'lost-session'));
    t.write(id, 'intake.md', INTAKE('ACCEPT') + mark(t, id, 1, 'intake'));
    const calls = t.calls().length;
    const res = await t.job(id, 'to', 'spec');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /attempt 1\/\w+\/\d.*attempt 2\//);
    assert.equal(t.json(id).stage, 'intake');
    assert.equal(t.calls().length, calls);
  });

  test('a job with no attempt keeps the mtime rule (migration)', async () => {
    const { t, id } = await jobAt('intake');
    legacy(t, id);
    t.write(id, 'intake.md', INTAKE('ACCEPT'));
    assert.equal(t.json(id).attempt, undefined);
    assert.match(ok(t, await t.job(id, 'check')), /^ok intake/);
    const old = new Date(Date.now() - 3600_000);
    utimesSync(join(t.root, 'factory/jobs', id, 'intake.md'), old, old);
    assert.match((await t.job(id, 'check')).stderr, /older than the intake stage/);
  });
});

describe('stage and round binding, new jobs, GitHub body', () => {
  test('a new job starts bound: attempt 0, so an unmarked output is refused until a worker starts', async () => {
    const { t, id } = await jobAt('intake');
    assert.equal(t.json(id).attempt.n, 0);
    t.write(id, 'intake.md', INTAKE('ACCEPT'), { raw: true });
    assert.match((await t.job(id, 'check')).stderr, /<!-- attempt: 0\/intake\/0 -->/);
  });

  test('a kept session keeps n, but a marker of another stage or round does not close the stage', async () => {
    const { t, id } = await jobAt('intake');
    ok(t, await started(t, id, 'first'));
    t.write(id, 'intake.md', INTAKE('ACCEPT') + mark(t, id, 1, 'intake'));
    ok(t, await t.job(id, 'to', 'spec'));
    t.write(id, 'spec.md', SPEC + mark(t, id, 1, 'intake')); // the intake marker cannot close spec
    assert.match((await t.job(id, 'check')).stderr, /attempt 1\/intake\/0.*attempt 1\/spec\/0/);
    t.write(id, 'spec.md', SPEC + mark(t, id, 1, 'spec'));
    ok(t, await t.job(id, 'to', 'build'));
    t.write(id, 'build.md', BUILD + mark(t, id, 1, 'build')); // round 1 build
    ok(t, await t.job(id, 'check'));
    const old = new Date(Date.now() + 5000); // fresh by the clock: only the round binding is left to refuse it
    t.write(id, 'job.json', JSON.stringify({ ...t.json(id), round: 2 }));
    utimesSync(join(t.root, 'factory/jobs', id, 'build.md'), old, old);
    assert.match((await t.job(id, 'check')).stderr, /attempt 1\/build\/1.*attempt 1\/build\/2/);
  });

  test('worker started is refused outside the worker stages', async () => {
    const { t, id } = await jobAt('intake');
    t.write(id, 'job.json', JSON.stringify({ ...t.json(id), stage: 'gate' }));
    const res = await started(t, id, 'stage');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /^refused: .*gate.*worker/m);
  });

  test('the spec posted for review does not carry the attempt marker', async () => {
    const { t, id } = await jobAt('spec');
    const cfg = join(t.root, 'factory/config.json');
    writeFileSync(cfg, JSON.stringify({ ...JSON.parse(readFileSync(cfg, 'utf8')), spec_review: true }));
    ok(t, await started(t, id, 'lost-session'));
    t.write(id, 'spec.md', SPEC + mark(t, id, 1, 'spec'));
    ok(t, await t.job(id, 'to', 'spec-review'));
    const body = t.calls().map((c) => c.body ?? '').join('\n');
    assert.ok(body.includes('AC-1: it works.') && !body.includes('attempt:'));
  });

  test('stripAttemptMarker drops only a trailing marker', () => {
    assert.equal(stripAttemptMarker('# Spec: x\n\nbody\n\n<!-- attempt: 1/spec/0 -->\n'), '# Spec: x\n\nbody\n');
    assert.equal(stripAttemptMarker('a\n<!-- attempt: 1/spec/0 -->\nb\n'), 'a\n<!-- attempt: 1/spec/0 -->\nb\n');
    assert.equal(stripAttemptMarker(null), null);
  });
});

describe('recovery matrix', () => {
  // Each state: how the job gets there, the files `prompt --resume` must name, and the round recovery must not change.
  const STATES = {
    'pending intake': { stage: 'intake', round: null, files: (f) => [`${f}issue.md`] },
    'pending spec': { stage: 'spec', round: null, files: (f) => [`${f}issue.md`, `${f}intake.md`] },
    'initial build': { stage: 'build', round: 1, files: (f) => [`${f}spec.md`] },
    'build after a failed gate': {
      stage: 'build', round: 1, files: (f) => [`${f}spec.md`],
      patch: (t, id) => { t.write(id, 'round-1/gate-fail-1.md', 'tests failed\n'); t.write(id, 'job.json', JSON.stringify({ ...t.json(id), gate_fail: { round: 1, k: 1 } })); },
      line: /^Gate failed: read round-1\/gate-fail-1\.md$/m,
    },
    'build after reviewer findings': {
      stage: 'build', round: 2, files: (f) => [`${f}spec.md`, `${f}round-1/build.md (## Notes for the next round)`],
      patch: (t, id) => { t.write(id, 'round-1/build.md', BUILD); t.write(id, 'job.json', JSON.stringify({ ...t.json(id), round: 2 })); },
    },
  };
  for (const [name, s] of Object.entries(STATES)) {
    for (const reason of ['lost-session', 'recovery']) {
      test(`${name}: ${reason} starts a new attempt, keeps the round, refuses the old attempt`, async () => {
        const { t, id } = await jobAt(s.stage === 'intake' ? 'intake' : s.stage);
        ok(t, await started(t, id, 'first'));
        s.patch?.(t, id);
        const round = t.json(id).round ?? null;
        const calls = t.calls().length;
        ok(t, await started(t, id, reason));
        const job = t.json(id);
        assert.equal(job.round ?? null, round);
        assert.equal(job.attempt.n, 2);
        assert.equal(job.worker_sessions.at(-1).reason, reason);
        const prompt = ok(t, await t.job(id, 'prompt', '--resume'));
        const folder = `${join(t.root, 'factory/jobs', id)}/`;
        const resume = prompt.split('\n').find((l) => l.startsWith('Resume: '));
        const tail = s.round >= 2 ? `, then the rest of ${folder}round-1/` : '';
        assert.equal(resume, `Resume: read ${s.files(folder).join(', ')}${tail} first.`);
        assert.equal(attemptLine(prompt), `Attempt: 2/${s.stage}/${round} (end the output file with <!-- attempt: 2/${s.stage}/${round} -->)`);
        if (s.line) assert.match(prompt, s.line);
        writeOut(t, id, s.stage, 1);
        assert.equal((await t.job(id, 'check')).status, 1);
        writeOut(t, id, s.stage, 2);
        ok(t, await t.job(id, 'check'));
        assert.equal(t.json(id).round ?? null, round);
        assert.equal(t.calls().length, calls, 'recovery posts nothing on GitHub');
      });
    }
  }

  test('a job parked needs-human and resumed gets a recovery attempt; the resume transition posts nothing twice', async () => {
    const { t, id } = await jobAt('spec');
    ok(t, await started(t, id, 'first'));
    ok(t, await t.job(id, 'to', 'needs-human', '--note', 'stuck'));
    ok(t, await t.job(id, 'to', 'spec'));
    const calls = t.calls().length;
    ok(t, await started(t, id, 'recovery'));
    assert.equal(t.json(id).attempt.n, 2);
    writeOut(t, id, 'spec', 1);
    assert.match((await t.job(id, 'check')).stderr, /attempt 1\/\w+\/\d.*attempt 2\//);
    assert.equal(t.calls().length, calls);
    const again = await t.job(id, 'to', 'spec');
    assert.equal(again.status, 1, 'repeating the transition is refused, so nothing is posted twice');
  });

  test('model escalation: the plan asks for a new session; recording it is a new attempt', async () => {
    const { t, id } = await jobAt('intake');
    ok(t, await started(t, id, 'first'));
    t.write(id, 'intake.md', INTAKE('ACCEPT', 'high') + mark(t, id, 1, 'intake'));
    ok(t, await t.job(id, 'to', 'spec'));
    assert.match(ok(t, await t.job(id, 'worker')), /session: new \(model-escalation\)/);
    ok(t, await started(t, id, 'model-escalation'));
    assert.equal(t.json(id).attempt.n, 2);
    assert.match(ok(t, await t.job(id, 'worker')), /session: keep/);
    t.write(id, 'spec.md', SPEC + mark(t, id, 1, 'spec'));
    assert.match((await t.job(id, 'check')).stderr, /attempt 1\/\w+\/\d.*attempt 2\//);
    t.write(id, 'spec.md', SPEC + mark(t, id, 2, 'spec'));
    ok(t, await t.job(id, 'check'));
  });
});

describe('concurrency and compaction', () => {
  test('two jobs in one factory keep their own attempts, sessions and files', async () => {
    const t = setup();
    const a = (await jobAt('intake', t, 7)).id;
    const b = (await jobAt('intake', t, 8)).id;
    ok(t, await started(t, a, 'first'));
    ok(t, await started(t, b, 'first'));
    ok(t, await started(t, a, 'lost-session'));
    assert.deepEqual([t.json(a).attempt.n, t.json(b).attempt.n], [2, 1]);
    t.write(b, 'intake.md', INTAKE('ACCEPT') + mark(t, b, 1, 'intake'));
    const missing = await t.job(a, 'check'); // B's valid output is not A's
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /intake\.md is missing/);
    ok(t, await t.job(b, 'check'));
    t.write(a, 'intake.md', INTAKE('ACCEPT') + mark(t, a, 2, 'intake'));
    ok(t, await t.job(a, 'to', 'spec'));
    ok(t, await t.job(b, 'to', 'spec'));
    assert.deepEqual([t.json(a).worker_sessions.length, t.json(b).worker_sessions.length], [2, 1]);
    assert.ok(t.json(a).stage_source && t.json(b).stage_source);
    assert.notEqual(t.json(a).stage_source.at ?? a, t.json(b).stage_source.worktrees ?? b);
    const board = JSON.stringify(t.board());
    assert.ok(board.includes(a) && board.includes(b));
  });

  test('after a compaction, prompt --with-role give the worker its stage, role and attempt', async () => {
    const { t, id } = await jobAt('spec');
    ok(t, await started(t, id, 'first'));
    const role = ok(t, await t.job(id, 'role'));
    assert.match(role, /spec/i);
    const prompt = ok(t, await t.job(id, 'prompt'));
    assert.match(prompt, /^Stage: spec$/m);
    assert.match(prompt, /^Attempt: 1\/spec\/0 /m);
    assert.ok(!prompt.includes('## Role:'));
    assert.match(ok(t, await t.job(id, 'prompt', '--with-role')), /^Attempt: 1\/spec\/0 [\s\S]*## Role: spec-writer/m);
  });

  test('worker_sessions keeps the last records; the attempt counter does not reset', async () => {
    const { t, id } = await jobAt('intake');
    const total = SESSIONS_KEPT + 3;
    for (let i = 0; i < total; i++) ok(t, await started(t, id, 'stage'));
    const job = t.json(id);
    assert.equal(job.worker_sessions.length, SESSIONS_KEPT);
    assert.equal(job.attempt.n, total);
    assert.match(ok(t, await started(t, id, 'stage')), new RegExp(`recreated ${total} times`));
  });
});
