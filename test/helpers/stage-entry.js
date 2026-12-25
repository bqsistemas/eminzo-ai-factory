// For fixtures that write job.json by hand: puts the job in its stage the way the engine does when it saves a stage change. The
// engine records when the job entered the stage (stage_log) and the source the stage must leave alone (stage_source), and
// `job <id> check`, which every transition out of a worker stage runs, needs both. The checkouts become git repositories when
// they are not one already, so the snapshot can be taken.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { snapshotOf } from '../../factory/lib/source-state.js';

const GIT_ENV = {
  ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: GIT_ENV, stdio: 'ignore' });

function ensureRepo(dir) {
  if (!existsSync(join(dir, '.git'))) {
    if (!existsSync(join(dir, '.gitignore'))) writeFileSync(join(dir, '.gitignore'), 'factory/jobs/\nfactory/board.json\nfactory/config.local.json\n.worktrees/\n');
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'fixture');
  }
}

/** Records, in the job.json of `jobId` under `root`, that the job entered its current stage `agoMs` ago, with the source as it is now. */
export function enterStage(root, jobId, { agoMs = 60_000 } = {}) {
  const path = join(root, 'factory/jobs', jobId, 'job.json');
  const job = JSON.parse(readFileSync(path, 'utf8'));
  const at = new Date(Date.now() - agoMs).toISOString();
  ensureRepo(root);
  // Only a read-only stage with a worktree keeps a snapshot, as the engine does (job.js sourceCheckouts).
  const checkouts = ['intake', 'spec'].includes(job.stage) && job.worktree && existsSync(job.worktree) ? [{ path: job.worktree }] : [];
  for (const { path: p } of checkouts) ensureRepo(p);
  job.stage_log = [...(job.stage_log ?? []).filter((e) => e.stage !== job.stage || e.round !== (job.round ?? null)), { stage: job.stage, round: job.round ?? null, at }];
  if (checkouts.length) job.stage_source = snapshotOf(job.stage, job.round, at, checkouts);
  else delete job.stage_source;
  writeFileSync(path, JSON.stringify(job, null, 2));
}
