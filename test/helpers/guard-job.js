// A main checkout with one job at a stage, its worktree, a second job's worktree and the agent transcript naming the job: the
// fixture of the stage-guard and build isolation tests.
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { decide } from '../../factory/lib/stage-guard.js';
import { tempDir } from './tmp.js';

export const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
};
export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
export const ID = '001-add-export';

/** A main checkout with one job at `stage`, its worktree, a protected test, and the agent transcript naming the job. */
export function setup(stage = 'intake', { jobJson } = {}) {
  const root = realpathSync(tempDir('stage-guard-'));
  mkdirSync(join(root, 'factory/jobs', ID), { recursive: true });
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ base: 'origin/main', protected_tests: ['test/protected.test.js'], checks: { suite_commands: ['npm test'] } }));
  git(root, 'init', '-q', '-b', 'main');
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src/app.js'), 'x\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'init');
  const worktree = join(root, '.worktrees', ID);
  git(root, 'worktree', 'add', '-q', worktree, '-b', `factory/${ID}`, 'HEAD');
  writeFileSync(join(root, 'factory/jobs', ID, 'job.json'), jobJson ?? JSON.stringify({ id: ID, stage }));
  const transcript = join(root, 'agent.jsonl');
  writeFileSync(transcript, `${JSON.stringify({ type: 'user', message: { content: `Stage: ${stage}\nJob folder: ${join(root, 'factory/jobs', ID)}\n` } })}\n`);
  process.env.FACTORY_ROOT = root;
  const env = { ...process.env, CLAUDE_PROJECT_DIR: root };
  // A fake sandbox tool keeps the unit tests independent of the platform; the real one runs in the macOS tests below.
  const opts = { platform: 'darwin', tool: { kind: 'sandbox-exec', path: '/usr/bin/sandbox-exec' }, probe: false };
  const call = (tool_name, tool_input, extra = {}) => decide({ tool_name, tool_input, cwd: root, agent_transcript_path: transcript, ...extra }, env, opts);
  return { root, worktree, transcript, call, env, opts, job: join(root, 'factory/jobs', ID) };
}


/** Adds a second job at build in the same main checkout: its worktree, job folder and agent transcript. */
export function addJob(s, id) {
  const worktree = join(s.root, '.worktrees', id);
  git(s.root, 'worktree', 'add', '-q', worktree, '-b', `factory/${id}`, 'HEAD');
  mkdirSync(join(s.root, 'factory/jobs', id), { recursive: true });
  writeFileSync(join(s.root, 'factory/jobs', id, 'job.json'), JSON.stringify({ id, stage: 'build' }));
  const transcript = join(s.root, `agent-${id}.jsonl`);
  writeFileSync(transcript, `${JSON.stringify({ type: 'user', message: { content: `Stage: build\nJob folder: ${join(s.root, 'factory/jobs', id)}\n` } })}\n`);
  return { id, worktree, transcript, job: join(s.root, 'factory/jobs', id) };
}

/** A job at build and a second job (002-other) beside it, plus a folder outside the repository. */
export function buildSetup() {
  const s = setup('build');
  const second = addJob(s, '002-other');
  const outside = realpathSync(tempDir('stage-guard-outside-'));
  const bash = (command, cwd = s.worktree) => s.call('Bash', { command }, { cwd });
  return { ...s, other: second.worktree, second, outside, bash };
}
