// The base check by hand shows its progress on stderr (steps, activity, total time) and stops clean on SIGINT/SIGTERM.
// stdout and the exit codes 0/1/3 are the ones they always were. Real git and real processes, no GitHub.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { baseFixture, GIT_ENV, GREEN } from './helpers/base-harness.js';

Object.assign(process.env, GIT_ENV);
const { progressReporter } = await import('../factory/lib/progress.js');
const { checkBase } = await import('../factory/lib/base.js');

const slotFile = () => join(mkdtempSync(join(tmpdir(), 'base-progress-')), 'checks.lock');
const slotEnv = (file, wait = '300') => ({ EMINZO_CHECKS_LOCK: file, EMINZO_CHECKS_WAIT_MS: wait, EMINZO_CHECKS_POLL_MS: '30' });
const busy = (job = '042-x') => JSON.stringify({ pid: process.pid, repository: 'other/repo', job, kind: 'gate', started: new Date().toISOString() });
const waitFor = async (fn, ms = 10_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 25)); }
  throw new Error('timed out waiting');
};
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('AC-1: without a TTY stderr has one line per step, in order', () => {
  const t = baseFixture({ checks: GREEN, config: { checks: { prepare: 'echo installing' } } });
  const res = t.base([], slotEnv(slotFile()));
  assert.equal(res.status, 0, res.stderr);
  const lines = res.stderr.split('\n').filter(Boolean);
  const wanted = [/^base: fetching origin$/, new RegExp(`^base: checking origin/main at ${t.tip().slice(0, 12)}$`), /^base: preparing \.worktrees\/\.base$/, /^base: installing dependencies \(echo installing\)$/, /^base: running factory\/checks\.sh \(limit 30 min\)$/];
  let at = -1;
  for (const re of wanted) {
    const found = lines.findIndex((l, i) => i > at && re.test(l));
    assert.ok(found > at, `${re} in order in:\n${res.stderr}`);
    at = found;
  }
});

