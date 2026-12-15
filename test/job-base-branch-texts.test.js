// AC-6: the engine's own texts name the configured base branch, not `main`.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { redBase } from './helpers/red-base-harness.js';
import { useDevBase } from './helpers/base-dev.js';

test('AC-6: a factory:base-fix job on base origin/dev says it fixes dev, never main', async () => {
  const t = redBase();
  useDevBase(t);
  const id = await t.gated(8, { labels: ['factory', 'factory:base-fix'] });
  const res = await t.base(id);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), 'own: this job fixes dev (factory:base-fix)');
  assert.ok(!/\bmain\b/.test(res.stdout));
  assert.equal(t.json(id).base_check.reason, 'this job fixes dev (factory:base-fix)');
});
