// Related repositories phase 6 (part B): how a hosted job is indexed. It belongs to the repository it changes (repository_id = the
// related slug) and is executed by the main repository; it is linked to the cross_repo_task of its origin job; a job that waits for
// it has a job_wait row with waits_for_job_id. No schema change: the columns were there since phase 5.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

import { indexJob, isOriginJob, rebuildJobs } from '../factory/lib/index-db.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const temp = () => join(mkdtempSync(join(tmpdir(), 'eminzo-index-h-')), 'index.sqlite');
const shop = { root: '/work/shop', config: { repo: 'https://github.com/Acme/Shop' } };
const at = '2026-02-01T10:00:00.000Z';

function query(path, sql, ...args) {
  const db = new DatabaseSync(path);
  try { return db.prepare(sql).all(...args).map((r) => ({ ...r })); } finally { db.close(); }
}
const base = { title: 'List the things', round: 1, gate: null, reviews: {}, history: [], started: at, updated: at, finished: null, intake: null };
const origin = (extra = {}) => ({
  ...base, id: '007-things', issue: 7, stage: 'spec-review',
  delegations: [{ repo: 'acme/docs', name: 'docs', hosted: '007-hosted-docs', at }],
  repo_wait: [{ repo: 'acme/docs', job: '007-hosted-docs', condition: 'pr_merged', since: at, last_activity: null, state: 'waiting', reason: null }], ...extra,
});
const hosted = (extra = {}) => ({
  ...base, id: '007-hosted-docs', issue: 7, pr: 4, stage: 'build', executed_by: 'acme/shop',
  hosted: { repo: 'acme/docs', name: 'docs', checkout: '/work/docs', base: 'origin/main', base_branch: 'main', origin_job: '007-things' }, ...extra,
});

describe('a hosted job in the index', () => {
  test('belongs to the related repository and is executed by the main one', () => {
    const path = temp();
    assert.equal(indexJob(shop, hosted(), { path }), true);
    assert.deepEqual(query(path, 'SELECT id, repository_id, executed_by_repository_id, job_key, issue_number, pr_number, state FROM job'), [
      { id: 'acme/shop:007-hosted-docs', repository_id: 'acme/docs', executed_by_repository_id: 'acme/shop', job_key: '007-hosted-docs', issue_number: null, pr_number: 4, state: 'active' },
    ]);
    assert.deepEqual(query(path, 'SELECT id, role, has_factory FROM repository ORDER BY id'), [
      { id: 'acme/docs', role: 'related', has_factory: 0 },
      { id: 'acme/shop', role: 'main', has_factory: 1 },
    ]);
  });

  test('is never an origin job and does not open a task of its own', () => {
    assert.equal(isOriginJob(hosted(), 'acme/shop'), false);
    const path = temp();
    indexJob(shop, hosted(), { path });
    assert.equal(query(path, 'SELECT COUNT(*) AS n FROM cross_repo_task')[0].n, 0);
  });

  test('is linked to the task of its origin job whichever is saved first', () => {
    for (const order of [['origin', 'hosted'], ['hosted', 'origin']]) {
      const path = temp();
      for (const which of order) indexJob(shop, which === 'origin' ? origin() : hosted(), { path });
      const links = query(path, 'SELECT job_key, cross_repo_task_id FROM job ORDER BY job_key');
      assert.equal(links.length, 2, order.join());
      assert.ok(links.every((l) => l.cross_repo_task_id === 1), `${order.join()}: ${JSON.stringify(links)}`);
    }
  });

  test('the job that waits for it has a job_wait row with waits_for_job_id, whichever is saved first', () => {
    for (const order of [['hosted', 'origin'], ['origin', 'hosted']]) {
      const path = temp();
      for (const which of order) indexJob(shop, which === 'origin' ? origin() : hosted(), { path });
      assert.deepEqual(query(path, 'SELECT job_id, waits_for_repository_id, waits_for_issue, waits_for_job_id, condition, satisfied_at FROM job_wait'), [
        { job_id: 'acme/shop:007-things', waits_for_repository_id: 'acme/docs', waits_for_issue: null, waits_for_job_id: 'acme/shop:007-hosted-docs', condition: 'pr_merged', satisfied_at: null },
      ], order.join());
    }
  });

  test('a satisfied job wait keeps its end in the history', () => {
    const path = temp();
    indexJob(shop, hosted({ stage: 'merged', finished: '2026-02-02T00:00:00.000Z' }), { path });
    const w = { repo: 'acme/docs', job: '007-hosted-docs', condition: 'pr_merged', since: at, state: 'satisfied', until: '2026-02-02T00:00:00.000Z' };
    indexJob(shop, origin({ repo_wait: undefined, repo_waits: [w] }), { path });
    assert.deepEqual(query(path, 'SELECT waits_for_job_id, satisfied_at FROM job_wait'), [{ waits_for_job_id: 'acme/shop:007-hosted-docs', satisfied_at: '2026-02-02T00:00:00.000Z' }]);
  });

  test('a rebuild keeps the hosted job and drops its row when the job folder is gone', () => {
    const path = temp();
    assert.equal(rebuildJobs(shop, [{ job: origin() }, { job: hosted() }], { path }), 2);
    assert.deepEqual(query(path, 'SELECT job_key FROM job ORDER BY job_key').map((r) => r.job_key), ['007-hosted-docs', '007-things']);
    assert.deepEqual(query(path, 'SELECT job_id, waits_for_job_id FROM job_wait'), [{ job_id: 'acme/shop:007-things', waits_for_job_id: 'acme/shop:007-hosted-docs' }]);
    assert.equal(rebuildJobs(shop, [{ job: origin() }], { path }), 1);
    assert.deepEqual(query(path, 'SELECT job_key FROM job').map((r) => r.job_key), ['007-things']);
  });
});
