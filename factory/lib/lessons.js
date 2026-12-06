// Lessons: the `## Lessons` of decision.md files and of learning records, how they are ranked and how the
// `## Things the builder gets wrong` section of factory/project.md is rewritten. Pure helpers plus job-folder reads;
// `job lessons` itself (the share of the records) is in learnings.js.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { sectionLines } from './section.js';
import { JOB_ID, Usage, readText } from './util.js';

export const LESSONS_HEADING = 'Things the builder gets wrong';
export const MAX_LESSON_LINES = 15;
export const DEFAULT_LAST = 20;
const NONE = 'none';

/** Case and punctuation do not make two lessons different. */
export function normalizeLesson(text) {
  return String(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Strips the list marker, checkbox and emphasis a lesson line may carry. */
function cleanLine(line) {
  return line.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, '').replace(/^\[[ xX]\]\s*/, '').replace(/\*\*|__/g, '').trim();
}

export const MAX_LESSON_CHARS = 200;

/**
 * A lesson ends up in project.md, which every builder reads, so only plain one-line text gets through: whitespace is
 * collapsed and the line is cut at 200 characters; a line that starts with `#`, or holds a comment marker, `<`, a
 * backtick or a markdown link or image, is dropped. Returns null for a dropped lesson.
 */
export function sanitizeLesson(text) {
  const line = String(text).replace(/\s+/g, ' ').trim();
  if (!line || line.startsWith('#')) return null;
  if (/<!--|-->|<|`|!?\[[^\]]*\]\(|\]\[|^\s*\[[^\]]*\]:\s/.test(line)) return null;
  return line.length > MAX_LESSON_CHARS ? `${line.slice(0, MAX_LESSON_CHARS - 1).trimEnd()}…` : line;
}

/** The lessons of one decision.md: its `## Lessons` lines, sanitized, without `None` and blanks. */
export function lessonsOf(decisionText) {
  const lines = sectionLines(decisionText, 'Lessons');
  if (!lines) return [];
  return lines.map((l) => sanitizeLesson(cleanLine(l.text))).filter((t) => t && normalizeLesson(t) !== NONE);
}

/** True when decision.md has a `## Lessons` section with at least one non-blank line. */
export function hasLessonsSection(decisionText) {
  const lines = sectionLines(decisionText, 'Lessons');
  return Boolean(lines?.some((l) => l.text.trim()));
}

/** Job ids in numeric order: `999-y` before `1000-x`; equal numbers fall back to the name. */
export function compareJobIds(a, b) {
  return (parseInt(a, 10) - parseInt(b, 10)) || (a < b ? -1 : a > b ? 1 : 0);
}

/** The ids of the jobs that have a decision.md, oldest first. */
function jobIds(root) {
  const dir = join(root, 'factory/jobs');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((n) => JOB_ID.test(n) && existsSync(join(dir, n, 'decision.md'))).sort(compareJobIds);
}

/**
 * Lessons of the last N jobs, deduplicated by normalized text: `{ key, text, count }`, with `text` the first
 * wording seen and `count` the number of times the lesson appears (once per job at most). `records` are the
 * parsed learning records of the repo (`{ id, lessons }`); a job that is also local counts once, from its decision.md.
 */
export function collectLessons(root, last = DEFAULT_LAST, records = []) {
  const local = jobIds(root);
  const mine = new Set(local);
  const jobs = [
    ...local.map((id) => ({ id, lessons: lessonsOf(readText(join(root, 'factory/jobs', id, 'decision.md'))) })),
    ...records.filter((r) => r.id && !mine.has(r.id)).map((r) => ({ id: r.id, lessons: r.lessons })),
  ].sort((a, b) => compareJobIds(a.id, b.id)).slice(-last);
  const byKey = new Map();
  jobs.forEach(({ lessons }, order) => {
    const seen = new Set();
    for (const text of lessons) {
      const key = normalizeLesson(text);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const entry = byKey.get(key) ?? { key, text, count: 0, order };
      entry.count += 1;
      entry.order = order;
      byKey.set(key, entry);
    }
  });
  return [...byKey.values()];
}

const FENCE = /^\s*(```|~~~)/;

/** `{ start, end }` line indexes of the level-2 lessons section (heading to the next `#`/`##` heading), outside code fences; null if absent. */
export function locateSection(lines) {
  let fenced = false;
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (FENCE.test(lines[i])) { fenced = !fenced; continue; }
    if (fenced) continue;
    if (start < 0) {
      const m = /^##\s+(.*?)\s*#*\s*$/.exec(lines[i]);
      if (m && m[1].toLowerCase().startsWith(LESSONS_HEADING.toLowerCase())) start = i;
    } else if (/^#{1,2}\s/.test(lines[i])) {
      return { start, end: i };
    }
  }
  return start < 0 ? null : { start, end: lines.length };
}

/** The list lines currently in the project.md section, without comments, fences and prose. */
export function existingLessons(markdown) {
  const lines = markdown.replace(/\r/g, '').split('\n');
  const where = locateSection(lines);
  if (!where) return [];
  const out = [];
  let comment = false;
  let fenced = false;
  for (const raw of lines.slice(where.start + 1, where.end)) {
    if (FENCE.test(raw)) { fenced = !fenced; continue; }
    if (fenced) continue;
    let line = raw;
    if (comment) {
      const close = line.indexOf('-->');
      if (close < 0) continue;
      comment = false;
      line = line.slice(close + 3);
    }
    for (let open = line.indexOf('<!--'); open >= 0; open = line.indexOf('<!--')) {
      const close = line.indexOf('-->', open + 4);
      if (close < 0) { comment = true; line = line.slice(0, open); break; }
      line = line.slice(0, open) + line.slice(close + 3);
    }
    if (!/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) continue;
    const text = sanitizeLesson(cleanLine(line));
    if (text) out.push(text);
  }
  return out;
}

/** Most repeated first, then the most recent; lines already in project.md count once and rank last among equals. */
export function rankLessons(collected, existing = []) {
  const byKey = new Map(collected.map((e) => [e.key, e]));
  for (const text of existing) {
    const key = normalizeLesson(text);
    if (key && !byKey.has(key)) byKey.set(key, { key, text, count: 1, order: -1 });
  }
  return [...byKey.values()]
    .sort((a, b) => b.count - a.count || b.order - a.order || a.key.localeCompare(b.key))
    .slice(0, MAX_LESSON_LINES);
}

/** project.md with the section replaced (or appended); the heading plus at most 15 bullets, no blank line inside. */
export function applyLessons(markdown, entries) {
  const section = [`## ${LESSONS_HEADING}`, ...entries.map((e) => `- ${e.text}`)];
  const lines = markdown.replace(/\r/g, '').split('\n');
  const where = locateSection(lines);
  if (!where) return `${markdown.replace(/\s+$/, '')}\n\n${section.join('\n')}\n`;
  const tail = lines.slice(where.end);
  return [...lines.slice(0, where.start), ...section, ...(tail.length ? ['', ...tail] : [''])].join('\n');
}

/** `--last N` parsed from the arguments after `lessons`. */
export function parseLast(args, usage) {
  if (args.length === 0) return DEFAULT_LAST;
  if (args.length === 2 && args[0] === '--last' && /^[1-9]\d*$/.test(args[1])) return Number(args[1]);
  throw new Usage(usage);
}
