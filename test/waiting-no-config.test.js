// waiting_on_people must answer for a factory with no factory/config.json (a fresh or empty factory): auto_merge then
// takes its default (on), and the config is read only when a multi-repository job waits for a merge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { waitingOnPeople } from '../factory/lib/state/queries.js';

const root = () => {
  const dir = mkdtempSync(join(tmpdir(), 'waiting-no-config-'));
  mkdirSync(join(dir, 'factory', 'jobs'), { recursive: true });
  return dir;
};

test('an empty factory with no config.json answers waiting_on_people with nothing to do', () => {
  const r = root();
  const out = waitingOnPeople(r);
  assert.equal(out.total, 0);
});

test('with no config.json, auto_merge defaults to on: the factory merges the main PR, a person merges the others', () => {
  const r = root();
  const id = '312-payment-history';
  mkdirSync(join(r, 'factory', 'jobs', id), { recursive: true });
  const job = {
    id, issue: 312, title: 'Mostrar el detalle del pago', stage: 'awaiting-merge', pr: 330, round: 1, max_rounds: 3,
    updated: '2026-11-30T10:00:00Z', started: '2026-11-30T09:00:00Z',
    plan: { repositories: [{ name: 'pagos-api', role: 'provides', changes: 'x' }, { name: 'tienda-web', role: 'consumes', changes: 'y' }], contract: true },
    repos: [
      { name: 'pagos-api', slug: 'acme/pagos-api', role: 'provides', changes: 'x', acs: ['AC-1'], pr: 76, merged: false },
      { name: 'tienda-web', slug: 'acme/tienda-web', main: true, role: 'consumes', changes: 'y', acs: ['AC-2'] },
    ],
  };
  writeFileSync(join(r, 'factory', 'jobs', id, 'job.json'), JSON.stringify(job));
  const out = waitingOnPeople(r);
  const merges = out.items.filter((i) => i.kind === 'merge');
  assert.deepEqual(merges.map((m) => m.repo), ['pagos-api'], 'only the related PR is a person\'s merge');
});
