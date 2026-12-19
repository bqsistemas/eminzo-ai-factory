// The memory (ADR 0003), product and workspace levels, on top of the repo level of memory.js. Nothing here writes straight to a
// level above the repository: an entry moves up when the same one is found in 2 or more repositories (promoteEntry), or when a
// person marks it (promoteExplicit). Reads and writes name their project each time; this file never builds a project from a path.
// Nothing here throws: a missing, failing or slow Engram is a returned state, as in memory.js.
import { createHash } from 'node:crypto';
import { indexPath, repoStatesFor } from './index-db.js';
import { MEMORY_DEADLINE_MS, SKIP, memoryRead, memoryWrite, projectOfSlug, repoProject, searchQuery } from './memory.js';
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
  let workspace = null;
  let registered = new Set();
  try {
    const pairing = activePairing(readPairings(env));
    const project = pairing ? workspaceProject(pairing.workspace_id) : null;
    const states = project ? repoStatesFor(pairing.workspace_id, indexPath(env)) : null;
    if (states?.get(main)?.state === 'registered') {
      registered = new Set([...states].filter(([slug, s]) => s.state === 'registered' && slug !== main).map(([slug]) => slug));
      workspace = { id: pairing.workspace_id.toLowerCase(), project, peers: [...registered].sort().slice(0, MAX_PEERS) };
    }
  } catch { /* an unreadable link is no workspace */ }
  // Cross-repository memory is limited to the workspace: a related repository is a peer only when it is registered there too.
  const product = related.length ? { project: projectOfSlug('product', main), peers: related.filter((slug) => registered.has(slug)).slice(0, MAX_PEERS) } : null;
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

/** Whether one fact line of an entry says the same as one of another: one line is the same up to case and punctuation (>= 4 significant words), or they share >= 5 significant words that are 60% or more of the shorter. */
function sameLine(x, y) {
  const wx = words(x);
  const wy = words(y);
  if (wx.length >= 4 && wx.join(' ') === wy.join(' ')) return true;
  const sy = new Set(wy);
  const shared = new Set(wx.filter((w) => sy.has(w))).size;
  return shared >= 5 && shared / Math.min(new Set(wx).size, new Set(wy).size) >= 0.6;
}

/** The fact lines of `a` (`{ kind, content }`) that `b` has too: same kind only. */
export function matchingFacts(a, b) {
  if (!a?.kind || a.kind !== b?.kind) return [];
  const theirs = factsOf(b.content);
  return factsOf(a.content).filter((line) => theirs.some((t) => sameLine(line, t)));
}

/**
 * Whether two entries say the same thing: the same kind and at least one fact line in common. A line is the same when it matches
 * up to case and punctuation with at least 4 significant words (words of 4 or more letters, minus a small stop list), or when
 * the two share at least 5 significant words that make up 60% or more of the shorter line.
 */
export const equivalent = (a, b) => matchingFacts(a, b).length > 0;

/**
 * Orders results closest level first and drops an entry that repeats one already kept at the same or a closer level (same kind
 * and topic, and its facts are all in the kept one), so a promoted entry never shows twice nor uses the cap of its level. An
 * entry with the same kind and topic as a closer one but facts that one lacks is `overridden` by that level and counted.
 * @returns {{ results: object[], conflicts: number }}
 */
export function settle(all) {
  const ordered = LEVELS.flatMap((level) => all.filter((r) => r.level === level));
  const keys = (r) => new Set(factsOf(r.content).map(lineKey).filter(Boolean));
  const kept = [];
  for (const r of ordered) {
    const topic = subjectKey(r.title);
    const mine = keys(r);
    const repeat = kept.some((c) => c.kind === r.kind && subjectKey(c.title) === topic && [...mine].every((k) => keys(c).has(k)));
    if (!repeat) kept.push(r);
  }
  let conflicts = 0;
  for (const r of kept) {
    const topic = subjectKey(r.title);
    if (!topic) continue;
    const closer = kept.find((c) => LEVELS.indexOf(c.level) < LEVELS.indexOf(r.level) && c.kind === r.kind && subjectKey(c.title) === topic);
    if (closer) { r.overridden = closer.level; conflicts += 1; }
  }
  return { results: kept, conflicts };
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
  const skipped = [];
  const deadline = opts.deadline ?? Date.now() + MEMORY_DEADLINE_MS;
  for (const level of LEVELS) {
    if (!projects[level]) { delete projects[level]; continue; }
    // Past the shared deadline, the levels after the first are skipped, not failed: the job keeps what the earlier levels gave.
    if (level !== 'repo' && Date.now() >= deadline) { skipped.push({ level, reason: 'the memory read passed its deadline' }); delete projects[level]; continue; }
    const res = memoryRead({ query, project: projects[level], limit: LEVEL_LIMITS[level], full: true, ...opts, deadline });
    if (!res.ok) {
      if (level !== 'repo' && Date.now() >= deadline) { skipped.push({ level, reason: 'the memory read passed its deadline' }); delete projects[level]; continue; }
      return { ok: false, state: res.state, results: [], conflicts: 0, projects, problem: res.problem };
    }
    all.push(...res.results.map((r) => ({ ...r, level })));
  }
  return { ok: true, state: 'ok', ...settle(all), projects, skipped, problem: null };
}

