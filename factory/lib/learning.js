// The learning record of a finished job: `factory/jobs/<id>/learning.md`, a short plain-text summary of what the gate, the
// reviewers and the approver said, built only from files already in the job folder (no agent, no model).
//   - buildLearning({ job, files }) is pure: the same input gives the same text; the date comes from job.finished.
//   - writeLearning(root, job) reads the job folder and writes the record; it never throws, a failure warns.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { lessonsOf } from './lessons.js';
import { BLOCKER_LINE } from './round-context.js';
import { sectionLines } from './section.js';
import { jobDir, readText, writeAtomic } from './util.js';

export const MAX_RECORD_LINES = 40;
export const MAX_LINE_CHARS = 160;
export const MAX_RECORD_CHARS = MAX_RECORD_LINES * (MAX_LINE_CHARS + 1);

const ITEM_MAX = MAX_LINE_CHARS - 2; // room for the `- ` bullet
const NONE = /^none\.?$/i;
const ROUND_FILE = /^round-(\d+)\/([^/]+)$/;

/** One plain line: no control characters, backticks, tags, comments or links; whitespace collapsed; cut at 160 characters. */
function oneLine(text, max = MAX_LINE_CHARS) {
  const line = String(text ?? '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<\/?[A-Za-z][^>]*>/g, ' ')
    .replace(/[\p{Cc}\p{Cf}]+/gu, (m) => (/[\n\r\t]/.test(m) ? ' ' : ''))
    .replace(/[`<>]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^#+\s*/, '')
    .trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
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

const gateLine = (n, text, retry) => {
  const steps = failedSteps(text);
  const detail = [...(retry ? [`retry ${retry}`] : []), ...steps].join(retry && steps.length ? ': ' : '; ');
  return { round: n, text: oneLine(`round ${n}: FAIL${detail ? ` (${detail})` : ''}`, ITEM_MAX) };
};

function gateItems(files, rounds) {
  const out = [];
  for (const n of rounds) {
    const retries = Object.keys(files).map((k) => k.match(new RegExp(`^round-${n}/gate-fail-(\\d+)\\.md$`))?.[1]).filter(Boolean).map(Number).sort((a, b) => a - b);
    for (const k of retries) out.push(gateLine(n, files[`round-${n}/gate-fail-${k}.md`], k));
    const checks = files[`round-${n}/checks.md`];
    if (checks !== undefined && /^GATE: FAIL\b/.test(headOf(checks))) out.push(gateLine(n, checks));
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
    { title: 'Reviews', items: reviewItems(files, rounds) },
    { title: 'Lessons', items: plain(lessonsOf(files['decision.md'] ?? '').map((t) => oneLine(t, ITEM_MAX))) },
    { title: 'Guidance used', items: plain(itemsOf(files['build.md'], 'Guidance used')) },
    { title: 'Guidance conflicts', items: plain(itemsOf(files['spec.md'], 'Guidance conflicts')) },
    { title: 'Spec deviations', items: plain(itemsOf(files['build.md'], 'Spec deviations')) },
    { title: 'Product map impact', items: plain(itemsOf(files['spec.md'], 'Product map impact')) },
  ].filter((s) => s.items.length);

  const head = [
    `# Learning: ${job.id}`,
    oneLine(`Issue: ${Number.isInteger(job.issue) ? `#${job.issue}` : 'none'} · Outcome: ${job.stage ?? 'unknown'} · Rounds: ${job.round ?? 0} · Finished: ${/^\d{4}-\d{2}-\d{2}/.test(job.finished ?? '') ? job.finished.slice(0, 10) : 'unknown'} · Engine: ${job.engine_version ?? 'unknown'} · Guidance: ${guidanceSha(job)}`),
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
  const take = (rel) => { const text = readText(join(folder, rel)); if (text !== null) files[rel] = text; };
  for (const rel of ['spec.md', 'build.md', 'decision.md']) take(rel);
  for (const dir of existsSync(folder) ? readdirSync(folder).filter((n) => /^round-\d+$/.test(n) && statSync(join(folder, n)).isDirectory()) : []) {
    for (const name of readdirSync(join(folder, dir))) if (/^(?:checks|gate-fail-\d+|review-[a-z][\w-]*)\.md$/.test(name)) take(`${dir}/${name}`);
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
