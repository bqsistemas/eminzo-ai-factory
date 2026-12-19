// AC-4: the agent's prompt names the job folder as an absolute path of the main checkout. ensure-output
// looks for the file only there: a copy in the worktree or in round-N/ does not count, and an absolute
// folder anywhere else is ignored without reading it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from './helpers/tmp.js';
import { isolatedHomeEnv } from './helpers/temp-home.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const bin = join(repo, 'factory/bin/ensure-output');
const ID = '007-demo-job';
const SPEC = '^# Spec: ';
const BUILD = '^STATUS: (READY|BLOCKED)( |$)';

function fixture(prompt) {
  const root = tempDir('eo-main-');
  const worktree = join(root, '.worktrees', ID);
  const job = join(root, 'factory/jobs', ID);
  mkdirSync(join(job, 'round-1'), { recursive: true });
  mkdirSync(join(worktree, 'factory/jobs', ID), { recursive: true });
  const transcript = join(tempDir('eo-tr-'), 'agent.jsonl');
  const text = typeof prompt === 'function' ? prompt({ root, job }) : prompt;
  writeFileSync(transcript, `${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`);
  return { root, worktree, job, transcript };
}
const absolutePrompt = ({ job }) => `Job folder: ${job}/\nRound folder: ${job}/round-1/\nBranch: factory/${ID}\n`;
const ensure = (fx, args) => spawnSync(bin, args, {
  encoding: 'utf8',
  input: JSON.stringify({ agent_transcript_path: fx.transcript }),
  env: { ...process.env, ...isolatedHomeEnv(), FACTORY_ROOT: fx.root },
});

test('AC-4: a spec only in the worktree copy of the job folder blocks the agent and names the main checkout path', () => {
  const fx = fixture(absolutePrompt);
  writeFileSync(join(fx.worktree, 'factory/jobs', ID, 'spec.md'), '# Spec: x\n');
  const res = ensure(fx, ['{job}/spec.md', SPEC]);
  assert.equal(res.status, 2);
  assert.ok(res.stderr.includes(join(fx.job, 'spec.md')), res.stderr);
  assert.ok(!res.stderr.includes(fx.worktree), res.stderr);
});

test('AC-4: a build.md only in round-1/ blocks the agent; in the job folder it passes', () => {
  const fx = fixture(absolutePrompt);
  writeFileSync(join(fx.job, 'round-1', 'build.md'), 'STATUS: READY\n');
  const res = ensure(fx, ['{job}/build.md', BUILD]);
  assert.equal(res.status, 2);
  assert.ok(res.stderr.includes(join(fx.job, 'build.md')), res.stderr);
  writeFileSync(join(fx.job, 'build.md'), 'STATUS: READY\n');
  assert.equal(ensure(fx, ['{job}/build.md', BUILD]).status, 0);
});

test('AC-4: the round folder resolves to the absolute round of the main checkout', () => {
  const fx = fixture(absolutePrompt);
  const res = ensure(fx, ['{round}/review-code.md', '^VERDICT: (PASS|CHANGES)( |$)']);
  assert.equal(res.status, 2);
  assert.ok(res.stderr.includes(join(fx.job, 'round-1', 'review-code.md')), res.stderr);
  writeFileSync(join(fx.job, 'round-1', 'review-code.md'), 'VERDICT: PASS\n');
  assert.equal(ensure(fx, ['{round}/review-code.md', '^VERDICT: (PASS|CHANGES)( |$)']).status, 0);
});

test('AC-4: an absolute job folder outside the main checkout is ignored and never read', () => {
  const other = tempDir('eo-other-');
  mkdirSync(join(other, 'factory/jobs', ID), { recursive: true });
  writeFileSync(join(other, 'factory/jobs', ID, 'spec.md'), 'not a spec\n');
  const fx = fixture(`Job folder: ${join(other, 'factory/jobs', ID)}/\n`);
  const res = ensure(fx, ['{job}/spec.md', SPEC]);
  assert.equal(res.status, 0, 'fails open: nothing to check');
  assert.match(res.stderr, /ignored a job or round folder/);
  assert.ok(!res.stderr.includes('not a spec'));
});

test('AC-4: the relative form of old transcripts still resolves against the main checkout', () => {
  const fx = fixture(`Job folder: factory/jobs/${ID}/\n`);
  const res = ensure(fx, ['{job}/spec.md', SPEC]);
  assert.equal(res.status, 2);
  assert.ok(res.stderr.includes(join(fx.job, 'spec.md')), res.stderr);
});
