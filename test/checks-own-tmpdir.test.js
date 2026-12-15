// `checks.own_tmpdir` (opt-in): the checks get a short temp folder of their own (TMPDIR, TMP, TEMP) that is removed when the run ends,
// also when it fails or times out. Off by default: Jest and friends keep their cache under the temp folder, so a fresh one makes every gate start cold.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { ownTmpdir, runChecks } from '../factory/lib/gate.js';
import { tempDir } from './helpers/tmp.js';

function checkout(script, checks) {
  const root = tempDir('checks-own-tmp-');
  mkdirSync(join(root, 'factory'), { recursive: true });
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ repo: 'x/y', base: 'origin/main', checks }));
  writeFileSync(join(root, 'factory/checks.sh'), script);
  return root;
}
const PRINT = '#!/bin/sh\necho "$TMPDIR|$TMP|$TEMP"\ntouch "$TMPDIR/leaked"\n';

test('ownTmpdir is on only when checks.own_tmpdir is exactly true', () => {
  assert.equal(ownTmpdir({}), false);
  assert.equal(ownTmpdir({ checks: { own_tmpdir: true } }), true);
  for (const odd of [1, 'true', null, false]) assert.equal(ownTmpdir({ checks: { own_tmpdir: odd } }), false, JSON.stringify(odd));
});

test('with own_tmpdir the checks get a short folder as TMPDIR, TMP and TEMP, and it is gone afterwards', () => {
  const res = runChecks(checkout(PRINT, { own_tmpdir: true }), tmpdir());
  const [a, b, c] = res.output.trim().split('|');
  assert.ok(a === b && b === c, 'the same folder for all three');
  assert.equal(realpathSync(dirname(a)), realpathSync(tmpdir()), 'directly under the machine temp folder');
  assert.ok(basename(a).length <= 12, `short name: ${basename(a)}`);
  assert.ok(!existsSync(a), 'removed with what the checks left in it');
});

test('the folder is removed when the checks fail and when they time out', () => {
  const failing = runChecks(checkout('#!/bin/sh\necho "$TMPDIR"\nexit 3\n', { own_tmpdir: true }), tmpdir());
  assert.equal(failing.code, 3);
  assert.ok(!existsSync(failing.output.trim()));
  const hung = runChecks(checkout('#!/bin/sh\necho "$TMPDIR"\ntouch "$TMPDIR/leaked"\nexec sleep 30\n', { own_tmpdir: true }), tmpdir(), { timeoutMs: 2000 });
  assert.equal(hung.timedOut, true);
  const path = hung.output.trim().split('\n')[0];
  assert.ok(path.startsWith(realpathSync(tmpdir())) || path.startsWith(tmpdir()), `the shell printed its TMPDIR before the stop: "${path}"`); // an empty output would prove nothing
  assert.ok(!existsSync(path));
});

test('by default the checks keep the machine temp folder', () => {
  const res = runChecks(checkout('#!/bin/sh\necho "${TMPDIR-unset}"\n', {}), tmpdir());
  assert.equal(res.output.trim(), process.env.TMPDIR ?? 'unset');
});
