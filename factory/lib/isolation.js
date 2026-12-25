// The isolation policy of a job worker: where it may write while its stage runs. The ENGINE defines it here, from the job and
// factory/config.json; each runtime adapter applies it with the sandbox that runtime has (Claude: sandbox.js wraps every build
// Bash call; Codex: its own `workspace-write` sandbox, configured by codexSettings below). The policy is per job, so two workers
// of one orchestrator session each get their own: a worker never writes the worktree of another job.
//
//   writable   directories: the job's authorized worktrees (build only) and the caches `sandbox.writable` of the config names
//   artifacts  single files in the main checkout's job folder: this stage's output and alsoWrites (stage-contracts.js)
//   readonly   files inside a writable directory that stay read-only: each worktree's `.git` pointer
// Temporary folders are the adapter's business (they depend on the OS). Nothing else is writable: git metadata is shared with
// the main checkout, so commits, pushes and the pull request go through `job <id> publish`, which runs outside the sandbox.
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import { repoWorktree } from './repos.js';
import { stageContract } from './stage-contracts.js';

/** The caches the config authorizes: absolute paths, or `~/path` under the home folder. Anything else is ignored. */
function configuredCaches(config, home) {
  const list = Array.isArray(config?.sandbox?.writable) ? config.sandbox.writable : [];
  return list.filter((p) => typeof p === 'string')
    .map((p) => (p.startsWith('~/') ? join(home, p.slice(2)) : p))
    .filter((p) => isAbsolute(p) && p !== '/');
}

/**
 * The isolation policy of `job` at its current worker stage. `c` is `{ root, config }` (the main checkout and its config).
 * Pure: no file or git access. Throws for a stage the worker does not own.
 */
export function isolationPolicy(c, job, { home = homedir() } = {}) {
  const { stage, output, alsoWrites, permission } = stageContract(job.stage);
  const artifacts = [output, ...alsoWrites].map((f) => join(c.root, 'factory/jobs', job.id, f));
  const worktrees = [];
  if (permission === 'worktree') {
    worktrees.push(join(c.root, '.worktrees', job.id));
    for (const r of Array.isArray(job.repos) ? job.repos : []) {
      if (r && !r.main && !r.merged && typeof r.name === 'string') worktrees.push(repoWorktree(c.root, r.name, job.id));
    }
  }
  return {
    stage,
    writable: [...worktrees, ...configuredCaches(c.config, home)],
    artifacts,
    readonly: worktrees.map((w) => join(w, '.git')),
    reason: permission === 'worktree'
      ? `the ${stage} stage writes in this job's worktrees, ${artifacts.map((a) => a.split('/').pop()).join(' and ')} and temporary folders`
      : `the ${stage} stage writes only ${output} and temporary folders`,
  };
}

/**
 * The settings Codex needs to run a job's worker (or one command of it) under its own sandbox, derived from the policy: `-c`
 * overrides for `codex exec`/`codex sandbox`, to run in the job's main worktree. Codex lists directories, not files, so the
 * job folder (holding the stage artifacts) is a writable root; the engine's close check validates what the worker wrote there.
 */
export function codexSettings(policy, jobFolder) {
  const roots = [...policy.writable, ...(policy.artifacts.length ? [jobFolder] : [])];
  return ['-c', 'sandbox_mode="workspace-write"', '-c', `sandbox_workspace_write.writable_roots=${JSON.stringify(roots)}`];
}
