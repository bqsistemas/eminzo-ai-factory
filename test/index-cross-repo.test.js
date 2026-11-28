// Related repositories phase 5: the cross-repository rows of the local job index, derived from job.json only:
// cross_repo_task for an origin job, job_wait from repo_wait, the related repository rows and the link of a verified part.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

import { indexJob, isOriginJob, rebuildJobs } from '../factory/lib/index-db.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const temp = () => join(mkdtempSync(join(tmpdir(), 'eminzo-index-x-')), 'index.sqlite');
const shop = { root: '/work/shop', config: { repo: 'https://github.com/Acme/Shop' } };
const api = { root: '/work/api', config: { repo: 'https://github.com/Acme/Api' } };
const at = '2026-02-01T10:00:00.000Z';

function query(path, sql, ...args) {
  const db = new DatabaseSync(path);
  try { return db.prepare(sql).all(...args).map((r) => ({ ...r })); } finally { db.close(); }
}
const job = (extra = {}) => ({ id: '007-things', issue: 7, title: 'List the things', stage: 'spec-review', round: 0, gate: null, reviews: {}, history: [], intake: null, started: at, updated: at, finished: null, ...extra });
const wait = (extra = {}) => ({ repo: 'acme/api', issue: 1, condition: 'pr_merged', since: at, last_activity: null, state: 'waiting', reason: null, ...extra });
const originJob = (extra = {}) => job({ delegations: [{ repo: 'acme/api', name: 'api', issue: 1, reused: false, at }], repo_wait: [wait()], ...extra });

describe('origin job', () => {
  test('a job with delegations writes a cross_repo_task, its waits and the related repository', () => {
    const path = temp();
    assert.equal(indexJob(shop, originJob(), { path }), true);
    assert.deepEqual(query(path, 'SELECT product_id, origin_repository_id, origin_issue, title, status, created_at, closed_at FROM cross_repo_task'),
      [{ product_id: 'acme/shop', origin_repository_id: 'acme/shop', origin_issue: 7, title: 'List the things', status: 'open', created_at: at, closed_at: null }]);
    assert.deepEqual(query(path, 'SELECT id, product_id, role, local_path, has_factory FROM repository ORDER BY id'), [
      { id: 'acme/api', product_id: 'acme/shop', role: 'related', local_path: null, has_factory: 0 },
      { id: 'acme/shop', product_id: 'acme/shop', role: 'main', local_path: '/work/shop', has_factory: 1 },
    ]);
    assert.deepEqual(query(path, 'SELECT job_id, waits_for_repository_id, waits_for_issue, waits_for_job_id, condition, since, satisfied_at FROM job_wait'),
      [{ job_id: 'acme/shop:007-things', waits_for_repository_id: 'acme/api', waits_for_issue: 1, waits_for_job_id: null, condition: 'pr_merged', since: at, satisfied_at: null }]);
    assert.deepEqual(query(path, 'SELECT cross_repo_task_id, state FROM job'), [{ cross_repo_task_id: 1, state: 'waiting' }]);
  });

  test('saving again updates the same task: its status follows the job and nothing is duplicated', () => {
    const path = temp();
    indexJob(shop, originJob(), { path });
    indexJob(shop, originJob({ stage: 'merged', finished: '2026-02-02T00:00:00.000Z', repo_wait: undefined, repo_waits: [wait({ state: 'satisfied', until: '2026-02-01T12:00:00.000Z' })] }), { path });
    assert.deepEqual(query(path, 'SELECT status, closed_at FROM cross_repo_task'), [{ status: 'done', closed_at: '2026-02-02T00:00:00.000Z' }]);
    assert.deepEqual(query(path, 'SELECT satisfied_at FROM job_wait'), [{ satisfied_at: '2026-02-01T12:00:00.000Z' }]);
    indexJob(shop, originJob({ stage: 'rejected', finished: '2026-02-03T00:00:00.000Z', repo_wait: undefined }), { path });
    assert.deepEqual(query(path, 'SELECT status FROM cross_repo_task'), [{ status: 'stopped' }]);
    assert.equal(query(path, 'SELECT COUNT(*) AS n FROM cross_repo_task')[0].n, 1);
  });

  test('a plan that names another repository is enough, before anything is delegated', () => {
    const plan = { repositories: [{ name: 'api', role: 'provides', builtBy: 'own-factory' }, { name: 'shop', role: 'consumes', builtBy: 'this-job' }], waits: [], contract: true };
    assert.equal(isOriginJob(job({ plan }), 'acme/shop'), true);
    assert.equal(isOriginJob(job({ plan: { ...plan, repositories: [plan.repositories[1]] } }), 'acme/shop'), false);
    assert.equal(isOriginJob(job(), 'acme/shop'), false);
    const path = temp();
    indexJob(shop, job({ plan }), { path });
    assert.equal(query(path, 'SELECT COUNT(*) AS n FROM cross_repo_task')[0].n, 1);
  });

  test('an ordinary job writes no task and no wait', () => {
    const path = temp();
    indexJob(shop, job({ stage: 'build' }), { path });
    assert.equal(query(path, 'SELECT COUNT(*) AS n FROM cross_repo_task')[0].n, 0);
    assert.equal(query(path, 'SELECT COUNT(*) AS n FROM job_wait')[0].n, 0);
    assert.deepEqual(query(path, 'SELECT id FROM repository'), [{ id: 'acme/shop' }]);
  });

  test('a rebuild drops the task of an origin job that is gone from the disk and keeps the others', () => {
    const path = temp();
    indexJob(shop, originJob(), { path });
    indexJob(shop, originJob({ id: '008-more', issue: 8, title: 'More' }), { path });
    assert.equal(rebuildJobs(shop, [{ job: originJob(), sourceMtime: 1 }], { path }), 1);
    assert.deepEqual(query(path, 'SELECT origin_issue FROM cross_repo_task'), [{ origin_issue: 7 }]);
  });
});

