// The shared learning branch. Each finished job leaves a record (`factory/jobs/<id>/learning.md`, see learning.js); this
// module shares the records of a team on ONE stable branch, `factory/learnings`, and ONE pull request.
//   - planLearnings(...) is pure: from the records of the base tree, of the remote branch and of this machine it computes
//     the files of the branch, the regenerated project.md lessons section and the suggestions for the PR body.
//   - shareLearnings(...) (below) is the thin git/gh wrapper that builds the branch in a temporary worktree and pushes it.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { applyLessons, compareJobIds, existingLessons, normalizeLesson, rankLessons } from './lessons.js';
import { sectionLines } from './section.js';
import { writeLearning } from './learning.js';
import { DEFAULT_LAST } from './lessons.js';
import { JOB_ID, Refused, Usage, baseRef, jobDir, learningsShare, mustRun, readText, run, writeAtomic } from './util.js';

export const LEARNINGS_BRANCH = 'factory/learnings';
export const LEARNINGS_DIR = 'factory/learnings';
/** A lesson enters project.md when this many different jobs have it. */
export const PROMOTE_AT = 2;
/** The window of "a guide nobody used". */
export const UNUSED_WINDOW = 20;

const NONE = /^none\.?$/i;
const MAX_SUGGESTIONS = 10;

/** `factory/learnings/<finished YYYY-MM-DD>-<job-id>.md`; a record without a date is `undated-<job-id>`. */
export function recordPath(id, finished) {
  return `${LEARNINGS_DIR}/${/^\d{4}-\d{2}-\d{2}$/.test(finished ?? '') ? finished : 'undated'}-${id}.md`;
}

/** The record text as plain data; every field is empty when the text is not a record. */
export function parseRecord(text) {
  const src = String(text ?? '').replace(/\r/g, '');
  const header = Object.fromEntries((src.split('\n')[1] ?? '').split(' · ').map((p) => p.split(/:\s(.*)/s).slice(0, 2)).filter(([k, v]) => k && v));
  const items = (title) => (sectionLines(src, title, { exact: true }) ?? [])
    .map((l) => l.text.trim().replace(/^[-*]\s+/, '')).filter((t) => t && !NONE.test(t));
  const rounds = Number(header.Rounds);
  return {
    id: /^# Learning: (\S+)/.exec(src)?.[1] ?? null,
    outcome: header.Outcome ?? null,
    rounds: Number.isInteger(rounds) ? rounds : null,
    finished: header.Finished ?? null,
    gate: items('Gate'), reviews: items('Reviews'), lessons: items('Lessons'),
    used: items('Guidance used'), impact: items('Product map impact'),
  };
}

/** The gate steps a `round N: FAIL (retry K: step: result; step: result)` line names. */
function failedSteps(line) {
  const detail = /^round \d+: FAIL \((.*)\)$/.exec(line)?.[1];
  return detail ? detail.replace(/^retry \d+:\s*/, '').split('; ').map((s) => s.split(': ')[0].trim()).filter(Boolean) : [];
}

/** `{ key -> [job ids] }` of the distinct jobs a value appears in, as the entries with at least `min` jobs, most first. */
function inJobs(records, valuesOf, min = PROMOTE_AT) {
  const by = new Map();
  for (const r of records) for (const v of new Set(valuesOf(r))) by.set(v, [...(by.get(v) ?? []), r.id]);
  return [...by].filter(([, ids]) => ids.length >= min).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
}

/** Suggestions with their evidence; every one is computed from the records, none is a verdict. */
function suggest(records) {
  const out = [];
  for (const [step, ids] of inJobs(records, (r) => r.gate.flatMap(failedSteps))) {
    out.push(`The gate step "${step}" failed in ${ids.length} jobs (${ids.join(', ')}): should the builder run it before pushing?`);
  }
  for (const [adr, ids] of inJobs(records, (r) => r.reviews.flatMap((l) => l.match(/\bADR-\d+/g) ?? []))) {
    out.push(`${adr} is named in the blockers of ${ids.length} jobs (${ids.join(', ')}): does it need a check (an "Enforced by:" line)?`);
  }
  if (records.length > UNUSED_WINDOW) {
    const recent = new Set(records.slice(-UNUSED_WINDOW).flatMap((r) => r.used));
    const old = [...new Set(records.slice(0, -UNUSED_WINDOW).flatMap((r) => r.used))].filter((g) => !recent.has(g));
    for (const g of old.sort()) out.push(`${g} was used before, but none of the last ${UNUSED_WINDOW} records used it: is it still needed?`);
  }
  for (const r of records) for (const s of r.impact) out.push(`Product map to update, ${r.id}: ${s}`);
  return out.slice(0, MAX_SUGGESTIONS);
}

