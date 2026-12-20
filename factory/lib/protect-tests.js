// factory/bin/protect-tests: the builder's PreToolUse hook (Claude Code). It reads the tool call as
// JSON on stdin and refuses an Edit, Write, MultiEdit or NotebookEdit that would
//   1. change a path listed in the MAIN checkout's factory/config.json `protected_tests`, or
//   2. write anywhere in the MAIN checkout except this job's `factory/jobs/<id>/build.md` and `plan.md` (a worker-mode job
//      also allows its intake.md at intake and spec.md at spec)
//      (the builder works in its worktree; the main checkout's config, engine and checks stay out of reach).
// It refuses by exiting 2 with the reason on stderr (the documented "block" form of a hook: Claude gets
// stderr as the reason and the call does not run).
//   3. write inside the CHECKOUT of a related repository of this project (`related_repos` of the project's
//      factory/config.json, folders in factory/config.local.json `related_checkouts`), with or without a factory
//      there: related repositories are read-only context. Another worktree of that repository is not its checkout.
//   4. write in the worktree of another repository of a multi-repository job (`<main>/.worktrees/repos/<name>/<id>`) unless
//      job `<id>` lists `<name>` in its job.json `repos` (not merged) and is at stage `build`, and the session is that job's
//      (or no job can be told). Those worktrees are the only place a builder writes outside its own: the related checkouts
//      stay locked (3), and the repository's own protected tests still apply there.
//   5. write inside a context worktree (`<main>/.worktrees/context/<name>/<id>`: the read-only copy of a related repository's base
//      that a job reads), whatever the job, its stage and the session. Only the builder's hook covers this; the other roles rely on their text.
//
// The target path is resolved like the kernel does: symlinks first (the leaf included), then `..`, and
// relative to the hook's cwd. It is then taken relative to the git work tree that holds it, so the same
// list guards the main checkout and every job worktree. Protected paths are compared case-insensitively
// (macOS and Windows file systems are): a false deny is harmless, a miss is not. The gate needs no such
// care: git reports the path as the index spells it. Everything else is allowed, including files outside
// any repository.
//
// Scope: only the file-editing tools. A Bash command can still write a file; the gate (which fails the
// round on a changed protected test) is the backstop. A hook that cannot decide (bad JSON, no git, no
// config) allows and prints one stderr line saying why. Through the installed CLI a stale or partial
// install makes `eminzo` exit 1, which Claude treats as non-blocking: the protection is then off until
// `eminzo install` is run again; the gate still applies.
import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { relatedNames, validRelatedRepos } from './related-repos.js';
import { nameSlug } from './repos.js';
import { JOB_ID, isMain, run } from './util.js';
import { jobStageOf, workerStageOf } from './job-stage.js';

export const REASON = 'protected test; the gate fails the round';
export const MAIN_REASON = "the main checkout is read-only for the builder except this job's build.md and plan.md";
export const RELATED_REASON = 'related repositories are read-only for factory jobs';
export const CONTEXT_REASON = 'context worktrees of related repositories are read-only: read them, never write there';
const FILE_KEYS = ['file_path', 'notebook_path'];
const JOB_FILE = /^factory\/jobs\/(\d{3,}-[a-z0-9]+(?:-[a-z0-9]+)*)\/(?:build|plan)\.md$/;
// The job worker (worker mode) also writes its intake.md and spec.md, each only while the job is at that stage.
const WORKER_FILE = /^factory\/jobs\/(\d{3,}-[a-z0-9]+(?:-[a-z0-9]+)*)\/(intake|spec)\.md$/;

/** True when `rel` is the intake.md or spec.md of a worker-mode job at that same stage. */
function workerOwnFile(rel, main) {
  const m = WORKER_FILE.exec(rel);
  if (!m) return null;
  try {
    const job = JSON.parse(readFileSync(join(main, 'factory/jobs', m[1], 'job.json'), 'utf8'));
    if (job?.worker_mode !== true) return null;
  } catch { return null; }
  return workerStageOf(jobStageOf(`factory/jobs/${m[1]}`, main)) === m[2] ? m : null;
}

/** `target` as an absolute path with every symlink resolved before `..` is applied; the file may not exist. */
export function realResolve(cwd, target) {
  let cur = isAbsolute(target) ? sep : cwd;
  try {
    cur = realpathSync(cur);
  } catch {
    cur = resolve(cur);
  }
  for (const part of target.split(/[\\/]+/)) {
    if (!part || part === '.') continue;
    if (part === '..') { cur = dirname(cur); continue; }
    const next = join(cur, part);
    try {
      cur = lstatSync(next).isSymbolicLink() ? realpathSync(next) : next;
    } catch {
      cur = next; // missing (or a dangling/looping link): keep the name
    }
  }
  return cur;
}

