// A job written by an engine build that delegated or hosted parts (delegations, hosted, repo_wait, origin) is shown but
// never moved: transition, sync and prompt refuse it with the cleanup text and write nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from './helpers/tmp.js';
import { isolatedHomeEnv } from './helpers/temp-home.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const configText = readFileSync(join(repo, 'factory/config.json'), 'utf8');
const ID = '009-legacy';

function setup(extra) {
  const dir = tempDir('factory-legacy-');
  const root = join(dir, 'root');
  const jobDir = join(root, 'factory/jobs', ID);
  mkdirSync(jobDir, { recursive: true });
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ ...JSON.parse(configText), base: 'origin/main' }));
  const worktree = join(dir, 'worktree');
  mkdirSync(worktree);
  const job = {
    id: ID, issue: 9, title: 'x', pr: null, branch: `factory/${ID}`, worktree, port: 3001, stage: 'build', round: 1, max_rounds: 3,
    provider: 'claude', lane: 'normal', intake: { decision: 'ACCEPT', rescoped: false, risk: 'low', surfaces: [] },
    agents: { builder: 'opus', reviewers: { code: 'sonnet' } }, models: { builder: 'opus', reviewers: { code: 'sonnet' } },
    gate: null, reviews: {}, history: [], decision: null, note: '', parked_from: null, cost_usd: 0, ...extra,
  };
  writeFileSync(join(jobDir, 'job.json'), JSON.stringify(job, null, 2));
  const env = { ...process.env, ...isolatedHomeEnv(), FACTORY_ROOT: root, FACTORY_GH: join(dir, 'no-gh') };
  return {
    job: (...args) => spawnSync('sh', [join(repo, 'factory/bin/job'), ...args], { encoding: 'utf8', cwd: root, env }),
    raw: () => readFileSync(join(jobDir, 'job.json'), 'utf8'),
  };
}

for (const [key, value] of [
  ['delegations', [{ repo: 'api', issue: 4 }]], ['hosted', { repo: 'acme/api', worktree: '/w' }],
  ['repo_wait', { on: 'api' }], ['repo_waits', [{ on: 'api' }]], ['origin', { repo: 'acme/api', issue: 3 }], ['origin_unverified', true],
]) {
  test(`a job with ${key} is refused by transition, sync and prompt, and nothing is written`, () => {
    const t = setup({ [key]: value });
    const before = t.raw();
    for (const args of [[ID, 'to', 'gate'], [ID, 'to', 'needs-human', '--note', 'x'], [ID, 'sync'], [ID, 'prompt'], [ID, 'base'], [ID, 'provider', 'codex'], [ID, 'approve-spec']]) {
      const res = t.job(...args);
      assert.equal(res.status, 1, `${args.join(' ')}: ${res.stdout}${res.stderr}`);
      assert.match(res.stderr, /made by an engine build that delegated or hosted parts, which no longer exist; nothing was changed/);
      assert.match(res.stderr, /git worktree remove <path>/);
      assert.match(res.stderr, new RegExp(`factory/jobs/${ID}`));
      assert.equal(t.raw(), before);
    }
  });
}

test('summary still reads a legacy job', () => {
  const t = setup({ delegations: [{ repo: 'api' }] });
  const res = t.job('summary');
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, new RegExp(ID));
});

test('a plain job is not refused by the guard', () => {
  const t = setup({});
  const res = t.job(ID, 'prompt');
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Job folder:/);
});
