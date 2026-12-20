// round-N/context.md, written by the gate: what changed, what changed this round, the ACs and
// the blockers still open from the previous round. The reviewers run in parallel; each reads
// this once instead of deriving it again. Built from git and the job files, never from an agent.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { isMultiRepo, jobRepos } from '../job-repos.js';
import { MIN_MEDIAN_JOBS } from './gate-runs.js';
import { formatSpan } from './report.js';
import { repoBase } from './repos.js';
import { deltaSection } from './round-delta.js';
import { sectionLines } from './section.js';
import { baseRef, firstLine, jobDir, readText, run } from './util.js';

const CAP = 150;
const AC_LINE = /^\s*(?:[-*]|\d+\.)\s*(?:\*\*|`)?AC-\d+/;
export const BLOCKER_LINE = /^\s*[-*]\s*\[blocker\]/i;

function capped(lines, empty) {
  if (!lines.length) return [empty];
  return lines.length > CAP ? [...lines.slice(0, CAP), `- ... ${lines.length - CAP} more`] : lines;
}

/** `- <status> <path>` lines of `git diff --name-status --no-renames from..HEAD`, or null. */
function nameStatus(cwd, from) {
  const res = run('git', ['diff', '--name-status', '--no-renames', `${from}..HEAD`], { cwd });
  if (res.status !== 0) return null;
  return res.stdout.split('\n').filter(Boolean).map((line) => {
    const [status, path] = line.split('\t');
    return `- ${status[0]} ${path}`;
  });
}

/** The head recorded for the newest round before the current one (see job.js `previousHead`). `heads` is `job.round_heads` or a repository's `heads`. */
function previousHead(job, heads = job.round_heads ?? {}) {
  const rounds = Object.keys(heads).map(Number).filter((n) => n < job.round).sort((a, b) => b - a);
  return rounds.length ? heads[String(rounds[0])] : undefined;
}

function acceptanceCriteria(root, job) {
  const dir = jobDir(root, job.id);
  const source = job.lane === 'xs' ? readText(join(dir, 'intake.md')) : readText(join(dir, 'spec.md'));
  const section = job.lane === 'xs' ? 'Scope' : 'Acceptance criteria';
  const lines = sectionLines(source ?? '', section) ?? [];
  return lines.map((l) => l.text.trim()).filter((t) => AC_LINE.test(t));
}

/** The `[blocker]` lines of the previous round's reviews whose verdict was CHANGES: `{ lens, text, proof }` (text is the line without its bullet). */
function blockerItems(root, job) {
  const dir = join(jobDir(root, job.id), `round-${job.round - 1}`);
  if (job.round < 2 || !existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const lens = name.match(/^review-([a-z-]+)\.md$/)?.[1];
    if (!lens || !/^VERDICT: CHANGES\b/.test(firstLine(join(dir, name)) ?? '')) continue;
    const lines = (readText(join(dir, name)) ?? '').split('\n');
    lines.forEach((line, i) => {
      if (!BLOCKER_LINE.test(line)) return;
      // The indented `Proof:` lines right under the bullet travel with it: the builder needs the repro.
      const proof = [];
      for (let j = i + 1; j < lines.length && /^\s+Proof:/.test(lines[j]); j++) proof.push(`  ${lines[j].trim()}`);
      out.push({ lens, text: line.trim().replace(/^[-*]\s*/, ''), proof });
    });
  }
  return out;
}

/** `[blocker]` lines of the previous round's reviews whose verdict was CHANGES, prefixed with the lens. */
function openBlockers(root, job) {
  return blockerItems(root, job).map((b) => [`- ${b.lens}: ${b.text}`, ...b.proof].join('\n'));
}

/**
 * The two sections of one repository of a multi-repository job: the whole change and this round's, each headed by the command that
 * prints the diff. A repository's base is its own (the main one's is the configured base).
 */
function repoSections(config, job, entry) {
  const { base } = repoBase(config, entry);
  const cwd = entry.worktree;
  const branch = `factory/${job.id}`;
  const mb = run('git', ['merge-base', base, 'HEAD'], { cwd });
  const mergeBase = mb.status === 0 ? mb.stdout.trim() : null;
  const head = run('git', ['rev-parse', 'HEAD'], { cwd });
  const whole = mergeBase ? nameStatus(cwd, mergeBase) : null;
  let from = base;
  let roundLines;
  let headLine = [];
  if (job.round < 2) {
    roundLines = [`Round ${job.round}: the whole change.`];
  } else {
    const prev = previousHead(job, entry.heads ?? {});
    if (typeof prev === 'string') {
      from = prev;
      headLine = [`Previous round head: ${prev}`];
      roundLines = nameStatus(cwd, prev) ?? ['unknown (the recorded head is not in this branch; review the full change)'];
    } else {
      headLine = ['Previous round head: unknown (review the full change)'];
      roundLines = ['unknown (review the full change)'];
    }
  }
  const diff = (ref) => `Diff: git -C ${cwd} diff ${ref}...${branch}`;
  return [
    `## ${entry.name}: changed files (whole change)`,
    '',
    diff(base),
    `Base: ${base}${mergeBase ? ` (merge base ${mergeBase})` : ''}`,
    `Branch head: ${head.status === 0 ? head.stdout.trim() : 'unknown'}`,
    ...headLine,
    '',
    ...(whole ? capped(whole, 'None.') : ['unknown (git diff failed)']),
    '',
    `## ${entry.name}: changed this round`,
    '',
    diff(from),
    '',
    ...(roundLines.length ? capped(roundLines, 'None.') : ['None.']),
    '',
  ];
}