// --- promotion ---------------------------------------------------------------------------

const kindOf = (entry) => /^job\/[^/]+\/([a-z]+)$/.exec(String(entry?.topic ?? ''))?.[1] ?? null;

/** The entry as it is kept at a higher level: the given facts, a `Promoted from:` line naming each repository and job (and who marked it). */
function raised({ entry, kind, job, sources, facts, by }) {
  const title = String(entry.title).replace(/\s*\(job [^)]*\)/, ' (promoted)');
  const content = [
    `Source: ${kind} of job ${job.id}`,
    `Promoted from: ${sources.slice(0, 6).map((s) => `${s.slug} job ${s.job ?? 'unknown'}`).join(', ')}`,
    ...(by ? [`Marked by: @${by}`] : []),
    ...facts.map((f) => `- ${f}`),
  ].join('\n');
  const prefix = by ? 'marked' : 'promoted';
  return { title, content, type: entry.type, topic: `${prefix}/${kind}/${sha256(facts.map(lineKey).filter(Boolean).sort().join('\n')).slice(0, 12)}` };
}

/** The whole promotion may take this long; the peers left are skipped and recorded. */
export const PROMOTE_DEADLINE_MS = 30 * 1000;

/**
 * After an entry was saved to the repo project: looks for the same lines in the repo projects of the peers (the related
 * repositories registered in the same workspace for the product, the registered repositories for the workspace; each by name,
 * each searched once, never `--all`). Found in at least one other repository, so in 2 or more, it upserts a product (or workspace)
 * entry holding only the lines a peer also has, citing every repository and job. A level stops at its first unreadable peer, and
 * the whole thing stops at its deadline. The rule is `matchingFacts`.
 * @returns {{ to: 'product' | 'workspace', ok: boolean, repos: number, problem?: string }[]} what was written or tried; [] when nothing matched
 */
export function promoteEntry({ entry, job, scope, deadlineMs = PROMOTE_DEADLINE_MS, ...opts } = {}) {
  const kind = kindOf(entry);
  if (!entry || !kind || !scope?.main) return [];
  const out = [];
  const started = Date.now();
  const cache = new Map();
  const query = searchQuery(entry.title, entry.content);
  const readPeer = (slug) => {
    if (!cache.has(slug)) {
      const left = deadlineMs - (Date.now() - started);
      if (left <= 0) cache.set(slug, { ok: false, results: [], problem: `the promotion passed its ${Math.round(deadlineMs / 1000)}s deadline; the remaining repositories were skipped` });
      else cache.set(slug, memoryRead({ query, project: projectOfSlug('repo', slug), limit: LEVEL_LIMITS.repo, ...opts, timeoutMs: Math.min(opts.timeoutMs ?? left, left) }));
    }
    return cache.get(slug);
  };
  for (const to of ['product', 'workspace']) {
    const level = scope[to];
    if (!level?.peers.length) continue;
    const sources = [{ slug: scope.main, job: job.id }];
    const facts = new Set();
    let problem = null;
    for (const slug of level.peers) {
      const res = readPeer(slug);
      if (!res.ok) { problem = res.problem; break; }
      for (const r of res.results) {
        const hit = matchingFacts({ kind, content: entry.content }, r);
        if (hit.length) { hit.forEach((f) => facts.add(f)); if (!sources.some((x) => x.slug === slug)) sources.push({ slug, job: r.job }); }
      }
    }
    if (facts.size) {
      const w = memoryWrite({ entry: raised({ entry, kind, job, sources, facts: factsOf(entry.content).filter((f) => facts.has(f)) }), project: level.project, ...opts });
      out.push({ to, ok: w.ok, repos: sources.length, ...(w.ok ? {} : { problem: w.problem }) });
    } else if (problem) out.push({ to, ok: false, repos: 1, problem });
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
  const res = memoryWrite({ entry: raised({ entry, kind, job, sources: [{ slug: scope.main, job: job.id }], facts: factsOf(entry.content), by }), project: level.project, ...opts });
  return { ...res, project: level.project };
}