export const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

/** The nearest existing folder at or above `path`. */
function existingDir(path) {
  let dir = dirname(path);
  while (!isDir(dir) && dirname(dir) !== dir) dir = dirname(dir);
  return dir;
}

const slashes = (p) => p.split(sep).join('/');
const normalize = (p) => relative('/', resolve('/', String(p))).split('\\').join('/');

/** `{ top, main }` (real paths) of the repository holding `dir`, `null` when it is not in one, or `{ error }`. */
export function repoOf(dir) {
  const top = run('git', ['rev-parse', '--show-toplevel'], { cwd: dir });
  if (top.error) return { error: `git could not run (${top.error.message})` };
  if (top.status !== 0) return null;
  // No --path-format: that flag needs git 2.31. The output is relative to `dir` or absolute.
  const common = run('git', ['rev-parse', '--git-common-dir'], { cwd: dir });
  if (common.status !== 0) return { error: 'git rev-parse --git-common-dir failed' };
  try {
    return { top: realpathSync(top.stdout.trim()), main: dirname(realpathSync(resolve(dir, common.stdout.trim()))) };
  } catch (err) {
    return { error: `cannot resolve the repository (${err.message})` };
  }
}

/** The job id of the session: the branch `factory/<id>` or the worktree folder `<id>` at cwd, or null. */
function jobIdAt(cwd, main) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd) || !isDir(cwd)) return null;
  const repo = repoOf(cwd);
  if (!repo || repo.error || repo.top === main) return null;
  const branch = run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd });
  const fromBranch = /^factory\/(.+)$/.exec(branch.stdout?.trim() ?? '')?.[1];
  if (fromBranch && JOB_ID.test(fromBranch)) return fromBranch;
  return JOB_ID.test(basename(repo.top)) ? basename(repo.top) : null;
}

/** `{ json }` of the file, or `{ why }` (it is missing, unreadable, invalid or not an object). */
function readJson(file) {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8'));
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? { json: value } : { why: `${basename(file)} is not an object` };
  } catch (err) {
    return { why: `${basename(file)}: ${err.code ?? err.message}` };
  }
}

/**
 * The related checkout (`{ name, repo }`) whose top-level folder is `top`, for the project whose main checkout is at `main`.
 * `{ related: null }` when `top` is none of them; `{ related: null, why }` when the lock could not be checked. Never throws.
 */
function relatedCheckoutAt(top, main) {
  const team = readJson(join(main, 'factory/config.json'));
  if (!team.json) return { related: null, why: team.why };
  const entries = validRelatedRepos(team.json);
  if (!entries.length) return { related: null };
  const local = readJson(join(main, 'factory/config.local.json'));
  if (!local.json) return { related: null, why: local.why };
  const checkouts = local.json.related_checkouts;
  if (!checkouts || typeof checkouts !== 'object' || Array.isArray(checkouts)) return { related: null, why: 'config.local.json: no related_checkouts' };
  const names = relatedNames(entries.map((e) => e.repo));
  for (const [i, { repo }] of entries.entries()) {
    const key = Object.keys(checkouts).find((k) => k.toLowerCase() === repo.toLowerCase());
    const path = key === undefined ? undefined : checkouts[key]?.path;
    if (typeof path !== 'string' || !isAbsolute(path) || !isDir(path)) continue;
    const there = repoOf(path);
    if (there && !there.error && there.top === top) return { related: { name: names[i], repo } };
  }
  return { related: null };
}

/** The project the hook runs for: `CLAUDE_PROJECT_DIR` when it is an existing absolute folder, else the folder of the hook cwd. */
function projectOf(cwd, env) {
  const dir = env?.CLAUDE_PROJECT_DIR;
  if (typeof dir === 'string' && isAbsolute(dir) && isDir(dir)) {
    const repo = repoOf(dir);
    if (repo && !repo.error) return repo;
  }
  // No project dir and the session is inside a worktree of a related repository: its own git says the project is that related
  // checkout, which is not the project the factory runs for. The project is the main checkout that holds `.worktrees/repos`.
  for (const kind of ['repos', 'context']) {
    const inside = realOr(cwd).split(`${sep}.worktrees${sep}${kind}${sep}`);
    if (inside.length > 1 && inside[0]) return repoOf(inside[0]) ?? { error: `${inside[0]} holds .worktrees/${kind} but is not a repository` };
  }
  return repoOf(cwd);
}

const realOr = (path) => { try { return realpathSync(path); } catch { return resolve(path); } };

/**
 * The verdict for one tool call: `{ deny: reason }` or `{ allow: true, note? }` (a note says why the hook could not decide).
 * `env` is where `CLAUDE_PROJECT_DIR` is read. Never throws.
 */
