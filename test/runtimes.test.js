// Worker-first: what each agent runtime can do for the job worker, and how the orchestrator uses it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CAPABILITIES, RUNTIMES, capabilities, workerPlan } from '../factory/lib/runtimes.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const config = JSON.parse(readFileSync(join(repo, 'factory/config.json'), 'utf8'));

test('every configured provider has a runtime, and every runtime is a configured provider', () => {
  assert.deepEqual(Object.keys(RUNTIMES).sort(), Object.keys(config.providers).sort());
});

test('each runtime declares every capability as true, false or unverified', () => {
  for (const [name, runtime] of Object.entries(RUNTIMES)) {
    assert.deepEqual(Object.keys(runtime.capabilities).sort(), [...CAPABILITIES].sort(), name);
    for (const [cap, value] of Object.entries(runtime.capabilities)) {
      assert.ok([true, false, 'unverified'].includes(value), `${name}.${cap} = ${value}`);
    }
  }
});

test('an unverified capability counts as missing until a live probe confirms it', () => {
  assert.equal(RUNTIMES.codex.capabilities.continueSubagent, 'unverified');
  assert.equal(RUNTIMES.codex.capabilities.preToolHooks, 'unverified');
  const codex = capabilities('codex');
  assert.equal(codex.continueSubagent, false);
  assert.equal(codex.preToolHooks, false);
  assert.equal(codex.stopHooks, false);
  assert.equal(codex.parallel, true);
  assert.equal(capabilities('claude').continueSubagent, true);
});

test('a plan cannot be changed by its caller', () => {
  const plan = workerPlan('codex');
  assert.throws(() => { plan.compensations.push({ restriction: 'x', by: 'y' }); }, TypeError);
  assert.throws(() => { plan.compensations[0].by = ''; }, TypeError);
  assert.equal(workerPlan('codex').compensations.length, 3);
});

test('an unknown runtime is refused', () => {
  assert.throws(() => capabilities('gemini'), /unknown runtime: gemini/);
  assert.throws(() => workerPlan('gemini'), /unknown runtime: gemini/);
});

test('Claude Code keeps one worker session per job and guards it with hooks', () => {
  const plan = workerPlan('claude');
  assert.equal(plan.continue, 'send-message');
  assert.equal(plan.guards, 'hooks');
  assert.equal(plan.engineCheck, true);
  assert.deepEqual(plan.compensations, []);
});

test('without a verified way to continue, the worker is recreated with Resume: and the engine checks every stage', () => {
  const plan = workerPlan('codex');
  assert.equal(plan.continue, 'fresh-with-resume');
  assert.equal(plan.engineCheck, true);
});

test('a runtime without preventive hooks declares how each critical restriction is compensated', () => {
  const plan = workerPlan('codex');
  assert.equal(plan.guards, 'compensated');
  const restrictions = plan.compensations.map((c) => c.restriction).sort();
  assert.deepEqual(restrictions, ['no-source-writes-before-build', 'no-test-suite-in-build', 'stage-output-before-stop']);
  for (const c of plan.compensations) assert.ok(c.by.length > 0, `${c.restriction} names its compensation`);
});

test('the engine check is never optional, whatever the runtime can do', () => {
  for (const name of Object.keys(RUNTIMES)) assert.equal(workerPlan(name).engineCheck, true, name);
});

test('the test-only capability grant never applies outside a temp-dir fixture', async () => {
  const { spawnSync } = await import('node:child_process');
  const code = "import('./factory/lib/runtimes.js').then((m) => process.stdout.write(String(m.capabilities('codex').osSandbox)))";
  const env = { ...process.env, NODE_TEST_CONTEXT: 'child-v8', EMINZO_TEST_RUNTIME_CAPS: 'codex:osSandbox' };
  const run = (root) => spawnSync(process.execPath, ['-e', code], { cwd: process.cwd(), encoding: 'utf8', env: { ...env, FACTORY_ROOT: root } }).stdout;
  assert.equal(run(process.cwd()), 'false');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  assert.equal(run(mkdtempSync(join(tmpdir(), 'caps-'))), 'true');
  // No FACTORY_ROOT (the cwd is never the engine root), and a temp dir too short to mean anything, are never fixtures.
  const dir = mkdtempSync(join(tmpdir(), 'caps-'));
  const bare = { ...env };
  delete bare.FACTORY_ROOT;
  assert.equal(spawnSync(process.execPath, ['-e', code.replace('./factory', `${process.cwd()}/factory`)], { cwd: dir, encoding: 'utf8', env: bare }).stdout, 'false');
  assert.equal(spawnSync(process.execPath, ['-e', code], { cwd: process.cwd(), encoding: 'utf8', env: { ...env, FACTORY_ROOT: dir, TMPDIR: '/' } }).stdout, 'false');
});
