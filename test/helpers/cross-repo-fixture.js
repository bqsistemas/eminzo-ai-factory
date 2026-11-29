// A product (acme/web with related acme/api and acme/docs) and a temp job index holding three cross-repository tasks,
// written with the real index writer from job.json-shaped objects. Used by the cross-repo tests (state, MCP, dashboard).
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { indexJob } from '../../factory/lib/index-db.js';
import { clearProductCache } from '../../factory/lib/product-view.js';

export const T0 = Date.parse('2026-02-01T09:00:00.000Z');
export const NOW = T0 + 180 * 60_000;
export const at = (min) => new Date(T0 + min * 60_000).toISOString();

const temp = (name) => mkdtempSync(join(tmpdir(), `cross-repo-${name}-`));
const ctx = (name) => ({ root: `/w/${name}`, config: { repo: `https://github.com/Acme/${name}` } });
const web = ctx('Web');
const api = ctx('Api');
const docs = ctx('Docs');
export const ghost = ctx('Ghost');
const other = { root: '/w/other', config: { repo: 'https://github.com/Else/Other' } };

const base = (id, issue, stage, extra = {}) => ({
  id, issue, title: `Job ${id}`, stage, round: 1, reviews: {}, started: at(0), updated: at(0), cost_status: 'available', cost_usd: 0, ...extra,
});
const log = (...entries) => ({ stage_log: entries.map(([stage, min]) => ({ stage, round: 1, at: at(min) })) });
const hostedOf = (origin_job) => ({ repo: 'acme/docs', name: 'docs', origin_job, worktree: '/Users/x/.worktrees/hosted' });
const originOf = (issue) => ({ repo: 'acme/web', issue });
const wait = (extra) => ({ repo: 'acme/api', condition: 'pr_merged', since: at(10), state: 'waiting', ...extra });

/** A real git checkout whose origin is `url`: it is what makes a related repository's checkout `ok` (no check: it is a fixture). */
function checkout(url) {
  const dir = temp('co');
  spawnSync('git', ['init', '-q'], { cwd: dir });
  spawnSync('git', ['remote', 'add', 'origin', url], { cwd: dir });
  return dir;
}

/** `{ root, path, env }`: the main checkout (a real folder with the team config and its local checkouts) and the index file. */
export function crossRepoFixture() {
  clearProductCache();
  const root = temp('main');
  mkdirSync(join(root, 'factory'));
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({
    engine: '0.2.x', repo: 'https://github.com/Acme/Web', related_repos: [{ repo: 'acme/api', description: 'API' }, { repo: 'acme/docs', description: 'Docs' }, { repo: 'acme/ghost', description: 'No checkout here' }],
  }));
  // api and docs have a checkout on this computer (checkout ok); ghost does not (missing): its data must never be shown.
  writeFileSync(join(root, 'factory/config.local.json'), JSON.stringify({
    related_checkouts: { 'acme/api': { path: checkout('https://github.com/Acme/Api.git') }, 'acme/docs': { path: checkout('https://github.com/Acme/Docs.git') } },
  }));
  const path = join(temp('idx'), 'index.sqlite');
  const put = (c, job) => indexJob(c, job, { path, at: at(0) });

  // Task 1 (web#1): the origin job builds, the api part awaits merge, the docs part is hosted by web and waits for the api part.
  put(web, base('001-origin', 1, 'build', { delegations: [{ repo: 'acme/api', issue: 7 }], cost_usd: 2, ...log(['build', 0]) }));
  put(api, base('007-api-part', 7, 'awaiting-merge', {
    origin: originOf(1), pr: 12, cost_usd: 1.5, ...log(['spec', 0], ['build', 60], ['awaiting-merge', 120]),
    repo_waits: [wait({ repo: 'acme/docs', job: '002-hosted-docs', since: at(5), until: at(8), state: 'satisfied' })],
  }));
  put(web, base('002-hosted-docs', 1, 'awaiting-merge', {
    hosted: hostedOf('001-origin'), executed_by: 'acme/web', pr: 3, cost_usd: 0.5, ...log(['spec', 0], ['awaiting-merge', 30]),
    repo_wait: [wait({ issue: 7 })],
  }));

  // Task 2 (web#2): the plan cannot go on: the origin must redo it, the api part is closed (its wait failed).
  put(web, base('003-replan', 2, 'needs-human', { delegations: [{ repo: 'acme/api', issue: 8 }], needs_human_options: ['redo-plan'], ...log(['spec', 0], ['needs-human', 100]) }));
  put(api, base('008-api-part', 8, 'needs-human', {
    origin: originOf(2), needs_human_options: ['origin-replans'], repo_wait: [wait({ issue: 99, state: 'failed' })], cost_usd: 0.25, ...log(['spec', 0], ['needs-human', 90]),
  }));

  // Task 3 (web#3): an unapproved spec with an unverified origin, an undecided part, a rejected hosted part.
  put(web, base('004-mixed', 3, 'build', { delegations: [{ repo: 'acme/api', issue: 9 }, { repo: 'acme/docs', issue: 4 }], title: 'Read /Users/jane/secret/notes', ...log(['build', 0]) }));
  put(api, base('009-api-part', 9, 'spec-review', { origin: originOf(3), origin_unverified: 'the marker is not on the origin issue', ...log(['spec-review', 0]) }));
  put(docs, base('004-docs-part', 4, 'needs-human', { origin: originOf(3), cost_status: 'pending', cost_usd: null, ...log(['needs-human', 0]) }));
  put(web, base('005-hosted-gone', 3, 'rejected', { hosted: hostedOf('004-mixed'), executed_by: 'acme/web', finished: at(50), ...log(['spec', 0], ['rejected', 50]) }));

  // Another product's task on this computer: never listed.
  put(other, base('001-else', 1, 'build', { delegations: [{ repo: 'else/thing', issue: 2 }] }));
  return { root, path, env: { EMINZO_INDEX_PATH: path } };
}
