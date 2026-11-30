// Parses the header of intake.md, written by the intake agent. Shared by
// factory/bin/job (re-exported from job.js) and factory/bin/route.

import { sectionLines } from './section.js';

const DECISIONS = ['ACCEPT', 'NEEDS-INFO', 'REJECT'];
const RISKS = ['low', 'medium', 'high'];
/** The surfaces the engine knows; they never come from the reviewer config. */
export const KNOWN_SURFACES = ['ui', 'security', 'interaction'];
const SURFACES = KNOWN_SURFACES;

/** `interaction` implies `ui`: a new interactive flow also gets the UI reviewer and the visual check. */
export function withImplied(surfaces) {
  const list = Array.isArray(surfaces) ? surfaces : [];
  return list.includes('interaction') && !list.includes('ui') ? [...list, 'ui'] : list;
}
const SIZES = ['xs', 's', 'm', 'l'];
const ACCESS = ['change', 'read'];
const BULLET = /^\s*[-*+]\s/;

/**
 * The optional `## Repositories` section: one `- <name>: change|read` line per related repository the task
 * touches (the main repository is implicit). Prose lines are ignored; a bullet that does not fit is refused.
 * @returns {{ name: string, access: 'change'|'read' }[] | null} null when the section is missing
 */
function parseRepositories(text) {
  const lines = sectionLines(text, 'Repositories', { exact: true });
  if (lines === null) return null;
  const list = [];
  for (const { text: line } of lines) {
    if (!BULLET.test(line)) continue;
    const m = /^\s*[-*+]\s+`?([^\s:`]+)`?\s*:\s*(\S+)\s*$/.exec(line);
    if (!m) throw new Error(`intake.md ## Repositories: expected "- <name>: change|read", got ${JSON.stringify(line.trim())}`);
    if (!ACCESS.includes(m[2])) throw new Error(`intake.md ## Repositories: ${m[1]} must be change or read, got ${JSON.stringify(m[2])}`);
    if (list.some((r) => r.name === m[1])) throw new Error(`intake.md ## Repositories: ${m[1]} is listed more than once`);
    list.push({ name: m[1], access: m[2] });
  }
  return list;
}

/**
 * Parses the header of intake.md: four exact lines, plus an optional fifth `SIZE: xs|s|m|l`.
 * Throws on any malformed or unknown line. A missing SIZE (older intake files) leaves `size`
 * out of the result, and the job then runs in the normal lane.
 * An optional `## Repositories` section adds `repositories` (see parseRepositories).
 * @returns {{ decision: string, risk: string, surfaces: string[], rescoped: boolean, size?: string, repositories?: { name: string, access: string }[] }}
 */
export function parseIntake(text) {
  const [d = '', r = '', s = '', x = '', z = ''] = String(text ?? '').replace(/^﻿/, '').split(/\r?\n/);
  const decision = d.trim();
  if (!DECISIONS.includes(decision)) throw new Error(`intake.md line 1: expected ACCEPT, NEEDS-INFO or REJECT, got ${JSON.stringify(d)}`);
  const risk = r.match(/^RISK:\s*(\S+)\s*$/)?.[1];
  if (!RISKS.includes(risk)) throw new Error(`intake.md line 2: expected RISK: low|medium|high, got ${JSON.stringify(r)}`);
  const list = s.match(/^SURFACES:\s*(.+?)\s*$/)?.[1];
  if (!list) throw new Error(`intake.md line 3: expected SURFACES: ..., got ${JSON.stringify(s)}`);
  const surfaces = list === 'none' ? [] : list.split(',').map((t) => t.trim());
  for (const surface of surfaces) {
    if (!SURFACES.includes(surface)) throw new Error(`intake.md line 3: unknown surface ${JSON.stringify(surface)}`);
  }
  if (new Set(surfaces).size !== surfaces.length) throw new Error('intake.md line 3: repeated surface');
  const rescoped = x.match(/^RESCOPED:\s*(yes|no)\s*$/)?.[1];
  if (!rescoped) throw new Error(`intake.md line 4: expected RESCOPED: yes|no, got ${JSON.stringify(x)}`);
  const result = { decision, risk, surfaces, rescoped: rescoped === 'yes' };
  if (/^SIZE:/.test(z)) {
    const size = z.match(/^SIZE:\s*(\S+)\s*$/)?.[1];
    if (!SIZES.includes(size)) throw new Error(`intake.md line 5: expected SIZE: xs|s|m|l, got ${JSON.stringify(z)}`);
    result.size = size;
  }
  const repositories = decision === 'ACCEPT' ? parseRepositories(text) : null;
  if (repositories !== null) result.repositories = repositories;
  return result;
}