export function decide(input, env = process.env) {
  const { lockNote, ...verdict } = decideInner(input, env);
  return verdict.allow && !verdict.note && lockNote ? { ...verdict, note: lockNote } : verdict;
}

/** True when `file` is inside `<projectMain>/.worktrees/context/<folder>/<id>` (real paths): the read-only context of a job. */
function inContextWorktree(file, projectMain) {
  const rel = relative(join(realOr(projectMain), '.worktrees', 'context'), file);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return false;
  const parts = rel.split(sep);
  return parts.length >= 2 && JOB_ID.test(parts[1]);
}

/** `{ folder, id }` when `top` is `<projectMain>/.worktrees/repos/<folder>/<id>` (two levels, real paths), else null. */
function reposWorktreeAt(top, projectMain) {
  const rel = relative(join(projectMain, '.worktrees', 'repos'), top);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null;
  const parts = rel.split(sep);
  return parts.length === 2 && JOB_ID.test(parts[1]) ? { folder: parts[0], id: parts[1] } : null;
}

/**
 * The verdict for a target inside a repository worktree of a multi-repository job: allowed only for the job that lists the
 * repository (not merged) while it builds, from that job's own session. `{ deny }` otherwise.
 */
function reposWorktreeVerdict({ folder, id }, main, input) {
  const denied = { deny: `${folder} is open for edits only for job ${id} while it builds` };
  const { json: job } = readJson(join(main, 'factory/jobs', id, 'job.json'));
  if (!job || job.stage !== 'build' || !Array.isArray(job.repos)) return denied;
  const listed = job.repos.some((r) => r && !r.main && !r.merged && typeof r.name === 'string' && nameSlug(r.name) === folder);
  if (!listed) return denied;
  const session = jobIdAt(input.cwd, main);
  return session && session !== id ? denied : { allow: true };
}

function decideInner(input, env) {
  const target = FILE_KEYS.map((k) => input?.tool_input?.[k]).find((v) => typeof v === 'string' && v);
  if (!target) return { allow: true };
  const cwd = typeof input.cwd === 'string' && isAbsolute(input.cwd) && isDir(input.cwd) ? input.cwd : process.cwd();
  const file = realResolve(cwd, target);
  const repo = repoOf(existingDir(file));
  if (!repo) return { allow: true }; // not in a repository: nothing to protect
  if (repo.error) return { allow: true, note: repo.error };
  let lockNote;
  const project = projectOf(cwd, env);
  if (!project || project.error) {
    lockNote = `related lock not checked: ${project?.error ?? 'the project repository is unknown'}`;
  } else {
    if (inContextWorktree(file, project.main)) return { deny: CONTEXT_REASON };
    const { related, why } = relatedCheckoutAt(repo.top, project.main);
    if (related) return { deny: `${RELATED_REASON}: ${related.name} is a checkout of ${related.repo}; read it, never write there` };
    if (why) lockNote = `related lock not checked: ${why}`;
  }
  const own = project && !project.error ? reposWorktreeAt(repo.top, project.main) : null;
  if (own) {
    const verdict = reposWorktreeVerdict(own, project.main, input);
    if (verdict.deny) return verdict;
    // The repository's own factory (when it has one) still guards its protected tests; one without a factory has no config to read,
    // and that is no news here.
    const { note, ...rest } = decideRest(input, repo, file);
    void note;
    return { ...rest, lockNote };
  }
  const rest = decideRest(input, repo, file);
  return { ...rest, lockNote };
}

function decideRest(input, repo, file) {
  let config;
  try {
    config = JSON.parse(readFileSync(join(repo.main, 'factory/config.json'), 'utf8'));
  } catch (err) {
    return { allow: true, note: `no readable factory/config.json in the main checkout (${err.code ?? err.message})` };
  }
  const rel = slashes(relative(repo.top, file));
  if (rel.startsWith('..')) return { allow: true };
  const guarded = (Array.isArray(config?.protected_tests) ? config.protected_tests : [])
    .filter((p) => typeof p === 'string').map((p) => normalize(p).toLowerCase());
  if (guarded.includes(rel.toLowerCase())) return { deny: REASON };
  if (repo.top === repo.main) {
    const own = JOB_FILE.exec(rel) ?? workerOwnFile(rel, repo.main);
    const jobId = jobIdAt(input.cwd, repo.main);
    if (!own || (jobId && own[1] !== jobId)) return { deny: MAIN_REASON };
  }
  return { allow: true };
}

function main() {
  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    process.stderr.write('protect-tests: not enforced: the hook input is not JSON\n');
    return 0;
  }
  const verdict = decide(input);
  if (verdict.deny) {
    process.stderr.write(`${verdict.deny}\n`);
    return 2;
  }
  if (verdict.note) process.stderr.write(`protect-tests: not enforced: ${verdict.note}\n`);
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main();
