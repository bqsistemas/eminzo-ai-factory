// The numbers and the name of the header: factory/header-stats.js (moved here from the Office module).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeAgents } from '../factory/activity.js';
import { brandName, costStatParts, formatCost, headerStats, waitingStats } from '../factory/header-stats.js';

const job = (id, stage, extra = {}) => ({ id, stage, issue: Number(id.replace(/\D/g, '')) || undefined, started: '2026-01-01T00:00:00Z', ...extra });

test('headerStats counts jobs, running, agents and valid costs', () => {
  const jobs = [
    job('j1', 'intake', { cost_usd: 1.5 }), job('j2', 'needs-info', { cost_usd: -3 }), job('j3', 'build', { cost_usd: '9' }),
    job('j4', 'review', { reviews: { ux: 'pending', code: 'pending', ui: 'PASS' }, cost_usd: 0.5 }),
    job('j5', 'merging'), job('j6', 'awaiting-merge'), job('j7', 'merged', { cost_usd: 1 }), job('j8', 'bogus'),
  ];
  const s = headerStats(jobs);
  assert.equal(s.total, 8);
  assert.equal(s.running, 6);
  assert.equal(s.agents, jobs.reduce((n, j) => n + activeAgents(j).length, 0));
  assert.equal(s.cost, 3);
  assert.deepEqual(headerStats(null), { total: 0, running: 0, agents: 0, cost: 0 });
  assert.equal(formatCost(3.149), '$3.15');
});

test('a spec-review job is parked, not running', () => {
  assert.equal(headerStats([{ stage: 'spec-review' }]).running, 0);
});

test('waitingStats counts the four stages that wait for a person and names the lane to jump to', () => {
  assert.deepEqual(waitingStats([]), { count: 0, lane: null });
  assert.deepEqual(waitingStats(null), { count: 0, lane: null });
  const jobs = [job('j1', 'build'), job('j2', 'merged'), job('j3', 'rejected'), job('j4', 'awaiting-merge'), job('j5', 'spec-review'), job('j6', 'needs-info')];
  assert.deepEqual(waitingStats(jobs), { count: 3, lane: 'needs-info' }, 'the first waiting lane of the board');
  assert.deepEqual(waitingStats([...jobs, job('j7', 'needs-human')]), { count: 4, lane: 'needs-human' }, 'needs human wins');
  assert.deepEqual(waitingStats([job('j1', 'awaiting-merge'), null, 5]), { count: 1, lane: 'awaiting-merge' });
});

test('costStatParts: compact parts only for a positive cost with unavailable jobs', () => {
  assert.equal(costStatParts(2, 0), null);
  assert.equal(costStatParts(0, 3), null);
  assert.equal(costStatParts(5, 2).value, '$5.00 + 2 N/A');
  assert.equal(costStatParts(2, 1).title, '1 job with unavailable cost');
});

test('brandName: the main repository of the product, else the open repository, else the fallback', () => {
  const info = { main: 'acme/tienda-web', repositories: [{ repo: 'acme/tienda-web', name: 'tienda-web' }, { repo: 'acme/pagos-api', name: 'pagos-api' }] };
  assert.equal(brandName(info, 'https://github.com/acme/other', 'AI Software Factory'), 'tienda-web');
  assert.equal(brandName({ main: 'acme/docs', repositories: [{ repo: 'acme/docs' }] }, null, 'x'), 'docs');
  assert.equal(brandName(null, 'https://github.com/acme/pagos-api.git', 'AI Software Factory'), 'pagos-api');
  assert.equal(brandName(null, 'acme/pagos-api/', 'AI Software Factory'), 'pagos-api');
  assert.equal(brandName({ main: 'acme/x', repositories: [] }, undefined, 'AI Software Factory'), 'AI Software Factory');
  assert.equal(brandName(undefined, '', 'AI Software Factory'), 'AI Software Factory');
});
