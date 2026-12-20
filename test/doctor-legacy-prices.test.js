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
