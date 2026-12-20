// The learning record of a finished job: `factory/jobs/<id>/learning.md`, a short plain-text summary of what the gate, the
// reviewers and the approver said, built only from files already in the job folder (no agent, no model).
//   - buildLearning({ job, files }) is pure: the same input gives the same text; the date comes from job.finished.
//   - writeLearning(root, job) reads the job folder and writes the record; it never throws, a failure warns.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { jobGateSpan } from './gate-runs.js';
import { lessonsOf } from './lessons.js';
import { formatSpan } from './report.js';
import { BLOCKER_LINE } from './round-context.js';
import { sectionLines } from './section.js';
import { jobDir, readText, writeAtomic } from './util.js';
import { stripAttemptMarker } from './stage-check.js';

export const MAX_RECORD_LINES = 40;
export const MAX_LINE_CHARS = 160;

const ITEM_MAX = MAX_LINE_CHARS - 2; // room for the `- ` bullet
const NONE = /^none\.?$/i;
const ROUND_FILE = /^round-(\d+)\/([^/]+)$/;

/**
 * One plain line: no control characters, backticks, tags, comments or links; whitespace collapsed; cut at 160 code points.
 * The record ends up in pull request bodies, so nothing in it may notify or link: `@user` and `#123` lose their sign and a
 * bare URL keeps only its host. `refs` keeps `#` (the header's own issue number).
 */