describe('a part with a verified origin', () => {
  const part = (extra = {}) => job({ id: '001-things-endpoint', issue: 1, title: 'Things endpoint', stage: 'spec', origin: { repo: 'Acme/Shop', issue: 7, verified_at: at }, ...extra });

  test('links the origin task when it is on this machine', () => {
    const path = temp();
    indexJob(shop, originJob(), { path });
    indexJob(api, part(), { path });
    assert.deepEqual(query(path, "SELECT cross_repo_task_id FROM job WHERE job_key = '001-things-endpoint'"), [{ cross_repo_task_id: 1 }]);
  });

  test('is linked later when the origin job is saved after it', () => {
    const path = temp();
    indexJob(api, part(), { path });
    assert.deepEqual(query(path, "SELECT cross_repo_task_id FROM job WHERE job_key = '001-things-endpoint'"), [{ cross_repo_task_id: null }]);
    indexJob(shop, originJob(), { path });
    assert.deepEqual(query(path, "SELECT cross_repo_task_id FROM job WHERE job_key = '001-things-endpoint'"), [{ cross_repo_task_id: 1 }]);
  });

  test('its own waits become job_wait rows, and a provider on this machine is linked by issue number', () => {
    const path = temp();
    indexJob(shop, job({ id: '004-provider', issue: 4, stage: 'build' }), { path });
    indexJob(shop, part({ repo_wait: [wait({ repo: 'acme/shop', issue: 4 })] }), { path });
    assert.deepEqual(query(path, "SELECT waits_for_repository_id, waits_for_issue, waits_for_job_id FROM job_wait WHERE job_id = 'acme/shop:001-things-endpoint'"),
      [{ waits_for_repository_id: 'acme/shop', waits_for_issue: 4, waits_for_job_id: 'acme/shop:004-provider' }]);
  });

  test('a job with no verified origin and no cross-repo data stays unlinked', () => {
    const path = temp();
    indexJob(shop, originJob(), { path });
    indexJob(api, part({ origin: undefined, origin_unverified: 'nope' }), { path });
    assert.deepEqual(query(path, "SELECT cross_repo_task_id FROM job WHERE job_key = '001-things-endpoint'"), [{ cross_repo_task_id: null }]);
  });
});
