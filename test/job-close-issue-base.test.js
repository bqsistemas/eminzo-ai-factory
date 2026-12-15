// AC-7: GitHub only closes an issue through "Closes #n" when the PR merges into the repository's default branch.
// With `base: origin/dev` and `main` as the default, the engine comments on the issue and closes it itself.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { useDevBase, names } from './helpers/base-dev.js';
import { gateToApprove, ok, setup, toGate } from './helpers/job-harness.js';

async function approved(t) {
  t.issue(7, { title: 'Merge me' });
  const id = ok(t, await t.job('new', '7'));
  await toGate(t, id);
  await gateToApprove(t, id);
  t.write(id, 'decision.md', 'APPROVE\nAll good.\n');
  return id;
}

describe('closing the issue when the base is not the default branch', { concurrency: true }, () => {
  test('AC-7: a job the factory merges comments on the issue naming the PR and closes it', async () => {
    const t = setup();
    useDevBase(t);
    const id = await approved(t);
    const before = t.calls().length;
    assert.equal(ok(t, await t.job(id, 'to', 'merging')), `${id} merged`);
    const calls = t.calls().slice(before);
    const comment = calls.find(({ args }) => args[0] === 'issue' && args[1] === 'comment' && args[2] === '7');
    assert.ok(comment, 'a comment on the issue');
    assert.match(comment.body, /#31/);
    assert.match(comment.body, /\bdev\b/);
    assert.ok(calls.some(({ args }) => args.join(' ') === 'issue close 7 --reason completed'), names(t, before).join('\n'));
  });

  test('AC-7: a job a person merged (to merged) closes the issue the same way', async () => {
    const t = setup();
    useDevBase(t);
    const id = await approved(t);
    t.setPr(31, { state: 'MERGED', mergedAt: '2026-11-01T10:00:00Z' });
    const before = t.calls().length;
    assert.equal(ok(t, await t.job(id, 'to', 'merged')), `${id} merged`);
    const calls = t.calls().slice(before);
    assert.ok(calls.some(({ args }) => args.join(' ') === 'issue close 7 --reason completed'));
    const comment = calls.find(({ args }) => args[0] === 'issue' && args[1] === 'comment');
    assert.match(comment.body, /#31/);
  });

  test('AC-7: with base on the default branch there is no comment and no close', async () => {
    const t = setup();
    const id = await approved(t);
    const before = t.calls().length;
    assert.equal(ok(t, await t.job(id, 'to', 'merging')), `${id} merged`);
    const mine = names(t, before);
    assert.ok(!mine.some((n) => n.startsWith('issue comment') || n.startsWith('issue close')), mine.join('\n'));
  });

  test('AC-7: if gh issue close fails the job stays merged and the note says so', async () => {
    const t = setup();
    const dev = useDevBase(t);
    const id = await approved(t);
    dev.failClose();
    const res = await t.job(id, 'to', 'merging');
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /could not close #7/);
    const job = t.json(id);
    assert.equal(job.stage, 'merged');
    assert.match(job.note, /could not close #7/);
  });
});