/**
 * The plan. `base`, `remote` and `local` map a record path to its text (the records of the base tree, of the remote
 * branch and of this machine). A job counts once; the base wins, then the remote, then local.
 * @returns {{ files, added, promoted, project, suggestions, records }} `files`: path -> text of the records the branch
 *   adds to base; `project`: the new project.md text, or null when it does not change; `promoted`: lessons that entered.
 */
export function planLearnings({ base = {}, remote = {}, local = {}, project = '', last = Infinity }) {
  const byId = new Map();
  for (const [source, tree] of [['base', base], ['remote', remote], ['local', local]]) {
    for (const [path, text] of Object.entries(tree).sort(([a], [b]) => a.localeCompare(b))) {
      const rec = parseRecord(text);
      if (rec.id && !byId.has(rec.id)) byId.set(rec.id, { rec, path, text, source });
    }
  }
  const entries = [...byId.values()].sort((a, b) => compareJobIds(a.rec.id, b.rec.id));
  const files = Object.fromEntries(entries.filter((e) => e.source !== 'base').map((e) => [e.path, e.text]));
  const records = entries.map((e) => e.rec);
  const window = Number.isFinite(last) ? records.slice(-last) : records;

  const lessons = new Map();
  window.forEach((r, order) => {
    for (const text of new Set(r.lessons)) {
      const key = normalizeLesson(text);
      if (!key) continue;
      const seen = lessons.get(key) ?? { key, text, count: 0, order };
      seen.count += 1;
      seen.order = order;
      lessons.set(key, seen);
    }
  });
  const current = existingLessons(project);
  const known = new Set(current.map(normalizeLesson));
  const ranked = rankLessons([...lessons.values()].filter((l) => l.count >= PROMOTE_AT), current);
  const promoted = ranked.filter((l) => !known.has(l.key));
  const next = promoted.length && project ? applyLessons(project, ranked) : null;
  return {
    files, added: Object.keys(files), promoted, records,
    project: next === project ? null : next,
    suggestions: suggest(records),
  };
}

/** The body of the pull request: what the branch adds, the lessons that entered and the suggestions. */
export function prBody(plan) {
  const list = (items) => (items.length ? items : ['None']).map((i) => `- ${i}`);
  return [
    'Learning records of finished jobs, one plain-text file per job in `factory/learnings/`, built from the job folders (no agent).',
    'Only `factory/learnings/` and the lessons section of `factory/project.md` change. A person merges this.',
    '', `## Records added (${plan.added.length})`, ...list(plan.added.map((p) => `\`${p}\``)),
    '', `## Lessons promoted to project.md (${plan.promoted.length})`, ...list(plan.promoted.map((l) => `${l.text} (${l.count} jobs)`)),
    '', '## Suggestions', ...list(plan.suggestions), '',
  ].join('\n');
}

// --- git and gh ---------------------------------------------------------------------------------------------------

const MAX_ATTEMPTS = 3;
const GIT_TIMEOUT_MS = 60_000;
const GH_TIMEOUT_MS = 30_000;
const TITLE = 'docs(factory): share learning records';

const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
const git = (cwd, args) => mustRun('git', args, { cwd, env: gitEnv, timeout: GIT_TIMEOUT_MS });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The learning records of a ref (a commit, never the working tree) as path -> text; {} when the ref or the folder is missing. */
export function readRecordsAt(root, ref) {
  const listed = run('git', ['ls-tree', '-r', '--name-only', ref, '--', `${LEARNINGS_DIR}/`], { cwd: root, env: gitEnv, timeout: GIT_TIMEOUT_MS });
  if (listed.error || listed.status !== 0) return {};
  const out = {};
  for (const path of listed.stdout.split('\n').filter((p) => p.endsWith('.md'))) {
    const shown = run('git', ['show', `${ref}:${path}`], { cwd: root, env: gitEnv, timeout: GIT_TIMEOUT_MS });
    if (!shown.error && shown.status === 0) out[path] = shown.stdout;
  }
  return out;
}

/** The records of the jobs of this machine, as path -> text, from `factory/jobs/<id>/learning.md`. */
export function readLocalRecords(root) {
  const dir = join(root, 'factory/jobs');
  const out = {};
  for (const name of existsSync(dir) ? readdirSync(dir).filter((n) => JOB_ID.test(n)) : []) {
    const text = readText(join(dir, name, 'learning.md'));
    const rec = text === null ? null : parseRecord(text);
    if (rec?.id) out[recordPath(rec.id, rec.finished)] = text;
  }
  return out;
}

