// A machine-wide index fixture for the status view: two repositories, one job in every state the view shows. Fixed clock.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { indexJob } from '../../factory/lib/index-db.js';
import { tempDir } from './tmp.js';

export const NOW = Date.parse('2026-03-10T12:00:00.000Z');
export const ago = (minutes) => new Date(NOW - minutes * 60_000).toISOString();
export const job = (id, issue, stage, minutes, extra = {}) => ({ id, issue, title: `Job ${id}`, stage, updated: ago(minutes), stage_log: [{ stage, at: ago(minutes) }], cost_usd: 1.5, ...extra });

export function fixture() {
  const dir = tempDir('status-render-');
  const shop = join(dir, 'shop');
  mkdirSync(join(shop, 'factory'), { recursive: true });
  writeFileSync(join(shop, 'factory/config.json'), JSON.stringify({ base: 'origin/dev' }));
  const path = join(dir, 'index.sqlite');
  const ctxs = {
    shop: { root: shop, config: { repo: 'https://github.com/acme/shop' } },
    api: { root: join(dir, 'missing-api'), config: { repo: 'https://github.com/acme/api' } },
  };
  const save = (who, j) => indexJob(ctxs[who], { started: ago(600), round: 1, max_rounds: 3, ...j }, { path });
  const env = { EMINZO_INDEX_PATH: path, EMINZO_CHECKS_LOCK: join(dir, 'checks.lock'), HOME: dir };
  return { dir, path, env, save };
}

/** Waiting, running, stuck, held and finished rows across two repositories. */
export function full() {
  const f = fixture();
  f.save('shop', job('001-login', 11, 'needs-human', 95, { title: 'Add login throttling', pr: 40, note: 'review the lockout window' }));
  f.save('shop', job('002-export', 12, 'spec-review', 8, { title: 'CSV export of invoices' }));
  f.save('shop', job('003-search', 13, 'build', 5, { title: 'Faster search' }));
  f.save('api', job('004-rate', 14, 'build', 60, { title: 'Rate limit the public API', updated: ago(50), cost_usd: 3.25 }));
  f.save('api', job('005-docs', 15, 'gate', 120, { title: 'Docs', base_wait: { since: ago(120), sha: 'abc', key: 'k', fix_issue: 142, command: 'npm test' } }));
  f.save('shop', job('006-old', 16, 'merged', 120, { title: 'Old thing', finished: ago(120) }));
  return f;
}
