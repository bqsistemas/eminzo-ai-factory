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
import { indexPath, repositorySlug } from './index-db.js';
import { readIndex } from './index-read.js';
import { relatedRepos } from './related.js';
import { effectiveConfig } from './util.js';

/** The newest finished (merged or rejected) jobs shown per repository: those lanes can grow without bound. */
export const DONE_PER_REPOSITORY = 30;

const PRODUCT_TTL_MS = 15_000;
const noWarn = () => {};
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
  const { config } = effectiveConfig(root, { warn: noWarn });
  const main = repositorySlug(config, root);
  const limits = new Map([[main, limitOf(config)]]);
  const repositories = [{ repo: main, name: main.split('/').pop(), role: 'main', description: null, checkout: 'ok', factory: 'installed' }];
  const seen = new Set([main]);
  for (const entry of relatedRepos(config)) {
    const repo = entry.repo.toLowerCase();
    if (seen.has(repo)) continue;
    seen.add(repo);
    repositories.push({
      repo, name: entry.name, role: 'related', description: entry.description, checkout: entry.state, factory: entry.factory ?? null,
    });
    // The limit is the repository's own: its factory reads its own config. A repository with no factory has none (it uses the slots of the one that runs it).
    if (entry.state === 'ok' && entry.factory === 'installed') limits.set(repo, limitOfCheckout(entry.path));
  }
  const product = { main, repositories };
  products.set(root, { at, product, limits });
  return product;
}

/** `concurrency` of a config when it is a positive whole number, else null. */
const limitOf = (config) => (Number.isSafeInteger(config?.concurrency) && config.concurrency > 0 ? config.concurrency : null);
function limitOfCheckout(path) {
  try {
    return limitOf(effectiveConfig(path, { warn: noWarn }).config);
  } catch {
    return null;
  }
}

/**
 * How many jobs each repository with a factory runs at once (`concurrency`, a Map of repo to a number or null when its config cannot say).
 * Kept with the product for the same 15 seconds; the checkout paths it was read from never leave this module.
 */
export function productLimits(root, { now = Date.now } = {}) {
  productOf(root, { now });
  return new Map(products.get(root)?.limits ?? []);
}

const SCALARS = ['id', 'issue', 'title', 'pr', 'branch', 'stage', 'round', 'max_rounds', 'provider', 'lane', 'promoted_from',
  'xs_requested', 'base_fix', 'parked_from', 'executed_by', 'note', 'gate', 'cost_usd', 'cost_status', 'cost_reason', 'started', 'finished', 'updated'];
// A string that holds an absolute path (a worktree, a transcript, a file of the job folder) is dropped: local paths carry the user name.
const LOCAL_PATH = /(^|[\s"'=(])(\/(?:[\w.@+-]+\/)+[\w.@+-]*|[A-Za-z]:\\)|\/\.worktrees\//;

/** A copy of `value` (JSON data) without any string that holds a local path. */
export function scrub(value, depth = 0) {
  if (typeof value === 'string') return LOCAL_PATH.test(value) ? undefined : value;
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth > 6 || typeof value !== 'object') return undefined;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => scrub(v, depth + 1)).filter((v) => v !== undefined);
  return Object.fromEntries(Object.entries(value).flatMap(([k, v]) => { const c = scrub(v, depth + 1); return c === undefined ? [] : [[k, c]]; }));
}

const SLUG = /^[\w.-]{1,100}\/[\w.-]{1,100}$/;
const WORD = /^[a-z][a-z-]{0,39}$/;
const WAIT_STATES = new Set(['waiting', 'satisfied', 'failed']);

/** The waits of a job on other repositories, for the card chips: `{ repo, issue | job, state, since }`, valid entries only, at most 20. */
function repoWaitOf(job) {
  if (!Array.isArray(job.repo_wait)) return [];
  return job.repo_wait.flatMap((w) => {
    if (!w || typeof w !== 'object' || typeof w.repo !== 'string' || !SLUG.test(w.repo) || !WAIT_STATES.has(w.state)) return [];
    const target = Number.isSafeInteger(w.issue) && w.issue > 0 ? { issue: w.issue }
      : typeof w.job === 'string' && /^[\w.-]{1,120}$/.test(w.job) && w.issue === undefined ? { job: w.job } : null;
    return target ? [{ repo: w.repo.toLowerCase(), ...target, state: w.state, since: typeof w.since === 'string' && !LOCAL_PATH.test(w.since) ? w.since : null }] : [];
  }).slice(0, 20);
}