/** Opens the pull request for the branch, or updates the body of the one that is open. Returns a line to print. */
function openOrEditPr(c, plan, tmp, { changed }) {
  const { branch } = baseRef(c.config);
  const opts = { cwd: c.root, timeout: GH_TIMEOUT_MS };
  const body = join(tmp, 'body.md');
  writeFileSync(body, prBody(plan));
  const fail = (what, res) => new Refused(`${what} failed (${(res.stderr || res.error?.message || `exit ${res.status}`).trim().split('\n').pop()}); the branch ${LEARNINGS_BRANCH} is pushed, run \`eminzo job lessons\` again to open the pull request`);
  const list = run(c.gh, ['pr', 'list', '--head', LEARNINGS_BRANCH, '--state', 'open', '--json', 'number'], opts);
  if (list.error || list.status !== 0) throw fail('gh pr list', list);
  let open;
  try { open = JSON.parse(list.stdout); } catch { throw fail('gh pr list', { stderr: 'unreadable answer' }); }
  if (open.length && !changed) return null; // the branch did not change: the body is already right
  if (open.length) {
    const edit = run(c.gh, ['pr', 'edit', String(open[0].number), '--body-file', body], opts);
    if (edit.error || edit.status !== 0) throw fail('gh pr edit', edit);
    return `pull request #${open[0].number} updated`;
  }
  const created = run(c.gh, ['pr', 'create', '--base', branch, '--head', LEARNINGS_BRANCH, '--title', TITLE, '--body-file', body], opts);
  if (created.error || created.status !== 0) throw fail('gh pr create', created);
  return created.stdout.trim();
}

