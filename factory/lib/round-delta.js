// The real change of a build round, computed from git. What git can say, the engine says itself and never takes from the agent's
// report (build.md): a failed edit, a wrong path, a failed push or a wrong worktree show up as a claim the delta does not back.
// The invariant is "the builder's claims match git", not "every round has commits": a round may legitimately change nothing (a
// builder disputing every finding, a gate retry after a flaky test or an environment fix, a rework note that needs no code), so an
// empty delta is allowed when build.md claims no file change. `build>gate` and `selfcheck` refuse when build.md `## Changes` names a
// file the round's delta does not touch, and `build>gate` refuses a repository whose new commits are not on its remote.
//
// The round's delta runs from the round reference, per repository:
//   - round 1: the merge base of the repository's base and its HEAD;
//   - round N > 1: the head recorded when round N-1 went to review (`job.round_heads`, a repository's `heads`).
// A gate retry inside the round keeps that reference and adds a note measured from the head of the failed attempt (`job.attempt`).
// The head compared is the worktree's HEAD: it is what the gate checks out (the checks run in the worktree) and what the reviewers
// diff. The push remote is the repository's `push` remote of its Repo line (its base's remote; the main one's is the base's).
// Anything git cannot answer (no reference, an unreachable remote, a bad base) is unknown: it never refuses, and a remote that cannot
// be asked is a visible note instead.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { jobRepos, isMultiRepo } from '../job-repos.js';
import { baseRef, jobDir, run } from './util.js';
import { repoBase } from './repos.js';

const SHA = /^[0-9a-f]{7,64}$/;
const short = (sha) => String(sha).slice(0, 7);
const GIT_TIMEOUT_MS = 20000;