test('AC-1: a busy slot names its holder and control characters never reach stderr', () => {
  const file = slotFile();
  writeFileSync(file, busy('a\u001b[31mb'));
  const t = baseFixture({ config: { checks: { prepare: 'echo \u001b[2Jhi' } } });
  const res = t.base([], slotEnv(file));
  assert.equal(res.status, 3, res.stdout + res.stderr);
  assert.match(res.stderr, /^base: waiting for the checks slot \(held by other\/repo a ?\[31mb since /m);
  assert.match(res.stderr, /^base: installing dependencies \(echo +\[2Jhi\)$/m);
  assert.equal(res.stderr.includes('\u001b'), false);
});

test('AC-1: a base lock held by a live process says it waits for another run', () => {
  const t = baseFixture({ checks: GREEN, config: { checks: { prepare: '' } } });
  const dir = join(t.root, 'factory/jobs/.base');
  const res0 = t.base(); // creates the private state folder
  assert.equal(res0.status, 0, res0.stderr);
  writeFileSync(join(dir, 'lock'), JSON.stringify({ pid: process.pid, started: new Date().toISOString() }));
  const res = t.base();
  assert.equal(res.status, 3, res.stdout + res.stderr);
  assert.match(res.stderr, /^base: waiting for another base check to finish \(pid \d+\)$/m);
});

test('AC-2: a long step prints a heartbeat with the step and the time, and the last line is done in', () => {
  const t = baseFixture({ checks: '#!/bin/sh\nsleep 1\nexit 0\n', config: { checks: { prepare: '' } } });
  const res = t.base([], { ...slotEnv(slotFile()), FACTORY_BASE_HEARTBEAT_MS: '150' });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stderr, /^base: still running factory\/checks\.sh · \d+s$/m);
  assert.equal(/[\u001b\r]/.test(res.stderr), false);
  const lines = res.stderr.split('\n').filter(Boolean);
  assert.match(lines.at(-1), /^base: done in \d+s$/);
});

test('AC-3: on a TTY one line is redrawn with the growing time and erased before any other line', () => {
  mock.timers.enable({ apis: ['setInterval', 'Date'] });
  try {
    const writes = [];
    const stream = { isTTY: true, write: (s) => { writes.push(s); return true; } };
    const r = progressReporter({ stream, frameMs: 100, heartbeatMs: 30_000, now: () => Date.now() });
    r.step({ step: 'checks', limitMinutes: 30 });
    mock.timers.tick(1000);
    mock.timers.tick(2000);
    const frames = writes.filter((w) => w.includes('running factory/checks.sh') && w.startsWith('\r'));
    assert.ok(frames.length >= 10, 'several frames');
    assert.match(frames.at(-1), /3s/);
    assert.match(frames.find((f) => /1s/.test(f)), /1s/);
    for (const f of frames) assert.equal(f.includes('\n'), false, 'one line');
    for (const next of [() => r.step({ step: 'worktree', path: 'x' }), () => r.line('warning from the worker'), () => r.done(5000)]) {
      mock.timers.tick(100); // a frame is on screen
      const before = writes.length;
      next();
      assert.equal(writes[before], '\r\u001b[2K', 'the spinner line is erased first');
      assert.equal(writes[before + 1].startsWith('\r'), false);
      r.step({ step: 'install', command: 'npm ci' }); // back to a long step for the next round
    }
    r.close();
    const after = writes.length;
    mock.timers.tick(1000);
    assert.equal(writes.length, after, 'closed: no more writes');
  } finally {
    mock.timers.reset();
  }
});

test('AC-4: stdout and the exit code are the same with and without --quiet; --quiet leaves no progress line', () => {
  const cases = [
    { name: 'PASS', make: () => baseFixture({ checks: GREEN, config: { checks: { prepare: '' } } }), env: () => ({}), code: 0, out: /^base: PASS [0-9a-f]{12}\nreport: factory\/jobs\/\.base\/[0-9a-f]{12}\/checks\.md\n$/ },
    { name: 'FAIL', make: () => baseFixture({ checks: '#!/bin/sh\nexit 1\n', config: { checks: { prepare: '' } } }), env: () => ({}), code: 1, out: /^base: FAIL [0-9a-f]{12}: .*\nreport: .*\n$/ },
    { name: 'UNKNOWN', make: () => baseFixture({ config: { checks: { prepare: 'exit 7' } } }), env: () => ({}), code: 3, out: /^base: UNKNOWN [0-9a-f]{12}: the prepare step failed \(exit 7\)\nreport: .*\n$/ },
    { name: 'WAITING', make: () => baseFixture({ config: { checks: { prepare: '' } } }), env: () => { const f = slotFile(); writeFileSync(f, busy()); return slotEnv(f); }, code: 3, out: /^base: WAITING [0-9a-f]{12}: the checks slot is held by other\/repo 042-x since .*\n$/ },
  ];
  for (const c of cases) {
    const loud = c.make().base([], c.env());
    const quiet = c.make().base(['--quiet'], c.env());
    assert.equal(loud.status, c.code, `${c.name}: ${loud.stderr}`);
    assert.equal(quiet.status, c.code, `${c.name}: ${quiet.stderr}`);
    assert.match(loud.stdout, c.out, c.name);
    assert.match(quiet.stdout, c.out, c.name);
    assert.match(loud.stderr, /^base: done in /m, c.name);
    assert.equal(quiet.stderr, '', `${c.name}: --quiet writes no progress`);
  }
  const t = baseFixture({ checks: GREEN });
  for (const args of [['--verbose'], ['--quiet', 'x'], ['x']]) {
    const res = t.base(args);
    assert.equal(res.status, 2);
    assert.match(res.stderr, /^usage: base/);
  }
});

for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  test(`AC-5: ${signal} while the checks run stops them, frees the locks, saves nothing`, async () => {
    const file = slotFile();
    const t = baseFixture({ checks: '#!/bin/sh\necho $$ > "$FACTORY_ROOT/checks.pid"\nsleep 60\n', config: { checks: { prepare: '' } } });
    const run = t.baseAsync([], slotEnv(file, '5000'));
    const pidFile = join(t.root, 'checks.pid');
    await waitFor(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim());
    const checksPid = Number(readFileSync(pidFile, 'utf8').trim());
    assert.ok(existsSync(file), 'the slot is held while the checks run');
    run.child.kill(signal);
    const res = await run.done;
    assert.equal(res.status, code, res.stderr);
    assert.equal(res.stdout, '');
    assert.match(res.stderr, /^base: stopped; nothing was saved$/m);
    await waitFor(() => !alive(checksPid), 5000);
    assert.equal(existsSync(join(t.root, 'factory/jobs/.base/lock')), false);
    assert.equal(existsSync(file), false);
    assert.equal(existsSync(join(t.root, 'factory/jobs/.base/state.json')), false, 'nothing recorded');
  });
}

test('AC-5: a signal while waiting for a slot another process holds leaves that slot alone and frees the base lock', async () => {
  const file = slotFile();
  const holder = busy();
  writeFileSync(file, holder);
  const t = baseFixture({ config: { checks: { prepare: '' } } });
  const run = t.baseAsync([], slotEnv(file, '60000'));
  await waitFor(() => /waiting for the checks slot/.test(run.seen().stderr));
  assert.ok(existsSync(join(t.root, 'factory/jobs/.base/lock')), 'the base lock is held while it waits');
  run.child.kill('SIGINT');
  const res = await run.done;
  assert.equal(res.status, 130, res.stderr);
  assert.equal(res.stdout, '');
  assert.equal(readFileSync(file, 'utf8'), holder, 'the holder keeps its slot');
  assert.equal(existsSync(join(t.root, 'factory/jobs/.base/lock')), false);
});

test('AC-6: checkBase without progress writes no progress line and answers as before', () => {
  const t = baseFixture({ checks: GREEN, config: { checks: { prepare: '' } } });
  process.env.FACTORY_ROOT = t.root;
  const written = [];
  const original = process.stderr.write;
  process.stderr.write = (chunk, ...rest) => { written.push(String(chunk)); return typeof rest.at(-1) === 'function' ? rest.at(-1)() : true; };
  let result;
  try {
    result = checkBase(t.root, { job: '001-x', fresh: true });
  } finally {
    process.stderr.write = original;
  }
  assert.equal(result.status, 'PASS');
  assert.deepEqual(written, []);
  assert.equal(existsSync(join(t.root, 'factory/jobs/.base/lock')), false);
  assert.equal(t.state().full.status, 'PASS');
});
