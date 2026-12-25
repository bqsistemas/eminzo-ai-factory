// finish() writes factory/jobs/<id>/learning.md for a merged or rejected job, built from the job folder only, and a failure to
// write it never changes the job's result. Fake-gh harness shared with the job-pr-merged scenarios.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { setup, ok, jobAt } from './helpers/job-pr-merged-harness.js';

const learning = (t, id) => readFileSync(join(t.root, 'factory/jobs', id, 'learning.md'), 'utf8');

async function finishedJob(t, outcome) {
  const id = await jobAt(t, 'review');
  t.write(id, 'round-1/checks.md', 'GATE: PASS\n');
  t.write(id, 'round-1/review-code.md', 'VERDICT: CHANGES\n- [blocker] src/cart.ts:12 the cart is read from localStorage\n');
  t.write(id, 'decision.md', 'APPROVE\n\n## Lessons\n- Use the project logger, not console.log.\n');
  t.write(id, 'spec.md', '# Spec: Test\n\n## Acceptance criteria\n- AC-1: it works.\n\n## Product map impact\n- Checkout: the checkout has 2 steps (was 3).\n');
  t.setPr(31, { state: outcome === 'merged' ? 'MERGED' : 'CLOSED' });
  assert.equal(ok(t, await t.job(id, 'to', outcome)), `${id} ${outcome}`);
  return id;
}

describe('learning record written by finish', { concurrency: true }, () => {
  for (const outcome of ['merged', 'rejected']) {
    test(`a ${outcome} job gets learning.md`, async () => {
      const t = setup();
      const id = await finishedJob(t, outcome);
      const text = learning(t, id);
      assert.match(text, new RegExp(`^# Learning: ${id}\\n`));
      assert.match(text, new RegExp(`Issue: #7 · Outcome: ${outcome} · Rounds: 1 · Finished: ${t.json(id).finished.slice(0, 10)}`));
      assert.match(text, /- round 1 code: CHANGES\. \[blocker\] src\/cart\.ts:12 the cart is read from localStorage/);
      assert.match(text, /## Lessons\n- Use the project logger, not console\.log\./);
      assert.match(text, /## Product map impact\n- Checkout: the checkout has 2 steps \(was 3\)\./);
    });
  }

  test('finishing again overwrites the record instead of adding to it', async () => {
    const t = setup();
    const id = await finishedJob(t, 'merged');
    const first = learning(t, id);
    t.write(id, 'decision.md', 'APPROVE\n\n## Lessons\n- Another lesson.\n');
    // Put the job back where a second finish can happen and let the engine finish it again: the PR is still merged.
    const job = t.json(id);
    t.write(id, 'job.json', `${JSON.stringify({ ...job, stage: 'review', finished: undefined, note: '' }, null, 2)}\n`);
    assert.equal(ok(t, await t.job(id, 'to', 'merged')), `${id} merged`);
    const second = learning(t, id);
    assert.notEqual(second, first);
    assert.match(second, /Another lesson\./);
    assert.ok(!second.includes('project logger'));
    assert.equal(second.split('# Learning:').length, 2, 'one record, not two');
  });

  test('a record that cannot be written warns and the job still finishes', async () => {
    const t = setup();
    const id = await jobAt(t, 'review');
    mkdirSync(join(t.root, 'factory/jobs', id, 'learning.md')); // a directory where the file goes: the rename fails
    t.setPr(31, { state: 'MERGED' });
    const res = await t.job(id, 'to', 'merged');
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /warning: learning record for .* not written/);
    assert.equal(t.json(id).stage, 'merged');
    assert.ok(t.json(id).finished);
  });

  test('a job that is not finished has no record', async () => {
    const t = setup();
    const id = await jobAt(t, 'review');
    assert.ok(!existsSync(join(t.root, 'factory/jobs', id, 'learning.md')));
    rmSync(t.dir, { recursive: true, force: true });
  });
});