/** The `## Process warnings` section (selfcheck's warnings for the round's head), or nothing when there are none. */
function warningSection(warnings) {
  return warnings.length ? ['## Process warnings', '', 'Not blocking: selfcheck warns about these; judge them as part of the review.', '', ...capped(warnings.map((w) => `- ${w}`), 'None.'), ''] : [];
}

const countWord = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;
const testsPhrase = (t) => `${countWord(t.files_added, 'file')} added, ${t.files_changed} changed, ${countWord(t.lines_added, 'line')} added`;

/**
 * The `## Tests and gate` section: what the job adds in tests, how long this gate took and the median of the last jobs' gates, for the
 * reviewer who judges what the tests cost. Informational. `measure` is `{tests, spanMs, load, history: {median, jobs}}` (gate.js reads
 * them); nothing, no section. The numbers change on every run, so this never goes into the process warnings.
 */
export function testsAndGateSection(measure) {
  if (!measure) return [];
  const { tests, spanMs, load, history } = measure;
  const repos = tests?.repos ? Object.entries(tests.repos).map(([name, t]) => `  - ${name}: ${testsPhrase(t)}.`) : [];
  return [
    '## Tests and gate', '',
    'Informational: nothing here blocks the gate.', '',
    ...(tests ? [`- Tests this job adds: ${testsPhrase(tests)}.`, ...repos] : []),
    spanMs > 0 ? `- This gate: ${formatSpan(spanMs)}${load === null || load === undefined ? '' : `, machine load ${load.toFixed(1)} per core`}.` : '- This gate: no checks ran.',
    history?.median != null ? `- Median gate of the last ${countWord(history.jobs, 'job')} that passed under normal load: ${formatSpan(history.median)}.` : `- Not enough earlier jobs to compare the gate with (${history?.jobs ?? 0} of ${MIN_MEDIAN_JOBS}).`,
    '',
  ];
}

/**
 * The markdown of round-N/context.md for `job` (job.json shape: id, round, worktree, lane, round_heads).
 * `warnings` are selfcheck's warnings for the round's head; they get a `## Process warnings` section, left out when there are none.
 * `measure` (see `testsAndGateSection`) adds the `## Tests and gate` section.
 */
export function roundContext(root, config, job, warnings = [], measure = null) {
  if (isMultiRepo(job)) {
    return [
      `# Round context (round ${job.round})`,
      '',
      ...jobRepos(job).filter((r) => !r.merged).flatMap((entry) => repoSections(config, job, entry)),
      ...deltaSection(config, job, blockerItems(root, job)),
      '## Acceptance criteria',
      '',
      ...capped(acceptanceCriteria(root, job), 'None found.'),
      '',
      '## Open blockers from the previous round',
      '',
      ...capped(openBlockers(root, job), 'None.'),
      '',
      ...testsAndGateSection(measure),
      ...warningSection(warnings),
    ].join('\n');
  }
  const { base } = baseRef(config);
  const cwd = job.worktree;
  const mb = run('git', ['merge-base', base, 'HEAD'], { cwd });
  const mergeBase = mb.status === 0 ? mb.stdout.trim() : null;
  const head = run('git', ['rev-parse', 'HEAD'], { cwd });
  const whole = mergeBase ? nameStatus(cwd, mergeBase) : null;

  let roundLines;
  let headLine = [];
  if (job.round < 2) {
    roundLines = [`Round ${job.round}: the whole change.`];
  } else {
    const prev = previousHead(job);
    if (typeof prev === 'string') {
      headLine = [`Previous round head: ${prev}`];
      roundLines = nameStatus(cwd, prev) ?? ['unknown (the recorded head is not in this branch; review the full change)'];
    } else {
      headLine = ['Previous round head: unknown (review the full change)'];
      roundLines = ['unknown (review the full change)'];
    }
  }

  return [
    `# Round context (round ${job.round})`,
    '',
    `Base: ${base}${mergeBase ? ` (merge base ${mergeBase})` : ''}`,
    `Branch head: ${head.status === 0 ? head.stdout.trim() : 'unknown'}`,
    ...headLine,
    '',
    '## Changed files (whole change)',
    '',
    ...(whole ? capped(whole, 'None.') : ['unknown (git diff failed)']),
    '',
    '## Changed this round',
    '',
    ...(roundLines.length ? capped(roundLines, 'None.') : ['None.']),
    '',
    ...deltaSection(config, job, blockerItems(root, job)),
    '## Acceptance criteria',
    '',
    ...capped(acceptanceCriteria(root, job), 'None found.'),
    '',
    '## Open blockers from the previous round',
    '',
    ...capped(openBlockers(root, job), 'None.'),
    '',
    ...testsAndGateSection(measure),
    ...warningSection(warnings),
  ].join('\n');
}
