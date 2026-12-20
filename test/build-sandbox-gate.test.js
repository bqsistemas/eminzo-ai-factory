// The engine never starts the build stage where no verified OS sandbox applies: a runtime whose `osSandbox` capability is not true
// (Codex, until a per-subagent sandbox is verified with a live model run) is refused entering build and when asked for a build worker.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { INTAKE, ok, refused, setup } from './helpers/job-harness.js';

async function atSpec(provider) {
  const t = setup();
  t.issue(7, { title: 'Cart' });
  const id = ok(t, await t.job('new', '7', ...(provider ? ['--provider', provider] : [])));
  t.write(id, 'intake.md', INTAKE('ACCEPT'));
  ok(t, await t.job(id, 'to', 'spec'));
  t.write(id, 'spec.md', '# Spec: Cart\n\n## Acceptance criteria\n- AC-1: it works.\n');
  return { t, id };
}

test('a codex job is refused entering build, with the reason, and nothing changes', async () => {
  const { t, id } = await atSpec('codex');
  const before = t.raw(id);
  const res = await t.job(id, 'to', 'build');
  assert.equal(res.status, 1);
  assert.match(res.stderr, /^refused: build needs a verified OS sandbox for codex; see docs\/worker-first\/audit\.md Isolation/m);
  assert.equal(t.raw(id), before);
  await refused(t, id, 'to', 'build');
});

test('a claude job enters build, and its build worker is answered', async () => {
  const { t, id } = await atSpec('claude');
  ok(t, await t.job(id, 'to', 'build'));
  assert.equal(t.json(id).stage, 'build');
  assert.equal((await t.job(id, 'worker')).status, 0);
});

test('a job already at build on a runtime without the sandbox gets no worker', async () => {
  const { t, id } = await atSpec('claude');
  ok(t, await t.job(id, 'to', 'build'));
  const job = t.json(id);
  job.provider = 'codex';
  t.write(id, 'job.json', JSON.stringify(job));
  const res = await t.job(id, 'worker');
  assert.equal(res.status, 1);
  assert.match(res.stderr, /build needs a verified OS sandbox for codex/);
});
