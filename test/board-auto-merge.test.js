// board.json carries `auto_merge` (from the effective config), so the dashboard says who merges the main repository of a job with
// several: the factory (default) or a person (`auto_merge: false`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from './helpers/tmp.js';
import { isolatedHomeEnv } from './helpers/temp-home.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const config = JSON.parse(readFileSync(join(repo, 'factory/config.json'), 'utf8'));
const ID = '042-board-flag';

function boardWith(configChange) {
  const root = tempDir('factory-board-flag-');
  mkdirSync(join(root, 'factory/jobs', ID), { recursive: true });
  const next = { ...config, base: 'origin/main', ...configChange }; // the fake origin only has main
  for (const key of Object.keys(configChange)) if (configChange[key] === undefined) delete next[key];
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify(next));
  writeFileSync(join(root, 'factory/jobs', ID, 'job.json'), JSON.stringify({
    id: ID, issue: 42, title: 'Flag', stage: 'build', round: 1, max_rounds: 3, provider: 'codex', lane: 'normal', intake: { decision: 'ACCEPT', risk: 'low', surfaces: [], size: 's' },
    agents: { builder: 'sonnet', reviewers: { code: 'sonnet' } }, models: {}, gate: null, reviews: {}, history: [], started: '2026-11-01T00:00:00.000Z', finished: null, updated: '2026-11-01T00:00:00.000Z',
  }));
  const res = spawnSync(join(repo, 'factory/bin/job'), [ID, 'provider', 'claude'], { cwd: repo, encoding: 'utf8', env: { ...process.env, ...isolatedHomeEnv(), FACTORY_ROOT: root } });
  assert.equal(res.status, 0, res.stderr);
  return JSON.parse(readFileSync(join(root, 'factory/board.json'), 'utf8'));
}

test('board.json says auto_merge true by default and when it is set', () => {
  assert.equal(boardWith({ auto_merge: undefined }).auto_merge, true);
  assert.equal(boardWith({ auto_merge: true }).auto_merge, true);
});

test('board.json says auto_merge false when the config turns it off', () => {
  assert.equal(boardWith({ auto_merge: false }).auto_merge, false);
});
