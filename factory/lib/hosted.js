// Hosted jobs: the part of a cross-repo task that a related repository WITHOUT a factory gets built by a job of the main repository
// (`built by: hosted job` in the plan). The job lives in the main checkout's factory/jobs like any job, but its worktree is a
// worktree of the related checkout (`<main>/.worktrees/hosted/<name>/<id>`, branch `factory/<id>`), and everything that depends on
// "the base" or "the repository's checks" asks here instead of the main repository's config. This module only knows jobs and git;
// it never talks to GitHub and never imports job.js.
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { remoteFor } from './related.js';
import { acPattern, checksFor } from './stacks.js';
import { Refused, baseRef, run, writeAtomic } from './util.js';

const GIT_VARS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE'];
const string = (v) => typeof v === 'string' && v !== '';

/** True for a job built in a related repository (job.json `hosted`). */
export const isHosted = (job) => job?.hosted !== null && typeof job?.hosted === 'object' && !Array.isArray(job.hosted);

/** The jobs that are not hosted: the ones an issue number of the main repository names. */
export const unhosted = (jobs) => jobs.filter((job) => !isHosted(job));

/**
 * Where a job's branch starts and what its diff is taken against: the main repository's `base` for an ordinary job, the default
 * branch of the related repository (recorded at creation) for a hosted one.
 * @returns {{ base: string, remote: string, branch: string }}
 */
export function baseOf(config, job) {
  if (!isHosted(job)) return baseRef(config);
  const { base, base_branch: branch } = job.hosted;
  if (!string(base) || !string(branch)) throw new Error(`${job.id}: job.json hosted has no base (${JSON.stringify(base)}) or base_branch`);
  // `remote` is recorded at creation; a job recorded before that has it as the first part of its base (`<remote>/<branch>`).
  const remote = string(job.hosted.remote) ? job.hosted.remote : base.slice(0, Math.max(base.indexOf('/'), 0));
  if (!remote) throw new Error(`${job.id}: job.json hosted has no remote`);
  return { base, remote, branch };
}

/** The folder name of a related repository as it goes into a path and a job id: letters, digits and hyphens. */
export function nameSlug(name) {
  return String(name ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'repo';
}

/** `<issue, 3 digits>-hosted-<name>`: a valid job id that never equals the origin job's (`NNN-<title words>`). */
export const hostedBaseId = (issue, name) => `${String(issue).padStart(3, '0')}-hosted-${nameSlug(name)}`;

/** The first free id: `<base>`, then `<base>-2`, `<base>-3`... `taken` is a predicate (a job with that id, or a folder). */
export function freeId(base, taken) {
  for (let n = 1; ; n += 1) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (!taken(id)) return id;
  }
}

/** `<main>/.worktrees/hosted/<name>/<id>`. */
export const hostedWorktree = (root, name, id) => join(root, '.worktrees', 'hosted', nameSlug(name), id);

/** The hosted job of `origin` for the related repository `name`, among `jobs` (a finished one counts: it is the same part). */
export const findHosted = (jobs, origin, name) => jobs.find((j) => isHosted(j) && j.hosted.origin_job === origin && String(j.hosted.name).toLowerCase() === String(name).toLowerCase()) ?? null;

function git(cwd, args, options = {}) {
  const env = { ...process.env };
  for (const name of GIT_VARS) delete env[name];
  return run('git', ['-C', cwd, ...args], { env, ...options });
}

// git's stderr goes into messages people and agents read: no control characters (escape sequences included), and short.
const why = (res) => (res.stderr || res.error?.message || `exit ${res.status}`).trim().split('\n').slice(-1)[0].replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 300);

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
 * The worktree of a hosted job: the remote of the related checkout that is `repo` is fetched, then `git worktree add` on
 * `factory/<id>` cut from its default branch (an existing branch of that name is used as it is). An existing folder is left alone.
 * @returns {{ base: string, base_branch: string, remote: string }} what job.json `hosted` records
 * @throws {Refused} when no remote is `repo`, the fetch fails, the default branch is unknown or git cannot add the worktree
 */
export function createHostedWorktree({ checkout, worktree, id, repo }) {
  const remote = remoteFor(checkout, repo);
  if (!remote) throw new Refused(`no remote of ${checkout} is ${repo}, so a hosted job cannot fetch or push there; nothing was created`);
  const fetched = git(checkout, ['fetch', remote]);
  if (fetched.status !== 0) throw new Refused(`could not fetch ${remote} in ${checkout} (${why(fetched)}); nothing was created`);
  const branch = defaultBranch(checkout, remote);
  if (!branch) throw new Refused(`could not tell the default branch of ${remote} in ${checkout} (${remote}/HEAD is not set and git remote show ${remote} did not answer); nothing was created`);
  const recorded = { base: `${remote}/${branch}`, base_branch: branch, remote };
  if (existsSync(worktree)) return recorded;
  const exists = git(checkout, ['rev-parse', '--verify', '--quiet', `refs/heads/factory/${id}`]).status === 0;
  const args = exists ? [worktree, `factory/${id}`] : ['--no-track', '-b', `factory/${id}`, worktree, recorded.base];
  mkdirSync(join(worktree, '..'), { recursive: true });
  const added = git(checkout, ['worktree', 'add', ...args]);
  if (added.status !== 0) throw new Refused(`could not create the worktree ${worktree} (${why(added)}); nothing was created`);
  return recorded;
}

