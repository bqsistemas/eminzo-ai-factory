// The other repositories of a multi-repository job: their worktrees, base, checks and branch on the remote. A job whose plan
// lists 2 or more repositories keeps one worktree per repository under `<main>/.worktrees/repos/<name>/<id>`, on the branch
// `factory/<id>`, cut from the related remote's base. This module only knows git and paths: it never talks to GitHub and never
// imports job.js.
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { engineGitTimeout, remoteFor } from './related.js';
import { acPattern, checksFor } from './stacks.js';
import { Refused, baseRef, loadConfig, run, writeAtomic } from './util.js';

const GIT_VARS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE'];
const string = (v) => typeof v === 'string' && v !== '';

/** The folder name of a related repository as it goes into a path: letters, digits and hyphens. */
export function nameSlug(name) {
  return String(name ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'repo';
}

/** `<main>/.worktrees/repos/<name>/<id>`. */
export const repoWorktree = (root, name, id) => join(root, '.worktrees', 'repos', nameSlug(name), id);

export function git(cwd, args, options = {}) {
  const env = { ...process.env };
  for (const name of GIT_VARS) delete env[name];
  return run('git', ['-C', cwd, ...args], { env, ...options });
}

// git's stderr goes into messages people and agents read: no control characters (escape sequences included), and short.
export const why = (res) => (res.stderr || res.error?.message || `exit ${res.status}`).trim().split('\n').slice(-1)[0].replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 300);

/**
 * The default branch of the related repository on `remote`: what `<remote>/HEAD` of the checkout points at, else what
 * `git remote show <remote>` says. Null when neither answers. (The caller fetches first, so the answer is not older than this run.)
 */
export function defaultBranch(checkout, remote) {
  const head = git(checkout, ['symbolic-ref', '--short', `refs/remotes/${remote}/HEAD`]);
  const text = head.status === 0 ? head.stdout.trim() : '';
  const fromHead = text.startsWith(`${remote}/`) && text.length > remote.length + 1 ? text.slice(remote.length + 1) : null;
  if (fromHead) return fromHead;
  const shown = git(checkout, ['remote', 'show', remote]);
  const parsed = shown.status === 0 ? /^\s*HEAD branch:\s*(\S+)\s*$/m.exec(shown.stdout)?.[1] : null;
  return parsed && parsed !== '(unknown)' ? parsed : null;
}

/**
 * The remote and the base branch a job's worktree of a related checkout starts from, after fetching that remote: the branch of the
 * repository's own factory (`base` of its factory/config.json) when it has one, else the default branch of the remote.
 * @param {{ checkout: string, repo: string, factory: boolean }} args `factory` is true when the checkout has a factory installed
 * @returns {{ remote: string, branch: string }}
 * @throws {Refused} when no remote is `repo`, the fetch fails, or the base cannot be known
 */
export function repoBranch({ checkout, repo, factory }) {
  const remote = remoteFor(checkout, repo, { timeoutMs: engineGitTimeout() });
  if (!remote) throw new Refused(`no remote of ${checkout} is ${repo}, so the job cannot fetch or push there`);
  const fetched = git(checkout, ['fetch', remote]);
  if (fetched.status !== 0) throw new Refused(`could not fetch ${remote} in ${checkout} (${why(fetched)})`);
  if (factory) {
    try {
      return { remote, branch: baseRef(loadConfig(checkout)).branch };
    } catch (err) {
      throw new Refused(`the factory of ${checkout} has no usable base (${String(err.message).split('\n')[0]})`);
    }
  }
  const branch = defaultBranch(checkout, remote);
  if (!branch) throw new Refused(`could not tell the default branch of ${remote} in ${checkout} (${remote}/HEAD is not set and git remote show ${remote} did not answer)`);
  return { remote, branch };
}

/** True when the checkout has a local branch `factory/<id>`. */
export const hasLocalBranch = (checkout, id) => git(checkout, ['rev-parse', '--verify', '--quiet', `refs/heads/factory/${id}`]).status === 0;

/** Deletes the local branch `factory/<id>` of the checkout (a rollback of a branch this run created). Never throws. */
export function dropLocalBranch(checkout, id) {
  git(checkout, ['branch', '-D', `factory/${id}`]);
}

