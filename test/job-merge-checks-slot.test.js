// `job <id> to merging` takes the machine-wide checks slot BEFORE it syncs the base: a busy slot refuses with nothing changed
// (no git change, no stage change, no stage_log entry), so the same approval still holds on the next pass.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git, setup, ok, INTAKE, toGate, gateToApprove } from './helpers/job-harness.js';

const lockFile = () => join(mkdtempSync(join(tmpdir(), 'merge-slot-')), 'checks.lock');

test('a busy slot refuses the merge before any git change; a free slot then merges', async () => {
  const t = setup();
  t.issue(7, { title: 'Merge me' });
  const id = ok(t, await t.job('new', '7'));
  await toGate(t, id);
  const { worktree } = t.json(id);
  writeFileSync(join(worktree, 'feature.txt'), 'feature\n');
  git(worktree, 'add', '.');
  git(worktree, 'commit', '-q', '-m', 'feat: branch work');
  writeFileSync(join(t.root, 'main.txt'), 'main\n');
  git(t.root, 'add', '.');
  git(t.root, 'commit', '-q', '-m', 'feat: main moved on');
  git(t.root, 'push', '-q', 'origin', 'main');
  await gateToApprove(t, id);
  t.write(id, 'decision.md', 'APPROVE\nAll good.\n');

  const file = lockFile();
  Object.assign(t.env, { EMINZO_CHECKS_LOCK: file, EMINZO_CHECKS_WAIT_MS: '0', EMINZO_CHECKS_POLL_MS: '50' });
  writeFileSync(file, JSON.stringify({ pid: process.pid, repository: 'other/repo', job: '007-other', kind: 'gate', started: new Date().toISOString() }));
  const jobBefore = JSON.stringify(t.json(id));
  const head = git(worktree, 'rev-parse', 'HEAD');
  const remoteRefs = git(t.origin, 'for-each-ref', '--format=%(refname) %(objectname)');

  const res = await t.job(id, 'to', 'merging');
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stderr, /^refused: waiting for the checks slot held by other\/repo 007-other since /m);
  assert.equal(JSON.stringify(t.json(id)), jobBefore, 'job.json byte-identical: still approve, no stage_log entry');
  assert.equal(git(worktree, 'rev-parse', 'HEAD'), head, 'no merge commit');
  assert.equal(git(t.origin, 'for-each-ref', '--format=%(refname) %(objectname)'), remoteRefs, 'nothing pushed');

  writeFileSync(file, JSON.stringify({ pid: 2 ** 22 + 5, repository: 'dead/repo', job: 'x', kind: 'gate', started: new Date().toISOString() }));
  assert.equal(ok(t, await t.job(id, 'to', 'merging')), `${id} merged`);
});
