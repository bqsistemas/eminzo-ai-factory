// The engine's isolation policy (isolation.js) and the Codex settings derived from it. The Codex test runs `codex sandbox`, which
// executes a command under Codex's own sandbox with those settings (no model is involved); it skips when codex is not installed.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { codexSettings, isolationPolicy } from '../factory/lib/isolation.js';
import { capabilities, RUNTIMES } from '../factory/lib/runtimes.js';

const root = '/work/main';
const c = (sandbox) => ({ root, config: { sandbox } });

describe('isolationPolicy', () => {
  test('build: the job worktree, its build.md and plan.md, and nothing else; the .git pointer stays read-only', () => {
    const p = isolationPolicy(c(), { id: '001-add-export', stage: 'build' });
    assert.deepEqual(p.writable, ['/work/main/.worktrees/001-add-export']);
    assert.deepEqual(p.artifacts, ['/work/main/factory/jobs/001-add-export/build.md', '/work/main/factory/jobs/001-add-export/plan.md']);
    assert.deepEqual(p.readonly, ['/work/main/.worktrees/001-add-export/.git']);
    assert.match(p.reason, /build stage writes in this job's worktrees/);
  });

  test('build: the worktrees of the other repositories the job may change, not the merged ones, not the main entry twice', () => {
    const job = { id: '001-add-export', stage: 'build', repos: [{ name: 'web', main: true }, { name: 'Pagos API' }, { name: 'old', merged: true }] };
    const p = isolationPolicy(c(), job);
    assert.deepEqual(p.writable, ['/work/main/.worktrees/001-add-export', '/work/main/.worktrees/repos/pagos-api/001-add-export']);
    assert.equal(p.readonly.length, 2);
  });

  test('each job gets its own policy: one job\'s policy never names another job\'s worktree or folder', () => {
    const a = isolationPolicy(c(), { id: '001-a', stage: 'build' });
    const b = isolationPolicy(c(), { id: '002-b', stage: 'build' });
    for (const path of [...a.writable, ...a.artifacts, ...a.readonly]) assert.equal(path.includes('002-b'), false);
    for (const path of [...b.writable, ...b.artifacts, ...b.readonly]) assert.equal(path.includes('001-a'), false);
  });

  test('intake and spec: no worktree is writable, only the stage output', () => {
    for (const [stage, output] of [['intake', 'intake.md'], ['spec', 'spec.md']]) {
      const p = isolationPolicy(c(), { id: '001-a', stage });
      assert.deepEqual([p.writable, p.readonly, p.artifacts], [[], [], [`/work/main/factory/jobs/001-a/${output}`]]);
    }
  });

  test('caches are only those the config names, absolute or under ~/; there are none by default', () => {
    assert.deepEqual(isolationPolicy(c(), { id: '001-a', stage: 'build' }, { home: '/home/me' }).writable, ['/work/main/.worktrees/001-a']);
    const p = isolationPolicy(c({ writable: ['~/.npm', '/var/cache/x', 'relative', '/', 7] }), { id: '001-a', stage: 'build' }, { home: '/home/me' });
    assert.deepEqual(p.writable.slice(1), ['/home/me/.npm', '/var/cache/x']);
  });

  test('a stage the worker does not own has no policy', () => {
    assert.throws(() => isolationPolicy(c(), { id: '001-a', stage: 'gate' }), /not a worker stage/);
  });
});

describe('runtimes: osSandbox', () => {
  test('Claude has the OS sandbox (macOS verified, Linux implemented); Codex is unverified per subagent, so it counts as missing', () => {
    assert.equal(RUNTIMES.claude.capabilities.osSandbox, true);
    assert.equal(RUNTIMES.codex.capabilities.osSandbox, 'unverified');
    assert.equal(capabilities('claude').osSandbox, true);
    assert.equal(capabilities('codex').osSandbox, false);
  });
});

const codex = spawnSync('codex', ['--version'], { encoding: 'utf8' });
const REAL_CODEX = process.platform === 'darwin' && codex.status === 0;

describe('Codex settings from the policy', () => {
  test('they select workspace-write and list the writable roots, the job folder holding the stage artifacts', () => {
    const p = isolationPolicy(c(), { id: '001-a', stage: 'build' });
    assert.deepEqual(codexSettings(p, '/work/main/factory/jobs/001-a'), ['-c', 'sandbox_mode="workspace-write"', '-c',
      'sandbox_workspace_write.writable_roots=["/work/main/.worktrees/001-a","/work/main/factory/jobs/001-a"]']);
  });

  test('real Codex sandbox: the policy\'s roots are writable, the main checkout, another worktree and a child process are not', { skip: !REAL_CODEX && 'needs macOS and the codex CLI' }, () => {
    const repo = fileURLToPath(new URL('..', import.meta.url));
    const dir = mkdtempSync(join(repo, '.sandbox-test-codex-')); // outside the temp folders, which Codex allows
    try {
      const main = join(dir, 'main');
      const mine = join(main, '.worktrees/001-a');
      const other = join(main, '.worktrees/002-b');
      for (const d of [mine, other, join(main, 'factory/jobs/001-a')]) mkdirSync(d, { recursive: true });
      const policy = isolationPolicy({ root: main, config: {} }, { id: '001-a', stage: 'build' });
      const args = ['sandbox', ...codexSettings(policy, join(main, 'factory/jobs/001-a')), '-c', 'sandbox_workspace_write.exclude_slash_tmp=true', '-c', 'sandbox_workspace_write.exclude_tmpdir_env_var=true'];
      const run = (command) => spawnSync('codex', [...args, '/bin/bash', '-c', command], { cwd: mine, encoding: 'utf8' });
      assert.equal(run(`echo x > ${mine}/ok.txt && echo y > ${main}/factory/jobs/001-a/build.md`).status, 0);
      for (const command of [`echo x > ${main}/main.txt`, `echo x > ${other}/o.txt`, `python3 -c "open('${main}/py.txt','w')"`, `bash -c "echo x > ${other}/c.txt"`]) {
        assert.notEqual(run(command).status, 0, command);
      }
      assert.equal(['main.txt', 'py.txt'].some((f) => existsSync(join(main, f))) || ['o.txt', 'c.txt'].some((f) => existsSync(join(other, f))), false);
      assert.equal(existsSync(join(mine, 'ok.txt')), true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
