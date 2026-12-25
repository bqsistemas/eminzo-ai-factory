// Worker-first end to end: one normal job driven the way an orchestrator does, through the engine CLI only. Intake and spec keep
// one worker session, build runs two rounds, and round 2 starts from a lost session. The engine files and the fake gh are the
// only things inspected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { INTAKE, ok, repo, setup } from './helpers/job-harness.js';

const SPEC = '# Spec: Cart\n\n## Acceptance criteria\n- AC-1: it works.\n';
const BUILD = 'STATUS: READY\n\n## Spec deviations\nNone\n\n## Notes for the next round\nKeep the toggle.\n';
const marker = (n, stage, round) => `<!-- attempt: ${n}/${stage}/${round} -->`;

test('a normal job: intake, spec, build round 1, gate, review CHANGES, build round 2 after a lost session', async () => {
  const t = setup();
  t.issue(7, { title: 'Cart' });
  const id = ok(t, await t.job('new', '7'));
  cpSync(join(repo, 'factory/roles'), join(t.root, 'factory/roles'), { recursive: true });
  const stage = () => t.json(id).stage;
  const prompt = async (...flags) => ok(t, await t.job(id, 'prompt', ...flags));
  const line = (text, prefix) => text.split('\n').find((l) => l.startsWith(prefix));

  // Intake: the first worker.
  ok(t, await t.job(id, 'worker'));
  ok(t, await t.job(id, 'worker', 'started', 'first'));
  const intakePrompt = await prompt();
  assert.equal(line(intakePrompt, 'Stage: '), 'Stage: intake');
  assert.match(line(intakePrompt, 'Attempt: '), /^Attempt: 1\/intake\/0 /);
  t.write(id, 'intake.md', `${INTAKE('ACCEPT')}\n${marker(1, 'intake', 0)}\n`);
  assert.match(ok(t, await t.job(id, 'check')), /^ok intake/);
  ok(t, await t.job(id, 'to', 'spec'));

  // Spec: the session is kept, the attempt number too.
  assert.match(ok(t, await t.job(id, 'worker')), /session: keep/);
  assert.match(line(await prompt(), 'Attempt: '), /^Attempt: 1\/spec\/0 /);
  t.write(id, 'spec.md', `${SPEC}\n${marker(1, 'spec', 0)}\n`);
  assert.match(ok(t, await t.job(id, 'check')), /^ok spec/);
  // A source edit in the worktree during spec makes check refuse, and reverting it makes it pass again.
  const file = join(t.json(id).worktree, 'app.txt');
  writeFileSync(file, 'edited during spec\n');
  const dirty = await t.job(id, 'check');
  assert.equal(dirty.status, 1);
  assert.match(dirty.stderr, /source changed during spec: app\.txt/);
  writeFileSync(file, 'v1\n');
  ok(t, await t.job(id, 'check'));
  ok(t, await t.job(id, 'to', 'build'));

  // Build round 1, then the gate.
  assert.equal(t.json(id).round, 1);
  assert.match(line(await prompt(), 'Attempt: '), /^Attempt: 1\/build\/1 /);
  t.write(id, 'build.md', `${BUILD}\n${marker(1, 'build', 1)}\n`);
  t.pr(31, `factory/${id}`);
  assert.match(ok(t, await t.job(id, 'check')), /^ok build/);
  ok(t, await t.job(id, 'to', 'gate'));
  t.write(id, 'round-1/checks.md', 'GATE: PASS\n');
  ok(t, await t.job(id, 'to', 'review'));
  for (const lens of Object.keys(t.json(id).reviews)) t.write(id, `round-1/review-${lens}.md`, `VERDICT: ${lens === 'code' ? 'CHANGES' : 'PASS'}\n`);
  ok(t, await t.job(id, 'to', 'build'));
  assert.equal(t.json(id).round, 2);

  // Round 2 starts from a lost session: a new attempt that keeps the round and names the round-1 files.
  ok(t, await t.job(id, 'worker', 'started', 'lost-session'));
  const resume = line(await prompt('--resume'), 'Resume: ');
  assert.match(resume, /round-1\/build\.md/);
  assert.match(resume, /rest of .*round-1\//);
  assert.match(line(await prompt(), 'Attempt: '), /^Attempt: 2\/build\/2 /);
  t.write(id, 'build.md', `${BUILD}\n${marker(1, 'build', 1)}\n`); // the round-1 build, written late
  const stale = await t.job(id, 'check');
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /attempt 1\/build\/1.*attempt 2\/build\/2/);
  t.write(id, 'build.md', `${BUILD}\n${marker(2, 'build', 2)}\n`);
  assert.match(ok(t, await t.job(id, 'check')), /^ok build/);
  ok(t, await t.job(id, 'to', 'gate'));
  assert.equal(stage(), 'gate');

  // What the engine recorded.
  const job = t.json(id);
  assert.deepEqual(job.stage_log.map((e) => [e.stage, e.round]),
    [['intake', 0], ['spec', 0], ['build', 1], ['gate', 1], ['review', 1], ['build', 2], ['gate', 2]]);
  assert.deepEqual(job.worker_sessions.map((s) => [s.stage, s.reason]), [['intake', 'first'], ['build', 'lost-session']]);
  assert.equal(job.attempt.n, 2);
  // Each transition posted once.
  const bodies = t.calls().filter((c) => c.args[0] === 'issue' && c.args[1] === 'comment').map((c) => c.body);
  assert.equal(new Set(bodies).size, bodies.length, 'no duplicate comment on GitHub');
});
