// A hosted job's worktree path comes from job.json, which anything with write access can edit: nothing may be deleted unless that
// path really is `<main>/.worktrees/hosted/<name>/<id>`. And a rolled-back creation never deletes what it did not create.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { removeHostedWorktree } from '../factory/lib/hosted.js';
import { ID, setup, SPEC, PLAN_HOSTED, refused } from './helpers/delegation-harness.js';
import { relatedCheckout } from './helpers/hosted-checkout.js';

const temp = () => mkdtempSync(join(tmpdir(), 'factory-safety-'));
const victim = () => { const dir = join(temp(), 'victim'); mkdirSync(dir); writeFileSync(join(dir, 'precious.txt'), 'keep\n'); return dir; };

describe('removeHostedWorktree only deletes a real hosted worktree', () => {
  const attempt = (root, worktree) => {
    const warnings = [];
    removeHostedWorktree({ id: 'x', worktree, hosted: { checkout: join(temp(), 'gone') } }, (text) => warnings.push(text), root);
    return warnings;
  };

  test('a path outside the hosted folder is refused with a warning, and nothing is deleted', () => {
    const root = temp();
    const dir = victim();
    const warnings = attempt(root, dir);
    assert.ok(existsSync(join(dir, 'precious.txt')));
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /warning:.*not a hosted worktree of this checkout/);
  });

  test('a path that climbs out with .. is refused', () => {
    const root = temp();
    mkdirSync(join(root, '.worktrees/hosted/docs'), { recursive: true });
    const dir = victim();
    attempt(root, join(root, '.worktrees/hosted/docs', '..', '..', '..', '..', dir.slice(1)));
    assert.ok(existsSync(join(dir, 'precious.txt')));
  });

  test('a symlink inside the hosted folder that points elsewhere is refused and its target kept', () => {
    const root = temp();
    mkdirSync(join(root, '.worktrees/hosted/docs'), { recursive: true });
    const dir = victim();
    const link = join(root, '.worktrees/hosted/docs/007-hosted-docs');
    symlinkSync(dir, link);
    attempt(root, link);
    assert.ok(existsSync(join(dir, 'precious.txt')));
  });

  test('the folder of a name, the hosted folder and the main root are refused: it must be two segments below', () => {
    const root = temp();
    mkdirSync(join(root, '.worktrees/hosted/docs/007-hosted-docs/deeper'), { recursive: true });
    for (const path of [root, join(root, '.worktrees'), join(root, '.worktrees/hosted'), join(root, '.worktrees/hosted/docs'), join(root, '.worktrees/hosted/docs/007-hosted-docs/deeper')]) {
      const warnings = attempt(root, path);
      assert.equal(warnings.length, 1, path);
      assert.ok(existsSync(path), path);
    }
  });

  test('without the main root nothing is deleted', () => {
    const dir = victim();
    const warnings = [];
    removeHostedWorktree({ id: 'x', worktree: dir, hosted: {} }, (text) => warnings.push(text));
    assert.ok(existsSync(join(dir, 'precious.txt')));
    assert.equal(warnings.length, 1);
  });

  test('a genuine hosted worktree whose checkout is gone is still deleted', () => {
    const root = temp();
    const wt = join(root, '.worktrees/hosted/docs/007-hosted-docs');
    mkdirSync(wt, { recursive: true });
    writeFileSync(join(wt, 'a.txt'), 'x\n');
    const warnings = attempt(root, wt);
    assert.equal(existsSync(wt), false);
    assert.match(warnings[0], /checkout/);
  });
});

describe('a failed creation', () => {
  test('keeps a worktree folder that was there before and was not created by the run', () => {
    const docs = relatedCheckout();
    const t = setup({ spec: SPEC + PLAN_HOSTED, approve: true, local: () => ({ related_checkouts: { 'acme/docs': docs.local } }), env: docs.env });
    const wt = join(t.root, '.worktrees', 'hosted', 'docs', '007-hosted-docs');
    mkdirSync(wt, { recursive: true });
    writeFileSync(join(wt, 'mine.txt'), 'keep\n');
    // the job folder cannot be created: the creation fails after the worktree step and rolls back
    chmodSync(join(t.root, 'factory/jobs'), 0o555);
    try {
      refused(t.job(ID, 'delegate'));
    } finally {
      chmodSync(join(t.root, 'factory/jobs'), 0o755);
    }
    assert.ok(existsSync(join(wt, 'mine.txt')), 'the pre-existing folder is kept');
  });
});
