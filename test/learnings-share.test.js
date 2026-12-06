// PR 4.2: sharing the records on the stable `factory/learnings` branch, with bare remotes and a fake gh.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { shareLearnings, shareAfterFinish } from '../factory/lib/learnings.js';
import { learningsShare } from '../factory/lib/util.js';
import { addJob, git, makeWorld } from './helpers/learnings-fixture.js';

const LOGGER = ['Use the logger.'];

test('the first share pushes the branch with the record and opens ONE pull request', () => {
  const w = makeWorld();
  const a = w.clone('a');
  addJob(a.root, { id: '001-cart' });
  const out = shareLearnings(a);
  assert.match(out, /1 record/);
  assert.deepEqual(w.tree('factory/learnings'), ['factory/learnings/2026-12-06-001-cart.md']);
  assert.ok(w.show('factory/learnings', 'factory/learnings/2026-12-06-001-cart.md').startsWith('# Learning: 001-cart'));
  const creates = w.calls().filter((c) => c.args[1] === 'create');
  assert.equal(creates.length, 1);
  assert.deepEqual(creates[0].args.slice(0, 2), ['pr', 'create']);
  assert.ok(creates[0].args.includes('factory/learnings'));
  assert.match(creates[0].body, /001-cart/);
  assert.doesNotMatch(creates[0].body, /Claude|Generated with/i);
  assert.equal(git(a.root, 'worktree', 'list').split('\n').length, 1, 'the temporary worktree is gone');
});

test('a later share rebuilds the same branch, keeps one PR and edits its body', () => {
  const w = makeWorld();
  const a = w.clone('a');
  addJob(a.root, { id: '001-cart' });
  shareLearnings(a);
  addJob(a.root, { id: '002-pay' });
  shareLearnings(a);
  assert.equal(w.tree('factory/learnings').length, 2);
  const calls = w.calls();
  assert.equal(calls.filter((c) => c.args[1] === 'create').length, 1);
  const edit = calls.find((c) => c.args[1] === 'edit');
  assert.deepEqual(edit.args.slice(0, 3), ['pr', 'edit', '7']);
  assert.match(edit.body, /002-pay/);
});

test('with nothing new nothing is pushed and the PR is left alone', () => {
  const w = makeWorld();
  const a = w.clone('a');
  addJob(a.root, { id: '001-cart' });
  shareLearnings(a);
  const before = w.sha('factory/learnings');
  const out = shareLearnings(a);
  assert.match(out, /nothing new/);
  assert.equal(w.sha('factory/learnings'), before);
  assert.deepEqual(w.calls().map((c) => c.args[1]), ['list', 'create', 'list'], 'only a look at the open PR, no create and no edit');
});

test('records already merged into base are not shared again', () => {
  const w = makeWorld();
  const a = w.clone('a');
  addJob(a.root, { id: '001-cart' });
  git(a.root, 'checkout', '-q', '-b', 'main2');
  shareLearnings(a);
  git(w.origin, 'update-ref', 'refs/heads/main', 'refs/heads/factory/learnings'); // the PR was merged
  git(w.origin, 'update-ref', '-d', 'refs/heads/factory/learnings');
  const calls = w.calls().length;
  assert.match(shareLearnings(a), /nothing new/);
  assert.equal(w.sha('factory/learnings'), '');
  assert.equal(w.calls().length, calls);
});

test('a lost lease: the push races with another machine, the share rebuilds and one branch holds both records', () => {
  const w = makeWorld();
  const a = w.clone('a');
  const b = w.clone('b');
  addJob(a.root, { id: '001-a' });
  addJob(b.root, { id: '002-b' });
  const attempts = [];
  shareLearnings(a, {
    hooks: { beforePush: ({ attempt }) => { attempts.push(attempt); if (attempt === 1) shareLearnings(b); } },
  });
  assert.deepEqual(attempts, [1, 2]);
  assert.deepEqual(w.tree('factory/learnings'), ['factory/learnings/2026-12-06-001-a.md', 'factory/learnings/2026-12-06-002-b.md']);
  assert.equal(w.calls().filter((c) => c.args[1] === 'create').length, 1);
});

test('it gives up after 3 lost leases without touching the job', () => {
  const w = makeWorld();
  const a = w.clone('a');
  const b = w.clone('b');
  addJob(a.root, { id: '001-a' });
  let n = 0;
  assert.throws(() => shareLearnings(a, {
    hooks: { beforePush: () => { n += 1; addJob(b.root, { id: `00${n + 1}-b` }); shareLearnings(b); } },
  }), /lost the race|3 times/);
  assert.equal(n, 3);
});

test('learnings.share false pushes nothing and calls nothing', () => {
  const w = makeWorld();
  const a = { ...w.clone('a'), config: { base: 'origin/main', learnings: { share: false } } };
  addJob(a.root, { id: '001-cart' });
  assert.match(shareLearnings(a), /sharing is off/);
  assert.equal(w.sha('factory/learnings'), '');
  assert.equal(w.calls().length, 0);
});

