// The context worktree helpers and the sweep of orphans that `job run-mode` and `job new` do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ID, atIntake, git, ok } from './helpers/context-job.js';
import { contextWorktree, ensureContextWorktree, fetchBase, isUnderContextRoot, removeContextWorktree } from '../factory/lib/context.js';

test('contextWorktree and isUnderContextRoot accept exactly <root>/.worktrees/context/<name>/<id>', () => {
  const root = '/tmp/nowhere-root';
  assert.equal(contextWorktree(root, 'My Api', ID), join(root, '.worktrees/context/my-api', ID));
  assert.equal(isUnderContextRoot(root, contextWorktree(root, 'api', ID)), true);
  for (const p of ['.worktrees/context', '.worktrees/context/api', '.worktrees/context/api/not-an-id', '.worktrees/context/api/312-x/deep', '.worktrees/repos/api/312-x', '.worktrees/context/../repos/312-x', '.worktrees/context/api/312-x/../..']) {
    assert.equal(isUnderContextRoot(root, join(root, p)), false, p);
  }
  assert.equal(isUnderContextRoot(root, 'relative/312-x'), false);
});

test('fetchBase never uses HEAD and ensureContextWorktree detaches at the commit and moves an existing worktree', () => {
  const t = atIntake({ related: [{ name: 'docs' }] });
  Object.assign(process.env, t.env); // the fake ssh that serves the remote
  const checkout = t.checkout('docs');
  const first = fetchBase({ checkout, remote: 'origin', branch: 'main' });
  assert.equal(first.sha, git(checkout, 'rev-parse', 'origin/main'));
  assert.equal(first.fetched, true);
  assert.equal(fetchBase({ checkout, remote: 'origin', branch: 'nope' }), null);
  const worktree = contextWorktree(t.root, 'docs', ID);
  ensureContextWorktree({ checkout, worktree, sha: first.sha });
  t.advance('docs');
  const second = fetchBase({ checkout, remote: 'origin', branch: 'main' });
  assert.notEqual(second.sha, first.sha);
  ensureContextWorktree({ checkout, worktree, sha: second.sha });
  assert.equal(git(worktree, 'rev-parse', 'HEAD'), second.sha);
  const stranger = join(t.root, 'stranger');
  mkdirSync(stranger);
  assert.throws(() => ensureContextWorktree({ checkout, worktree: stranger, sha: second.sha }), /not a worktree of/);
});

test('removeContextWorktree refuses a path that is not a context worktree and deletes nothing', () => {
  const t = atIntake();
  const outside = join(t.dir, 'precious');
  mkdirSync(outside);
  writeFileSync(join(outside, 'a'), 'a');
  const warnings = [];
  removeContextWorktree({ worktree: outside }, (w) => warnings.push(w), t.root);
  assert.ok(existsSync(join(outside, 'a')));
  assert.match(warnings[0], /not a context worktree/);
});

test('AC-7: run-mode removes the context worktrees of a gone and a rejected job, keeps the active one and a foreign folder, and prints only the mode', () => {
  const t = atIntake({ related: [{ name: 'docs' }] });
  ok(t.toSpec('- docs: read'));
  const checkout = t.checkout('docs');
  const add = (id) => {
    const wt = join(t.root, '.worktrees/context/docs', id);
    mkdirSync(join(wt, '..'), { recursive: true });
    git(checkout, 'worktree', 'add', '-q', '--detach', wt, 'HEAD');
    return wt;
  };
  const gone = add('401-gone-job');
  const rejected = add('402-rejected-job');
  mkdirSync(join(t.root, 'factory/jobs/402-rejected-job'), { recursive: true });
  writeFileSync(join(t.root, 'factory/jobs/402-rejected-job/job.json'), JSON.stringify({ id: '402-rejected-job', stage: 'rejected' }));
  mkdirSync(join(t.root, 'factory/jobs/403-broken-job'), { recursive: true });
  writeFileSync(join(t.root, 'factory/jobs/403-broken-job/job.json'), '{ not json');
  const broken = add('403-broken-job');
  const foreign = join(t.root, '.worktrees/context/docs/notes');
  mkdirSync(foreign, { recursive: true });
  writeFileSync(join(foreign, 'keep.txt'), 'keep');
  const res = t.job('run-mode');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, 'own\n');
  assert.equal(existsSync(gone), false);
  assert.equal(existsSync(rejected), false);
  assert.ok(existsSync(t.ctx('docs')), 'the active job keeps its context');
  assert.ok(existsSync(broken), 'an unreadable job.json is not a finished job');
  assert.match(res.stderr, /403-broken-job/);
  assert.ok(existsSync(join(foreign, 'keep.txt')));
  assert.doesNotMatch(git(checkout, 'worktree', 'list'), /401-gone-job|402-rejected-job/);
});

test('AC-7: when the related checkout no longer exists the folder is deleted anyway, with a warning and no error', () => {
  const t = atIntake({ related: [{ name: 'docs' }] });
  const wt = join(t.root, '.worktrees/context/docs/404-orphan-job');
  mkdirSync(wt, { recursive: true });
  writeFileSync(join(wt, '.git'), 'gitdir: /nowhere/.git/worktrees/x\n');
  const res = t.job('run-mode');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, 'own\n');
  assert.equal(existsSync(wt), false);
});