/**
 * The worktree of one repository of a job: the remote of the related checkout that is `repo` is fetched, then `git worktree add`
 * on `factory/<id>` cut from `<remote>/<branch>` (an existing local branch of that name is used as it is). An existing folder is
 * left alone when it is a worktree of that checkout, and refused otherwise.
 * @param {{ checkout: string, worktree: string, id: string, repo: string, branch: string }} args `branch` is the base branch
 *   (the repository's factory base, or its default branch), already resolved by the caller
 * @returns {{ base: string, base_branch: string, remote: string }} what job.json `repos` records
 * @throws {Refused} when no remote is `repo`, the fetch fails or git cannot add the worktree
 */
export function createRepoWorktree({ checkout, worktree, id, repo, branch }) {
  const remote = remoteFor(checkout, repo, { timeoutMs: engineGitTimeout() });
  if (!remote) throw new Refused(`no remote of ${checkout} is ${repo}, so the job cannot fetch or push there; nothing was created`);
  const fetched = git(checkout, ['fetch', remote]);
  if (fetched.status !== 0) throw new Refused(`could not fetch ${remote} in ${checkout} (${why(fetched)}); nothing was created`);
  const recorded = { base: `${remote}/${branch}`, base_branch: branch, remote };
  if (existsSync(worktree)) {
    if (!sameRepository(checkout, worktree)) {
      throw new Refused(`${worktree} already exists but is not a worktree of ${checkout}; remove or move that folder and run this again; nothing was created`);
    }
    return recorded;
  }
  const exists = git(checkout, ['rev-parse', '--verify', '--quiet', `refs/heads/factory/${id}`]).status === 0;
  const args = exists ? [worktree, `factory/${id}`] : ['--no-track', '-b', `factory/${id}`, worktree, recorded.base];
  mkdirSync(join(worktree, '..'), { recursive: true });
  const added = git(checkout, ['worktree', 'add', ...args]);
  if (added.status !== 0) throw new Refused(`could not create the worktree ${worktree} (${why(added)}); nothing was created`);
  return recorded;
}

/** The real path of the git common dir of `cwd`, or null when `cwd` is not in a git repository. */
export function commonDir(cwd) {
  const res = git(cwd, ['rev-parse', '--git-common-dir']);
  if (res.status !== 0) return null;
  try { return realpathSync(resolve(cwd, res.stdout.trim())); } catch { return null; }
}

/** True when `worktree` is a worktree (or the checkout itself) of the repository at `checkout`: both share one git common dir. */
export function sameRepository(checkout, worktree) {
  const theirs = commonDir(worktree);
  return theirs !== null && theirs === commonDir(checkout);
}

/** realpath of `path`, or, when it does not exist (yet), of its deepest existing folder with the rest appended. */
export function realOr(path) {
  const full = resolve(path);
  try { return realpathSync(full); } catch { /* not there: resolve the part that is */ }
  const parent = dirname(full);
  return parent === full ? full : join(realOr(parent), basename(full));
}

/**
 * True when `path` is `<root>/.worktrees/repos/<name>/<id>` exactly: two folders below the repos folder, after `..` and symlinks
 * are resolved (job.json is editable, so its worktree path is never trusted before something is deleted).
 */
export function isUnderReposRoot(root, path) {
  if (!string(root) || !string(path) || !isAbsolute(path)) return false;
  const rel = relative(join(realOr(root), '.worktrees', 'repos'), realOr(path));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && rel.split(sep).length === 2;
}

/**
 * Removes the worktree of one repository of a job: `git worktree remove --force` in the related checkout, and when that cannot be
 * done (the checkout moved or was deleted) the folder is deleted and the checkout's worktree list pruned. A warning, never a throw.
 * Only a path that really is `<root>/.worktrees/repos/<name>/<id>` is touched; anything else is a warning and nothing is deleted.
 * @param {{ worktree?: string, checkout?: string }} entry a `repos` entry of job.json
 */