/** realpath of `path`, or, when it does not exist (yet), of its deepest existing folder with the rest appended. */
function realOr(path) {
  const full = resolve(path);
  try { return realpathSync(full); } catch { /* not there: resolve the part that is */ }
  const parent = dirname(full);
  return parent === full ? full : join(realOr(parent), basename(full));
}

/**
 * True when `path` is `<root>/.worktrees/hosted/<name>/<id>` exactly: two folders below the hosted folder, after `..` and symlinks
 * are resolved (job.json is editable, so its worktree path is never trusted before something is deleted).
 */
export function isUnderHostedRoot(root, path) {
  if (!string(root) || !string(path) || !isAbsolute(path)) return false;
  const rel = relative(join(realOr(root), '.worktrees', 'hosted'), realOr(path));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && rel.split(sep).length === 2;
}

/**
 * Removes a hosted job's worktree: `git worktree remove --force` in the related checkout, and when that cannot be done (the
 * checkout moved or was deleted) the folder is deleted and the checkout's worktree list pruned. A warning, never a throw. Only a
 * path that really is a hosted worktree of `root` (the main checkout) is touched; anything else is a warning and nothing is deleted.
 */
export function removeHostedWorktree(job, warn = (text) => process.stderr.write(`${text}\n`), root = undefined) {
  const { worktree } = job;
  const checkout = job.hosted?.checkout;
  if (!string(worktree)) return;
  if (!isUnderHostedRoot(root, worktree)) {
    warn(`warning: ${JSON.stringify(worktree)} is not a hosted worktree of this checkout (expected ${root ? join(root, '.worktrees/hosted/<name>/<id>') : '<main>/.worktrees/hosted/<name>/<id>'}); nothing was deleted`);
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
 * Whether `branch` exists on `remote` of the hosted worktree: `{ pushed: true }`, `{ pushed: false }` (the remote answered, no such
 * branch) or `{ error }` (it could not be asked).
 */
export function branchOnRemote(worktree, remote, branch) {
  const res = git(worktree, ['ls-remote', '--exit-code', '--heads', remote, `refs/heads/${branch}`]);
  if (res.status === 0) return { pushed: true };
  if (res.status === 2) return { pushed: false };
  return { error: why(res) };
}

const readOr = (file, fallback) => { try { return readFileSync(file, 'utf8'); } catch { return fallback; } };

/**
 * The checks of a hosted job, from the files of ITS worktree (stacks.js): the script, its stack and what the gate may say about
 * it. A repository whose files show no way to run tests has stack `none`: its script checks nothing, and `verification` is `'none'`
 * so the gate says "no automatic verification" instead of a pass that means something.
 * @returns {{ stack: string, script: string, verification: 'stack' | 'none', acPattern: string }}
 */
export function hostedChecks(worktree) {
  let files = [];
  try { files = readdirSync(worktree); } catch { /* an unreadable worktree has no stack */ }
  let packageJson = null;
  try { packageJson = JSON.parse(readOr(join(worktree, 'package.json'), 'null')); } catch { /* a broken package.json shows no scripts */ }
  const read = (name) => readOr(join(worktree, name), '');
  const { stack, script } = checksFor({ files, packageJson: packageJson !== null && typeof packageJson === 'object' ? packageJson : null, read });
  return { stack, script, verification: stack === 'none' ? 'none' : 'stack', acPattern: acPattern(stack) };
}

/** Where a job's generated checks script is written. */
export const checksScriptPath = (jobFolder) => join(jobFolder, 'checks.sh');

/** Regenerates the job's checks script from its worktree (every gate run, so a changed manifest is seen) and returns it with its path. */
export function writeHostedChecks(jobFolder, worktree) {
  const checks = hostedChecks(worktree);
  const path = checksScriptPath(jobFolder);
  writeAtomic(path, checks.script);
  return { ...checks, path };
}

/**
 * The script-written `Checks:` line of a hosted job's issue.md, from its generated checks (hostedChecks): what the gate can verify.
 * A repository whose files show no way to run tests has no automatic verification.
 */
export const checksLine = ({ name, stack, verification }) => (verification === 'none'
  ? `Checks: no tests detected in ${name}, so there is no automatic verification`
  : `Checks: ${name} has ${stack} tests, which the gate runs`);

/** The text a hosted job's issue.md gets before the quoted issue: the script-written `Hosted:` line. */
export const hostedLine = ({ name, repo, main, issue }) => `Hosted: this job builds the ${name} part (${repo}) of ${main}#${issue}; the repository has no factory`;