test('lessons seen in 2 jobs are promoted into project.md on the branch, and the body lists them', () => {
  const w = makeWorld();
  const a = w.clone('a');
  addJob(a.root, { id: '001-a', lessons: LOGGER });
  addJob(a.root, { id: '002-b', lessons: LOGGER });
  shareLearnings(a);
  assert.match(w.show('factory/learnings', 'factory/project.md'), /## Things the builder gets wrong\n- Use the logger\./);
  assert.match(w.calls().find((c) => c.args[1] === 'create').body, /Use the logger\./);
  assert.doesNotMatch(w.show('main', 'factory/project.md'), /logger/);
});

test('a dry run prints the plan and pushes nothing', () => {
  const w = makeWorld();
  const a = w.clone('a');
  addJob(a.root, { id: '001-cart' });
  const out = shareLearnings(a, { dryRun: true });
  assert.match(out, /dry run/);
  assert.match(out, /2026-12-06-001-cart\.md/);
  assert.equal(w.sha('factory/learnings'), '');
  assert.equal(w.calls().length, 0);
});

test('no network: the best-effort share warns, never throws, and the next share sends the record', () => {
  const w = makeWorld();
  const a = w.clone('a');
  addJob(a.root, { id: '001-cart' });
  git(a.root, 'remote', 'set-url', 'origin', join(tmpdir(), 'no-such-remote-for-factory-tests.git'));
  const written = [];
  const real = process.stderr.write;
  process.stderr.write = (t) => { written.push(String(t)); return true; };
  try { assert.doesNotThrow(() => shareAfterFinish(a)); } finally { process.stderr.write = real; }
  assert.match(written.join(''), /warning: learning records not shared/);
  git(a.root, 'remote', 'set-url', 'origin', w.origin);
  shareLearnings(a);
  assert.equal(w.tree('factory/learnings').length, 1);
});

test('a missing gh keeps the pushed branch, and the next share opens the PR', () => {
  const w = makeWorld();
  const a = w.clone('a');
  addJob(a.root, { id: '001-cart' });
  assert.throws(() => shareLearnings({ ...a, gh: join(w.dir, 'no-gh') }), /pull request/);
  assert.equal(w.tree('factory/learnings').length, 1);
  shareLearnings(a);
  assert.equal(w.calls().filter((c) => c.args[1] === 'create').length, 1);
});

test('no temporary directories are left behind', () => {
  const w = makeWorld();
  const a = w.clone('a');
  addJob(a.root, { id: '001-cart' });
  const before = readdirSync(tmpdir()).filter((n) => n.startsWith('eminzo-learnings-')).length;
  shareLearnings(a);
  assert.equal(readdirSync(tmpdir()).filter((n) => n.startsWith('eminzo-learnings-')).length, before);
  assert.ok(!existsSync(join(a.root, '.git/worktrees/wt')));
});

test('learnings.share must be a boolean: anything else is a config error, absent means on', () => {
  assert.equal(learningsShare({}), true);
  assert.equal(learningsShare({ learnings: {} }), true);
  assert.equal(learningsShare({ learnings: { share: false } }), false);
  assert.throws(() => learningsShare({ learnings: { share: 'no' } }), /learnings/);
  assert.throws(() => learningsShare({ learnings: false }), /learnings/);
});

test('a failed read of the remote branch aborts the share: no push, no lost records', () => {
  const w = makeWorld();
  const a = w.clone('a');
  const b = w.clone('b');
  addJob(b.root, { id: '002-b' });
  shareLearnings(b);
  addJob(a.root, { id: '001-a' });
  const before = w.sha('factory/learnings');
  assert.throws(() => shareLearnings(a, {
    hooks: { afterFetch: ({ root }) => { // the fetched record blob disappears from the object store
      const blob = git(root, 'rev-parse', 'refs/remotes/origin/factory/learnings:factory/learnings/2026-12-06-002-b.md');
      rmSync(join(root, '.git/objects', blob.slice(0, 2), blob.slice(2)), { force: true });
    } },
  }));
  assert.equal(w.sha('factory/learnings'), before);
  assert.deepEqual(w.tree('factory/learnings'), ['factory/learnings/2026-12-06-002-b.md']);
});

test('the commit and the push skip the hooks', () => {
  const w = makeWorld();
  const a = w.clone('a');
  addJob(a.root, { id: '001-a' });
  const hooks = join(a.root, '.git/hooks');
  writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  writeFileSync(join(hooks, 'pre-push'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  shareLearnings(a);
  assert.equal(w.tree('factory/learnings').length, 1);
});

test('a share with a deadline warns and stops when the time is up, then the next share sends the record', () => {
  const w = makeWorld();
  const a = w.clone('a');
  addJob(a.root, { id: '001-a' });
  let t = 0;
  assert.throws(() => shareLearnings(a, { limits: { gitMs: 20_000, ghMs: 15_000, totalMs: 90_000 }, hooks: { now: () => t, afterFetch: () => { t = 91_000; } } }), /time limit/);
  assert.equal(w.sha('factory/learnings'), '');
  shareLearnings(a);
  assert.equal(w.tree('factory/learnings').length, 1);
});