export function removeRepoWorktree(entry, warn = (text) => process.stderr.write(`${text}\n`), root = undefined) {
  const { worktree, checkout } = entry;
  if (!string(worktree)) return;
  if (!isUnderReposRoot(root, worktree)) {
    warn(`warning: ${JSON.stringify(worktree)} is not a worktree of a related repository of this checkout (expected ${root ? join(root, '.worktrees/repos/<name>/<id>') : '<main>/.worktrees/repos/<name>/<id>'}); nothing was deleted`);
    return;
  }
  const checkoutThere = string(checkout) && existsSync(checkout);
  if (existsSync(worktree) && checkoutThere && git(checkout, ['worktree', 'remove', '--force', worktree]).status === 0) return;
  if (!existsSync(worktree) && !checkoutThere) return;
  if (!checkoutThere) warn(`warning: the related checkout ${checkout ?? '(unknown)'} is gone; deleted the worktree ${worktree} without git`);
  else if (existsSync(worktree)) warn(`warning: git could not remove the worktree ${worktree}; deleted it and pruned the checkout`);
  try {
    rmSync(worktree, { recursive: true, force: true });
    if (checkoutThere) git(checkout, ['worktree', 'prune']);
  } catch (err) {
    warn(`warning: could not remove the worktree ${worktree} (${err.message})`);
  }
}

/**
 * Whether `branch` exists on `remote`, asked from `cwd` (a worktree or the checkout): `{ pushed: true }`, `{ pushed: false }`
 * (the remote answered, no such branch) or `{ error }` (it could not be asked).
 */
export function branchOnRemote(cwd, remote, branch) {
  const res = git(cwd, ['ls-remote', '--exit-code', '--heads', remote, `refs/heads/${branch}`]);
  if (res.status === 0) return { pushed: true };
  if (res.status === 2) return { pushed: false };
  return { error: why(res) };
}

const readOr = (file, fallback) => { try { return readFileSync(file, 'utf8'); } catch { return fallback; } };

/**
 * The checks of a repository that has no factory, from the files of ITS worktree (stacks.js): the script, its stack and what the
 * gate may say about it. A repository whose files show no way to run tests has stack `none`: its script checks nothing, and
 * `verification` is `'none'` so the gate says "no automatic verification" instead of a pass that means something.
 * @returns {{ stack: string, script: string, verification: 'stack' | 'none', acPattern: string }}
 */
export function generatedChecks(worktree) {
  let files = [];
  try { files = readdirSync(worktree); } catch { /* an unreadable worktree has no stack */ }
  let packageJson = null;
  try { packageJson = JSON.parse(readOr(join(worktree, 'package.json'), 'null')); } catch { /* a broken package.json shows no scripts */ }
  const read = (name) => readOr(join(worktree, name), '');
  const { stack, script } = checksFor({ files, packageJson: packageJson !== null && typeof packageJson === 'object' ? packageJson : null, read });
  return { stack, script, verification: stack === 'none' ? 'none' : 'stack', acPattern: acPattern(stack) };
}

/** Regenerates `checks-<name>.sh` in the job folder from the worktree (every gate run, so a changed manifest is seen). */
export function writeRepoChecks(jobFolder, worktree, name) {
  const checks = generatedChecks(worktree);
  const path = join(jobFolder, `checks-${nameSlug(name)}.sh`);
  writeAtomic(path, checks.script);
  return { ...checks, path };
}

/**
 * Where a repository's diff starts and what its branch is cut from: the entry's own base for a related repository, the main
 * repository's `base` for the main entry.
 * @returns {{ base: string, remote: string, branch: string }}
 */
export function repoBase(config, entry) {
  if (entry?.main || !string(entry?.base)) return baseRef(config);
  const { base, base_branch: branch } = entry;
  const remote = string(entry.remote) ? entry.remote : base.slice(0, Math.max(base.indexOf('/'), 0));
  if (!remote || !string(branch)) throw new Error(`job.json repos: ${entry.name} has no remote or base_branch (base ${JSON.stringify(base)})`);
  return { base, remote, branch };
}

/** The per-repository report next to an aggregate one: `round-2/checks.md` and `pagos-api` give `round-2/checks-pagos-api.md`. */
export const reportFile = (outFile, name) => `${String(outFile).replace(/\.md$/, '')}-${nameSlug(name)}.md`;
