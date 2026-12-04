// A job moving into build gets the dependencies the base check installs: the same prepare step (`checks.prepare` of
// config.json, else the install the lockfile names, `""` turns it off) and the same scrubbed environment, holding the
// machine-wide checks slot, bounded so the transition ends under an orchestrator's 10-minute shell limit. It runs while
// job.json `prepared` is absent or `pending`, never again after a final status. A failure only warns: the builder installs
// them itself. The worker prompt says the outcome in one `Dependencies` line. Real git and real `factory/bin/job`, fake gh.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { setup, ok, git, INTAKE } from './helpers/job-harness.js';
import { ID as REPOS_ID, setup as reposSetup, ok as reposOk } from './helpers/repos-job.js';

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

/** A new job at spec (its worktree exists), with a valid spec. */
async function atSpec(t) {
  t.issue(7);
  const id = ok(t, await t.job('new', '7'));
  t.write(id, 'intake.md', INTAKE('ACCEPT'));
  ok(t, await t.job(id, 'to', 'spec'));
  t.write(id, 'spec.md', '# Spec\n\n## Acceptance criteria\n- AC-1: it works.\n');
  return id;
}

/** The job at spec moved to build; returns the transition's result. */
async function toBuild(t, id) {
  const res = await t.job(id, 'to', 'build');
  ok(t, res);
  return res;
}

const prompt = async (t, id) => (await t.job(id, 'prompt')).stdout;
const lines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
const setPrepared = (t, id, prepared) => t.write(id, 'job.json', JSON.stringify({ ...t.json(id), prepared }, null, 2));
const counting = (f) => `echo ran >> '${join(f.dir, 'prepare.log')}'`;