/** One attempt: build the branch in a temporary worktree from the fresh remote state and push it. */
function attemptShare(c, { attempt, dryRun, last, hooks }, tmp) {
  const { base, remote, branch } = baseRef(c.config);
  const root = c.root;
  const remoteRef = `refs/remotes/${remote}/${LEARNINGS_BRANCH}`;
  git(root, ['fetch', '-q', remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`]);
  const listed = git(root, ['ls-remote', '--heads', remote, `refs/heads/${LEARNINGS_BRANCH}`]).trim();
  let seen = '';
  if (listed) {
    git(root, ['fetch', '-q', remote, `+refs/heads/${LEARNINGS_BRANCH}:${remoteRef}`]);
    seen = git(root, ['rev-parse', '--verify', remoteRef]).trim();
  }
  const wt = join(tmp, 'wt');
  git(root, ['worktree', 'add', '-q', '--detach', wt, base]);
  try {
    const projectText = readText(join(wt, 'factory/project.md')) ?? '';
    const plan = planLearnings({
      base: readRecordsAt(root, base), remote: seen ? readRecordsAt(root, remoteRef) : {}, local: readLocalRecords(root), project: projectText, last,
    });
    if (dryRun) {
      return { done: true, text: ['learnings: dry run, nothing pushed', `records added (${plan.added.length}):`, ...plan.added.map((p) => `  ${p}`),
        `lessons promoted (${plan.promoted.length}):`, ...plan.promoted.map((l) => `  ${l.text} (${l.count} jobs)`),
        `suggestions (${plan.suggestions.length}):`, ...plan.suggestions.map((s) => `  ${s}`)].join('\n') };
    }
    for (const [path, text] of Object.entries(plan.files)) {
      mkdirSync(dirname(join(wt, path)), { recursive: true });
      writeAtomic(join(wt, path), text);
    }
    if (plan.project !== null) writeAtomic(join(wt, 'factory/project.md'), plan.project);
    git(wt, ['add', '-A', '--', 'factory']);
    if (!git(wt, ['status', '--porcelain']).trim()) return { done: true, text: 'learnings: nothing new to share' };
    git(wt, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', TITLE]);
    const same = seen && git(wt, ['rev-parse', 'HEAD^{tree}']).trim() === git(root, ['rev-parse', `${remoteRef}^{tree}`]).trim();
    if (!same) {
      hooks?.beforePush?.({ attempt });
      const push = run('git', ['push', '-q', `--force-with-lease=${LEARNINGS_BRANCH}:${seen}`, remote, `HEAD:refs/heads/${LEARNINGS_BRANCH}`], { cwd: wt, env: gitEnv, encoding: 'utf8', timeout: GIT_TIMEOUT_MS });
      if (push.error || push.status !== 0) {
        const now = git(root, ['ls-remote', '--heads', remote, `refs/heads/${LEARNINGS_BRANCH}`]).split(/\s/)[0];
        if (now === seen) throw new Refused(`git push failed: ${(push.stderr || push.error?.message || '').trim().split('\n').pop()}`);
        return { lost: true }; // someone else pushed since we looked: rebuild from what is there now
      }
    }
    const line = openOrEditPr(c, plan, tmp, { changed: !same });
    if (line === null) return { done: true, text: 'learnings: nothing new to share' };
    return { done: true, text: `learnings: ${plural(plan.added.length, 'record')} on ${LEARNINGS_BRANCH}\n${line}` };
  } finally {
    run('git', ['worktree', 'remove', '--force', wt], { cwd: root });
    run('git', ['worktree', 'prune'], { cwd: root });
  }
}

/**
 * Shares the records: builds `factory/learnings` from the fresh base, the records on the remote branch and the local ones,
 * force-pushes it with a lease (only this branch is ever force-pushed; a lost lease rebuilds, up to 3 times) and opens the
 * pull request or updates its body. `{ root, config, gh }` is the factory context. Returns the text to print; throws Refused.
 * `dryRun` prints the plan and pushes nothing; `hooks.beforePush` is a seam for tests.
 */
export function shareLearnings(c, { dryRun = false, last, hooks } = {}) {
  if (!learningsShare(c.config)) return 'learnings: sharing is off (learnings.share is false); the records stay on this machine';
  if (!Object.keys(readLocalRecords(c.root)).length) return 'learnings: no local records to share';
  const tmp = mkdtempSync(join(tmpdir(), 'eminzo-learnings-'));
  try {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const result = attemptShare(c, { attempt, dryRun, last, hooks }, tmp);
      if (result.done) return result.text;
    }
    throw new Refused(`lost the race for ${LEARNINGS_BRANCH} ${MAX_ATTEMPTS} times; run \`eminzo job lessons\` again`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** The share a finished job triggers. Best effort: any failure warns, the job's result never changes, the next share sends the record. */
export function shareAfterFinish(c) {
  try {
    const text = shareLearnings(c);
    if (/^learnings: (?!no local|nothing new|sharing is off)/.test(text)) process.stderr.write(`${text.split('\n')[0]}\n`);
  } catch (err) {
    process.stderr.write(`warning: learning records not shared: ${String(err?.message ?? err).replace(/\s+/g, ' ').slice(0, 300)}\n`);
  }
}

// --- `job lessons` and the history ---------------------------------------------------------------------------------

/** The parsed records committed in the repo (`<remote>/<branch>` as last fetched; never the working tree); [] when unreadable. */
export function repoRecords(c) {
  try {
    return Object.values(readRecordsAt(c.root, baseRef(c.config).base)).map(parseRecord).filter((r) => r.id);
  } catch {
    return [];
  }
}

const TERMINAL = new Set(['merged', 'rejected']);

/** Writes the record of every finished local job that has none. Tolerates old and broken folders. Returns the job ids. */
export function backfillRecords(c, { dryRun = false } = {}) {
  const dir = join(c.root, 'factory/jobs');
  const done = [];
  for (const id of existsSync(dir) ? readdirSync(dir).filter((n) => JOB_ID.test(n)).sort(compareJobIds) : []) {
    if (existsSync(join(jobDir(c.root, id), 'learning.md'))) continue;
    let job;
    try { job = JSON.parse(readText(join(dir, id, 'job.json')) ?? ''); } catch { continue; }
    if (!TERMINAL.has(job?.stage)) continue;
    if (!dryRun) writeLearning(c, { ...job, id });
    if (dryRun || existsSync(join(dir, id, 'learning.md'))) done.push(id);
  }
  return done;
}

/** `[--last N] [--dry-run] [--backfill]` after `job lessons`. */
export function parseLessonsArgs(args, usage) {
  const out = { last: undefined, dryRun: false, backfill: false };
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--dry-run') out.dryRun = true;
    else if (args[i] === '--backfill') out.backfill = true;
    else if (args[i] === '--last' && /^[1-9]\d*$/.test(args[i + 1] ?? '')) { out.last = Number(args[i + 1]); i += 1; }
    else throw new Usage(usage);
  }
  return out;
}

/**
 * `job lessons [--last N] [--dry-run] [--backfill]`: a manual run of the share. `--backfill` first writes the records of
 * finished local jobs that have none; `--last N` counts lessons over the last N records only; `--dry-run` pushes nothing.
 */
export function lessonsCommand(c, args, usage) {
  const { last, dryRun, backfill } = parseLessonsArgs(args, usage);
  const lines = [];
  if (backfill) {
    const ids = backfillRecords(c, { dryRun });
    lines.push(dryRun ? `backfill: would write ${plural(ids.length, 'record')}${ids.length ? ` (${ids.join(', ')})` : ''}` : `backfill: ${plural(ids.length, 'record')} written`);
  }
  lines.push(shareLearnings(c, { dryRun, last: last ?? undefined }));
  return lines.join('\n');
}
