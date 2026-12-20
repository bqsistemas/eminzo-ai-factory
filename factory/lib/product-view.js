// The product view: a product is the open (main) repository plus its `related_repos`. Each repository's factory runs on
// this computer and writes its jobs into the shared local index (index-db.js); this module reads them back, read-only
// (index-read.js), so the dashboard, the desktop and Ask can show the jobs of all of them together, the agents running on
// the machine and who has the checks slot. It groups nothing into cross-repo tasks.
//
// Everything is derived data and read-only: no network, no gh, nothing written. A job of a repository that has no rows in
// the index simply does not appear (the repository still appears in `product.repositories`).
// Imports stay literal (the desktop vendors this file's static import closure through lib/mcp.js).
import { activeAgents } from '../activity.js';
import { checksLockPath, checksSlotHolder } from './checks-lock.js';
import { LOCAL_PATH, publicRepos } from '../job-repos.js';
import { indexPath, repositorySlug } from './index-db.js';
import { readIndex } from './index-read.js';
import { relatedRepos } from './related.js';
import { effectiveConfig } from './util.js';

/** The newest finished (merged or rejected) jobs shown per repository: those lanes can grow without bound. */
export const DONE_PER_REPOSITORY = 30;

const PRODUCT_TTL_MS = 15_000;
const products = new Map();

/** Forgets the cached product membership (tests). */
export const clearProductCache = () => products.clear();

/**
 * The repositories of the product `root` belongs to, main first: `{ repo, name, role, description, checkout, factory }`.
 * `repo` is the lowercased owner/name that names the repository in the index; `checkout` is ok, mismatch or missing
 * (the main repository is the open one: ok); `factory` is installed or not-installed, null unless the checkout is ok.
 * Reads the effective config and, for each related repository, its checkout (two local git calls each, no network), so the
 * answer is kept for 15 seconds per root: the dashboard asks every two seconds.
 */
export function productOf(root, { now = Date.now } = {}) {
  const at = now();
  const hit = products.get(root);
  if (hit && at - hit.at < PRODUCT_TTL_MS) return hit.product;
  const { config } = effectiveConfig(root, { warn: () => {} });
  const main = repositorySlug(config, root);
  const repositories = [{ repo: main, name: main.split('/').pop(), role: 'main', description: null, checkout: 'ok', factory: 'installed' }];
  const seen = new Set([main]);
  for (const entry of relatedRepos(config)) {
    const repo = entry.repo.toLowerCase();
    if (seen.has(repo)) continue;
    seen.add(repo);
    repositories.push({
      repo, name: entry.name, role: 'related', description: entry.description, checkout: entry.state, factory: entry.factory ?? null,
    });
  }
  const product = { main, repositories };
  products.set(root, { at, product });
  return product;
}

const SCALARS = ['id', 'issue', 'title', 'pr', 'branch', 'stage', 'round', 'max_rounds', 'provider', 'lane', 'promoted_from',
  'xs_requested', 'base_fix', 'parked_from', 'note', 'gate', 'cost_usd', 'cost_status', 'cost_reason', 'started', 'finished', 'updated'];
// A string that holds an absolute path (a worktree, a transcript, a file of the job folder) is dropped: local paths carry the user name.

const STAGE_ROWS = 500;

/** A copy of `value` (JSON data) without any string that holds a local path. */
function scrub(value, depth = 0, limit = 50) {
  if (typeof value === 'string') return LOCAL_PATH.test(value) ? undefined : value;
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth > 6 || typeof value !== 'object') return undefined;
  if (Array.isArray(value)) return value.slice(0, limit).map((v) => scrub(v, depth + 1, limit)).filter((v) => v !== undefined);
  return Object.fromEntries(Object.entries(value).flatMap(([k, v]) => { const c = scrub(v, depth + 1, limit); return c === undefined ? [] : [[k, c]]; }));
}

/** The fields of a job the dashboard, the office and Ask use; never the worktree, ports, bodies or any path. */
export function publicJob(job) {
  const out = {};
  for (const key of SCALARS) if (job[key] !== undefined) { const v = scrub(job[key]); if (v !== undefined) out[key] = v; }
  for (const key of ['reviews', 'carried', 'history', 'cost_by_agent', 'time_by_kind', 'time_by_stage', 'models', 'person_merge']) {
    // The worker's per-stage rows can pass the usual 50-element cap; they get a larger one, and say so when it still cuts.
    if (job[key] !== undefined) { const v = scrub(job[key], 0, key === 'cost_by_agent' || key === 'time_by_stage' ? STAGE_ROWS : 50); if (v !== undefined) out[key] = v; }
  }
  if (Array.isArray(job.cost_by_agent?.by_stage) && job.cost_by_agent.by_stage.length > STAGE_ROWS && out.cost_by_agent) out.cost_by_agent.by_stage_truncated = true;
  const repos = publicRepos(job);
  if (repos.length) out.repos = repos;
  const building = typeof job.building?.repo === 'string' ? scrub(job.building.repo) : undefined;
  if (building !== undefined) out.building = { repo: building };
  const log = Array.isArray(job.stage_log) ? job.stage_log : [];
  const since = log.length ? scrub(log[log.length - 1]?.at) : undefined;
  if (typeof since === 'string') out.stage_since = since;
  const planned = Array.isArray(job.plan?.repositories) ? job.plan.repositories.map((r) => scrub(r?.name)).filter((n) => typeof n === 'string') : [];
  if (planned.length > 1) out.plan_repos = planned;
  if (job.intake && typeof job.intake === 'object') out.intake = scrub({ decision: job.intake.decision, risk: job.intake.risk, lane: job.intake.lane });
  return out;
}

