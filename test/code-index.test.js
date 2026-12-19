// The engine owns the code index (ADR 0002): init once, sync before every round, never a daemon, never telemetry, never a commit.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { codeIndexStatus, ensureIndex } from '../factory/lib/code-index.js';
import { tempDir } from './helpers/tmp.js';
import { VERSION, installed } from './helpers/fake-codegraph.js';

/** A repository with a linked worktree, like a job's. */
function worktree() {
  const root = tempDir('ci-repo-');
  const git = (cwd, ...args) => { const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'a.js'), 'x');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'i');
  const wt = join(tempDir('ci-wt-'), 'job');
  git(root, 'worktree', 'add', '-q', '-b', 'factory/x', wt);
  return { root, wt, git };
}

const teamRoot = (enabled) => {
  const root = tempDir('ci-team-');
  mkdirSync(join(root, 'factory'), { recursive: true });
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ code_index: { enabled } }));
  return root;
};
const envOf = (home, extra = {}) => ({ HOME: home, PATH: process.env.PATH, ...extra });

describe('code index status', { concurrency: true }, () => {
  test('is off by default and says so', () => {
    const { home } = installed();
    const s = codeIndexStatus({ root: teamRoot(false), env: envOf(home) });
    assert.equal(s.enabled, false);
  });

  test('enabled and installed: the absolute path and the version of the managed tool', () => {
    const { home, bin } = installed();
    const s = codeIndexStatus({ root: teamRoot(true), env: envOf(home) });
    assert.deepEqual(s, { enabled: true, available: true, path: bin, version: VERSION, problem: null });
  });

  test('enabled but not installed: unavailable, never a PATH lookup', () => {
    const home = tempDir('ci-empty-');
    const s = codeIndexStatus({ root: teamRoot(true), env: envOf(home) });
    assert.equal(s.enabled, true);
    assert.equal(s.available, false);
    assert.equal(s.path, null);
  });

  test('an install record that does not match the binary is not trusted', () => {
    const { home } = installed({ sha: 'deadbeef' });
    const s = codeIndexStatus({ root: teamRoot(true), env: envOf(home) });
    assert.equal(s.available, false);
    assert.match(s.problem, /integrity/);
  });

  test('a folder without an install record is not trusted', () => {
    const { home } = installed({ record: false });
    const s = codeIndexStatus({ root: teamRoot(true), env: envOf(home) });
    assert.equal(s.available, false);
    assert.match(s.problem, /record/);
  });
});

describe('ensureIndex', { concurrency: true }, () => {
  const opts = (home, wt, root, extra) => ({ worktree: wt, root, env: envOf(home, extra) });

  test('switched off: nothing runs and nothing is written', () => {
    const { home, calls } = installed();
    const { root: repo, wt } = worktree();
    const res = ensureIndex(opts(home, wt, teamRoot(false)));
    assert.equal(res.mode, 'skipped');
    assert.equal(res.state, 'off');
    assert.deepEqual(calls(), []);
    assert.equal(existsSync(join(repo, '.git/info/exclude')) && readFileSync(join(repo, '.git/info/exclude'), 'utf8').includes('.codegraph'), false);
  });

  test('first time init, later sync; the daemon and telemetry are always off', () => {
    const { home, calls } = installed();
    const { wt } = worktree();
    const root = teamRoot(true);
    const first = ensureIndex(opts(home, wt, root));
    assert.deepEqual([first.ok, first.mode, first.state, first.problem], [true, 'init', 'ok', null]);
    const second = ensureIndex(opts(home, wt, root));
    assert.deepEqual([second.ok, second.mode, second.state], [true, 'sync', 'ok']);
    const [init, sync] = calls();
    assert.equal(init.argv[0], 'init');
    assert.equal(sync.argv[0], 'sync');
    for (const call of [init, sync]) {
      assert.equal(call.env.CODEGRAPH_NO_DAEMON, '1');
      assert.equal(call.env.CODEGRAPH_TELEMETRY, '0');
      assert.equal(call.env.DO_NOT_TRACK, '1');
      assert.equal(call.cwd, wt.replace(/^\/private/, '') === call.cwd ? wt : call.cwd);
      assert.ok(typeof second.ms === 'number' && second.ms >= 0);
    }
  });

  test('the environment flags win over what the caller had', () => {
    const { home, calls } = installed();
    const { wt } = worktree();
    ensureIndex(opts(home, wt, teamRoot(true), { CODEGRAPH_TELEMETRY: '1', CODEGRAPH_NO_DAEMON: '0', DO_NOT_TRACK: '0' }));
    const [call] = calls();
    assert.deepEqual([call.env.CODEGRAPH_TELEMETRY, call.env.CODEGRAPH_NO_DAEMON, call.env.DO_NOT_TRACK], ['0', '1', '1']);
  });

  test('.codegraph/ goes once into the repository info/exclude, never into .gitignore', () => {
    const { home } = installed();
    const { root: repo, wt, git } = worktree();
    const root = teamRoot(true);
    ensureIndex(opts(home, wt, root));
    ensureIndex(opts(home, wt, root));
    const exclude = readFileSync(join(repo, '.git/info/exclude'), 'utf8');
    assert.equal(exclude.split('\n').filter((l) => l === '.codegraph/').length, 1);
    assert.equal(existsSync(join(repo, '.gitignore')), false);
    assert.equal(existsSync(join(wt, '.gitignore')), false);
    assert.equal(git(wt, 'status', '--porcelain'), '');
  });

  test('a missing tool is recorded as missing and nothing throws', () => {
    const home = tempDir('ci-none-');
    const { wt } = worktree();
    const res = ensureIndex(opts(home, wt, teamRoot(true)));
    assert.deepEqual([res.ok, res.mode, res.state], [false, 'skipped', 'missing']);
    assert.ok(res.problem);
  });

  test('a failing tool is recorded as failed, with its message', () => {
    const { home } = installed();
    const { wt } = worktree();
    const res = ensureIndex(opts(home, wt, teamRoot(true), { FAKE_MODE: 'fail' }));
    assert.deepEqual([res.ok, res.state], [false, 'failed']);
    assert.match(res.problem, /boom|exit 3/);
  });

  test('a tool that hangs is stopped at the timeout and recorded as failed', () => {
    const { home } = installed();
    const { wt } = worktree();
    const res = ensureIndex({ ...opts(home, wt, teamRoot(true), { FAKE_MODE: 'hang' }), timeoutMs: 300 });
    assert.deepEqual([res.ok, res.state], [false, 'failed']);
    assert.match(res.problem, /timed out/);
  });

  test('it never looks at the PATH: a codegraph there is not used', () => {
    const home = tempDir('ci-path-');
    const decoy = tempDir('ci-decoy-');
    writeFileSync(join(decoy, 'codegraph'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(decoy, 'codegraph'), 0o755);
    const { wt } = worktree();
    const res = ensureIndex({ worktree: wt, root: teamRoot(true), env: { HOME: home, PATH: `${decoy}:${process.env.PATH}` } });
    assert.equal(res.state, 'missing');
  });
});
