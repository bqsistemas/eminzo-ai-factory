// The read-only context of a job: for each related repository the job knows, a detached worktree at the commit of that repository's
// base branch, fetched from its remote (never its working folder, which may be on another branch or half edited), under
// `<main>/.worktrees/context/<name>/<id>`. Agents read the contract of a related repository there and never write. This module only
// knows git and paths: it never talks to GitHub and never imports job.js.
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';

import { commonDir, git, nameSlug, realOr, sameRepository, why } from './repos.js';
import { JOB_ID, run } from './util.js';

const GIT_VARS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE'];
const string = (v) => typeof v === 'string' && v !== '';
const FINISHED = ['merged', 'rejected'];

/** `<main>/.worktrees/context/<name>/<id>`. */
export const contextWorktree = (root, name, id) => join(root, '.worktrees', 'context', nameSlug(name), id);

/**
 * True when `path` is `<root>/.worktrees/context/<name>/<id>` exactly: two folders below the context folder after `..` and symlinks
 * are resolved, the last one a job id (job.json is editable and folders are listable: no path is trusted before something is deleted).
 */
export function isUnderContextRoot(root, path) {
  if (!string(root) || !string(path) || !isAbsolute(path)) return false;
  const rel = relative(join(realOr(root), '.worktrees', 'context'), realOr(path));
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return false;
  const parts = rel.split(sep);
  return parts.length === 2 && parts[0] !== '' && JOB_ID.test(parts[1]);
}

/**
 * Fetches `<remote>/<branch>` into its remote-tracking ref (no checkout, no working folder touched) and resolves its commit. When
 * the fetch fails, the remote-tracking ref that already exists is used and `fetched` is false (`reason` says why). Never `HEAD`.
 * @returns {{ sha: string, ref: string, fetched: boolean, reason?: string } | null} null when there is no such ref at all
 */
export function fetchBase({ checkout, remote, branch, timeoutMs = 60_000 }) {
  if (!/^[A-Za-z0-9_][\w.-]*$/.test(String(remote)) || !string(branch)) return null; // never an option, never an empty ref
  const tracking = `refs/remotes/${remote}/${branch}`;
  const fetch = git(checkout, ['fetch', '--quiet', remote, `+refs/heads/${branch}:${tracking}`], { timeout: timeoutMs });
  const fetched = fetch.status === 0 && !fetch.error;
  const sha = git(checkout, ['rev-parse', '--verify', '--quiet', `${tracking}^{commit}`]);
  if (sha.status !== 0) return null;
  return { sha: sha.stdout.trim(), ref: `${remote}/${branch}`, fetched, ...(fetched ? {} : { reason: why(fetch) }) };
}

/**
 * The worktree of a job's context: `git worktree add --detach` at `sha`. A folder that is already a worktree of the checkout is left
 * at `sha` (detached); any other existing folder is refused. Throws an Error with git's last line.
 */
export function ensureContextWorktree({ checkout, worktree, sha }) {
  if (existsSync(worktree)) {
    if (!sameRepository(checkout, worktree)) throw new Error(`${worktree} already exists but is not a worktree of ${checkout}`);
    const moved = git(worktree, ['checkout', '--quiet', '--force', '--detach', sha]);
    if (moved.status !== 0) throw new Error(`could not move ${worktree} to ${sha.slice(0, 12)} (${why(moved)})`);
    return;
  }
  mkdirSync(join(worktree, '..'), { recursive: true });
  const added = git(checkout, ['worktree', 'add', '--quiet', '--detach', worktree, sha]);
  if (added.status !== 0) throw new Error(`could not create the worktree ${worktree} (${why(added)})`);
}

/** git against a repository known only by its common dir (the checkout is unknown or gone). */
function gitDir(common, args) {
  const env = { ...process.env };
  for (const name of GIT_VARS) delete env[name];
  return run('git', ['--git-dir', common, ...args], { env });
}

/**
 * Removes one context worktree: `git worktree remove --force` and, when git cannot, the folder is deleted and the worktree list of
 * the checkout pruned (the checkout is the one given, else the one the worktree's own git names). Only a path that really is
 * `<root>/.worktrees/context/<name>/<id>` is touched. Warns, never throws.
 * @param {{ worktree?: string, checkout?: string | null }} entry
 */
export function removeContextWorktree(entry, warn = (text) => process.stderr.write(`${text}\n`), root = undefined) {
  const { worktree } = entry;
  if (!string(worktree)) return;
  if (!isUnderContextRoot(root, worktree)) {
    warn(`warning: ${JSON.stringify(worktree)} is not a context worktree of this checkout (expected ${root ? join(root, '.worktrees/context/<name>/<id>') : '<main>/.worktrees/context/<name>/<id>'}); nothing was deleted`);
    return;
  }
  const there = existsSync(worktree);
  const checkout = string(entry.checkout) && existsSync(entry.checkout) ? entry.checkout : null;
  const common = !checkout && there ? commonDir(worktree) : null;
  const inRepo = (args) => (checkout ? git(checkout, args) : gitDir(common, args));
  const known = checkout !== null || (common !== null && existsSync(common));
  if (there && known && inRepo(['worktree', 'remove', '--force', worktree]).status === 0) return;
  if (!there && !known) return;
  if (!known) warn(`warning: the related checkout ${entry.checkout ?? '(unknown)'} is gone; deleted the context worktree ${worktree} without git`);
  else if (there) warn(`warning: git could not remove the context worktree ${worktree}; deleted it and pruned the checkout`);
  try {
    rmSync(worktree, { recursive: true, force: true });
    if (known) inRepo(['worktree', 'prune']);
  } catch (err) {
    warn(`warning: could not remove the context worktree ${worktree} (${err.message})`);
  }
}

/**
 * Removes the context worktrees whose job no longer needs them: no `factory/jobs/<id>/job.json`, or stage merged / rejected. A
 * job.json that cannot be read or parsed is left alone with a warning. Folders that are not exactly `<name>/<id>` are never touched.
 * Does nothing when the root has no `factory/jobs` folder. Never throws.
 */
export function sweepContextWorktrees(root, warn = (text) => process.stderr.write(`${text}\n`)) {
  try {
    const base = join(root, '.worktrees', 'context');
    if (!existsSync(base) || !existsSync(join(root, 'factory/jobs'))) return;
    for (const slug of readdirSync(base)) {
      const level = join(base, slug);
      if (!lstatSync(level).isDirectory()) continue;
      for (const id of readdirSync(level)) {
        const worktree = join(level, id);
        if (!JOB_ID.test(id) || !lstatSync(worktree).isDirectory() || !isUnderContextRoot(root, worktree)) continue;
        let stage;
        try {
          stage = JSON.parse(readFileSync(join(root, 'factory/jobs', id, 'job.json'), 'utf8'))?.stage;
        } catch (err) {
          if (err.code !== 'ENOENT') {
            warn(`warning: could not read factory/jobs/${id}/job.json (${err.code ?? 'not valid JSON'}); left its context worktree ${worktree}`);
            continue;
          }
        }
        if (stage === undefined && !existsSync(join(root, 'factory/jobs', id, 'job.json')) || FINISHED.includes(stage)) {
          removeContextWorktree({ worktree }, warn, root);
        }
      }
    }
  } catch (err) {
    warn(`warning: could not sweep the context worktrees (${err.message})`);
  }
}
