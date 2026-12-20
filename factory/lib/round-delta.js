// The real change of a build attempt, computed from git. What git can say, the engine says itself and never takes from the agent's
// report (build.md): a failed edit, a wrong path, a failed push or a wrong worktree show up here as "no new commits" or "not pushed"
// whatever the builder wrote. `build>gate` and `selfcheck` refuse an empty or unpushed attempt with the facts below, and the gate
// writes the delta into round-N/context.md for the reviewers and the approver.
//
// The reference head is the head the engine last gated or reviewed for the job, per repository:
//   - a gate retry in the same round: the head of the failed gate attempt (`job.attempt`, recorded at build>gate);
//   - round N > 1: the head recorded at review in round N-1 (`job.round_heads`, a repository's `heads`);
//   - round 1: the merge base of the repository's base and its HEAD.
// The head compared is the worktree's HEAD: it is what the gate checks out (the checks run in the worktree) and what the reviewers diff.
import { jobRepos, isMultiRepo } from '../job-repos.js';
import { baseRef, run } from './util.js';
import { repoBase } from './repos.js';

const SHA = /^[0-9a-f]{7,64}$/;
const short = (sha) => String(sha).slice(0, 7);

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
export function citedRefs(text, names = []) {
  const out = [];
  const seen = new Set();
  for (const m of String(text ?? '').matchAll(/(?:^|[\s`*"'[(])(?:([\w.-]+):)?((?:\/|\.\/)?(?:[\w.@-]+\/)*[\w.@-]+\.[A-Za-z0-9]+):\d+/g)) {
    const repo = m[1] && names.includes(m[1]) ? m[1] : null;
    const path = m[2].replace(/^\.\//, '');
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

const git = (cwd, args) => run('git', args, { cwd });
const out = (cwd, args) => { const res = git(cwd, args); return res.status === 0 ? res.stdout.trim() : null; };

/**
 * Where this attempt's delta starts, for one repository: `{ sha, label }`; `{ unknown: true }` when no reference can be known (a round
 * after the first with no recorded head, or no merge base): nothing is then refused.
 * `settled` (the context the gate writes, after the attempt was recorded) reads the reference recorded with the attempt.
 */
export function referenceOf(config, job, entry, { settled = false } = {}) {
  const attempt = job.attempt?.round === job.round ? job.attempt.repos?.[keyOf(entry)] : null;
  if (settled && typeof attempt?.from === 'string') return { sha: attempt.from, label: attempt.label ?? 'the previous attempt' };
  if (!settled && typeof attempt?.head === 'string') return { sha: attempt.head, label: 'the failed gate attempt' };
  const heads = entry.heads ?? {};
  if (job.round > 1) {
    const prev = previousRound(job, heads);
    return typeof prev?.sha === 'string' ? { sha: prev.sha, label: `round ${prev.round}` } : { unknown: true };
  }
  let base;
  try { base = repoBase(config, entry).base; } catch { return { unknown: true }; }
  const mb = out(entry.worktree, ['merge-base', base, 'HEAD']);
  return mb && SHA.test(mb) ? { sha: mb, label: 'the base', base } : { unknown: true };
}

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

/** Whether `factory/<id>` on the remote is the worktree's HEAD: `{ pushed: true }`, `{ pushed: false, remoteHead }` or `{ error }`. */
function pushState(cwd, remote, branch, head) {
  const res = git(cwd, ['ls-remote', '--heads', remote, `refs/heads/${branch}`]);
  if (res.status !== 0) return { error: String(res.stderr || res.error?.message || `exit ${res.status}`).trim().split('\n')[0] };
  const remoteHead = res.stdout.split(/\s+/)[0] || null;
  return remoteHead === head ? { pushed: true } : { pushed: false, remoteHead };
}

/**
 * The real change of one repository's attempt: its reference, the commits and files since it, and (with `pushed`) whether the branch
 * on the remote is the worktree's HEAD. `delta.empty` is true when there is no new commit or the commits change no file.
 * `delta.unknown` is true when no reference exists or git could not answer; it never counts as empty.
 */
export function repoDelta(config, job, entry, { pushed = false, settled = false } = {}) {
  const name = entry.name ?? null;
  const cwd = entry.worktree;
  const base = { name, worktree: cwd, from: null, head: null, commits: [], files: [], added: 0, deleted: 0, empty: false, unknown: true, push: null };
  if (typeof cwd !== 'string' || !cwd) return base;
  const head = out(cwd, ['rev-parse', 'HEAD']);
  if (!head || !SHA.test(head)) return base;
  const from = referenceOf(config, job, entry, { settled });
  if (from.unknown) return { ...base, head };
  const log = git(cwd, ['log', '--format=%H%x09%s', `${from.sha}..HEAD`]);
  const files = filesBetween(cwd, from.sha);
  if (log.status !== 0 || !files) return { ...base, head, from };
  const commits = log.stdout.split('\n').filter(Boolean).map((l) => { const [sha, ...s] = l.split('\t'); return { sha, subject: s.join('\t') }; });
  const result = {
    ...base, head, from, commits, files,
    added: files.reduce((n, f) => n + f.added, 0), deleted: files.reduce((n, f) => n + f.deleted, 0),
    empty: commits.length === 0 || files.length === 0, unknown: false,
  };
  if (pushed && !result.empty) {
    const remote = (entry.main ? baseRef(config) : repoBase(config, entry)).remote;
    result.push = pushState(cwd, remote, `factory/${job.id}`, head);
    result.push.remote = remote;
  }
  return result;
}

/** The delta of every unmerged repository of the job (one entry for a job with one repository), in plan order. */
export function jobDeltas(config, job, options = {}) {
  return jobRepos(job).filter((r) => !r.merged).map((entry) => repoDelta(config, job, entry, options));
}

const where = (d, multi) => (multi && d.name ? `${d.name}: ` : '');

/** The plain fact for an empty delta: what the reference was and the head the work should have moved. */
function emptyFact(d, multi) {
  const ref = d.from.label === 'the base' ? `the base (merge base ${short(d.from.sha)})` : `${d.from.label} (head ${short(d.from.sha)})`;
  const what = d.commits.length ? `${d.commits.length} ${d.commits.length === 1 ? 'commit' : 'commits'} since ${ref} change no file` : `no new commits since ${ref}`;
  return `${where(d, multi)}${what}: the round is not ready`;
}

/**
 * What stops an attempt from being ready, as plain facts the orchestrator can pass to the builder; empty when nothing does.
 * With several repositories the attempt is empty only when no repository changed (a fix may live in one of them); a repository
 * that changed must be pushed. `pushed: false` (selfcheck, which runs before the builder pushes) does not look at the remote.
 * What git cannot answer is never a problem here.
 */
export function deltaProblems(config, job, { pushed = true } = {}) {
  const deltas = jobDeltas(config, job, { pushed });
  const known = deltas.filter((d) => !d.unknown);
  if (!known.length) return [];
  const multi = isMultiRepo(job);
  const changed = known.filter((d) => !d.empty);
  if (!changed.length) return known.map((d) => emptyFact(d, multi));
  const problems = [];
  for (const d of changed) {
    const push = d.push;
    if (!push) continue;
    if (push.error) problems.push(`${where(d, multi)}could not check the remote ${push.remote} for factory/${job.id} (${push.error}): the round is not ready`);
    // A repository of a job with several whose branch is not on its remote at all is named by openRepoPrs, with the first push command.
    else if (!push.pushed && !(multi && !push.remoteHead)) {
      problems.push(`${where(d, multi)}not pushed: local head ${short(d.head)}, ${push.remote}/factory/${job.id} ${push.remoteHead ? `is at ${short(push.remoteHead)}` : 'does not exist'}; push it: git -C ${d.worktree} push ${push.remote} factory/${job.id}`);
    }
  }
  return problems;
}

/**
 * The record `build>gate` keeps in `job.attempt` once an attempt passes: per repository the head the gate will check and where its
 * delta started. The next attempt of the same round starts from that head; the context reads `from`.
 */
export function attemptRecord(config, job) {
  const repos = {};
  for (const entry of jobRepos(job).filter((r) => !r.merged)) {
    const d = repoDelta(config, job, entry);
    if (typeof d.head !== 'string') continue;
    repos[keyOf(entry)] = { head: d.head, ...(d.from && !d.from.unknown ? { from: d.from.sha, label: d.from.label } : {}) };
  }
  return { round: job.round, repos };
}

const CAP = 20;

/** The `- <sha> <subject>` and `- <path> +a -d` lines of a delta, capped. */
function deltaLines(d) {
  const files = d.files.slice(0, CAP).map((f) => `  - ${f.path} +${f.added} -${f.deleted}`);
  if (d.files.length > CAP) files.push(`  - ... ${d.files.length - CAP} more files`);
  const commits = d.commits.slice(0, CAP).map((c) => `  - ${short(c.sha)} ${c.subject}`);
  if (d.commits.length > CAP) commits.push(`  - ... ${d.commits.length - CAP} more commits`);
  return [`  Commits:`, ...commits, `  Files:`, ...files];
}

/**
 * The `## Round delta` section of round-N/context.md: this attempt's commits and files (+/-) from git, then each open blocker of
 * round N-1 that cites a file this round has not touched (a plain fact: a fix may live elsewhere, so nothing is refused).
 * `blockers` is `[{ lens, text }]`, the `[blocker]` lines of the previous round's reviews that asked for CHANGES.
 */
export function deltaSection(config, job, blockers = []) {
  const multi = isMultiRepo(job);
  const deltas = jobDeltas(config, job, { settled: true });
  const lines = ['## Round delta', '', 'Computed by the engine from git, not from build.md: what the builder says it changed is not evidence.', ''];
  for (const d of deltas) {
    const label = d.name ?? 'this repository';
    if (d.unknown) { lines.push(`- ${label}: unknown (git could not say what changed; review the full change)`); continue; }
    const since = d.from.label === 'the base' ? `the base (merge base ${short(d.from.sha)})` : `${d.from.label} (head ${short(d.from.sha)})`;
    lines.push(`- ${label}: since ${since}, now ${short(d.head)}: ${d.commits.length === 1 ? '1 commit' : `${d.commits.length} commits`}, ${d.files.length === 1 ? '1 file' : `${d.files.length} files`}, +${d.added} -${d.deleted}${d.empty ? ' (empty)' : ''}`);
    if (!d.empty) lines.push(...deltaLines(d));
  }
  lines.push('');
  if (job.round > 1 && blockers.length) {
    const names = multi ? jobRepos(job).map((r) => r.name).filter(Boolean) : [];
    const touched = new Map();
    const touchedIn = (entry) => {
      const key = keyOf(entry);
      if (!touched.has(key)) {
        const prev = previousRound(job, entry.heads ?? {});
        touched.set(key, typeof prev?.sha === 'string' ? pathsSince(entry.worktree, prev.sha) : null);
      }
      return touched.get(key);
    };
    const entries = jobRepos(job).filter((r) => !r.merged);
    const mainEntry = entries.find((r) => r.main) ?? entries[0];
    const untouched = [];
    for (const b of blockers) {
      for (const ref of citedRefs(b.text, names)) {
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