// A row another repository executed for this one (written by an older engine build that delegated work) is not shown here.
const OWN = '(executed_by_repository_id IS NULL OR executed_by_repository_id = repository_id)';

const parse = (text) => {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
};

/**
 * The jobs of the product from the local index: every job not done of every repository and the newest 30 done ones of
 * each. `{ schema: 1, product, index: { available, reason?, change_counter }, jobs: [{ ...job, repository }], checks }`; a job is
 * the object board.json holds for it. `env` picks the index (EMINZO_INDEX_PATH).
 */
export function productJobs(root, { env = process.env, now } = {}) {
  const product = productOf(root, now ? { now: typeof now === 'function' ? now : () => now } : {});
  const found = readIndex(indexPath(env), (db) => {
    const open = db.prepare(`SELECT data FROM job WHERE repository_id = ? AND ${OWN} AND state != 'done' ORDER BY job_key`);
    const done = db.prepare(`SELECT data FROM job WHERE repository_id = ? AND ${OWN} AND state = 'done' ORDER BY COALESCE(finished_at, updated_at) DESC, job_key DESC LIMIT ?`);
    // Only the open repository and related ones with a checkout on this computer (related_checkouts is local): a shared
    // related_repos entry must not pull in the jobs of any other repository whose factory runs here.
    const shown = product.repositories.filter((r) => r.role === 'main' || r.checkout === 'ok');
    return shown.flatMap(({ repo }) => [...open.all(repo), ...done.all(repo, DONE_PER_REPOSITORY)]
      .flatMap(({ data }) => { const job = parse(data); return job ? [{ ...publicJob(job), repository: repo }] : []; }));
  });
  return {
    schema: 1,
    product,
    index: found.available ? { available: true, change_counter: found.change_counter } : { available: false, reason: found.reason, change_counter: null },
    jobs: found.available ? found.value : [],
    checks: slotState(env),
  };
}

/** The machine-wide checks slot: `{ state: free }`, or `{ state: busy|stale, holder?: { repository, job, kind, started } }`. */
export function slotState(env = process.env) {
  const slot = checksSlotHolder({ file: checksLockPath(env) });
  const pick = (value, shape) => (typeof value === 'string' && shape.test(value) ? value : null);
  const holder = slot.holder && {
    repository: pick(slot.holder.repository, /^[\w.-]{1,100}(?:\/[\w.-]{1,100})?$/), job: pick(slot.holder.job, /^[\w.-]{1,100}$/),
    kind: pick(slot.holder.kind, /^(?:gate|base)$/), started: pick(slot.holder.started, /^[\dT:.+Z-]{10,40}$/),
  };
  const checks = slot.status === 'busy' || slot.status === 'stale'
    ? { state: slot.status, ...(holder ? { holder } : {}) }
    : { state: 'free' };
  return checks;
}

/**
 * The agents running on this machine (over every repository in the index, not only the product) and the state of the
 * machine-wide checks slot. `{ schema: 1, agents_total, by_repository: [{ repository, agents: [{ role, job }] }],
 * checks: { state: free|busy|stale, holder? }, index: { available, reason? } }`.
 */
export function machineActivity({ env = process.env } = {}) {
  const found = readIndex(indexPath(env), (db) => {
    const groups = new Map();
    for (const { repository_id: repository, job_key: key, data } of db.prepare("SELECT repository_id, job_key, data FROM job WHERE state != 'done' ORDER BY repository_id, job_key").all()) {
      const job = parse(data);
      const agents = job ? activeAgents(job).sort().map((role) => ({ role, job: key })) : [];
      if (agents.length) groups.set(repository, [...(groups.get(repository) ?? []), ...agents]);
    }
    return [...groups].map(([repository, agents]) => ({ repository, agents }));
  });
  const byRepository = found.available ? found.value : [];
  return {
    schema: 1,
    agents_total: byRepository.reduce((n, g) => n + g.agents.length, 0),
    by_repository: byRepository,
    checks: slotState(env),
    index: found.available ? { available: true } : { available: false, reason: found.reason },
  };
}