export function oneLine(text, max = MAX_LINE_CHARS, { refs = false } = {}) {
  let line = String(text ?? '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/!?\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
    .replace(/<\/?[A-Za-z][^>]*>/g, ' ')
    .replace(/\bhttps?:\/\/([^\s/?#]+)\S*/gi, '$1')
    .replace(/[\p{Cc}\p{Cf}]+/gu, (m) => (/[\n\r\t]/.test(m) ? ' ' : ''))
    .replace(/[`<>]/g, '')
    .replace(/@(?=\w)/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^#+\s*/, '')
    .trim();
  if (!refs) line = line.replace(/#(?=\d)/g, '');
  const points = [...line];
  return points.length > max ? `${points.slice(0, max - 1).join('').trimEnd()}…` : line;
}

const stripMarker = (line) => line.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, '').replace(/^\[[ xX]\]\s*/, '').replace(/\*\*|__/g, '');

/** The lines of one `## Section` as clean list items. */
function itemsOf(text, title) {
  const lines = sectionLines(text ?? '', title, { exact: true });
  if (!lines) return [];
  return lines.map((l) => oneLine(stripMarker(l.text), ITEM_MAX)).filter(Boolean).map((t) => (NONE.test(t) ? 'None' : t));
}

/** A report's first line, e.g. `GATE: FAIL` or `VERDICT: CHANGES`. */
const headOf = (text) => String(text ?? '').replace(/^﻿/, '').split(/\r?\n/, 1)[0];

/** The Step | Result rows of a gate report's `## Steps` table that went wrong, as `Step: result`. */
function failedSteps(text) {
  const rows = sectionLines(text ?? '', 'Steps', { exact: true }) ?? [];
  const out = [];
  for (const { text: raw } of rows) {
    const cells = raw.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    if (cells.length < 2 || cells[0] === 'Step' || /^:?-+:?$/.test(cells[0])) continue;
    if (/^exit\s+[1-9]|\bproblems?\b|uncommitted|\bFAIL\b|\bERROR\b/i.test(cells[1])) out.push(`${cells[0]}: ${cells[1]}`);
  }
  return out;
}

const gateLine = (n, text, retry, repo) => {
  const steps = failedSteps(text);
  const detail = [...(retry ? [`retry ${retry}`] : []), ...steps].join(retry && steps.length ? ': ' : '; ');
  return { round: n, text: oneLine(`round ${n}${repo ? ` ${repo}` : ''}: FAIL${detail ? ` (${detail})` : ''}`, ITEM_MAX) };
};

/** A several-repository job also keeps `checks-<slug>.md` and `gate-fail-<k>-<slug>.md` per repository (the slug names it). */
function gateItems(files, rounds) {
  const out = [];
  for (const n of rounds) {
    const mine = Object.keys(files).map((k) => k.match(new RegExp(`^round-${n}/(.+)$`))?.[1]).filter(Boolean);
    const retries = mine.map((f) => f.match(/^gate-fail-(\d+)(?:-([\w.-]+))?\.md$/)).filter(Boolean)
      .map((m) => ({ k: Number(m[1]), repo: m[2], file: m[0] })).sort((a, b) => a.k - b.k || (a.repo ?? '').localeCompare(b.repo ?? ''));
    for (const { k, repo, file } of retries) out.push(gateLine(n, files[`round-${n}/${file}`], k, repo));
    for (const f of mine.filter((x) => /^checks(?:-[\w.-]+)?\.md$/.test(x)).sort()) {
      if (/^GATE: FAIL\b/.test(headOf(files[`round-${n}/${f}`]))) out.push(gateLine(n, files[`round-${n}/${f}`], 0, f.match(/^checks-(.+)\.md$/)?.[1]));
    }
  }
  return out;
}

function reviewItems(files, rounds) {
  const out = [];
  for (const n of rounds) {
    const lenses = Object.keys(files).map((k) => k.match(new RegExp(`^round-${n}/review-([a-z][\\w-]*)\\.md$`))?.[1]).filter((l) => l && l !== 'human').sort();
    for (const lens of lenses) {
      const text = files[`round-${n}/review-${lens}.md`];
      if (!/^VERDICT: CHANGES\b/.test(headOf(text))) continue;
      const blockers = String(text).split('\n').filter((l) => BLOCKER_LINE.test(l)).map((l) => l.trim().replace(/^[-*]\s*/, ''));
      const more = blockers.length > 1 ? ` (+${blockers.length - 1} more)` : '';
      out.push({ round: n, text: oneLine(`round ${n} ${lens}: CHANGES.${blockers.length ? ` ${blockers[0]}` : ''}${more}`, ITEM_MAX) });
    }
  }
  return out;
}

/** The `## Tests` lines: the test files and lines the job added, the gate durations by round, the gate time the trends compare (`Gate on normal load`), and the rounds whose gate was flaky or timed out. Empty for a job that measured nothing. */
function testsItems(job) {
  const runs = Array.isArray(job.gate_runs) ? job.gate_runs.filter((r) => Number.isFinite(r?.round) && Number.isFinite(r.span_ms)) : [];
  const t = job.tests;
  const rounds = (pick) => [...new Set(runs.filter(pick).map((r) => r.round))];
  // Newest first: the 160-character cut drops the oldest rounds, never the newest one or its merge entry.
  const byRound = [...new Set(runs.map((r) => r.round))].sort((a, b) => b - a).map((n) => `round ${n}: ${runs.filter((r) => r.round === n).reverse().map((r) => `${r.where === 'merge' ? 'merge ' : ''}${formatSpan(r.span_ms)}`).join(', ')}`);
  const flaky = rounds((r) => r.flaky);
  const hung = rounds((r) => r.timed_out);
  return [
    ...(t && Number.isFinite(t.files_added) ? [`Test files: ${t.files_added} added, ${t.files_changed} changed; test lines added: ${t.lines_added}`] : []),
    ...(byRound.length ? [`Gate durations: ${byRound.join('; ')}`] : []),
    // The one number the gate trends of the shared records compare (see `jobGateSpan`); `(<n> ms)` is what `parseRecord` reads back.
    ...(jobGateSpan(job) !== null ? [`Gate on normal load: ${formatSpan(jobGateSpan(job))} (${Math.round(jobGateSpan(job))} ms)`] : []),
    ...(flaky.length || hung.length ? [[flaky.length ? `Gate flaky: round ${flaky.join(', ')}` : '', hung.length ? `gate timed out: round ${hung.join(', ')}` : ''].filter(Boolean).join('; ')] : []),
  ].map((text) => oneLine(text, ITEM_MAX));
}

const guidanceSha = (job) => (typeof job.guidance?.sha === 'string' ? job.guidance.sha.slice(0, 12) : 'none');

/**
 * The record text. `input.job` is the job.json object; `input.files` maps a path relative to the job folder
 * (`spec.md`, `build.md`, `decision.md`, `round-N/checks.md`, `round-N/gate-fail-K.md`, `round-N/review-<lens>.md`) to its text.
 * Missing files are fine. At most 40 lines; the oldest rounds' gate and review lines are dropped first.
 */
export function buildLearning({ job, files = {} }) {
  const rounds = [...new Set(Object.keys(files).map((k) => k.match(ROUND_FILE)?.[1]).filter(Boolean).map(Number))].sort((a, b) => a - b);
  const plain = (items) => items.map((text) => ({ text }));
  const sections = [
    { title: 'Gate', items: gateItems(files, rounds) },
    { title: 'Tests', items: plain(testsItems(job)) },
    { title: 'Reviews', items: reviewItems(files, rounds) },
    { title: 'Lessons', items: plain(lessonsOf(files['decision.md'] ?? '').map((t) => oneLine(t, ITEM_MAX))) },
    { title: 'Guidance used', items: plain(itemsOf(files['build.md'], 'Guidance used')) },
    { title: 'Guidance conflicts', items: plain(itemsOf(files['spec.md'], 'Guidance conflicts')) },
    { title: 'Spec deviations', items: plain(itemsOf(files['build.md'], 'Spec deviations')) },
    { title: 'Product map impact', items: plain(itemsOf(files['spec.md'], 'Product map impact')) },
  ].filter((s) => s.items.length);

  const head = [
    `# Learning: ${job.id}`,
    oneLine(`Issue: ${Number.isInteger(job.issue) ? `#${job.issue}` : 'none'} · Outcome: ${job.stage ?? 'unknown'} · Rounds: ${job.round ?? 0} · Finished: ${/^\d{4}-\d{2}-\d{2}/.test(job.finished ?? '') ? job.finished.slice(0, 10) : 'unknown'} · Engine: ${job.engine_version ?? 'unknown'} · Guidance: ${guidanceSha(job)}`, MAX_LINE_CHARS, { refs: true }),
  ];
  const count = () => head.length + sections.reduce((n, s) => n + 1 + s.items.length, 0);
  const prune = (s, i) => { s.items.splice(i, 1); if (!s.items.length) sections.splice(sections.indexOf(s), 1); };
  while (count() > MAX_RECORD_LINES) {
    // The oldest round's gate or review line goes first.
    let victim = null;
    for (const s of sections) s.items.forEach((item, i) => { if (item.round !== undefined && (!victim || item.round < victim.item.round)) victim = { s, i, item }; });
    if (victim) { prune(victim.s, victim.i); continue; }
    const longest = sections.reduce((a, b) => (b.items.length > a.items.length ? b : a));
    prune(longest, longest.items.length - 1);
  }
  return `${[...head, ...sections.flatMap((s) => [`## ${s.title}`, ...s.items.map((i) => `- ${i.text}`)])].join('\n')}\n`;
}

/** Every file of the job folder the record reads, keyed by its path relative to the folder. */
function readJobFiles(folder) {
  const files = {};
  const take = (rel) => { const text = readText(join(folder, rel)); if (text !== null) files[rel] = stripAttemptMarker(text); };
  for (const rel of ['spec.md', 'build.md', 'decision.md']) take(rel);
  for (const dir of existsSync(folder) ? readdirSync(folder).filter((n) => /^round-\d+$/.test(n) && statSync(join(folder, n)).isDirectory()) : []) {
    for (const name of readdirSync(join(folder, dir))) if (/^(?:checks(?:-[\w.-]+)?|gate-fail-\d+(?:-[\w.-]+)?|review-[a-z][\w-]*)\.md$/.test(name)) take(`${dir}/${name}`);
  }
  return files;
}

/** Writes `learning.md` into the job folder, overwriting an earlier one. Never throws: a failure only warns. */
export function writeLearning(c, job) {
  try {
    const folder = jobDir(c.root, job.id);
    writeAtomic(join(folder, 'learning.md'), buildLearning({ job, files: readJobFiles(folder) }));
  } catch (err) {
    process.stderr.write(`warning: learning record for ${job?.id} not written: ${String(err?.message ?? err).replace(/\s+/g, ' ')}\n`);
  }
}