describe('the prepare step when a job moves to build', { concurrency: 2 }, () => {
  test('runs once at the first move to build, not at intake, in the worktree, without the factory variables or the machine tokens', async () => {
    let log;
    let command;
    const t = rootWith((f) => {
      log = join(f.dir, 'prepare.log');
      command = `printf '%s|%s|%s\\n' "$PWD" "\${FACTORY_ROOT-unset}" "\${GH_TOKEN-unset}" >> '${log}'`;
      return command;
    });
    t.env.GH_TOKEN = 'not-for-the-install';
    const id = await atSpec(t);
    assert.deepEqual(lines(log), [], 'the spec stage needs no dependencies');
    assert.equal(t.json(id).prepared, undefined);
    await toBuild(t, id);
    const job = t.json(id);
    const ran = lines(log);
    assert.equal(ran.length, 1, ran.join('\n'));
    const [pwd, factoryRoot, token] = ran[0].split('|');
    assert.equal(realpathSync(pwd), realpathSync(job.worktree));
    assert.equal(factoryRoot, 'unset');
    assert.equal(token, 'unset');
    assert.equal(job.prepared.status, 'ok');
    assert.equal(job.prepared.command, command);
    assert.equal(job.prepared.dirty, undefined);
    assert.match(await prompt(t, id), /^Dependencies: installed with printf /m);
  });

  test('a pending install (a transition stopped during it) runs again at the next move to build', async () => {
    const t = rootWith(counting);
    const id = await atSpec(t);
    setPrepared(t, id, { status: 'pending' });
    assert.match(await prompt(t, id), /^Dependencies: not installed: the install did not finish$/m);
    await toBuild(t, id);
    assert.equal(lines(join(t.dir, 'prepare.log')).length, 1);
    assert.equal(t.json(id).prepared.status, 'ok');
  });

  test('a final status never runs again (a rework round back to build keeps it)', async () => {
    const t = rootWith(counting);
    const id = await atSpec(t);
    const earlier = { status: 'failed', command: 'earlier', reason: 'exit 1' };
    setPrepared(t, id, earlier);
    await toBuild(t, id);
    assert.deepEqual(lines(join(t.dir, 'prepare.log')), []);
    assert.deepEqual(t.json(id).prepared, earlier);
  });

  test('checks.prepare "" turns it off', async () => {
    const t = rootWith('');
    const id = await atSpec(t);
    await toBuild(t, id);
    assert.deepEqual(t.json(id).prepared, { status: 'off', command: null });
    assert.match(await prompt(t, id), /^Dependencies: off \(checks\.prepare is ""\)$/m);
  });

  test('a failed install warns, never blocks, and the prompt says the dependencies are not installed', async () => {
    const t = rootWith('echo boom >&2; exit 7');
    const id = await atSpec(t);
    const res = await toBuild(t, id);
    assert.match(res.stderr, /^warning: could not install the dependencies in .*: echo boom >&2; exit 7 failed \(exit 7\)/m);
    const job = t.json(id);
    assert.equal(job.stage, 'build');
    assert.equal(job.prepared.status, 'failed');
    assert.equal(job.prepared.reason, 'exit 7');
    assert.match(await prompt(t, id), /^Dependencies: not installed: echo boom >&2; exit 7 failed \(exit 7\)$/m);
  });

  test('an install past its timeout is stopped and recorded as timed out', async () => {
    const t = rootWith('exec sleep 20');
    t.env.FACTORY_JOB_PREPARE_TIMEOUT_MS = '300';
    const id = await atSpec(t);
    const started = Date.now();
    const res = await toBuild(t, id);
    assert.ok(Date.now() - started < 15_000, 'the transition does not wait for the install');
    assert.match(res.stderr, /failed \(timed out\)/);
    assert.equal(t.json(id).stage, 'build');
    assert.equal(t.json(id).prepared.reason, 'timed out');
    assert.match(await prompt(t, id), /^Dependencies: not installed: exec sleep 20 failed \(timed out\)$/m);
  });

  test('the install holds the checks slot as `prepare` and releases it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'prepare-slot-'));
    const lock = join(dir, 'checks.lock');
    const seen = join(dir, 'seen');
    const t = rootWith(`cat '${lock}' > '${seen}'`);
    Object.assign(t.env, { EMINZO_CHECKS_LOCK: lock, EMINZO_CHECKS_POLL_MS: '30' });
    const id = await atSpec(t);
    await toBuild(t, id);
    const held = JSON.parse(readFileSync(seen, 'utf8'));
    assert.equal(held.kind, 'prepare');
    assert.equal(held.job, id);
    assert.equal(existsSync(lock), false, 'released');
    assert.equal(t.json(id).prepared.status, 'ok');
  });

  test('a busy slot past the wait records machine busy, installs nothing and leaves the holder alone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'prepare-slot-'));
    const lock = join(dir, 'checks.lock');
    const holder = JSON.stringify({ pid: process.pid, repository: 'other/repo', job: '007-other', kind: 'gate', started: new Date().toISOString() });
    writeFileSync(lock, holder);
    const t = rootWith(counting);
    Object.assign(t.env, { EMINZO_CHECKS_LOCK: lock, EMINZO_CHECKS_POLL_MS: '30', FACTORY_JOB_PREPARE_WAIT_MS: '300' });
    const id = await atSpec(t);
    const res = await toBuild(t, id);
    assert.match(res.stderr, /failed \(machine busy\)/);
    assert.deepEqual(lines(join(t.dir, 'prepare.log')), []);
    assert.equal(t.json(id).prepared.status, 'failed');
    assert.equal(t.json(id).prepared.reason, 'machine busy');
    assert.equal(readFileSync(lock, 'utf8'), holder);
    assert.match(await prompt(t, id), /^Dependencies: not installed: .* failed \(machine busy\)$/m);
  });

  test('files the install left in the worktree are recorded and named, never cleaned', async () => {
    const t = rootWith('touch made-by-install.txt && echo x >> app.txt');
    const id = await atSpec(t);
    await toBuild(t, id);
    const job = t.json(id);
    assert.equal(job.prepared.status, 'ok');
    assert.deepEqual([...job.prepared.dirty].sort(), ['app.txt', 'made-by-install.txt']);
    assert.ok(existsSync(join(job.worktree, 'made-by-install.txt')), 'not cleaned');
    assert.match(await prompt(t, id), /^Dependencies: installed with .*; the install changed (app\.txt, made-by-install\.txt|made-by-install\.txt, app\.txt): never commit them$/m);
  });

  test('a repository with nothing to install records none and the prompt has no Dependencies line', async () => {
    const t = setup();
    const id = await atSpec(t);
    await toBuild(t, id);
    assert.deepEqual(t.json(id).prepared, { status: 'none', command: null });
    assert.doesNotMatch(await prompt(t, id), /^Dependencies/m);
  });
});

test('a job with several repositories labels the line as the main repository', () => {
  const t = reposSetup();
  const configFile = join(t.root, 'factory/config.json');
  const config = JSON.parse(readFileSync(configFile, 'utf8'));
  writeFileSync(configFile, JSON.stringify({ ...config, checks: { ...config.checks, prepare: 'true' } }, null, 2));
  reposOk(t.job(REPOS_ID, 'to', 'build'));
  assert.equal(t.json().prepared.status, 'ok');
  const out = reposOk(t.job(REPOS_ID, 'prompt'));
  assert.match(out, /^Dependencies \(main repository\): installed with true$/m);
  assert.doesNotMatch(out, /^Dependencies: /m);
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
