// The memory (ADR 0003), product and workspace levels, on top of the repo level of memory.js. Nothing here writes straight to a
// level above the repository: an entry moves up when the same one is found in 2 or more repositories (promoteEntry), or when a
// person marks it (promoteExplicit). Reads and writes name their project each time; this file never builds a project from a path.
// Nothing here throws: a missing, failing or slow Engram is a returned state, as in memory.js.
import { createHash } from 'node:crypto';
import { indexPath, repoStatesFor } from './index-db.js';
import { SKIP, memoryRead, memoryWrite, projectOfSlug, repoProject, searchQuery } from './memory.js';
import { mainRepoSlug, validRelatedRepos } from './related-repos.js';
import { activePairing, readPairings } from './sync-local.js';

/** Most results of each level in memory.md. */
export const LEVEL_LIMITS = Object.freeze({ repo: 8, product: 4, workspace: 4 });
/** Most peer repositories searched when an entry is written (a product holds at most 20 related ones). */
export const MAX_PEERS = 20;
const LEVELS = ['repo', 'product', 'workspace'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** The Engram project of the product the config describes (named after its main repository), or null without related repositories. */
export function productProject(config) {
  const main = mainRepoSlug(config);
  return main && validRelatedRepos(config).some((r) => r.repo.toLowerCase() !== main) ? projectOfSlug('product', main) : null;
}

/** `workspace:<id>` for the id of a sync workspace (a UUID), or null. */
export const workspaceProject = (id) => (typeof id === 'string' && UUID.test(id) ? `workspace:${id.toLowerCase()}` : null);

/**
 * What this repository may read and write besides its own project, from local data only (no network):
 * `{ main, repo, product: { project, peers } | null, workspace: { id, project, peers } | null }`.
 * The product is the main repository plus its `related_repos` (the peers). The workspace is the active sync pairing of this
 * computer, and only when this repository is registered in it (state `registered` in the local index); its peers are the other
 * repositories registered there. A pairing that does not list this repository gives no workspace level.
 */
export function memoryScope({ config, env = process.env } = {}) {
  const main = mainRepoSlug(config);
  const repo = repoProject(config);
  if (!main || !repo) return { main: null, repo: null, product: null, workspace: null };
  const related = [...new Set(validRelatedRepos(config).map((r) => r.repo.toLowerCase()))].filter((s) => s !== main);
  const product = related.length ? { project: projectOfSlug('product', main), peers: related.slice(0, MAX_PEERS) } : null;
  let workspace = null;
  try {
    const pairing = activePairing(readPairings(env));
    const project = pairing ? workspaceProject(pairing.workspace_id) : null;
    const states = project ? repoStatesFor(pairing.workspace_id, indexPath(env)) : null;
    if (states?.get(main)?.state === 'registered') {
      const peers = [...states].filter(([slug, s]) => s.state === 'registered' && slug !== main).map(([slug]) => slug).sort();
      workspace = { id: pairing.workspace_id.toLowerCase(), project, peers: peers.slice(0, MAX_PEERS) };
    }
  } catch { /* an unreadable link is no workspace */ }
  return { main, repo, product, workspace };
}

// --- comparing entries ---------------------------------------------------------------

const words = (text) => (String(text).toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).filter((w) => !SKIP.has(w));
const FACT_LINE = /^(?:Source|Promoted from|Marked by)\b/;
/** The facts of an entry: its lines but the `Source:`, `Promoted from:` and `Marked by:` ones, bullets stripped. */
const factsOf = (content) => String(content ?? '').split(/\r?\n/).filter((l) => l.trim() && !FACT_LINE.test(l)).map((l) => l.trim().replace(/^[-*+]\s+/, ''));
const lineKey = (line) => words(line).join(' ');
const factsKey = (content) => factsOf(content).map(lineKey).filter(Boolean).sort().join('\n');
/** The topic of a title: the title without its `Label (job x):` or `Label (promoted):` prefix, in plain words. */
const subjectKey = (title) => words(String(title).replace(/^[^:(]*\([^)]*\):\s*/, '')).join(' ');

/**
 * Whether two entries say the same thing. Both are `{ kind, content }`. The rule: same kind, and either one fact line in
 * common that has at least 4 significant words (words of 4 or more letters, minus a small stop list, case and punctuation
 * ignored), or at least 5 significant words in common that make up 60% or more of the smaller entry's words.
 */
export function equivalent(a, b) {
  if (!a?.kind || a.kind !== b?.kind) return false;
  const mine = factsOf(a.content).map(lineKey).filter((k) => k.split(' ').length >= 4);
  const theirs = new Set(factsOf(b.content).map(lineKey));
  if (mine.some((k) => theirs.has(k))) return true;
  const wa = new Set(words(factsOf(a.content).join(' ')));
  const wb = new Set(words(factsOf(b.content).join(' ')));
  const shared = [...wa].filter((w) => wb.has(w)).length;
  return shared >= 5 && shared / Math.min(wa.size, wb.size) >= 0.6;
}

/**
 * Orders results closest level first, drops a repeat at the same level (same kind, topic and facts) and marks as `overridden` (by
 * the closest level that says otherwise) any entry that has the same kind and topic as a closer one but different facts.
 * @returns {{ results: object[], conflicts: number }}
 */
function settle(all) {
  const ordered = LEVELS.flatMap((level) => all.filter((r) => r.level === level));
  const seen = new Set();
  const results = ordered.filter((r) => {
    const key = `${r.level}|${r.kind}|${subjectKey(r.title)}|${factsKey(r.content)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  let conflicts = 0;
  for (const r of results) {
    const topic = subjectKey(r.title);
    if (!topic) continue;
    const closer = results.find((c) => LEVELS.indexOf(c.level) < LEVELS.indexOf(r.level) && c.kind === r.kind && subjectKey(c.title) === topic && factsKey(c.content) !== factsKey(r.content));
    if (closer) { r.overridden = closer.level; conflicts += 1; }
  }
  return { results, conflicts };
}

// --- the pinned read -------------------------------------------------------------------

/**
 * What the levels of `scope` remember about `query`: the repo project, the product project and the workspace project, each called
 * by name with its cap. One level that cannot be read fails the whole read (the caller keeps what the job already had).
 * @returns {{ ok: boolean, state: string, results: object[], conflicts: number, projects: object, problem: string | null }}
 */
export function memoryReadLevels({ query, scope, ...opts } = {}) {
  const projects = { repo: scope?.repo, product: scope?.product?.project, workspace: scope?.workspace?.project };
  if (!projects.repo) return { ok: false, state: 'failed', results: [], conflicts: 0, projects: {}, problem: 'no project to search' };
  const all = [];
  for (const level of LEVELS) {
    if (!projects[level]) { delete projects[level]; continue; }
    const res = memoryRead({ query, project: projects[level], limit: LEVEL_LIMITS[level], ...opts });
    if (!res.ok) return { ok: false, state: res.state, results: [], conflicts: 0, projects, problem: res.problem };
    all.push(...res.results.map((r) => ({ ...r, level })));
  }
  return { ok: true, state: 'ok', ...settle(all), projects, problem: null };
}

// --- promotion ---------------------------------------------------------------------------

const kindOf = (entry) => /^job\/[^/]+\/([a-z]+)$/.exec(String(entry?.topic ?? ''))?.[1] ?? null;

/** The entry as it is kept at a higher level: the same facts, a `Promoted from:` line naming each repository and job (and who marked it). */
function raised({ entry, kind, job, sources, by }) {
  const title = String(entry.title).replace(/\s*\(job [^)]*\)/, ' (promoted)');
  const content = [
    `Source: ${kind} of job ${job.id}`,
    `Promoted from: ${sources.slice(0, 6).map((s) => `${s.slug} job ${s.job ?? 'unknown'}`).join(', ')}`,
    ...(by ? [`Marked by: @${by}`] : []),
    ...factsOf(entry.content).map((f) => `- ${f}`),
  ].join('\n');
  const prefix = by ? 'marked' : 'promoted';
  return { title, content, type: entry.type, topic: `${prefix}/${kind}/${sha256(factsKey(entry.content)).slice(0, 12)}` };
}

/**
 * After an entry was saved to the repo project: looks for the same entry in the repo projects of the other repositories of the
 * product, and of the workspace (each by name, at most 20, never `--all`). Found in at least one of them, so in 2 or more
 * repositories, it upserts a product (or workspace) entry that cites every repository and job. The rule is `equivalent`.
 * @returns {{ to: 'product' | 'workspace', ok: boolean, repos: number, problem?: string }[]} what was written or tried; [] when nothing matched
 */
export function promoteEntry({ entry, job, scope, ...opts } = {}) {
  const kind = kindOf(entry);
  if (!entry || !kind || !scope?.main) return [];
  const out = [];
  for (const to of ['product', 'workspace']) {
    const level = scope[to];
    if (!level?.peers.length) continue;
    const sources = [{ slug: scope.main, job: job.id }];
    let readProblem = null;
    for (const slug of level.peers) {
      const res = memoryRead({ query: searchQuery(entry.title, entry.content), project: projectOfSlug('repo', slug), limit: LEVEL_LIMITS.repo, ...opts });
      if (!res.ok) { readProblem = res.problem; continue; }
      const hit = res.results.find((r) => equivalent({ kind, content: entry.content }, r));
      if (hit) sources.push({ slug, job: hit.job });
    }
    if (sources.length > 1) {
      const w = memoryWrite({ entry: raised({ entry, kind, job, sources }), project: level.project, ...opts });
      out.push({ to, ok: w.ok, repos: sources.length, ...(w.ok ? {} : { problem: w.problem }) });
    } else if (readProblem) out.push({ to, ok: false, repos: 1, problem: readProblem });
  }
  return out;
}

/**
 * A person marks an entry of this repository for the product or the workspace (`job memory promote`). Writes it there at once,
 * citing this repository and job and recording who marked it (`by`).
 * @returns {{ ok: boolean, state: string, problem: string | null, project?: string }}
 */
export function promoteExplicit({ entry, job, scope, to, by, ...opts } = {}) {
  const level = scope?.[to];
  if (!level) {
    const why = to === 'product'
      ? 'this repository has no product (its config lists no related_repos)'
      : 'this repository has no workspace (it is not registered in the active sync workspace of this computer)';
    return { ok: false, state: 'refused', problem: why };
  }
  const kind = kindOf(entry);
  if (!entry || !kind) return { ok: false, state: 'refused', problem: 'there is nothing to promote' };
  const res = memoryWrite({ entry: raised({ entry, kind, job, sources: [{ slug: scope.main, job: job.id }], by }), project: level.project, ...opts });
  return { ...res, project: level.project };
}
