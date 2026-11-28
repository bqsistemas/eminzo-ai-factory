// A busy checks slot is never a verdict about the base: `job <id> base` leaves the job exactly as it was and says so with a
// `slot:` line, so nothing goes to the builder for it and nothing is cached.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { git, redBase, repo } from './helpers/red-base-harness.js';

const busy = (t) => {
  const file = join(mkdtempSync(join(tmpdir(), 'job-base-slot-')), 'checks.lock');
  Object.assign(t.env, { EMINZO_CHECKS_LOCK: file, EMINZO_CHECKS_WAIT_MS: '0', EMINZO_CHECKS_POLL_MS: '50' });
  writeFileSync(file, JSON.stringify({ pid: process.pid, repository: 'other/repo', job: '007-other', kind: 'gate', started: new Date().toISOString() }));
  return file;
};
const SLOT_LINE = /^slot: waiting for the checks slot held by other\/repo 007-other since \S+; nothing changed/;

test('an unheld job whose base check meets a busy slot is not sent to the builder and is not recorded', async () => {
  const t = redBase({ broken: false });
  const id = await t.gated();
  t.commit(id, { MINE: 'mine\n' });
  assert.equal((await t.gate(id)).status, 1);
  busy(t);
  const before = t.raw(id);
  const res = await t.base(id);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout.trim(), SLOT_LINE);
  assert.equal(t.raw(id), before, 'no base_check verdict, no own, nothing saved');
  assert.equal(t.baseRuns(), 0, 'checks.sh did not run');
});

test('a held job whose base passes but whose gate meets a busy slot stays held, untouched and unpushed', async () => {
  const t = redBase();
  const id = await t.gated();
  await t.base(id);
  t.pushMain({ BROKEN: null }, 'fix: repair main');
  // Cache the PASS of the fixed base while the slot is free (by hand), then make the slot busy.
  const hand = spawnSync(join(repo, 'factory/bin/base'), [], { cwd: t.root, env: t.env, encoding: 'utf8' });
  assert.equal(hand.status, 0, hand.stdout + hand.stderr);
  const job = t.json(id);
  const head = git(job.worktree, 'rev-parse', 'HEAD');
  const refs = git(t.origin, 'for-each-ref', '--format=%(refname) %(objectname)');
  const before = t.raw(id);
  busy(t);
  const res = await t.base(id);
  assert.match(res.stdout.trim(), SLOT_LINE);
  assert.equal(t.raw(id), before, 'still held');
  assert.equal(git(job.worktree, 'rev-parse', 'HEAD'), head, 'the base was not merged into the branch');
  assert.equal(git(t.origin, 'for-each-ref', '--format=%(refname) %(objectname)'), refs, 'nothing pushed');
});
