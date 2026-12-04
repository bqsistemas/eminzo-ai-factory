// Check reuse: the gate records the head it tested, and the merge reuses that gate when the
// sync with the base is a no-op. The manual nudge reuses nothing: every call runs the checks.
// Same fake-gh harness as test/job-merge.test.js (setup in test/helpers/check-reuse-harness.js).
// Part of the check-reuse scenarios, split by scenario (D2).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repo, CHECKS, setup, ok, building } from './helpers/check-reuse-harness.js';

test('Claude and Codex builders read a role that runs only targeted tests, never the checks or the nudge', () => {
  const role = readFileSync(join(repo, 'factory/roles/builder.md'), 'utf8');
  const codex = readFileSync(join(repo, '.codex/agents/eminzo-builder.toml'), 'utf8');
  assert.doesNotMatch(role, /Run the repo's checks with `factory\/bin\/nudge/);
  assert.match(role, /never run `factory\/checks\.sh`, the nudge/i);
  assert.match(codex, /factory\/roles\/builder\.md/);
});

const NO_BACKGROUND = /run_in_background|pgrep|\bsleep\b/;

test('the builder role never says to background or poll anything', () => {
  assert.doesNotMatch(readFileSync(join(repo, 'factory/roles/builder.md'), 'utf8'), NO_BACKGROUND);
});

test('the Codex builder profile reads that role and never says to background anything', () => {
  const profile = readFileSync(join(repo, '.codex/agents/eminzo-builder.toml'), 'utf8');
  assert.match(profile, /factory\/roles\/builder\.md/);
  assert.doesNotMatch(profile, NO_BACKGROUND);
});

test('checks inputs depend on the main checkout, never on which copy of the engine computes them', async () => {
  // Any copy of the engine (a job worktree's, the packaged one) must compute the same inputs as the
  // main checkout's, or a gate pass recorded by one is never reused by the other.
  const copy = mkdtempSync(join(tmpdir(), 'factory-engine-copy-'));
  mkdirSync(join(copy, 'factory'), { recursive: true });
  execFileSync('cp', ['-R', join(repo, 'factory/lib'), join(copy, 'factory/lib')]);
  writeFileSync(join(copy, 'package.json'), '{"type":"module"}\n');
  const original = await import(join(repo, 'factory/lib/check-stamp.js'));
  const copied = await import(join(copy, 'factory/lib/check-stamp.js'));
  assert.equal(copied.checksInputs(repo), original.checksInputs(repo));

  const root = mkdtempSync(join(tmpdir(), 'factory-inputs-'));
  mkdirSync(join(root, 'factory/lib'), { recursive: true });
  writeFileSync(join(root, 'factory/checks.sh'), CHECKS);
  writeFileSync(join(root, 'factory/lib/gate.js'), 'v1\n');
  const before = original.checksInputs(root);
  writeFileSync(join(root, 'factory/lib/gate.js'), 'v2\n');
  assert.notEqual(original.checksInputs(root), before, 'an engine change in the main checkout counts');
});

describe('manual nudge', { concurrency: true }, () => {
  test('a failing nudge exits 2 and keeps the full log in the job folder; the next nudge runs the checks again', async () => {
    const t = setup();
    const { id, worktree } = await building(t);
    ok(await t.bin('nudge', [id]));
    writeFileSync(join(worktree, 'BROKEN'), 'x\n');
    const failing = await t.bin('nudge', [id]);
    assert.equal(failing.status, 2);
    assert.match(failing.stderr, /BROKEN is present/);
    assert.match(failing.stderr, /nudge\.log/);
    assert.match(t.read(id, 'nudge.log'), /checks: running[\s\S]*BROKEN is present/);
    rmSync(join(worktree, 'BROKEN'));
    ok(await t.bin('nudge', [id]));
    assert.equal(t.runs(), 3, 'after a failure the next nudge runs the checks again');
  });
});
