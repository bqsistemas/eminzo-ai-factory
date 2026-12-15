// A git that is only slow (a loaded machine, an antivirus scanning each spawned process) is not a folder without the remote:
// the full suite failed with "no remote of that folder is acme/docs" when `git remote` took longer than the 3 s bound.
// Only `git remote` is delayed, and each delay is far above the bound the test passes, so the files stay quick.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';

import { contextBase } from '../factory/lib/job.js';
import { checkoutState, remoteFor } from '../factory/lib/related.js';
import { createRepoWorktree, repoBranch } from '../factory/lib/repos.js';
import { Refused } from '../factory/lib/util.js';
import { tempDir } from './helpers/tmp.js';

const BOUND_MS = 200; // what the tests give git
const DELAY = '0.5'; // seconds `git remote` takes: well above the bound, well below the engine's

const run = (cwd, ...args) => {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
};
const quoted = (s) => `'${s.replaceAll("'", "'\\''")}'`;

let checkout;
let marker;
const saved = { PATH: process.env.PATH, ms: process.env.EMINZO_GIT_TIMEOUT_MS, engine: process.env.EMINZO_ENGINE_GIT_TIMEOUT_MS, protocols: process.env.GIT_ALLOW_PROTOCOL };
const restore = (name, value) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };

before(() => {
  checkout = tempDir('related-slow-co-');
  run(checkout, 'init', '-q');
  run(checkout, 'remote', 'add', 'origin', 'https://github.com/acme/api.git');
  const real = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['git'], { encoding: 'utf8' }).stdout.split('\n')[0].trim();
  const bin = tempDir('related-slow-bin-');
  marker = join(bin, 'remote-called');
  // delays only the `git remote` that lists remotes (not `remote get-url`), and leaves a mark when it did, so a test shows that the `remote` call is what was slow
  writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase "$*" in *" remote") : > ${quoted(marker)}; sleep "\${SLOW_REMOTE:-${DELAY}}";; esac\nexec ${quoted(real)} "$@"\n`);
  chmodSync(join(bin, 'git'), 0o755);
  process.env.PATH = `${bin}:${saved.PATH}`;
  process.env.EMINZO_GIT_TIMEOUT_MS = String(BOUND_MS);
  process.env.GIT_ALLOW_PROTOCOL = 'file'; // a fetch of the https remote fails at once: no network in this file
});
after(() => {
  process.env.PATH = saved.PATH;
  restore('EMINZO_GIT_TIMEOUT_MS', saved.ms);
  restore('EMINZO_ENGINE_GIT_TIMEOUT_MS', saved.engine);
  restore('GIT_ALLOW_PROTOCOL', saved.protocols);
});

const reachedRemote = () => { const hit = existsSync(marker); rmSync(marker, { force: true }); return hit; };

describe('a git that does not answer in time', () => {
  test('checkoutState says missing, never mismatch (the folder may well have the remote)', () => {
    reachedRemote();
    // the bound covers rev-parse too, so it is wide here (a loaded machine may be slow to start any git) and `remote` is slower still
    process.env.SLOW_REMOTE = '2';
    try {
      assert.deepEqual(checkoutState('acme/api', { 'acme/api': { path: checkout } }, { timeoutMs: 1000 }), { state: 'missing', path: null });
    } finally {
      delete process.env.SLOW_REMOTE;
    }
    assert.equal(reachedRemote(), true, 'git remote was called and was the slow one');
  });

  test('remoteFor throws instead of answering "no remote"', () => {
    assert.throws(() => remoteFor(checkout, 'acme/api'), (err) => err instanceof Refused && /did not answer/.test(err.message));
  });

  test('remoteFor with a longer bound finds the remote', () => {
    assert.equal(remoteFor(checkout, 'acme/api', { timeoutMs: 10000 }), 'origin');
  });

  test('contextBase falls back to the remote named by the entry ref, so one slow repository does not stop the others', () => {
    process.env.EMINZO_ENGINE_GIT_TIMEOUT_MS = String(BOUND_MS);
    try {
      const base = contextBase({ path: checkout, repo: 'acme/api', factory: 'not-installed' }, { ref: 'origin/main' });
      assert.equal(base.remote, 'origin');
      assert.equal(base.branch, 'main');
    } finally {
      restore('EMINZO_ENGINE_GIT_TIMEOUT_MS', saved.engine);
    }
  });

  test('the engine waits for a slow git: it reaches the fetch instead of reporting "no remote"', () => {
    for (const call of [
      () => repoBranch({ checkout, repo: 'acme/api', factory: false }),
      () => createRepoWorktree({ checkout, worktree: join(checkout, 'wt'), id: 'x', repo: 'acme/api', branch: 'main' }),
    ]) {
      assert.throws(call, (err) => err instanceof Refused && /^could not fetch origin in /.test(err.message));
    }
  });
});
