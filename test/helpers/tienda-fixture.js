// The example product of design boards B and B2, in a temp index: acme/web (main, limit 3), acme/api (its own factory, limit 3) and
// acme/docs (no factory: its parts are hosted by web). `tiendaFixture('working')` is board B (agents at work, two parts waiting for
// step 1); `tiendaFixture('waiting')` is board B2 (four things wait on a person).
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { indexJob } from '../../factory/lib/index-db.js';
import { clearProductCache } from '../../factory/lib/product-view.js';

export const T0 = Date.parse('2026-02-01T09:00:00.000Z');
export const NOW = T0 + 240 * 60_000;
export const at = (min) => new Date(T0 + min * 60_000).toISOString();

const temp = (name) => mkdtempSync(join(tmpdir(), `tienda-${name}-`));
const ctx = (name) => ({ root: `/w/${name}`, config: { repo: `https://github.com/Acme/${name}` } });
const web = ctx('Web');
const api = ctx('Api');
const docs = ctx('Docs');

const base = (id, issue, stage, extra = {}) => ({
  id, issue, title: `Job ${id}`, stage, round: 1, max_rounds: 3, reviews: {}, started: at(0), updated: at(0), cost_status: 'available', cost_usd: 0, ...extra,
});
const log = (...entries) => ({ stage_log: entries.map(([stage, min]) => ({ stage, round: 1, at: at(min) })) });
const hosted = (origin_job) => ({ repo: 'acme/docs', name: 'docs', origin_job, worktree: '/Users/x/.worktrees/hosted' });
const origin = (issue) => ({ repo: 'acme/web', issue });
const waitFor = (extra = {}) => ({ repo: 'acme/api', issue: 74, condition: 'pr_merged', since: at(0), state: 'waiting', ...extra });

function checkout(url, config) {
  const dir = temp('co');
  spawnSync('git', ['init', '-q'], { cwd: dir });
  spawnSync('git', ['remote', 'add', 'origin', url], { cwd: dir });
  if (config) {
    mkdirSync(join(dir, 'factory'));
    writeFileSync(join(dir, 'factory/config.json'), JSON.stringify(config));
  }
  return dir;
}

/** `{ root, path, env, put }` with the product written; `put(ctx, job)` adds a job to the index. */
export function tiendaFixture(scenario = 'working') {
  clearProductCache();
  const root = temp('main');
  mkdirSync(join(root, 'factory'));
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({
    engine: '0.2.x', repo: 'https://github.com/Acme/Web', concurrency: 3, related_repos: [{ repo: 'acme/api', description: 'API' }, { repo: 'acme/docs', description: 'Docs' }],
  }));
  writeFileSync(join(root, 'factory/config.local.json'), JSON.stringify({
    related_checkouts: {
      'acme/api': { path: checkout('https://github.com/Acme/Api.git', { engine: '0.2.x', repo: 'https://github.com/Acme/Api', concurrency: 3 }) },
      'acme/docs': { path: checkout('https://github.com/Acme/Docs.git') },
    },
  }));
  const path = join(temp('idx'), 'index.sqlite');
  const put = (c, job) => indexJob(c, job, { path, at: at(0) });
  const env = { EMINZO_INDEX_PATH: path, EMINZO_CHECKS_LOCK: 'off' };
  if (scenario === 'working') {
    // #312: api provides (builder working), web and docs wait for step 1.
    put(web, base('312-origin', 312, 'spec', { delegations: [{ repo: 'acme/api', issue: 74 }], spec_approval: { by: 'x' }, repo_wait: [waitFor()], cost_usd: 0.21, ...log(['intake', 0], ['spec', 12]) }));
    put(api, base('074-payment-detail', 74, 'build', { origin: origin(312), cost_usd: 0.64, ...log(['spec', 0], ['build', 21]) }));
    put(web, base('312-hosted-docs', 312, 'spec', { hosted: hosted('312-origin'), executed_by: 'acme/web', repo_wait: [waitFor()], cost_usd: 0.08, ...log(['intake', 0], ['spec', 14]) }));
    // #318: web reviews (code reviewer pending), docs builds (hosted).
    put(web, base('318-origin', 318, 'review', { delegations: [{ repo: 'acme/docs', issue: 5 }], pr: 319, reviews: { code: 'pending' }, cost_usd: 1.12, ...log(['intake', 0], ['review', 41]) }));
    put(web, base('318-hosted-docs', 318, 'build', { hosted: hosted('318-origin'), executed_by: 'acme/web', cost_usd: 0.37, ...log(['intake', 0], ['build', 26]) }));
    // A loose job: no cross-repo task.
    put(web, base('320-cart', 320, 'gate', { cost_usd: 0.29, ...log(['intake', 0], ['gate', 239]) }));
  } else {
    // #312: api awaits its merge (unblocks web and docs). #318: web needs a decision (round 3), api needs an answer, docs awaits merge.
    put(web, base('312-origin', 312, 'spec', { delegations: [{ repo: 'acme/api', issue: 74 }], spec_approval: { by: 'x' }, repo_wait: [waitFor()], cost_usd: 0.21, ...log(['intake', 0], ['spec', 12]) }));
    put(api, base('074-payment-detail', 74, 'awaiting-merge', { origin: origin(312), pr: 76, cost_usd: 1.1, ...log(['spec', 0], ['build', 21], ['awaiting-merge', 60]) }));
    put(web, base('312-hosted-docs', 312, 'spec', { hosted: hosted('312-origin'), executed_by: 'acme/web', repo_wait: [waitFor()], cost_usd: 0.08, ...log(['intake', 0], ['spec', 14]) }));
    put(web, base('318-origin', 318, 'needs-human', { delegations: [{ repo: 'acme/api', issue: 80 }, { repo: 'acme/docs', issue: 5 }], round: 3, parked_from: 'review', pr: 319, cost_usd: 4.8, needs_human_options: ['rework'], ...log(['intake', 0], ['review', 30], ['needs-human', 220]) }));
    put(api, base('080-email', 80, 'needs-info', { origin: origin(318), cost_usd: 0.08, ...log(['intake', 0], ['needs-info', 120]) }));
    put(web, base('318-hosted-docs', 318, 'awaiting-merge', { hosted: hosted('318-origin'), executed_by: 'acme/web', pr: 23, cost_usd: 0.92, ...log(['intake', 0], ['build', 20], ['awaiting-merge', 180]) }));
  }
  return { root, path, env, put };
}
