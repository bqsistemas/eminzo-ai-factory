// The shared learning branch. Each finished job leaves a record (`factory/jobs/<id>/learning.md`, see learning.js); this
// module shares the records of a team on ONE stable branch, `factory/learnings`, and ONE pull request.
//   - planLearnings(...) is pure: from the records of the base tree, of the remote branch and of this machine it computes
//     the files of the branch, the regenerated project.md lessons section and the suggestions for the PR body.
//   - shareLearnings(...) (below) is the thin git/gh wrapper that builds the branch in a temporary worktree and pushes it.
import { compareJobIds, applyLessons, existingLessons, normalizeLesson, rankLessons } from './lessons.js';
import { sectionLines } from './section.js';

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
