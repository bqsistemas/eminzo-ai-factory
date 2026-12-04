// A job's new worktree gets the dependencies the base check installs: the same prepare step (`checks.prepare` of
// config.json, else the install the lockfile names, `""` turns it off), the same scrubbed environment and timeout.
// A failure only warns: the builder installs them itself. job.json `prepared` records the outcome and the worker
// prompt says it in one `Dependencies:` line. Real git and real `factory/bin/job`, fake gh.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { setup, ok, git, INTAKE } from './helpers/job-harness.js';

const { worktreePrepare } = await import('../factory/lib/base.js');

/**
 * A job root whose config.json sets `checks.prepare` (left out when `prepare` is undefined), committed and pushed.
 * `prepare` may be a function of the fixture, for a command that writes into its folder.
 */
function rootWith(prepare) {
  const t = setup();
  if (typeof prepare === 'function') prepare = prepare(t);
  const config = JSON.parse(readFileSync(join(t.root, 'factory/config.json'), 'utf8'));
  if (prepare !== undefined) config.checks = { ...config.checks, prepare };
  writeFileSync(join(t.root, 'factory/config.json'), JSON.stringify(config, null, 2));
  git(t.root, 'commit', '-qam', 'chore: prepare');
  git(t.root, 'push', '-q', 'origin', 'main');
  git(t.root, 'fetch', '-q', 'origin');
  return t;
}

/** A new job accepted at intake: `to spec` creates its worktree. Returns the id and the transition's result. */
async function accepted(t, { before } = {}) {
  t.issue(7);
  const id = ok(t, await t.job('new', '7'));
  t.write(id, 'intake.md', INTAKE('ACCEPT'));
  if (before) before(id);
  const res = await t.job(id, 'to', 'spec');
  ok(t, res);
  return { id, res };
}

const prompt = async (t, id) => (await t.job(id, 'prompt')).stdout;
const lines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);

describe('the prepare step in a job worktree', { concurrency: true }, () => {
  test('runs once in a new worktree, without the factory variables or the machine tokens, and the prompt says it', async () => {
    let log;
    let command;
    const t = rootWith((f) => {
      log = join(f.dir, 'prepare.log');
      command = `printf '%s|%s|%s\\n' "$PWD" "\${FACTORY_ROOT-unset}" "\${GH_TOKEN-unset}" >> '${log}'`;
      return command;
    });
    t.env.GH_TOKEN = 'not-for-the-install';
    const { id } = await accepted(t);
    const job = t.json(id);
    const ran = lines(log);
    assert.equal(ran.length, 1, ran.join('\n'));
    const [pwd, factoryRoot, token] = ran[0].split('|');
    assert.equal(realpathSync(pwd), realpathSync(job.worktree));
    assert.equal(factoryRoot, 'unset');
    assert.equal(token, 'unset');
    assert.equal(job.prepared.status, 'ok');
    assert.equal(job.prepared.command, command);
    assert.match(await prompt(t, id), /^Dependencies: installed with printf /m);

    t.write(id, 'spec.md', '# Spec\n\n## Acceptance criteria\n- AC-1: it works.\n');
    ok(t, await t.job(id, 'to', 'build'));
    assert.equal(lines(log).length, 1, 'the worktree already exists: no second install');
  });

  test('an existing worktree is left alone: nothing runs and nothing is recorded', async () => {
    let log;
    const t = rootWith((f) => { log = join(f.dir, 'prepare.log'); return `echo ran >> '${log}'`; });
    const { id } = await accepted(t, {
      before: (jobId) => git(t.root, 'worktree', 'add', '-q', join(t.root, '.worktrees', jobId), '-b', `factory/${jobId}`, 'origin/main'),
    });
    assert.deepEqual(lines(log), []);
    assert.equal(t.json(id).prepared, undefined);
    assert.doesNotMatch(await prompt(t, id), /^Dependencies:/m);
  });

  test('checks.prepare "" turns it off', async () => {
    const t = rootWith('');
    const { id } = await accepted(t);
    assert.deepEqual(t.json(id).prepared, { status: 'off', command: null });
    assert.match(await prompt(t, id), /^Dependencies: off \(checks\.prepare is ""\)$/m);
  });

  test('a failed install warns, never blocks, and the prompt says the dependencies are not installed', async () => {
    const t = rootWith('echo boom >&2; exit 7');
    const { id, res } = await accepted(t);
    assert.match(res.stderr, /^warning: could not install the dependencies in .*: echo boom >&2; exit 7 failed \(exit 7\)/m);
    const job = t.json(id);
    assert.equal(job.stage, 'spec');
    assert.equal(job.prepared.status, 'failed');
    assert.equal(job.prepared.reason, 'exit 7');
    assert.match(await prompt(t, id), /^Dependencies: not installed: echo boom >&2; exit 7 failed \(exit 7\)$/m);
  });

  test('a repository with nothing to install records none and the prompt has no Dependencies line', async () => {
    const t = setup();
    const { id } = await accepted(t);
    assert.deepEqual(t.json(id).prepared, { status: 'none', command: null });
    assert.doesNotMatch(await prompt(t, id), /^Dependencies:/m);
  });
});

test('worktreePrepare: the command a job worktree runs, from config.json and the files at its root', () => {
  const none = { checks: {} };
  assert.deepEqual(worktreePrepare(none, ['package.json', 'package-lock.json']), { command: 'npm ci --prefer-offline --no-audit --no-fund', custom: false });
  assert.deepEqual(worktreePrepare(none, ['package.json', 'pnpm-lock.yaml']), { command: 'pnpm install --frozen-lockfile --prefer-offline', custom: false });
  assert.deepEqual(worktreePrepare(none, ['package.json', 'yarn.lock', '.yarnrc.yml']), { command: 'yarn install --immutable', custom: false });
  assert.deepEqual(worktreePrepare(none, ['package.json', 'bun.lock']), { command: 'bun install --frozen-lockfile', custom: false });
  // npm without a lockfile writes one into the branch: not run, and the prompt says why.
  const unlocked = worktreePrepare(none, ['package.json']);
  assert.equal(unlocked.status, 'none');
  assert.match(unlocked.reason, /no lockfile/);
  assert.deepEqual(worktreePrepare(none, ['go.mod', 'go.sum']), { status: 'none', command: null });
  assert.deepEqual(worktreePrepare({}, ['README.md']), { status: 'none', command: null });
  assert.deepEqual(worktreePrepare({ checks: { prepare: '' } }, ['package.json', 'package-lock.json']), { status: 'off', command: null });
  assert.deepEqual(worktreePrepare({ checks: { prepare: '  make deps  ' } }, []), { command: 'make deps', custom: true });
});