/** The fields of a job the dashboard, the office and Ask use; never the worktree, ports, bodies or any path. */
function publicJob(job) {
  const out = {};
  for (const key of SCALARS) if (job[key] !== undefined) { const v = scrub(job[key]); if (v !== undefined) out[key] = v; }
  for (const key of ['reviews', 'carried', 'history', 'cost_by_agent', 'time_by_kind', 'models']) {
    if (job[key] !== undefined) { const v = scrub(job[key]); if (v !== undefined) out[key] = v; }
  }
  // A hosted job says which repository it builds, by name: never its checkout or worktree (local paths).
  if (job.hosted && typeof job.hosted === 'object' && !Array.isArray(job.hosted)) out.hosted = scrub({ repo: job.hosted.repo, name: job.hosted.name });
  // Cross-repository chips: what the job waits for in another repository, which issue delegated it, and what a person can decide.
  // Only the shape (repository, issue, job id) is copied; origin_unverified and the spec approval are reduced to booleans.
  if (Array.isArray(job.repo_wait) && repoWaitOf(job).length) out.repo_wait = repoWaitOf(job);
  const origin = job.origin;
  if (origin && typeof origin === 'object' && typeof origin.repo === 'string' && SLUG.test(origin.repo) && Number.isSafeInteger(origin.issue) && origin.issue > 0) {
    out.origin = { repo: origin.repo.toLowerCase(), issue: origin.issue };
  }
  if (job.origin_unverified) out.origin_unverified = true;
  if (Array.isArray(job.needs_human_options)) out.needs_human_options = job.needs_human_options.filter((o) => typeof o === 'string' && WORD.test(o)).slice(0, 5);
  out.spec_approved = Boolean(job.spec_approval && typeof job.spec_approval === 'object');
  if (job.gate_verification === 'none') out.gate_verification = 'none';
  if (job.intake && typeof job.intake === 'object') out.intake = scrub({ decision: job.intake.decision, risk: job.intake.risk, lane: job.intake.lane });
  return out;
}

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
 * each. `{ schema: 1, product, index: { available, reason?, change_counter }, jobs: [{ ...job, repository }] }`; a job is
 * the object board.json holds for it. `env` picks the index (EMINZO_INDEX_PATH).
 */
export function productJobs(root, { env = process.env, now } = {}) {
  const product = productOf(root, now ? { now: typeof now === 'function' ? now : () => now } : {});
  const found = readIndex(indexPath(env), (db) => {
    const open = db.prepare("SELECT data FROM job WHERE repository_id = ? AND state != 'done' ORDER BY job_key");
    const done = db.prepare("SELECT data FROM job WHERE repository_id = ? AND state = 'done' ORDER BY COALESCE(finished_at, updated_at) DESC, job_key DESC LIMIT ?");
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
  };
}

/**
 * The agents running on this machine (over every repository in the index, not only the product) and the state of the
 * machine-wide checks slot. `{ schema: 1, agents_total, by_repository: [{ repository, agents: [{ role, job }] }],
 * checks: { state: free|busy|stale, holder? }, index: { available, reason? } }`.
 */
export function machineActivity({ env = process.env } = {}) {
  const found = readIndex(indexPath(env), (db) => {
    const groups = new Map();
    for (const { repository_id: repository, executed_by_repository_id: executor, job_key: key, data } of db.prepare("SELECT repository_id, executed_by_repository_id, job_key, data FROM job WHERE state != 'done' ORDER BY repository_id, job_key").all()) {
      const job = parse(data);
      // A hosted job runs in another repository's factory: `executed_by` says whose.
      const by = executor && executor !== repository ? { executed_by: executor } : {};
      // A job held by a wait (for another repository, or for the base branch to be fixed) has no agent running even in an active stage.
      const held = job && (job.base_wait || repoWaitOf(job).some((w) => w.state === 'waiting'));
      const agents = job && !held ? activeAgents(job).sort().map((role) => ({ role, job: key, ...by })) : [];
      if (agents.length) groups.set(repository, [...(groups.get(repository) ?? []), ...agents]);
    }
    return [...groups].map(([repository, agents]) => ({ repository, agents }));
  });
  const byRepository = found.available ? found.value : [];
  const slot = checksSlotHolder({ file: checksLockPath(env) });
  const pick = (value, shape) => (typeof value === 'string' && shape.test(value) ? value : null);
  const holder = slot.holder && {
    repository: pick(slot.holder.repository, /^[\w.-]{1,100}(?:\/[\w.-]{1,100})?$/), job: pick(slot.holder.job, /^[\w.-]{1,100}$/),
    kind: pick(slot.holder.kind, /^(?:gate|base)$/), started: pick(slot.holder.started, /^[\dT:.+Z-]{10,40}$/),
  };
  const checks = slot.status === 'busy' || slot.status === 'stale'
    ? { state: slot.status, ...(holder ? { holder } : {}) }
    : { state: 'free' };
  return {
    schema: 1,
    agents_total: byRepository.reduce((n, g) => n + g.agents.length, 0),
    by_repository: byRepository,
    checks,
    index: found.available ? { available: true } : { available: false, reason: found.reason },
  };
}
