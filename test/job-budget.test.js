// `job <id> prompt` gives the builder a `Budget:` line: the round it is in out of max_rounds, and the gate retries
// it has left, so it can pace the round. Only in the build stage, and only when the job knows its max_rounds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from './helpers/tmp.js';
import { isolatedHomeEnv } from './helpers/temp-home.js';

const repo = fileURLToPath(new URL('..', import.meta.url));

function prompt(job, config = { base: 'origin/main' }) {
  const root = tempDir('factory-budget-');
  const id = '007-thing';
  mkdirSync(join(root, 'factory/jobs', id), { recursive: true });
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify(config));
  writeFileSync(join(root, 'factory/jobs', id, 'job.json'), JSON.stringify({ id, issue: 12, branch: `factory/${id}`, worktree: join(root, '.worktrees', id), ...job }));
  const res = spawnSync(join(repo, 'factory/bin/job'), [id, 'prompt'], { cwd: root, encoding: 'utf8', env: { ...process.env, ...isolatedHomeEnv(), FACTORY_ROOT: root } });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout.split('\n');
}

test('a building job gets its round out of max_rounds and the gate retries left', () => {
  assert.ok(prompt({ stage: 'build', round: 2, max_rounds: 3 }).includes('Budget: round 2 of 3; 3 gate retries left'));
  assert.ok(prompt({ stage: 'build', round: 1, max_rounds: 3, gate_retries: 2 }).includes('Budget: round 1 of 3; 1 gate retry left'));
  assert.ok(prompt({ stage: 'build', round: 3, max_rounds: 3, gate_retries: 1 }, { base: 'origin/main', checks: { max_gate_retries: 1 } })
    .includes('Budget: round 3 of 3; 0 gate retries left'));
});

test('no Budget line outside the build stage, or without max_rounds', () => {
  assert.ok(!prompt({ stage: 'review', round: 2, max_rounds: 3 }).some((l) => l.startsWith('Budget:')));
  assert.ok(!prompt({ stage: 'build', round: 2 }).some((l) => l.startsWith('Budget:')));
  assert.ok(!prompt({ stage: 'spec', round: 0, max_rounds: 3 }).some((l) => l.startsWith('Budget:')));
});

test('the builder role tells it what the Budget line is for', async () => {
  const { readFileSync } = await import('node:fs');
  const role = readFileSync(join(repo, 'factory/roles/builder.md'), 'utf8');
  assert.match(role, /\*\*Budget\.\*\* Your prompt may have a `Budget:` line/);
  assert.match(role, /\n## Problems\n/);
});
