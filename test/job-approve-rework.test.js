// Issue 96: `approve>build` sends a job back to the builder when the approve script found only factory/project.md in conflict.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, setup, ok, refused, toGate, gateToApprove } from './helpers/job-harness.js';
import { approveScript, commitInWorktree } from './helpers/lane-xs-harness.js';
import { TRANSITIONS, buildGraph } from '../factory/lib/job.js';
import { ready } from './helpers/ship.js';

const PROJECT = 'factory/project.md';
const entry = (text) => `# Project\n\n- base entry\n- ${text}\n`;

// A job at approve whose branch and origin/main both added a different line to factory/project.md.
async function conflicted(t) {
  mkdirSync(join(t.root, 'factory'), { recursive: true });
  writeFileSync(join(t.root, PROJECT), '# Project\n\n- base entry\n');
  git(t.root, 'add', '.');
  git(t.root, 'commit', '-q', '-m', 'docs: project notes');
  git(t.root, 'push', '-q', 'origin', 'main');
  t.issue(7, { title: 'Add a line' });
  const id = ok(t, await t.job('new', '7'));
  await toGate(t, id);
  commitInWorktree(t, id, { [PROJECT]: entry('from the branch') });
  await gateToApprove(t, id);
  writeFileSync(join(t.root, PROJECT), entry('from main'));
  git(t.root, 'commit', '-q', '-am', 'docs: main notes');
  git(t.root, 'push', '-q', 'origin', 'main');
  git(t.root, 'fetch', '-q', 'origin');
  return id;
}

describe('approve>build', { concurrency: true }, () => {
  test('AC-1: after a rework result, `to build` starts round 2 and the prompt carries the reason', async () => {
    const t = setup();
    const id = await conflicted(t);
    const res = await approveScript(t, id);
    assert.match(res.stdout, /^rework: only factory\/project\.md conflicts with origin\/main/);
    assert.equal(ok(t, await t.job(id, 'to', 'build')), `${id} build`);
    const job = t.json(id);
    assert.equal(job.round, 2);
    assert.equal(job.stage, 'build');
    assert.equal(job.approval_rework, undefined, 'the record is consumed');
    const prompt = ok(t, await t.job(id, 'prompt'));
    assert.match(prompt, /^Rework: only factory\/project\.md conflicts with origin\/main: merge origin\/main into the branch and resolve it$/m);
  });

  test('AC-2: the note goes away with the next round', async () => {
    const t = setup();
    const id = await conflicted(t);
    await approveScript(t, id);
    ok(t, await t.job(id, 'to', 'build'));
    t.write(id, 'build.md', 'STATUS: READY\n\n# Build\n\n## Spec deviations\nNone\n');
    ready(t, id);
    ok(t, await t.job(id, 'to', 'gate'));
    t.write(id, 'round-2/checks.md', 'GATE: PASS\n');
    ok(t, await t.job(id, 'to', 'review'));
    for (const lens of Object.keys(t.json(id).reviews)) t.write(id, `round-2/review-${lens}.md`, 'VERDICT: CHANGES\n\n- [blocker] x:1 y\n');
    ok(t, await t.job(id, 'to', 'build'));
    assert.equal(t.json(id).round, 3);
    assert.doesNotMatch(ok(t, await t.job(id, 'prompt')), /^Rework:/m);
  });

  test('AC-3: without a rework result from the approve script, `to build` is refused', async () => {
    const t = setup();
    const id = await conflicted(t);
    await refused(t, id, 'to', 'build');
    const res = await t.job(id, 'to', 'build');
    assert.match(res.stderr, /approve/);
  });

  test('AC-6: a later approve run at the same round that does not say rework drops the stale record', async () => {
    const t = setup();
    const id = await conflicted(t);
    await approveScript(t, id);
    assert.ok(t.json(id).approval_rework);
    // origin/main moves on and the conflict is gone: the rerun is not a rework any more
    git(t.root, 'reset', '-q', '--hard', 'HEAD~1');
    git(t.root, 'push', '-q', '--force', 'origin', 'main');
    git(t.root, 'fetch', '-q', 'origin');
    const res = await approveScript(t, id);
    assert.doesNotMatch(res.stdout, /^rework/);
    assert.equal(t.json(id).approval_rework, undefined);
    await refused(t, id, 'to', 'build');
  });

  test('AC-4: with no round left it is refused and points to escalation', async () => {
    const t = setup();
    const id = await conflicted(t);
    await approveScript(t, id);
    const job = t.json(id);
    t.write(id, 'job.json', JSON.stringify({ ...job, max_rounds: job.round }));
    await refused(t, id, 'to', 'build');
    const res = await t.job(id, 'to', 'build');
    assert.match(res.stderr, /last round/);
    assert.match(res.stderr, /to needs-human/);
  });

  test('AC-5: the transition has edge metadata (kind retry) and the pipeline graph still builds', () => {
    assert.ok(TRANSITIONS['approve>build']);
    const edge = buildGraph().transitions.find((e) => e.from === 'approve' && e.to === 'build');
    assert.equal(edge.kind, 'retry');
    assert.equal(edge.label, 'rework: project.md conflict');
  });
});
