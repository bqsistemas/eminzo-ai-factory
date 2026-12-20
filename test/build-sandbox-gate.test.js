// The engine never starts the build stage where no verified OS sandbox applies: a runtime whose `osSandbox` capability is not true
// (Codex, until a per-subagent sandbox is verified with a live model run) is refused entering build and when asked for a build worker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { checkSandbox } from '../factory/lib/sandbox.js';

import { INTAKE, ok, refused, repo, setup } from './helpers/job-harness.js';

async function atSpec(provider) {
  const t = setup();
  t.issue(7, { title: 'Cart' });
  const id = ok(t, await t.job('new', '7', ...(provider ? ['--provider', provider] : [])));
  t.write(id, 'intake.md', INTAKE('ACCEPT'));
  ok(t, await t.job(id, 'to', 'spec'));
  t.write(id, 'spec.md', '# Spec: Cart\n\n## Acceptance criteria\n- AC-1: it works.\n');
  return { t, id };
}

// The codex tests of the rest of the suite run with the capability granted (test/helpers/job-harness.js); these two take it away.
test('a codex job is refused entering build, with the reason, and nothing changes', async () => {
  const { t, id } = await atSpec('codex');
  t.env.EMINZO_TEST_RUNTIME_CAPS = '';
  const before = t.raw(id);
  const res = await t.job(id, 'to', 'build');
  assert.equal(res.status, 1);
  assert.match(res.stderr, /^refused: build needs a verified OS sandbox for codex; see docs\/worker-first\/audit\.md Isolation/m);
  assert.equal(t.raw(id), before);
  await refused(t, id, 'to', 'build');
});

test('a claude job enters build, and its build worker is answered', async () => {
  const { t, id } = await atSpec('claude');
  ok(t, await t.job(id, 'to', 'build'));
  assert.equal(t.json(id).stage, 'build');
  assert.equal((await t.job(id, 'worker')).status, 0);
});

test('a job already at build on a runtime without the sandbox gets no worker', async () => {
  const { t, id } = await atSpec('claude');
  ok(t, await t.job(id, 'to', 'build'));
  t.env.EMINZO_TEST_RUNTIME_CAPS = '';
  const job = t.json(id);
  job.provider = 'codex';
  t.write(id, 'job.json', JSON.stringify(job));
  const res = await t.job(id, 'worker');
  assert.equal(res.status, 1);
  assert.match(res.stderr, /build needs a verified OS sandbox for codex/);
});

// The declared capability is not enough: the engine runs the same adapter probe the build hook runs, and refuses when it fails.
test('the probe of an OS without a sandbox fails with its reason', () => {
  const policy = { writable: [], artifacts: [], readonly: [] };
  assert.match(checkSandbox(policy, process.cwd(), { platform: 'win32' }).reason, /no OS sandbox is available on win32/);
  assert.match(checkSandbox(policy, process.cwd(), { platform: 'linux', tool: { reason: 'bwrap (bubblewrap) is not installed' } }).reason, /bwrap/);
});

test('a claude job whose OS sandbox cannot run is refused entering build and gets no build worker, naming the probe reason', { skip: process.platform !== 'darwin' }, async () => {
  // A sandbox-exec cannot start inside another one: the probe fails, as it would on a machine whose sandbox is missing or blocked.
  const { t, id } = await atSpec('claude');
  const bin = join(repo, 'factory/bin/job');
  const inside = (...args) => spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', bin, ...args], { cwd: t.root, env: t.env, encoding: 'utf8' });
  const before = t.raw(id);
  const res = inside(id, 'to', 'build');
  assert.equal(res.status, 1, res.stderr);
  assert.match(res.stderr, /^refused: build needs a verified OS sandbox for claude: the sandbox probe could not run a command.*(the engine may itself be running inside a sandbox: .*); see docs\/worker-first\/audit\.md Isolation/m);
  assert.equal(t.raw(id), before);
  ok(t, await t.job(id, 'to', 'build'));
  assert.match(inside(id, 'worker').stderr, /build needs a verified OS sandbox for claude: /);
});

test('codex jobs cannot be created or switched to while its OS sandbox is unverified', async () => {
  const t = setup();
  t.env.EMINZO_TEST_RUNTIME_CAPS = '';
  t.issue(7, { title: 'Cart' });
  const msg = /^refused: codex cannot build yet: its OS sandbox is not verified; see docs\/worker-first\/audit\.md Isolation/m;
  assert.match((await t.job('new', '7', '--provider', 'codex')).stderr, msg);
  const jobs = join(t.root, 'factory/jobs');
  assert.deepEqual(existsSync(jobs) ? readdirSync(jobs) : [], [], 'no job is left behind');
  const id = ok(t, await t.job('new', '7'));
  assert.match((await t.job(id, 'provider', 'codex')).stderr, msg);
  assert.equal(t.json(id).provider ?? 'claude', 'claude');
  t.env.EMINZO_TEST_RUNTIME_CAPS = 'codex:osSandbox';
  ok(t, await t.job(id, 'provider', 'codex'));
});

test('a failing spec close check is reported before the sandbox probe', { skip: process.platform !== 'darwin' }, async () => {
  const { t, id } = await atSpec('claude');
  t.write(id, 'spec.md', 'junk\n');
  const res = spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', join(repo, 'factory/bin/job'), id, 'to', 'build'], { cwd: t.root, env: t.env, encoding: 'utf8' });
  assert.equal(res.status, 1);
  assert.doesNotMatch(res.stderr, /OS sandbox/);
});

test('the refusals name the way out: provider claude for a job at build, --provider claude for a default codex', async () => {
  const { t, id } = await atSpec('claude');
  ok(t, await t.job(id, 'to', 'build'));
  t.env.EMINZO_TEST_RUNTIME_CAPS = '';
  const job = t.json(id);
  job.provider = 'codex';
  t.write(id, 'job.json', JSON.stringify(job));
  assert.match((await t.job(id, 'worker')).stderr, new RegExp(`job ${id} provider claude`));
  t.issue(9, { title: 'Other' });
  writeFileSync(join(t.root, 'factory/config.local.json'), JSON.stringify({ default_provider: 'codex' }));
  assert.match((await t.job('new', '9')).stderr, /default provider is codex: pass --provider claude/);
});
