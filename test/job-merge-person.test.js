// A finished job that only needs a person's eye waits for that person's merge instead of parking in needs-human:
// decision.md APPROVE with `## For the human`, a high-risk job or one with the security surface is synced, gated and
// marked ready, then commented and parked at awaiting-merge even with `auto_merge` on. ESCALATE still parks in needs-human.
// Same fake-gh harness as test/job-merge.test.js (test/helpers/job-merge-harness.js).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, ok, refused, INTAKE, gateToApprove, noMerge, branchBehindMain } from './helpers/job-merge-harness.js';
import { ready } from './helpers/ship.js';

const FOR_HUMAN = 'APPROVE\nEvery check holds; a person should accept the new dependency.\n\n## Checks\n- [x] Merges cleanly\n\n'
  + '## Lessons\nNone\n\n## For the human\n- Adds the runtime dependency left-pad 1.0.0; accept it before merging.\n';

// Like the harness's approved(), with the intake's risk and surfaces chosen by the test.
async function approvedWith(t, { risk = 'low', surfaces = 'none', decision = 'APPROVE\nAll good.\n' } = {}) {
  t.issue(7, { title: 'Merge me' });
  const id = ok(t, await t.job('new', '7'));
  t.write(id, 'intake.md', INTAKE('ACCEPT', risk, surfaces));
  ok(t, await t.job(id, 'to', 'spec'));
  t.write(id, 'spec.md', '# Spec\n\n## Acceptance criteria\n- AC-1 [test]: it works.\n');
  ok(t, await t.job(id, 'to', 'build'));
  t.write(id, 'build.md', 'STATUS: READY\n\n# Build\n\n## Spec deviations\nNone\n');
  t.pr(31, `factory/${id}`);
  ready(t, id);
  ok(t, await t.job(id, 'to', 'gate'));
  branchBehindMain(t, id, ['main.txt', 'main\n']);
  await gateToApprove(t, id);
  t.write(id, 'decision.md', decision);
  return id;
}

const prCalls = (t, verb) => t.calls().filter(({ args }) => args[0] === 'pr' && args[1] === verb);

describe('person merge: approved, but a person merges', { concurrency: true }, () => {
  test('APPROVE with ## For the human ends at awaiting-merge with auto_merge on, and the PR comment carries the section', async () => {
    const t = setup();
    const id = await approvedWith(t, { decision: FOR_HUMAN });
    assert.equal(ok(t, await t.job(id, 'to', 'merging')), `${id} awaiting-merge`);
    const job = t.json(id);
    assert.equal(job.stage, 'awaiting-merge');
    assert.equal(job.decision, 'APPROVE');
    assert.match(job.note, /^person merge: /);
    assert.match(job.note, /left-pad/);
    assert.deepEqual(job.person_merge, ['Adds the runtime dependency left-pad 1.0.0; accept it before merging']);
    assert.ok(noMerge(t), 'the factory never merges it');
    assert.equal(prCalls(t, 'ready').length, 1, 'the PR is marked ready');
    const comment = prCalls(t, 'comment').map((c) => c.body).join('\n');
    assert.match(comment, /factory:note/);
    assert.doesNotMatch(comment, /auto_merge/, 'not the auto_merge-off comment');
    assert.match(comment, /Adds the runtime dependency left-pad 1\.0\.0/);
    assert.ok(!t.state().issues[7].labels.some((l) => l.name === 'factory:needs-human'), 'not parked as needs-human');
  });

  test('a high-risk job is never merged by the factory, even with a plain APPROVE', async () => {
    const t = setup();
    const id = await approvedWith(t, { risk: 'high' });
    assert.equal(ok(t, await t.job(id, 'to', 'merging')), `${id} awaiting-merge`);
    assert.match(t.json(id).note, /^person merge: .*risk high/);
    assert.ok(noMerge(t));
  });

  test('a job with the security surface is never merged by the factory', async () => {
    const t = setup();
    const id = await approvedWith(t, { surfaces: 'security' });
    assert.equal(ok(t, await t.job(id, 'to', 'merging')), `${id} awaiting-merge`);
    assert.match(t.json(id).note, /^person merge: .*security surface/);
    assert.ok(noMerge(t));
  });

  test('a person merge finishes once the PR is merged, like auto_merge off', async () => {
    const t = setup();
    const id = await approvedWith(t, { risk: 'high' });
    ok(t, await t.job(id, 'to', 'merging'));
    await refused(t, id, 'to', 'merged');
    t.setPr(31, { state: 'MERGED' });
    assert.equal(ok(t, await t.job(id, 'to', 'merged')), `${id} merged`);
    assert.ok(noMerge(t));
  });

  test('a low-risk APPROVE without ## For the human is still merged by the factory', async () => {
    const t = setup();
    const id = await approvedWith(t);
    assert.equal(ok(t, await t.job(id, 'to', 'merging')), `${id} merged`);
    assert.equal(t.json(id).person_merge, undefined);
    assert.ok(!noMerge(t));
  });

  test('an empty ## For the human section does not hold the merge', async () => {
    const t = setup();
    const id = await approvedWith(t, { decision: 'APPROVE\nAll good.\n\n## Lessons\nNone\n\n## For the human\n\n' });
    assert.equal(ok(t, await t.job(id, 'to', 'merging')), `${id} merged`);
  });

  test('ESCALATE still parks the job in needs-human', async () => {
    const t = setup();
    const id = await approvedWith(t, { decision: 'ESCALATE\nThe change rewrites the billing rules.\n\n## For the human\n- Read billing.\n' });
    await refused(t, id, 'to', 'merging');
    ok(t, await t.job(id, 'to', 'needs-human'));
    const job = t.json(id);
    assert.equal(job.stage, 'needs-human');
    assert.equal(job.decision, 'ESCALATE');
    assert.ok(noMerge(t));
  });
});