/** The `path` of every `path:line` reference in a review file; absolute paths are made relative to `root`. */
export function citedPaths(text, root = '') {
  const out = new Set();
  const prefix = root ? `${root.replace(/\/+$/, '')}/` : null;
  for (const m of String(text ?? '').matchAll(/(?:^|[\s`*"'[(])((?:\/|\.\/)?(?:[\w.@-]+\/)*[\w.@-]+\.[A-Za-z0-9]+):\d+/g)) {
    let path = m[1];
    if (prefix && path.startsWith(prefix)) path = path.slice(prefix.length);
    out.add(path.replace(/^\.\//, ''));
  }
  return out;
}

/**
 * The `{ repo, path }` of every `path:line` reference of `text`; in a job with several repositories a reference may be
 * `<repository>:path:line` (repo is then that name), otherwise repo is null (the main repository).
 */
export function citedRefs(text, names = [], roots = []) {
  const out = [];
  const seen = new Set();
  const prefixes = roots.filter((r) => typeof r === 'string' && r).map((r) => `${r.replace(/\/+$/, '')}/`);
  for (const m of String(text ?? '').matchAll(/(?:^|[\s`*"'[(])(?:([\w.-]+):)?((?:\/|\.\/)?(?:[\w.@-]+\/)*[\w.@-]+\.[A-Za-z0-9]+):\d+/g)) {
    const repo = m[1] && names.includes(m[1]) ? m[1] : null;
    let path = m[2];
    const root = prefixes.find((p) => path.startsWith(p));
    if (root) path = path.slice(root.length);
    path = path.replace(/^\.\//, '');
    const key = `${repo}\0${path}`;
    if (!seen.has(key)) { seen.add(key); out.push({ repo, path }); }
  }
  return out;
}

/** The key of a repository in `job.attempt`: its name, `main` for the main repository of a job with no plan name. */
const keyOf = (entry) => entry.name ?? 'main';

/** The head recorded for the newest round before the current one: `{ round, sha }`, or null when none is recorded. */
function previousRound(job, heads) {
  const rounds = Object.keys(heads ?? {}).map(Number).filter((n) => n < job.round).sort((a, b) => b - a);
  return rounds.length ? { round: rounds[0], sha: heads[String(rounds[0])] } : null;
}

// A git that never prompts and never hangs: the remote may be offline or ask for a login.
const git = (cwd, args) => run('git', args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, timeout: GIT_TIMEOUT_MS, killSignal: 'SIGKILL' });
const out = (cwd, args) => { const res = git(cwd, args); return res.status === 0 ? res.stdout.trim() : null; };

/**
 * Where the round's delta starts, for one repository: `{ sha, label }`; `{ unknown: true }` when no reference can be known (a round
 * after the first with no recorded head, no merge base, a base that cannot be read).
 */
export function referenceOf(config, job, entry) {
  if (job.round > 1) {
    const prev = previousRound(job, entry.heads ?? {});
    return typeof prev?.sha === 'string' ? { sha: prev.sha, label: `round ${prev.round}` } : { unknown: true };
  }
  let base;
  try { base = repoBase(config, entry).base; } catch { return { unknown: true }; }
  const mb = out(entry.worktree, ['merge-base', base, 'HEAD']);
  return mb && SHA.test(mb) ? { sha: mb, label: 'the base' } : { unknown: true };
}

/** `the base (merge base abc1234)` or `round 2 (head ab9b323)`: how a reference reads in a sentence. */
const refText = (from) => (from.label === 'the base' ? `the base (merge base ${short(from.sha)})` : `${from.label} (head ${short(from.sha)})`);

/** Files of `from..HEAD` with their added and deleted lines (`-` counts of a binary file are 0). */
function filesBetween(cwd, from) {
  const res = git(cwd, ['diff', '--numstat', '--no-renames', from, 'HEAD']);
  if (res.status !== 0) return null;
  return res.stdout.split('\n').filter(Boolean).map((line) => {
    const [added, deleted, ...rest] = line.split('\t');
    return { path: rest.join('\t'), added: Number(added) || 0, deleted: Number(deleted) || 0 };
  });
}

/** The paths changed between `from` and HEAD in `cwd`, or null when git cannot say. */
export function pathsSince(cwd, from) {
  const files = filesBetween(cwd, from);
  return files ? new Set(files.map((f) => f.path)) : null;
}

/** Whether `factory/<id>` on `remote` is the worktree's HEAD: `{ pushed: true }`, `{ pushed: false, remoteHead }` or `{ error }`. */
function pushState(cwd, remote, branch, head) {
  const res = git(cwd, ['ls-remote', '--heads', remote, `refs/heads/${branch}`]);
  if (res.status !== 0) return { error: String(res.stderr || res.error?.message || `exit ${res.status}`).trim().split('\n')[0] || 'no answer' };
  const remoteHead = res.stdout.split(/\s+/)[0] || null;
  return remoteHead === head ? { pushed: true } : { pushed: false, remoteHead };
}

/**
 * The real change of one repository's round: its reference, the commits and files since it, the retry's own delta (from the failed
 * gate attempt, when there was one) and, with `pushed`, whether the branch on the repository's push remote is the worktree's HEAD.
 * `delta.empty` is true when the round has no new commit. `delta.unknown` is true when no reference exists or git could not answer.
 */
export function repoDelta(config, job, entry, { pushed = false } = {}) {
  const name = entry.name ?? null;
  const cwd = entry.worktree;
  const base = { name, main: Boolean(entry.main), worktree: cwd, from: null, head: null, commits: [], files: [], added: 0, deleted: 0, empty: false, unknown: true, push: null, retry: null };
  if (typeof cwd !== 'string' || !cwd) return base;
  const head = out(cwd, ['rev-parse', 'HEAD']);
  if (!head || !SHA.test(head)) return base;
  const from = referenceOf(config, job, entry);
  if (from.unknown) return { ...base, head };
  const log = git(cwd, ['log', '--format=%H%x09%s', `${from.sha}..HEAD`]);
  const files = filesBetween(cwd, from.sha);
  if (log.status !== 0 || !files) return { ...base, head, from };
  const commits = log.stdout.split('\n').filter(Boolean).map((l) => { const [sha, ...s] = l.split('\t'); return { sha, subject: s.join('\t') }; });
  const result = {
    ...base, head, from, commits, files,
    added: files.reduce((n, f) => n + f.added, 0), deleted: files.reduce((n, f) => n + f.deleted, 0),
    empty: commits.length === 0, unknown: false,
  };
  const earlier = job.attempt?.round === job.round ? job.attempt.repos?.[keyOf(entry)]?.retry_from : null;
  if (typeof earlier === 'string') {
    const n = out(cwd, ['rev-list', '--count', `${earlier}..HEAD`]);
    result.retry = { from: earlier, commits: n === null ? null : Number(n) };
  }
  if (pushed && commits.length) {
    let remote = null;
    try { remote = repoBase(config, entry).remote; } catch { /* an unreadable base: the remote stays unknown */ }
    result.push = remote ? { ...pushState(cwd, remote, `factory/${job.id}`, head), remote } : { error: 'the push remote is not known', remote: '?' };
  }
  return result;
}

/** The delta of every unmerged repository of the job (one entry for a job with one repository), in plan order. */
export function jobDeltas(config, job, options = {}) {
  return jobRepos(job).filter((r) => !r.merged).map((entry) => repoDelta(config, job, entry, options));
}

const where = (d, multi) => (multi && d.name ? `${d.name}: ` : '');

/**
 * The files `## Changes` of build.md names, as `{ repo, path }`: a backticked path at the start of a list item (`- \`src/a.js\`: ...`),
 * `repo:path` in a job with several repositories, or a path under a `### <name>` sub-heading. `:line` suffixes are dropped. Anything
 * that does not look like a path (no `/` and no `.`) is ignored.
 */
export function claimedFiles(root, job) {
  let text;
  try { text = readFileSync(join(jobDir(root, job.id), 'build.md'), 'utf8'); } catch { return []; }
  const names = jobRepos(job).map((r) => r.name).filter(Boolean);
  const out = [];
  let inChanges = false;
  let sub = null;
  for (const line of text.split('\n')) {
    const h = line.match(/^(#{2,3})\s+(.*?)\s*$/);
    if (h) {
      if (h[1] === '##') { inChanges = /^Changes\b/i.test(h[2]); sub = null; } else if (inChanges) sub = names.find((n) => n === h[2].replace(/[`*]/g, '').trim()) ?? null;
      continue;
    }
    if (!inChanges) continue;
    const m = line.match(/^\s*(?:[-*]|\d+\.)\s*`([^`\s]+)`/);
    if (!m) continue;
    let token = m[1].replace(/:\d+(?:-\d+)?$/, '').replace(/^\.\//, '');
    let repo = sub;
    const colon = token.indexOf(':');
    if (colon > 0 && names.includes(token.slice(0, colon))) { repo = token.slice(0, colon); token = token.slice(colon + 1); }
    if (!/[/.]/.test(token) || token.includes(':')) continue;
    out.push({ repo, path: token });
  }
  return out;
}

/** True when the round's delta touches `path` (a file, or a directory named with a trailing `/`). */
const touches = (d, path) => d.files.some((f) => f.path === path || (path.endsWith('/') && f.path.startsWith(path)));

/**
 * What stops a round from being ready, as plain facts the orchestrator can pass to the builder, and notes for what could not be
 * checked. An empty delta is fine when build.md claims no file; a claim the delta does not touch is the problem, and so are new
 * commits that are not on the remote (`pushed: false` for selfcheck, which runs before the builder pushes). What git cannot answer
 * never refuses: an unreachable remote is a note.
 * @returns {{ problems: string[], notes: string[] }}
 */
export function deltaFindings(root, config, job, { pushed = true } = {}) {
  const multi = isMultiRepo(job);
  const deltas = jobDeltas(config, job, { pushed });
  const claims = claimedFiles(root, job);
  const problems = [];
  const notes = [];
  for (const d of deltas) {
    if (d.unknown) continue;
    const mine = claims.filter((c) => (c.repo ? c.repo === d.name : d.main));
    const missing = [...new Set(mine.map((c) => c.path))].filter((path) => !touches(d, path));
    for (const path of missing.slice(0, 10)) {
      problems.push(`${where(d, multi)}build.md says ${path} changed, but no commit since ${refText(d.from)} touches it: the round is not ready`);
    }
    const push = d.push;
    if (!push) continue;
    if (push.error) notes.push(`${where(d, multi)}could not check ${push.remote} for factory/${job.id} (${push.error}); the push was not verified`);
    // A repository of a job with several whose branch is not on its remote at all is named by openRepoPrs, with the first push command.
    else if (!push.pushed && !(multi && !push.remoteHead)) {
      problems.push(`${where(d, multi)}not pushed: local head ${short(d.head)}, ${push.remote}/factory/${job.id} ${push.remoteHead ? `is at ${short(push.remoteHead)}` : 'does not exist'}; push it: git -C ${d.worktree} push ${push.remote} factory/${job.id}`);
    }
  }
  return { problems, notes };
}

/**
 * The record `build>gate` keeps in `job.attempt` once a round passes: per repository the head the gate will check, and `retry_from`,
 * the head of the failed gate attempt this one follows (a retry inside the round), plus the notes of what could not be verified.
 */
export function attemptRecord(config, job, notes = []) {
  const repos = {};
  for (const entry of jobRepos(job).filter((r) => !r.merged)) {
    const head = out(entry.worktree, ['rev-parse', 'HEAD']);
    if (!head || !SHA.test(head)) continue;
    const before = job.attempt?.round === job.round ? job.attempt.repos?.[keyOf(entry)]?.head : null;
    repos[keyOf(entry)] = { head, ...(typeof before === 'string' ? { retry_from: before } : {}) };
  }
  return { round: job.round, repos, ...(notes.length ? { notes } : {}) };
}

const CAP = 20;

/** The `- <sha> <subject>` and `- <path> +a -d` lines of a delta, capped. */
function deltaLines(d) {
  const files = d.files.slice(0, CAP).map((f) => `  - ${f.path} +${f.added} -${f.deleted}`);
  if (d.files.length > CAP) files.push(`  - ... ${d.files.length - CAP} more files`);
  const commits = d.commits.slice(0, CAP).map((c) => `  - ${short(c.sha)} ${c.subject}`);
  if (d.commits.length > CAP) commits.push(`  - ... ${d.commits.length - CAP} more commits`);
  return ['  Commits:', ...commits, '  Files:', ...files];
}

/**
 * The `## Round delta` section of round-N/context.md: the whole round's commits and files (+/-) from git, a note for a gate retry, what
 * could not be verified, then each open blocker of round N-1 that cites a file this round has not touched (a plain fact: a fix may live
 * elsewhere, so nothing is refused). A round with no new commit says so plainly: a dispute or a retry reads as what it is.
 * `blockers` is `[{ lens, text }]`, the `[blocker]` lines of the previous round's reviews that asked for CHANGES.
 */
export function deltaSection(config, job, blockers = []) {
  const multi = isMultiRepo(job);
  const deltas = jobDeltas(config, job);
  const lines = ['## Round delta', '', 'Computed by the engine from git, not from build.md: what the builder says it changed is not evidence.', ''];
  for (const d of deltas) {
    const label = d.name ?? 'this repository';
    if (d.unknown) { lines.push(`- ${label}: unknown (git could not say what changed; review the full change)`); continue; }
    if (d.empty) {
      lines.push(`- ${label}: No new commits this round (head ${short(d.head)}), since ${refText(d.from)}.`);
    } else {
      lines.push(`- ${label}: since ${refText(d.from)}, now ${short(d.head)}: ${d.commits.length === 1 ? '1 commit' : `${d.commits.length} commits`}, ${d.files.length === 1 ? '1 file' : `${d.files.length} files`}, +${d.added} -${d.deleted}`);
      lines.push(...deltaLines(d));
    }
    if (d.retry) lines.push(`  Gate retry: ${d.retry.commits === 0 ? 'no new commits' : `${d.retry.commits ?? 'unknown number of'} new commit${d.retry.commits === 1 ? '' : 's'}`} since the failed gate attempt (head ${short(d.retry.from)}).`);
  }
  for (const note of job.attempt?.round === job.round ? job.attempt.notes ?? [] : []) lines.push(`- Note: ${note}`);
  lines.push('');
  if (job.round > 1 && blockers.length) {
    const names = multi ? jobRepos(job).map((r) => r.name).filter(Boolean) : [];
    const entries = jobRepos(job).filter((r) => !r.merged);
    const roots = entries.map((r) => r.worktree);
    const mainEntry = entries.find((r) => r.main) ?? entries[0];
    const touched = new Map();
    const touchedIn = (entry) => {
      const key = keyOf(entry);
      if (!touched.has(key)) {
        const prev = previousRound(job, entry.heads ?? {});
        touched.set(key, typeof prev?.sha === 'string' ? pathsSince(entry.worktree, prev.sha) : null);
      }
      return touched.get(key);
    };
    const untouched = [];
    for (const b of blockers) {
      for (const ref of citedRefs(b.text, names, roots)) {
        const entry = ref.repo ? entries.find((r) => r.name === ref.repo) : mainEntry;
        const set = entry ? touchedIn(entry) : null;
        if (set && !set.has(ref.path)) untouched.push(`- ${b.lens}: ${ref.repo ? `${ref.repo}:` : ''}${ref.path} untouched since round ${job.round - 1}: ${b.text.replace(/^\[blocker\]\s*/i, '').slice(0, 160)}`);
      }
    }
    lines.push('### Blockers whose file this round did not touch', '',
      'Plain fact, not a verdict: a fix can live in another file. Check each one.', '',
      ...(untouched.length ? untouched.slice(0, 50) : ['None.']), '');
  }
  return lines;
}
