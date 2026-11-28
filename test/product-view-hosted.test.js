// Related repositories phase 6 (part B): what the product view shows of a hosted job. It sits under the related repository it
// changes, says which repository runs it (`executed_by`) and which one it builds (`hosted: { repo, name }`), and never a path
// (the related checkout, the worktree).
import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { indexJob } from '../factory/lib/index-db.js';
import { clearProductCache, productJobs } from '../factory/lib/product-view.js';
import { jobView } from '../factory/lib/state/jobs.js';

const temp = (name) => mkdtempSync(join(tmpdir(), `product-view-h-${name}-`));
const sh = (cwd, ...args) => assert.equal(spawnSync('git', args, { cwd, encoding: 'utf8' }).status, 0);
beforeEach(() => clearProductCache());

function setup() {
  const docs = temp('docs');
  sh(docs, 'init', '-q');
  sh(docs, 'remote', 'add', 'origin', 'git@github.com:acme/docs.git');
  const root = temp('main');
  mkdirSync(join(root, 'factory'));
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ engine: '0.2.x', repo: 'https://github.com/Acme/Web', related_repos: [{ repo: 'acme/docs', description: 'The docs.' }] }));
  writeFileSync(join(root, 'factory/config.local.json'), JSON.stringify({ related_checkouts: { 'acme/docs': { path: docs } } }));
  const path = join(temp('idx'), 'index.sqlite');
  const env = { ...process.env, EMINZO_INDEX_PATH: path };
  const ctx = { root, config: { repo: 'https://github.com/Acme/Web' } };
  const hosted = {
    id: '007-hosted-docs', issue: 7, title: 'List the things (docs part)', stage: 'build', round: 1, reviews: {}, pr: 4, branch: 'factory/007-hosted-docs',
    started: '2026-01-01T00:00:00.000Z', updated: '2026-01-01T00:00:00.000Z', worktree: `${root}/.worktrees/hosted/docs/007-hosted-docs`,
    executed_by: 'acme/web', hosted: { repo: 'acme/docs', name: 'docs', checkout: docs, base: 'origin/main', base_branch: 'main', origin_job: '007-things' },
  };
  indexJob(ctx, hosted, { path });
  return { root, env, docs, hosted };
}

describe('a hosted job in the product view', () => {
  test('is listed under the related repository with executed_by and hosted { repo, name }', () => {
    const { root, env } = setup();
    const { jobs } = productJobs(root, { env });
    const found = jobs.find((j) => j.id === '007-hosted-docs');
    assert.ok(found, JSON.stringify(jobs));
    assert.equal(found.repository, 'acme/docs');
    assert.equal(found.executed_by, 'acme/web');
    assert.deepEqual(found.hosted, { repo: 'acme/docs', name: 'docs' });
    assert.equal(found.pr, 4);
  });

  test('never carries a path: not the related checkout, not the worktree', () => {
    const { root, env, docs } = setup();
    const text = JSON.stringify(productJobs(root, { env }).jobs);
    assert.ok(!text.includes(docs), 'the related checkout path');
    assert.ok(!text.includes('.worktrees'), 'the worktree path');
    assert.ok(!text.includes('"checkout"') && !text.includes('"worktree"'), 'the field names');
  });

  test('an ordinary job has neither field', () => {
    const { root, env } = setup();
    indexJob({ root, config: { repo: 'https://github.com/Acme/Web' } }, { id: '008-plain', issue: 8, title: 'Plain', stage: 'build', round: 1, reviews: {}, started: '2026-01-01T00:00:00.000Z', updated: '2026-01-01T00:00:00.000Z' }, { path: env.EMINZO_INDEX_PATH });
    const plain = productJobs(root, { env }).jobs.find((j) => j.id === '008-plain');
    assert.equal(plain.repository, 'acme/web');
    assert.equal('hosted' in plain, false);
    assert.equal('executed_by' in plain, false);
  });
});

describe('a hosted job in the MCP job view', () => {
  const hosted = {
    id: '007-hosted-docs', issue: 7, title: 'List the things (docs part)', stage: 'build', round: 1, reviews: {}, executed_by: 'acme/web',
    worktree: '/w/web/.worktrees/hosted/docs/007-hosted-docs', hosted: { repo: 'acme/docs', name: 'docs', checkout: '/w/docs', base: 'origin/main', base_branch: 'main', origin_job: '007-things' },
  };

  test('exposes executed_by and hosted { repo, name } and no path', () => {
    const view = jobView(hosted);
    assert.equal(view.executed_by, 'acme/web');
    assert.deepEqual(view.hosted, { repo: 'acme/docs', name: 'docs' });
    const text = JSON.stringify(view);
    assert.ok(!text.includes('/w/docs') && !text.includes('.worktrees') && !text.includes('checkout') && !text.includes('worktree'));
  });

  test('an ordinary job has neither field', () => {
    const view = jobView({ id: '008-plain', issue: 8, stage: 'build', round: 1, reviews: {} });
    assert.equal('hosted' in view, false);
    assert.equal('executed_by' in view, false);
  });
});
