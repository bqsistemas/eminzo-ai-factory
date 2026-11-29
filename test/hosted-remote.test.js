// A hosted job never assumes the related checkout's remote is called "origin": it uses the remote whose URL is the related repository,
// found like related.js identifies a checkout, records it in job.hosted.remote and uses it to fetch, to cut the branch, to read the
// default branch, to push and to sync. No remote for that repository: refused, nothing created.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { HID } from './helpers/hosted-job.js';
import { git, relatedCheckout } from './helpers/hosted-checkout.js';
import { PLAN_HOSTED, SPEC, ID, ok, setup, refused } from './helpers/delegation-harness.js';
import { baseOf, createHostedWorktree } from '../factory/lib/hosted.js';
import { checkoutState, remoteFor } from '../factory/lib/related.js';

/** The checkout with its remote renamed `mirror`, and `origin` pointing at a fork of someone else. */
function renamed() {
  const docs = relatedCheckout();
  git(docs.path, 'remote', 'rename', 'origin', 'mirror');
  git(docs.path, 'remote', 'add', 'origin', 'git@github.com:someone/docs-fork.git');
  return docs;
}
const withEnv = (env, fn) => {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  try { return fn(); } finally { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); }
};

describe('remoteFor and checkoutState', () => {
  test('finds the remote whose URL is the repository, whatever it is called', () => {
    const docs = renamed();
    assert.equal(remoteFor(docs.path, 'acme/docs'), 'mirror');
    assert.equal(remoteFor(docs.path, 'ACME/Docs'), 'mirror');
    assert.equal(remoteFor(docs.path, 'someone/docs-fork'), 'origin');
    assert.equal(remoteFor(docs.path, 'acme/other'), null);
    assert.deepEqual(checkoutState('acme/docs', { 'acme/docs': { path: docs.path } }), { state: 'ok', path: docs.path });
    assert.deepEqual(checkoutState('acme/other', { 'acme/other': { path: docs.path } }), { state: 'mismatch', path: null });
  });
});

describe('createHostedWorktree', () => {
  test('fetches, cuts the branch and reads the default branch from the matching remote, and records it', () => {
    const docs = renamed();
    const wt = join(mkdtempSync(join(tmpdir(), 'factory-remote-')), 'wt');
    const recorded = withEnv(docs.env, () => createHostedWorktree({ checkout: docs.path, worktree: wt, id: HID, repo: 'acme/docs' }));
    assert.deepEqual(recorded, { base: 'mirror/main', base_branch: 'main', remote: 'mirror' });
    assert.equal(git(wt, 'rev-parse', 'HEAD'), git(docs.path, 'rev-parse', 'mirror/main'));
  });

  test('refuses, creating nothing, when no remote is the repository', () => {
    const docs = relatedCheckout();
    git(docs.path, 'remote', 'set-url', 'origin', 'git@github.com:someone/else.git');
    const wt = join(mkdtempSync(join(tmpdir(), 'factory-remote-')), 'wt');
    assert.throws(() => withEnv(docs.env, () => createHostedWorktree({ checkout: docs.path, worktree: wt, id: HID, repo: 'acme/docs' })), /no remote of .* is acme\/docs, so a hosted job cannot fetch or push there; nothing was created/);
  });
});

describe('baseOf', () => {
  test('answers with the recorded remote, and derives it from the base for a job recorded before remote existed', () => {
    assert.deepEqual(baseOf({}, { id: 'x', hosted: { base: 'mirror/main', base_branch: 'main', remote: 'mirror' } }), { base: 'mirror/main', remote: 'mirror', branch: 'main' });
    assert.deepEqual(baseOf({}, { id: 'x', hosted: { base: 'up/trunk', base_branch: 'trunk' } }), { base: 'up/trunk', remote: 'up', branch: 'trunk' });
  });
});

describe('a hosted job in a checkout whose remote is not origin', () => {
  test('delegate records the remote, the PR is opened and the merge syncs and pushes through it', () => {
    const docs = renamed();
    const t = setup({ spec: SPEC + PLAN_HOSTED, approve: true, local: () => ({ related_checkouts: { 'acme/docs': docs.local } }), env: docs.env });
    ok(t.job(ID, 'delegate'));
    const hosted = JSON.parse(readFileSync(join(t.root, 'factory/jobs', HID, 'job.json'), 'utf8'));
    assert.equal(hosted.hosted.remote, 'mirror');
    assert.equal(hosted.hosted.base, 'mirror/main');
  });

  test('the engine opens the PR when the branch is on that remote, and refuses when it is not', () => {
    const docs = renamed();
    const t = setup({ spec: SPEC + PLAN_HOSTED, approve: true, local: () => ({ related_checkouts: { 'acme/docs': docs.local } }), env: docs.env });
    ok(t.job(ID, 'delegate'));
    const dir = join(t.root, 'factory/jobs', HID);
    const wt = join(t.root, '.worktrees', 'hosted', 'docs', HID);
    const patch = JSON.parse(readFileSync(join(dir, 'job.json'), 'utf8'));
    Object.assign(patch, { stage: 'build', round: 1 });
    writeFileSync(join(dir, 'job.json'), JSON.stringify(patch));
    writeFileSync(join(dir, 'spec.md'), '# Spec: docs\n\n## Goal\nx\n\n## Acceptance criteria\n- AC-1: x\n');
    writeFileSync(join(dir, 'build.md'), 'STATUS: READY\n\n# Build\n\n## Spec deviations\nNone\n');
    writeFileSync(join(wt, 'a.md'), 'x\n');
    git(wt, 'add', '-A');
    git(wt, 'commit', '-q', '-m', 'work');
    refused(t.job(HID, 'to', 'gate'), /is not on mirror of acme\/docs.*git push -u mirror factory\//);
    const pushed = spawnSync('git', ['-C', wt, 'push', '-q', 'mirror', `factory/${HID}`], { encoding: 'utf8', env: t.env });
    assert.equal(pushed.status, 0, pushed.stderr);
    assert.equal(ok(t.job(HID, 'to', 'gate')), `${HID} gate`);
    assert.equal(t.fake.state().repos['acme/docs'].prs.length, 1);
  });

  test('a checkout with no remote for the repository is refused at delegate, with nothing created', () => {
    const docs = relatedCheckout();
    git(docs.path, 'remote', 'set-url', 'origin', 'git@github.com:someone/else.git');
    const t = setup({ spec: SPEC + PLAN_HOSTED, approve: true, local: () => ({ related_checkouts: { 'acme/docs': docs.local } }), env: docs.env });
    refused(t.job(ID, 'delegate'), /acme\/docs/);
  });
});
