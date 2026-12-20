// Prices moved to the general config: `eminzo doctor` warns once when a repository's factory/config.json still has them.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { checks } from '../cli/src/doctor.js';
import { tempDir } from './helpers/tmp.js';

function doctorFor(config) {
  const root = tempDir('legacy-prices-');
  mkdirSync(join(root, 'factory'), { recursive: true });
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ engine: '0.3.x', ...config }));
  const home = tempDir('legacy-prices-home-');
  return checks({ version: '0.3.1', home, env: { ...process.env, FACTORY_ROOT: root, HOME: home, USERPROFILE: home }, cwd: root }).results.filter((r) => r.id === 'legacy_prices');
}

test('doctor: legacy prices in the repository config warn once and say where they moved', () => {
  const found = doctorFor({ prices: { opus: {} }, providers: { codex: { prices: {} } } });
  assert.equal(found.length, 1);
  assert.equal(found[0].level, 'warn');
  assert.match(found[0].detail, /prices, providers\.codex\.prices/);
  assert.match(found[0].detail, /~\/\.eminzo\/config\.json/);
  assert.match(found[0].detail, /ignores/);
});

test('doctor: a repository config without prices adds no check', () => {
  assert.deepEqual(doctorFor({}), []);
});

test('job sync warns once on stderr when the repository config still has prices, and ignores them', async () => {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const { tempHomeEnv } = await import('./helpers/temp-home.js');
  const base = tempDir('legacy-sync-');
  const job = '001-legacy';
  mkdirSync(join(base, 'factory/jobs', job), { recursive: true });
  writeFileSync(join(base, 'factory/config.json'), JSON.stringify({ prices: { opus: { input: 0, output: 0, cache_write: 0, cache_read: 0 } } }));
  writeFileSync(join(base, 'factory/jobs', job, 'job.json'), JSON.stringify({ id: job, stage: 'build', round: 1, reviews: {}, provider: 'claude', worktree: join(base, '.worktrees', job) }));
  const res = spawnSync(fileURLToPath(new URL('../factory/bin/job', import.meta.url)), [job, 'sync'], {
    encoding: 'utf8', env: { ...process.env, ...tempHomeEnv(base), FACTORY_ROOT: base, FACTORY_TRANSCRIPTS: join(base, 'none') },
  });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr.split('still has prices').length - 1, 1, res.stderr);
  assert.match(res.stderr, /ignores them/);
});
