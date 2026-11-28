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

/**
 * The repositories of the product `root` belongs to, main first: `{ repo, name, role, description, checkout, factory }`.
 * `repo` is the lowercased owner/name that names the repository in the index; `checkout` is ok, mismatch or missing
 * (the main repository is the open one: ok); `factory` is installed or not-installed, null unless the checkout is ok.
 * Reads the effective config and, for each related repository, its checkout (a local git call); no network.
 */
export function productOf(root) {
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
  return { main, repositories };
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
export function productJobs(root, { env = process.env } = {}) {
  const product = productOf(root);
  const found = readIndex(indexPath(env), (db) => {
    const open = db.prepare("SELECT data FROM job WHERE repository_id = ? AND state != 'done' ORDER BY job_key");
    const done = db.prepare("SELECT data FROM job WHERE repository_id = ? AND state = 'done' ORDER BY COALESCE(finished_at, updated_at) DESC, job_key DESC LIMIT ?");
    return product.repositories.flatMap(({ repo }) => [...open.all(repo), ...done.all(repo, DONE_PER_REPOSITORY)]
      .flatMap(({ data }) => { const job = parse(data); return job ? [{ ...job, repository: repo }] : []; }));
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
    for (const { repository_id: repository, job_key: key, data } of db.prepare("SELECT repository_id, job_key, data FROM job WHERE state != 'done' ORDER BY repository_id, job_key").all()) {
      const job = parse(data);
      const agents = job ? activeAgents(job).sort().map((role) => ({ role, job: key })) : [];
      if (agents.length) groups.set(repository, [...(groups.get(repository) ?? []), ...agents]);
    }
    return [...groups].map(([repository, agents]) => ({ repository, agents }));
  });
  const byRepository = found.available ? found.value : [];
  const slot = checksSlotHolder({ file: checksLockPath(env) });
  const checks = slot.status === 'busy' || slot.status === 'stale'
    ? { state: slot.status, ...(slot.holder ? { holder: { repository: slot.holder.repository ?? null, job: slot.holder.job ?? null, kind: slot.holder.kind ?? null, started: slot.holder.started ?? null } } : {}) }
    : { state: 'free' };
  return {
    schema: 1,
    agents_total: byRepository.reduce((n, g) => n + g.agents.length, 0),
    by_repository: byRepository,
    checks,
    index: found.available ? { available: true } : { available: false, reason: found.reason },
  };
}
