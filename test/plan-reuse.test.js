// Related repositories phase 5: `built by: own factory (reuse #N)` reuses an open delegated issue of that repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parsePlan, planSummary, validatePlan } from '../factory/lib/plan.js';

const spec = (line) => ['## Repositories', line, '2. web: consumes; use it; built by: this job', '', '## Contract', 'Additive.', ''].join('\n');
const ctx = { main: 'web', related: [{ name: 'api', factory: 'installed' }, { name: 'docs', factory: 'not-installed' }] };

test('parsePlan reads (reuse #N) after own factory and keeps the plain line as it was', () => {
  const plan = parsePlan(spec('1. api: provides; add the endpoint; built by: own factory (reuse #74)'));
  assert.deepEqual(plan.problems, []);
  assert.deepEqual(plan.repositories[0], { name: 'api', role: 'provides', changes: 'add the endpoint', builtBy: 'own-factory', reuse: 74 });
  const plain = parsePlan(spec('1. api: provides; add the endpoint; built by: own factory'));
  assert.deepEqual(plain.repositories[0], { name: 'api', role: 'provides', changes: 'add the endpoint', builtBy: 'own-factory' });
  assert.equal('reuse' in plain.repositories[0], false);
});

test('the reuse number may be spaced and followed by a period', () => {
  const plan = parsePlan(spec('1. api: provides; x; built by: own factory ( reuse #5 ).'));
  assert.equal(plan.repositories[0].reuse, 5);
});

test('a malformed reuse is a problem, never silently dropped', () => {
  for (const bad of ['(reuse 74)', '(reuse #)', '(reuse #x)', '(reuse #74, #75)']) {
    const plan = parsePlan(spec(`1. api: provides; x; built by: own factory ${bad}`));
    assert.equal(plan.problems.length, 1, bad);
  }
});

test('validatePlan: reuse #0 is invalid, and reuse only applies to own factory', () => {
  const zero = parsePlan(spec('1. api: provides; x; built by: own factory (reuse #0)'));
  assert.match(validatePlan(zero, ctx).join('\n'), /reuse #0/);
  const hosted = parsePlan(spec('1. docs: provides; x; built by: hosted job (reuse #3)'));
  assert.deepEqual(hosted.repositories.map((r) => r.name), ['web']);
  assert.equal(hosted.problems.length, 1);
  assert.deepEqual(validatePlan(parsePlan(spec('1. api: provides; x; built by: own factory (reuse #3)')), ctx), []);
});

test('planSummary keeps the reuse number', () => {
  const plan = parsePlan(spec('1. api: provides; x; built by: own factory (reuse #74)'));
  assert.equal(planSummary(plan).repositories[0].reuse, 74);
});
